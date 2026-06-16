const refreshButton = document.getElementById("refreshButton");
const refreshIntervalInput = document.getElementById("refreshInterval");
const modelSelect = document.getElementById("modelSelect");
const rateInput = document.getElementById("rateInput");
const metricsEl = document.getElementById("metrics");
const emptyState = document.getElementById("emptyState");
const modeBadge = document.getElementById("modeBadge");
const dbPath = document.getElementById("dbPath");
const dailyChart = document.getElementById("dailyChart");
const chartMeta = document.getElementById("chartMeta");
const strategyBars = document.getElementById("strategyBars");
const categoryBars = document.getElementById("categoryBars");
const commandRows = document.getElementById("commandRows");
const previewList = document.getElementById("previewList");
const recommendations = document.getElementById("recommendations");
const recentList = document.getElementById("recentList");
const historyOutput = document.getElementById("historyOutput");

let dashboard = null;
let refreshTimer = null;
let refreshInFlight = false;

function numberOrZero(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function firstNumber(source, keys) {
  if (!source) return 0;
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) {
      return numberOrZero(source[key]);
    }
  }
  return 0;
}

function formatInteger(value) {
  return Math.round(numberOrZero(value)).toLocaleString();
}

function formatTokens(value) {
  const numeric = numberOrZero(value);
  if (Math.abs(numeric) >= 1000000) return (numeric / 1000000).toFixed(1) + "M";
  if (Math.abs(numeric) >= 1000) return (numeric / 1000).toFixed(1) + "K";
  return formatInteger(numeric);
}

function formatPercent(value) {
  return numberOrZero(value).toFixed(1) + "%";
}

function formatMoney(value) {
  return "$" + numberOrZero(value).toFixed(4);
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function clear(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function appendText(parent, tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  node.textContent = text;
  parent.appendChild(node);
  return node;
}

async function getJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(url + " failed with HTTP " + response.status);
  return response.json();
}

function getSummary(payload) {
  return payload?.stats?.summary || payload?.stats?.totals || {};
}

function currentRate() {
  return Math.max(0, numberOrZero(rateInput.value));
}

function savedCost(tokens) {
  return numberOrZero(tokens) / 1000000 * currentRate();
}

function setBadge(node, label, status) {
  node.textContent = label;
  node.className = "badge " + status;
}

function renderMode(payload) {
  const isLive = payload.mode === "live";
  const isReadable = payload.db?.readable;
  setBadge(modeBadge, isLive ? "Live data" : "No data", isLive ? "high" : "low");
  dbPath.textContent = isReadable && payload.db?.path
    ? payload.db.path
    : payload.db?.error || "RTK database not found";
}

function renderMetrics(payload) {
  clear(metricsEl);
  const summary = getSummary(payload);
  const input = firstNumber(summary, ["total_input", "input_tokens", "input", "raw_tokens"]);
  const output = firstNumber(summary, ["total_output", "output_tokens", "output", "filtered_tokens"]);
  const saved = firstNumber(summary, ["total_saved", "saved_tokens", "saved"]);
  const commands = firstNumber(summary, ["total_commands", "commands", "cmds"]);
  const totalTime = firstNumber(summary, ["total_time_ms"]);
  let savingsPct = firstNumber(summary, ["avg_savings_pct", "savings_pct", "save_pct", "saved_pct"]);

  if (!savingsPct && input > 0) {
    savingsPct = saved / input * 100;
  }

  const cards = [
    ["Commands", formatInteger(commands), "Tracked by RTK"],
    ["Raw input", formatTokens(input), "Before RTK filtering"],
    ["After RTK", formatTokens(output), "Context after filtering"],
    ["Saved", formatTokens(saved), "Tokens kept out"],
    ["Save rate", formatPercent(savingsPct), payload.rtkVersion || "RTK"],
    ["Cost saved", formatMoney(savedCost(saved)), `${currentRate().toFixed(2)} per 1M tokens`],
    ["Runtime", formatInteger(totalTime) + " ms", "RTK processing time"]
  ];

  for (const card of cards) {
    const node = document.createElement("article");
    node.className = "metric";
    appendText(node, "div", "metricLabel", card[0]);
    appendText(node, "div", "metricValue", card[1]);
    appendText(node, "div", "metricHint", card[2]);
    metricsEl.appendChild(node);
  }

  emptyState.classList.toggle("hidden", commands > 0);
}

function rowDate(row) {
  return row.date || row.day || row.period || row.week || row.month || "";
}

function rowSaved(row) {
  return firstNumber(row, ["saved_tokens", "saved", "total_saved"]);
}

function niceMax(value) {
  const numeric = Math.max(1, numberOrZero(value));
  const exponent = 10 ** Math.floor(Math.log10(numeric));
  const fraction = numeric / exponent;

  if (fraction <= 1) return exponent;
  if (fraction <= 2) return 2 * exponent;
  if (fraction <= 5) return 5 * exponent;
  return 10 * exponent;
}

function svgElement(tagName, attributes = {}, text = "") {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tagName);
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, String(value));
  }
  if (text) node.textContent = text;
  return node;
}

