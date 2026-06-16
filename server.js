import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "public");
const port = Number(process.env.PORT || 5178);
const maxBuffer = 8 * 1024 * 1024;

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeout || 15000,
        maxBuffer,
        env: process.env
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === "number" ? error.code : 0,
          signal: error && error.signal ? error.signal : null,
          stdout: stdout || "",
          stderr: stderr || "",
          message: error ? error.message : ""
        });
      }
    );
  });
}

async function runRtk(args, options) {
  return run("rtk", args, options);
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function dbCandidates() {
  return [
    process.env.RTK_DB_PATH,
    path.join(os.homedir(), "Library", "Application Support", "rtk", "history.db"),
    path.join(os.homedir(), ".local", "share", "rtk", "history.db")
  ].filter(Boolean);
}

async function findDbPath() {
  for (const candidate of dbCandidates()) {
    if (await fileExists(candidate)) return candidate;
  }
  return null;
}

async function sqliteJson(dbPath, sql) {
  if (!dbPath) return { ok: false, rows: [], error: "RTK history.db not found" };
  const result = await run("sqlite3", ["-json", dbPath, sql], { timeout: 15000 });

  if (!result.ok) {
    return {
      ok: false,
      rows: [],
      error: result.stderr.trim() || result.message || "sqlite3 failed"
    };
  }

  const stdout = result.stdout.trim();
  if (!stdout) return { ok: true, rows: [] };

  try {
    return { ok: true, rows: JSON.parse(stdout) };
  } catch (error) {
    return {
      ok: false,
      rows: [],
      error: error && error.message ? error.message : String(error)
    };
  }
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body, null, 2));
}

