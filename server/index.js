// RTK Dashboard API
// Reads RTK history.db without extra server dependencies.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import { homedir, platform } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const maxBuffer = 8 * 1024 * 1024;

function dbCandidates() {
  const home = homedir();
  const os = platform();
  const paths = [process.env.RTK_DB_PATH];

  if (os === "darwin") {
    paths.push(path.join(home, "Library", "Application Support", "rtk", "history.db"));
  }

  if (os === "win32") {
    paths.push(path.join(home, "AppData", "Local", "rtk", "history.db"));
  }

  paths.push(path.join(home, ".local", "share", "rtk", "history.db"));
  return paths.filter(Boolean);
}

function findDbPath() {
  return dbCandidates().find((candidate) => existsSync(candidate)) || null;
}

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
          stdout: stdout || "",
          stderr: stderr || "",
          message: error ? error.message : ""
        });
      }
    );
  });
}

function escapeSql(value) {
  return String(value).replaceAll("'", "''");
}

async function sqliteJson(dbPath, sql) {
  if (!dbPath) return { ok: false, rows: [], error: "RTK history.db not found" };

  const result = await run("sqlite3", [
    "-cmd",
    ".timeout 3000",
    "-json",
    dbPath,
    sql
  ]);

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
      error: error?.message || String(error)
    };
  }
}

function jsonResponse(response, statusCode, body) {
  response.writeHead(statusCode, {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(body, null, 2));
}

function textResponse(response, statusCode, body) {
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-type": "text/plain; charset=utf-8"
  });
  response.end(body);
}

async function dataResponse(days) {
  const dbPath = findDbPath();

  if (!dbPath) {
    return {
      status: "demo",
      message: "RTK history.db not found",
      db_path: null,
      db_candidates: dbCandidates()
    };
  }

  const parsedDays = Number.parseInt(days, 10);
  const rangeDays = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 90;
  const cut = escapeSql(new Date(Date.now() - rangeDays * 864e5).toISOString());

  const summaryQuery = `
    SELECT COUNT(*) AS total_commands,
           COALESCE(SUM(input_tokens), 0) AS total_input,
           COALESCE(SUM(output_tokens), 0) AS total_output,
           COALESCE(SUM(saved_tokens), 0) AS total_saved,
           COALESCE(AVG(savings_pct), 0) AS avg_savings_pct
    FROM commands
    WHERE timestamp > '${cut}'
  `;

  const dailyQuery = `
    SELECT DATE(timestamp) AS date,
           COUNT(*) AS commands,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(saved_tokens), 0) AS saved_tokens,
           ROUND(CASE WHEN SUM(input_tokens) > 0
                      THEN CAST(SUM(saved_tokens) AS REAL) / SUM(input_tokens) * 100
                      ELSE 0
                 END, 2) AS savings_pct
    FROM commands
    WHERE timestamp > '${cut}'
    GROUP BY DATE(timestamp)
    ORDER BY date
  `;

  const byCommandQuery = `
    SELECT rtk_cmd,
           COUNT(*) AS calls,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(saved_tokens), 0) AS saved_tokens,
           ROUND(CASE WHEN SUM(input_tokens) > 0
                      THEN CAST(SUM(saved_tokens) AS REAL) / SUM(input_tokens) * 100
                      ELSE 0
                 END, 2) AS savings_pct,
           COALESCE(AVG(exec_time_ms), 0) AS avg_time_ms
    FROM commands
    WHERE timestamp > '${cut}'
    GROUP BY rtk_cmd
    ORDER BY saved_tokens DESC
  `;

  const commandsQuery = `
    SELECT timestamp,
           original_cmd,
           rtk_cmd,
           input_tokens,
           output_tokens,
           saved_tokens,
           savings_pct,
           exec_time_ms
    FROM commands
    ORDER BY timestamp DESC
    LIMIT 50
  `;

  const [summaryResult, dailyResult, byCommandResult, commandsResult] = await Promise.all([
    sqliteJson(dbPath, summaryQuery),
    sqliteJson(dbPath, dailyQuery),
    sqliteJson(dbPath, byCommandQuery),
    sqliteJson(dbPath, commandsQuery)
  ]);

  const error = summaryResult.error || dailyResult.error || byCommandResult.error || commandsResult.error;
  if (error) {
    return {
      status: "error",
      message: error,
      db_path: dbPath,
      db_candidates: dbCandidates()
    };
  }

  const summary = summaryResult.rows[0] || {
    total_commands: 0,
    total_input: 0,
    total_output: 0,
    total_saved: 0,
    avg_savings_pct: 0
  };

  return {
    status: "live",
    db_path: dbPath,
    summary: {
      total_commands: Number(summary.total_commands) || 0,
      total_input: Number(summary.total_input) || 0,
      total_output: Number(summary.total_output) || 0,
      total_saved: Number(summary.total_saved) || 0,
      avg_savings_pct: Math.round((Number(summary.avg_savings_pct) || 0) * 100) / 100
    },
    daily: dailyResult.rows,
    by_command: byCommandResult.rows,
    commands: commandsResult.rows
  };
}

async function serveStatic(requestUrl, response) {
  const relativePath = requestUrl.pathname === "/" ? "index.html" : decodeURIComponent(requestUrl.pathname.slice(1));
  const requested = path.resolve(distDir, relativePath);

  if (requested !== distDir && !requested.startsWith(distDir + path.sep)) {
    textResponse(response, 403, "Forbidden");
    return;
  }

  const mimeTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml"
  };

  try {
    const body = await fs.readFile(requested);
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-type": mimeTypes[path.extname(requested)] || "application/octet-stream"
    });
    response.end(body);
  } catch {
    if (requestUrl.pathname.startsWith("/api")) {
      jsonResponse(response, 404, { error: "Not found" });
      return;
    }

    textResponse(response, 404, "Build the dashboard first with npm run build, or use npm run dev.");
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url, "http://localhost");

    if (request.method === "OPTIONS") {
      jsonResponse(response, 204, {});
      return;
    }

    if (requestUrl.pathname === "/api/status") {
      const dbPath = findDbPath();
      jsonResponse(response, 200, {
        connected: Boolean(dbPath),
        db_path: dbPath,
        db_candidates: dbCandidates(),
        mode: dbPath ? "live" : "demo"
      });
      return;
    }

    if (requestUrl.pathname === "/api/data") {
      jsonResponse(response, 200, await dataResponse(requestUrl.searchParams.get("days")));
      return;
    }

    await serveStatic(requestUrl, response);
  } catch (error) {
    jsonResponse(response, 500, {
      status: "error",
      message: error?.message || String(error)
    });
  }
});

const port = Number(process.env.PORT || process.env.API_PORT || 3001);
server.listen(port, () => {
  const dbPath = findDbPath();
  console.log(`RTK Dashboard API ${dbPath ? "LIVE" : "DEMO"} at http://localhost:${port}`);
  if (dbPath) console.log(`DB: ${dbPath}`);
});