function renderDailyChart(payload) {
  clear(dailyChart);
  const rows = (payload.daily || payload.stats?.daily || []).slice(-30);

  if (!rows.length) {
    appendText(dailyChart, "div", "emptyChart", "No daily data yet");
    chartMeta.textContent = "0 days";
    return;
  }

  const savedValues = rows.map(rowSaved);
  const totalSaved = savedValues.reduce((sum, value) => sum + value, 0);
  const yMax = niceMax(Math.max(...savedValues));
  const width = 760;
  const height = 260;
  const margin = { top: 24, right: 28, bottom: 46, left: 62 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const bottom = margin.top + plotHeight;
  const points = rows.map((row, index) => {
    const x = rows.length === 1
      ? margin.left + plotWidth / 2
      : margin.left + index / (rows.length - 1) * plotWidth;
    const y = bottom - rowSaved(row) / yMax * plotHeight;
    return { x, y, row, saved: rowSaved(row) };
  });
  const svg = svgElement("svg", {
    class: "chartSvg",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": "Daily saved tokens chart"
  });
  const ticks = [yMax, yMax * 0.75, yMax * 0.5, yMax * 0.25, 0];

  chartMeta.textContent = `${formatTokens(totalSaved)} saved • ${rows.length} day${rows.length === 1 ? "" : "s"}`;

  for (const tick of ticks) {
    const y = bottom - tick / yMax * plotHeight;
    svg.appendChild(svgElement("line", {
      class: "chartGrid",
      x1: margin.left,
      x2: width - margin.right,
      y1: y,
      y2: y
    }));
    svg.appendChild(svgElement("text", {
      class: "chartYLabel",
      x: margin.left - 12,
      y: y + 4,
      "text-anchor": "end"
    }, formatTokens(tick)));
  }

  svg.appendChild(svgElement("line", {
    class: "chartAxis",
    x1: margin.left,
    x2: width - margin.right,
    y1: bottom,
    y2: bottom
  }));

  if (points.length > 1) {
    const linePath = points
      .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
      .join(" ");
    const areaPath = [
      `M ${points[0].x.toFixed(1)} ${bottom}`,
      ...points.map((point) => `L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`),
      `L ${points[points.length - 1].x.toFixed(1)} ${bottom}`,
      "Z"
    ].join(" ");

    svg.appendChild(svgElement("path", { class: "chartArea", d: areaPath }));
    svg.appendChild(svgElement("path", { class: "chartLine", d: linePath }));
  }

  for (const point of points) {
    if (points.length === 1) {
      svg.appendChild(svgElement("line", {
        class: "chartStem",
        x1: point.x,
        x2: point.x,
        y1: point.y,
        y2: bottom
      }));
    }

    svg.appendChild(svgElement("circle", {
      class: "chartPointHalo",
      cx: point.x,
      cy: point.y,
      r: 12
    }));
    svg.appendChild(svgElement("circle", {
      class: "chartPoint",
      cx: point.x,
      cy: point.y,
      r: 5
    }));
    svg.appendChild(svgElement("text", {
      class: "chartValue",
      x: point.x,
      y: Math.max(16, point.y - 16),
      "text-anchor": "middle"
    }, formatTokens(point.saved)));
    svg.appendChild(svgElement("text", {
      class: "chartXLabel",
      x: point.x,
      y: bottom + 28,
      "text-anchor": "middle"
    }, String(rowDate(point.row)).slice(5) || "-"));
  }

  dailyChart.appendChild(svg);
}

function renderHorizontalBars(target, rows, valueKey = "savedTokens") {
  clear(target);
  const trimmed = rows.slice(0, 8);
  const maxValue = Math.max(1, ...trimmed.map((row) => numberOrZero(row[valueKey])));

  if (!trimmed.length) {
    appendText(target, "div", "emptyBox", "No data yet");
    return;
  }

  for (const row of trimmed) {
    const item = document.createElement("div");
    item.className = "hbar";

    const top = document.createElement("div");
    top.className = "hbarTop";
    appendText(top, "span", "", row.label || "Unknown");
    appendText(top, "strong", "", formatTokens(row[valueKey]));

    const track = document.createElement("div");
    track.className = "hbarTrack";
    const fill = document.createElement("div");
    fill.className = "hbarFill";
    fill.style.width = Math.max(2, numberOrZero(row[valueKey]) / maxValue * 100) + "%";
    track.appendChild(fill);

    const meta = document.createElement("div");
    meta.className = "hbarMeta";
    meta.textContent = `${formatInteger(row.calls || 0)} calls • ${formatPercent(row.savingsPct || 0)} saved`;

    item.appendChild(top);
    item.appendChild(track);
    item.appendChild(meta);
    target.appendChild(item);
  }
}

function renderCommands(payload) {
  clear(commandRows);
  const rows = payload.analytics?.byCommand || [];
  const strategyLookup = new Map();
  for (const command of payload.commands || []) {
    if (!strategyLookup.has(command.commandFamily)) strategyLookup.set(command.commandFamily, command.strategy);
  }

  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.textContent = "No command rows yet.";
    tr.appendChild(td);
    commandRows.appendChild(tr);
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    const cells = [
      row.label,
      formatInteger(row.calls),
      formatTokens(row.savedTokens),
      formatPercent(row.savingsPct),
      strategyLookup.get(row.label) || "Mixed",
      formatInteger(row.avgTimeMs)
    ];

    for (const cell of cells) {
      appendText(tr, "td", "", cell);
    }
    commandRows.appendChild(tr);
  }
}