function sendText(response, statusCode, body) {
  response.writeHead(statusCode, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(body);
}

function tokenize(command) {
  return String(command || "")
    .match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)
    ?.map((part) => part.replace(/^['"]|['"]$/g, "")) || [];
}

function stripWrappers(tokens) {
  const result = [...tokens];
  while (result.length) {
    const head = result[0];
    if (head === "rtk" || head === "sudo" || head === "command" || head === "env") {
      result.shift();
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) {
      result.shift();
      continue;
    }
    break;
  }
  return result;
}

function basename(command) {
  const value = String(command || "");
  if (!value) return "";
  return path.basename(value).replace(/^\.\/+/, "");
}

function commandFamily(command) {
  const tokens = stripWrappers(tokenize(command));
  const first = basename(tokens[0] || "unknown");
  const second = tokens[1] || "";

  if (first === "git" && second) return `git ${second}`;
  if (first === "gh" && second) return `gh ${second}`;
  if (first === "npm" && second === "run" && tokens[2]) return `npm run ${tokens[2]}`;
  if (first === "pnpm" && second) return `pnpm ${second}`;
  if (first === "yarn" && second) return `yarn ${second}`;
  if (first === "gradlew" || first === "gradle") return second ? `gradle ${second}` : "gradle";
  if (first === "adb" && second) return `adb ${second}`;
  if (first === "python" || first === "python3") return second ? `python ${basename(second)}` : "python";
  if (first === "node") return second ? `node ${basename(second)}` : "node";
  return first || "unknown";
}

function categorize(command) {
  const family = commandFamily(command);
  const root = family.split(" ")[0];

  if (root === "git" || root === "gh" || root === "glab") return "Version control";
  if (["rg", "grep", "find", "ls", "tree", "wc", "cat", "sed", "awk"].includes(root)) return "Files and search";
  if (["gradle", "npm", "pnpm", "yarn", "node", "vite", "cargo", "mvn", "go", "dotnet", "pytest", "jest", "vitest"].includes(root)) return "Build and test";
  if (root === "adb") return "Android";
  if (["curl", "wget", "aws", "kubectl", "docker"].includes(root)) return "Network and infra";
  if (["sqlite3", "psql", "mysql"].includes(root)) return "Data";
  return "Shell";
}

function strategyFor(row) {
  const rtkCmd = String(row.rtk_cmd || "");
  const family = commandFamily(row.original_cmd);
  const root = family.split(" ")[0];

  if (/rtk\s+git\b/.test(rtkCmd)) return "Git compact";
  if (/rtk\s+(ls|find|tree|wc|read)\b/.test(rtkCmd)) return "Filesystem summarizer";
  if (/rtk\s+(grep|rg)\b/.test(rtkCmd)) return "Search filter";
  if (/rtk\s+(gradlew|npm|pnpm|yarn|cargo|mvn|go|dotnet|pytest|jest|vitest|test)\b/.test(rtkCmd)) return "Build log filter";
  if (/rtk\s+(json|curl|aws|kubectl|docker|psql)\b/.test(rtkCmd)) return "Structured output filter";
  if (/rtk\s+(run|proxy)\b/.test(rtkCmd)) return "Raw tracked command";
  if (["ls", "find", "tree", "wc"].includes(root)) return "Filesystem summarizer";
  if (["git", "gh", "glab"].includes(root)) return "Git compact";
  return "RTK hook rewrite";
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizedRow(row) {
  const input = number(row.input_tokens);
  const output = number(row.output_tokens);
  const saved = number(row.saved_tokens);
  const savingsPct = input > 0 ? saved / input * 100 : number(row.savings_pct);

  return {
    id: number(row.id),
    timestamp: row.timestamp,
    originalCmd: row.original_cmd || "",
    rtkCmd: row.rtk_cmd || "",
    inputTokens: input,
    outputTokens: output,
    savedTokens: saved,
    savingsPct,
    execTimeMs: number(row.exec_time_ms),
    projectPath: row.project_path || "",
    commandFamily: commandFamily(row.original_cmd),
    category: categorize(row.original_cmd),
    strategy: strategyFor(row)
  };
}

function groupRows(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const label = row[key] || "Unknown";
    const current = map.get(label) || {
      label,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      savedTokens: 0,
      execTimeMs: 0,
      latestTimestamp: ""
    };

    current.calls += 1;
    current.inputTokens += row.inputTokens;
    current.outputTokens += row.outputTokens;
    current.savedTokens += row.savedTokens;
    current.execTimeMs += row.execTimeMs;
    current.latestTimestamp = current.latestTimestamp && current.latestTimestamp > row.timestamp
      ? current.latestTimestamp
      : row.timestamp;
    map.set(label, current);
  }

  return [...map.values()]
    .map((item) => ({
      ...item,
      savingsPct: item.inputTokens > 0 ? item.savedTokens / item.inputTokens * 100 : 0,
      avgTimeMs: item.calls > 0 ? Math.round(item.execTimeMs / item.calls) : 0
    }))
    .sort((a, b) => b.savedTokens - a.savedTokens);
}

function previewText(row) {
  const rawByCategory = {
    "Version control": "Raw VCS output often includes whitespace-heavy status, graph lines, and repeated paths.",
    "Files and search": "Raw filesystem output can include full permissions, ownership, long paths, and repeated directory noise.",
    "Build and test": "Raw build output usually includes banners, progress lines, repeated task logs, and passing test detail.",
    Android: "Raw Android tooling can include verbose device state, install logs, and repeated shell output.",
    "Network and infra": "Raw API or infra output can include large JSON, headers, progress meters, and nested fields.",
    Data: "Raw data output can include borders, padding, and wide tables.",
    Shell: "Raw shell output can include repeated lines and details that are not useful for review."
  };

  const compressedByStrategy = {
    "Git compact": "RTK keeps the actionable repository state and removes decoration.",
    "Filesystem summarizer": "RTK keeps compact file names, counts, sizes, and extension summaries.",
    "Search filter": "RTK groups matches by file and strips spacing around repeated context.",
    "Build log filter": "RTK prioritizes failures, warnings, and final status over passing noise.",
    "Structured output filter": "RTK keeps schema-like keys and compact values instead of full payloads.",
    "Raw tracked command": "RTK tracks the command but intentionally leaves filtering minimal.",
    "RTK hook rewrite": "RTK rewrites the command to the nearest specialized compact wrapper."
  };

  return {
    command: row.commandFamily,
    originalCmd: row.originalCmd,
    rtkCmd: row.rtkCmd,
    before: rawByCategory[row.category] || rawByCategory.Shell,
    after: compressedByStrategy[row.strategy] || compressedByStrategy["RTK hook rewrite"],
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    savedTokens: row.savedTokens,
    savingsPct: row.savingsPct
  };
}

function buildRecommendations(rows, failures) {
  const recommendations = [];
  const lowSavings = rows
    .filter((row) => row.inputTokens > 0 && row.savingsPct < 25)
    .sort((a, b) => a.savingsPct - b.savingsPct)
    .slice(0, 6);
  const highVolume = rows
    .filter((row) => row.inputTokens > 0)
    .sort((a, b) => b.inputTokens - a.inputTokens)
    .slice(0, 6);
  const rawTracked = rows
    .filter((row) => row.strategy === "Raw tracked command")
    .slice(0, 6);

  if (lowSavings.length) {
    recommendations.push({
      title: "Low savings commands",
      severity: "medium",
      summary: `${lowSavings.length} command(s) saved under 25%. These are good candidates for a tighter RTK wrapper or command-specific filter.`,
      items: lowSavings.map((row) => ({
        label: row.originalCmd,
        detail: `${row.savingsPct.toFixed(1)}% saved`
      }))
    });
  }

  if (highVolume.length) {
    recommendations.push({
      title: "Largest token sources",
      severity: "high",
      summary: "Optimizing these commands gives the biggest payoff because they produce the most input tokens.",
      items: highVolume.map((row) => ({
        label: row.originalCmd,
        detail: `${row.inputTokens.toLocaleString()} raw tokens`
      }))
    });
  }

  if (rawTracked.length) {
    recommendations.push({
      title: "Raw proxy usage",
      severity: "medium",
      summary: "These commands are tracked with minimal filtering. Prefer a specialized RTK subcommand when available.",
      items: rawTracked.map((row) => ({
        label: row.originalCmd,
        detail: row.rtkCmd
      }))
    });
  }

  if (failures.length) {
    recommendations.push({
      title: "Hook parse failures",
      severity: "high",
      summary: "RTK recorded commands it could not parse cleanly. These may be missed savings.",
      items: failures.slice(0, 6).map((failure) => ({
        label: failure.raw_command || "",
        detail: failure.error_message || ""
      }))
    });
  }

  if (!recommendations.length) {
    recommendations.push({
      title: "No obvious issues",
      severity: "low",
      summary: "Current RTK history does not show low-savings, raw-proxy, or parse-failure hot spots.",
      items: []
    });
  }

  return recommendations;
}

function parseGainJson(result) {
  const stdout = result.stdout.trim();
  const combined = (result.stdout + result.stderr).trim();

  if (!stdout) {
    return {
      status: result.ok ? "empty" : "error",
      data: null,
      raw: combined || result.message
    };
  }

  try {
    return {
      status: "ok",
      data: JSON.parse(stdout),
      raw: combined
    };
  } catch {
    const noData = /No tracking data yet/i.test(combined);
    return {
      status: noData ? "empty" : "error",
      data: null,
      raw: combined || result.message
    };
  }
}

async function readDashboardData() {
  const dbPath = await findDbPath();
  const commandQuery = `
    SELECT id, timestamp, original_cmd, rtk_cmd, input_tokens, output_tokens,
           saved_tokens, savings_pct, exec_time_ms, project_path
    FROM commands
    ORDER BY id DESC
    LIMIT 500
  `;
  const dailyQuery = `
    SELECT substr(timestamp, 1, 10) AS date,
           count(*) AS commands,
           sum(input_tokens) AS input_tokens,
           sum(output_tokens) AS output_tokens,
           sum(saved_tokens) AS saved_tokens,
           CASE WHEN sum(input_tokens) > 0
                THEN 100.0 * sum(saved_tokens) / sum(input_tokens)
                ELSE 0
           END AS savings_pct,
           sum(exec_time_ms) AS total_time_ms,
           avg(exec_time_ms) AS avg_time_ms
    FROM commands
    GROUP BY date
    ORDER BY date ASC
  `;
  const failureQuery = `
    SELECT id, timestamp, raw_command, error_message, fallback_succeeded
    FROM parse_failures
    ORDER BY id DESC
    LIMIT 100
  `;

  const [commandResult, dailyResult, failureResult] = await Promise.all([
    sqliteJson(dbPath, commandQuery),
    sqliteJson(dbPath, dailyQuery),
    sqliteJson(dbPath, failureQuery)
  ]);
  const rows = commandResult.rows.map(normalizedRow);
  const failures = failureResult.rows || [];

  return {
    dbPath,
    dbCandidates: dbCandidates(),
    dbReadable: Boolean(dbPath) && commandResult.ok,
    dbError: commandResult.error || dailyResult.error || failureResult.error || "",
    commands: rows,
    failures,
    daily: dailyResult.rows || [],
    analytics: {
      byCommand: groupRows(rows, "commandFamily"),
      byCategory: groupRows(rows, "category"),
      byStrategy: groupRows(rows, "strategy"),
      byProject: groupRows(rows, "projectPath")
    },
    previews: rows
      .filter((row) => row.inputTokens > 0 || row.savedTokens > 0)
      .sort((a, b) => b.savedTokens - a.savedTokens)
      .slice(0, 5)
      .map(previewText),
    recommendations: buildRecommendations(rows, failures)
  };
}

async function dashboardResponse() {
  const [version, gain, history, db] = await Promise.all([
    runRtk(["--version"]),
    runRtk(["gain", "--all", "--format", "json"]),
    runRtk(["gain", "--history"]),
    readDashboardData()
  ]);
  const parsedGain = parseGainJson(gain);
  const statsData = parsedGain.data || {
    summary: {
      total_commands: db.commands.length,
      total_input: db.commands.reduce((sum, row) => sum + row.inputTokens, 0),
      total_output: db.commands.reduce((sum, row) => sum + row.outputTokens, 0),
      total_saved: db.commands.reduce((sum, row) => sum + row.savedTokens, 0),
      avg_savings_pct: 0,
      total_time_ms: db.commands.reduce((sum, row) => sum + row.execTimeMs, 0),
      avg_time_ms: 0
    },
    daily: db.daily
  };

  return {
    generatedAt: new Date().toISOString(),
    status: parsedGain.status,
    mode: db.commands.length > 0 ? "live" : "empty",
    rtkVersion: version.stdout.trim() || version.stderr.trim() || "unknown",
    stats: statsData,
    rawGain: parsedGain.raw,
    db: {
      path: db.dbPath,
      candidates: db.dbCandidates,
      readable: db.dbReadable,
      error: db.dbError
    },
    commands: db.commands,
    failures: db.failures,
    daily: db.daily.length ? db.daily : statsData.daily || [],
    analytics: db.analytics,
    previews: db.previews,
    recommendations: db.recommendations,
    history: {
      ok: history.ok,
      stdout: history.stdout,
      stderr: history.stderr,
      message: history.message
    }
  };
}

async function statsResponse() {
  const dashboard = await dashboardResponse();
  return {
    generatedAt: dashboard.generatedAt,
    status: dashboard.status,
    rtkVersion: dashboard.rtkVersion,
    data: dashboard.stats,
    raw: dashboard.rawGain,
    dbHints: dashboard.db.candidates
  };
}

async function historyResponse() {
  const history = await runRtk(["gain", "--history"]);
  return {
    generatedAt: new Date().toISOString(),
    ok: history.ok,
    stdout: history.stdout,
    stderr: history.stderr,
    message: history.message
  };
}

async function serveStatic(request, response) {
  const parsedUrl = new URL(request.url, "http://localhost");
  const relativePath = parsedUrl.pathname === "/" ? "index.html" : decodeURIComponent(parsedUrl.pathname.slice(1));
  const filePath = path.resolve(publicDir, relativePath);

  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    sendText(response, 403, "Forbidden");
    return;
  }

  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
  };

  try {
    const body = await fs.readFile(filePath);
    response.writeHead(200, {
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store"
    });
    response.end(body);
  } catch {
    sendText(response, 404, "Not found");
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const parsedUrl = new URL(request.url, "http://localhost");

    if (parsedUrl.pathname === "/api/dashboard") {
      sendJson(response, 200, await dashboardResponse());
      return;
    }

    if (parsedUrl.pathname === "/api/stats") {
      sendJson(response, 200, await statsResponse());
      return;
    }

    if (parsedUrl.pathname === "/api/history") {
      sendJson(response, 200, await historyResponse());
      return;
    }

    await serveStatic(request, response);
  } catch (error) {
    sendJson(response, 500, {
      error: error && error.message ? error.message : String(error)
    });
  }
});

server.listen(port, () => {
  console.log("RTK dashboard running at http://localhost:" + port);
});