function renderPreviews(payload) {
  clear(previewList);
  const rows = payload.previews || [];

  if (!rows.length) {
    appendText(previewList, "div", "emptyBox", "No compression preview yet. RTK stores token counts and commands, not full raw output bodies.");
    return;
  }

  for (const row of rows) {
    const card = document.createElement("article");
    card.className = "previewCard";

    const head = document.createElement("div");
    head.className = "previewHead";
    appendText(head, "h3", "", row.command);
    appendText(head, "span", "pill", `${formatTokens(row.savedTokens)} saved`);

    const cols = document.createElement("div");
    cols.className = "previewCols";

    const before = document.createElement("div");
    before.className = "previewPane before";
    appendText(before, "span", "paneLabel", "Raw");
    appendText(before, "code", "", row.originalCmd);
    appendText(before, "p", "", row.before);

    const after = document.createElement("div");
    after.className = "previewPane after";
    appendText(after, "span", "paneLabel", "RTK");
    appendText(after, "code", "", row.rtkCmd);
    appendText(after, "p", "", row.after);

    cols.appendChild(before);
    cols.appendChild(after);

    const foot = document.createElement("div");
    foot.className = "previewFoot";
    foot.textContent = `${formatTokens(row.inputTokens)} → ${formatTokens(row.outputTokens)} • ${formatPercent(row.savingsPct)}`;

    card.appendChild(head);
    card.appendChild(cols);
    card.appendChild(foot);
    previewList.appendChild(card);
  }
}

function renderRecommendations(payload) {
  clear(recommendations);
  const rows = payload.recommendations || [];

  for (const row of rows) {
    const card = document.createElement("article");
    card.className = "recCard " + (row.severity || "low");
    appendText(card, "h3", "", row.title);
    appendText(card, "p", "", row.summary);

    if (row.items?.length) {
      const list = document.createElement("ul");
      for (const item of row.items) {
        const li = document.createElement("li");
        appendText(li, "strong", "", item.label);
        appendText(li, "span", "", item.detail);
        list.appendChild(li);
      }
      card.appendChild(list);
    }

    recommendations.appendChild(card);
  }
}

function renderRecent(payload) {
  clear(recentList);
  const rows = (payload.commands || []).slice(0, 50);

  if (!rows.length) {
    appendText(recentList, "div", "emptyBox", "No recent RTK commands yet.");
  }

  for (const row of rows) {
    const item = document.createElement("article");
    item.className = "recentItem";

    const top = document.createElement("div");
    top.className = "recentTop";
    appendText(top, "strong", "", row.originalCmd);
    appendText(top, "span", "pill", `${formatPercent(row.savingsPct)} saved`);

    const meta = document.createElement("div");
    meta.className = "recentMeta";
    meta.textContent = `${formatDate(row.timestamp)} • ${row.category} • ${row.strategy}`;

    const stats = document.createElement("div");
    stats.className = "recentStats";
    stats.textContent = `${formatTokens(row.inputTokens)} raw → ${formatTokens(row.outputTokens)} RTK • ${formatTokens(row.savedTokens)} saved`;

    item.appendChild(top);
    item.appendChild(meta);
    item.appendChild(stats);
    recentList.appendChild(item);
  }

  const history = payload.history || {};
  historyOutput.textContent = history.stdout || history.stderr || history.message || "No history output.";
}

function renderAll() {
  if (!dashboard) return;
  renderMode(dashboard);
  renderMetrics(dashboard);
  renderDailyChart(dashboard);
  renderHorizontalBars(strategyBars, dashboard.analytics?.byStrategy || []);
  renderHorizontalBars(categoryBars, dashboard.analytics?.byCategory || []);
  renderCommands(dashboard);
  renderPreviews(dashboard);
  renderRecommendations(dashboard);
  renderRecent(dashboard);
}

function currentRefreshInterval() {
  const seconds = Math.max(0, numberOrZero(refreshIntervalInput.value));
  return Number.isFinite(seconds) ? seconds : 0;
}

function startAutoRefresh() {
  stopAutoRefresh();
  const seconds = currentRefreshInterval();
  if (seconds > 0) {
    refreshTimer = setInterval(refresh, seconds * 1000);
  }
}

function stopAutoRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

async function refresh() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  refreshButton.disabled = true;
  refreshButton.textContent = "Refreshing";

  try {
    dashboard = await getJson("/api/dashboard");
    renderAll();
  } catch (error) {
    emptyState.classList.remove("hidden");
    emptyState.querySelector("strong").textContent = "Dashboard error.";
    emptyState.querySelector("span").textContent = error.message;
  } finally {
    refreshInFlight = false;
    refreshButton.disabled = false;
    refreshButton.textContent = "Refresh";
  }
}

function activateTab(tabName) {
  document.querySelectorAll(".tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === tabName);
  });
  document.querySelectorAll(".tabPanel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.panel === tabName);
  });
}

document.querySelectorAll(".tab").forEach((button) => {
  button.addEventListener("click", () => activateTab(button.dataset.tab));
});

modelSelect.addEventListener("change", () => {
  if (modelSelect.value !== "custom") rateInput.value = modelSelect.value;
  renderAll();
});

rateInput.addEventListener("input", () => {
  modelSelect.value = "custom";
  renderAll();
});

refreshIntervalInput.addEventListener("input", () => {
  startAutoRefresh();
});

refreshIntervalInput.addEventListener("change", () => {
  startAutoRefresh();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopAutoRefresh();
  } else {
    startAutoRefresh();
  }
});

refreshButton.addEventListener("click", refresh);
startAutoRefresh();
refresh();
