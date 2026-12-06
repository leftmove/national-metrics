import "@fontsource/literata/400.css";
import "@fontsource/literata/500.css";
import "@fontsource/literata/600.css";
import "@fontsource/literata/400-italic.css";
import "./style.css";
import { openDatabase, query } from "./db.js";

const PAGE_SIZE = 40;
const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");

const state = {
  connection: null,
  metrics: [],
  metric: null,
  country: "",
  yearFrom: null,
  yearTo: null,
  page: 0,
};

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function formatCount(value) {
  return Number(value).toLocaleString("en-US");
}

function spanText(metric) {
  if (metric.year_min === null || metric.year_max === null) return "";
  return `${metric.year_min}–${metric.year_max}`;
}

function statusWord(statusName) {
  if (statusName === "substituted") return "substitute";
  if (statusName === "derived") return "derived";
  if (statusName === "added") return "added";
  if (statusName === "skipped") return "not available";
  return "";
}

function debounce(fn, wait) {
  let timer = 0;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildShell() {
  const catalog = el("nav", "catalog");
  catalog.setAttribute("aria-label", "Metrics");
  const reading = el("article", "reading");

  const sectionName = el("p", "section-label");
  const title = el("h2");
  const facts = el("p", "facts");
  const notes = el("p", "notes");
  const source = el("p", "source");

  const filters = el("form", "filters");
  filters.autocomplete = "off";
  const countryField = field("Country or code", "text", "country");
  const fromField = field("From", "number", "from");
  const toField = field("To", "number", "to");
  filters.append(countryField.label, fromField.label, toField.label);
  filters.addEventListener("submit", (event) => event.preventDefault());

  const hint = el(
    "p",
    "hint",
    "The table lists every matching row. A line is drawn when the filter names one place.",
  );
  const chart = el("div", "chart");
  const tableHost = el("div");
  const empty = el("p", "empty");
  empty.hidden = true;

  reading.append(sectionName, title, facts, notes, source, filters, hint, chart, empty, tableHost);
  workspace.append(catalog, reading);
  workspace.hidden = false;

  const ui = {
    catalog,
    sectionName,
    title,
    facts,
    notes,
    source,
    filters,
    hint,
    chart,
    empty,
    tableHost,
    countryInput: countryField.input,
    fromInput: fromField.input,
    toInput: toField.input,
  };

  countryField.input.addEventListener(
    "input",
    debounce(() => {
      state.country = countryField.input.value.trim();
      state.page = 0;
      refresh(ui);
    }, 180),
  );
  for (const input of [fromField.input, toField.input]) {
    input.addEventListener("change", () => {
      state.yearFrom = numberOrNull(fromField.input.value);
      state.yearTo = numberOrNull(toField.input.value);
      if (
        state.yearFrom !== null &&
        state.yearTo !== null &&
        state.yearFrom > state.yearTo
      ) {
        [state.yearFrom, state.yearTo] = [state.yearTo, state.yearFrom];
        fromField.input.value = state.yearFrom;
        toField.input.value = state.yearTo;
      }
      state.page = 0;
      refresh(ui);
    });
  }

  return ui;
}

function field(labelText, type, name) {
  const label = el("label", "field");
  const span = el("span", "", labelText);
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  if (type === "number") input.step = "1";
  label.append(span, input);
  return { label, input };
}

function numberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function revealMetric(button) {
  const catalog = button.closest(".catalog");
  if (!catalog) return;
  const catalogRect = catalog.getBoundingClientRect();
  const buttonRect = button.getBoundingClientRect();
  if (buttonRect.top >= catalogRect.top && buttonRect.bottom <= catalogRect.bottom) return;
  catalog.scrollTop +=
    buttonRect.top - catalogRect.top - catalog.clientHeight / 2 + buttonRect.height / 2;
}

function renderCatalog(ui) {
  ui.catalog.replaceChildren();
  let lastSection = "";
  for (const metric of state.metrics) {
    if (metric.section !== lastSection) {
      ui.catalog.append(el("h2", "section-label", metric.section));
      lastSection = metric.section;
    }
    const button = el("button", "metric");
    button.type = "button";
    button.append(document.createTextNode(metric.metric_name));
    const mark = statusWord(metric.status);
    if (mark) button.append(el("span", "mark", mark));
    if (metric.metric_id === state.metric.metric_id) {
      button.setAttribute("aria-current", "true");
      queueMicrotask(() => revealMetric(button));
    }
    button.addEventListener("click", () => selectMetric(ui, metric.metric_id));
    ui.catalog.append(button);
  }
}

function selectMetric(ui, metricId) {
  const metric = state.metrics.find((item) => item.metric_id === metricId);
  if (!metric) return;
  state.metric = metric;
  state.country = "";
  state.page = 0;
  state.yearFrom = metric.year_min;
  state.yearTo = metric.year_max;
  ui.countryInput.value = "";
  history.replaceState(null, "", `#${metric.metric_id}`);
  document.title = `${metric.metric_name} · National metrics`;
  renderCatalog(ui);
  renderHeading(ui);
  refresh(ui);
}

function renderHeading(ui) {
  const metric = state.metric;
  ui.sectionName.textContent = metric.section;
  ui.title.textContent = metric.metric_name;
  const bits = [metric.unit, spanText(metric)].filter(Boolean);
  if (metric.iso3_entities) bits.push(`${formatCount(metric.iso3_entities)} ISO codes`);
  ui.facts.textContent = bits.join(" · ");
  ui.notes.textContent = metric.notes || "";
  ui.source.replaceChildren();
  if (metric.source) ui.source.append(document.createTextNode(metric.source));
  if (metric.owid_url) {
    if (metric.source) ui.source.append(document.createTextNode(" · "));
    const link = el("a", "", "Original series");
    link.href = metric.owid_url;
    ui.source.append(link);
  }
  const available = metric.status !== "skipped";
  ui.filters.hidden = !available;
  ui.hint.hidden = !available;
  ui.fromInput.value = metric.year_min ?? "";
  ui.toInput.value = metric.year_max ?? "";
}

function whereClause() {
  return `
    metric_id = ?
    AND year BETWEEN ? AND ?
    AND (
      ? = ''
      OR entity ILIKE '%' || ? || '%'
      OR upper(code) = upper(?)
    )
  `;
}

let requestToken = 0;

async function refresh(ui) {
  const token = ++requestToken;
  const metric = state.metric;
  ui.chart.replaceChildren();
  ui.tableHost.replaceChildren();
  ui.empty.hidden = true;
  if (metric.status === "skipped") {
    ui.empty.hidden = false;
    ui.empty.textContent = "This series is not in the database.";
    return;
  }
  const from = state.yearFrom ?? metric.year_min;
  const to = state.yearTo ?? metric.year_max;
  const params = [metric.metric_id, from, to, state.country, state.country, state.country];
  const where = whereClause();
  const [countRow] = await query(
    state.connection,
    `SELECT COUNT(*) AS n FROM observations WHERE ${where}`,
    params,
  );
  if (token !== requestToken) return;
  const total = Number(countRow.n);
  const places = await query(
    state.connection,
    `SELECT entity, code FROM observations WHERE ${where} GROUP BY entity, code ORDER BY entity`,
    params,
  );
  if (token !== requestToken) return;
  const rows = await query(
    state.connection,
    `
      SELECT entity, code, year, value
      FROM observations
      WHERE ${where}
      ORDER BY entity, year
      LIMIT ${PAGE_SIZE} OFFSET ${state.page * PAGE_SIZE}
    `,
    params,
  );
  if (token !== requestToken) return;

  const needle = state.country.trim().toLowerCase();
  const exact = places.filter(
    (place) =>
      place.entity.toLowerCase() === needle ||
      (place.code && place.code.toLowerCase() === needle),
  );
  const chartPlace = places.length === 1 ? places[0] : exact.length === 1 ? exact[0] : null;
  if (chartPlace) {
    const series = await query(
      state.connection,
      `
        SELECT year, value
        FROM observations
        WHERE metric_id = ? AND entity = ? AND code = ? AND year BETWEEN ? AND ?
        ORDER BY year
      `,
      [metric.metric_id, chartPlace.entity, chartPlace.code, from, to],
    );
    if (token !== requestToken) return;
    ui.chart.append(renderChart(series, chartPlace, metric));
  }

  if (total === 0) {
    ui.empty.hidden = false;
    ui.empty.textContent = "No rows in this range.";
    return;
  }

  ui.tableHost.append(renderTable(ui, rows, total));
}

function renderChart(series, place, metric) {
  const figure = el("figure");
  const width = 720;
  const height = 240;
  const pad = { top: 28, right: 12, bottom: 28, left: 12 };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  const years = series.map((point) => point.year);
  const values = series.map((point) => point.value);
  svg.setAttribute(
    "aria-label",
    `${place.entity}, ${metric.unit}, ${years[0]} to ${years[years.length - 1]}`,
  );

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const padValue = (max - min) * 0.08;
  min -= padValue;
  max += padValue;
  const minYear = years[0];
  const maxYear = years[years.length - 1];
  const xFor = (year) => {
    if (minYear === maxYear) return (pad.left + width - pad.right) / 2;
    return pad.left + ((year - minYear) / (maxYear - minYear)) * (width - pad.left - pad.right);
  };
  const yFor = (value) =>
    pad.top + ((max - value) / (max - min)) * (height - pad.top - pad.bottom);

  const gap = Math.max(Number(metric.typical_spacing_years) || 1, 1) * 2;
  let path = "";
  series.forEach((point, index) => {
    const previous = series[index - 1];
    const command = !previous || point.year - previous.year > gap ? "M" : "L";
    path += `${command}${xFor(point.year).toFixed(2)} ${yFor(point.value).toFixed(2)} `;
  });
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", path.trim());
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "#1a1714");
  line.setAttribute("stroke-width", "1.4");
  svg.append(line);

  series.forEach((point, index) => {
    const previous = series[index - 1];
    const next = series[index + 1];
    const linkedBefore = previous && point.year - previous.year <= gap;
    const linkedAfter = next && next.year - point.year <= gap;
    if (linkedBefore || linkedAfter) return;
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("cx", xFor(point.year));
    dot.setAttribute("cy", yFor(point.value));
    dot.setAttribute("r", "2.5");
    dot.setAttribute("fill", "#1a1714");
    svg.append(dot);
  });

  const baseline = document.createElementNS("http://www.w3.org/2000/svg", "line");
  baseline.setAttribute("x1", pad.left);
  baseline.setAttribute("x2", width - pad.right);
  baseline.setAttribute("y1", height - pad.bottom);
  baseline.setAttribute("y2", height - pad.bottom);
  baseline.setAttribute("stroke", "#1a1714");
  baseline.setAttribute("stroke-width", "1");
  svg.append(baseline);

  svg.append(label(String(minYear), pad.left, height - 8, "start"));
  svg.append(label(String(maxYear), width - pad.right, height - 8, "end"));
  const peak = series.reduce((best, point) => (point.value > best.value ? point : best), series[0]);
  const peakX = xFor(peak.year);
  svg.append(
    label(
      formatNumber(peak.value),
      peakX,
      Math.max(12, yFor(peak.value) - 8),
      peakX > width - 160 ? "end" : "start",
    ),
  );

  const caption = el(
    "figcaption",
    "",
    `${place.entity}${place.code ? `, ${place.code}` : ""} · ${minYear}–${maxYear}`,
  );
  figure.append(svg, caption);
  return figure;
}

function label(text, x, y, anchor) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "text");
  node.setAttribute("x", x);
  node.setAttribute("y", y);
  node.setAttribute("fill", "#5e574e");
  node.setAttribute("font-size", "12");
  node.setAttribute("font-family", "Literata, Palatino, Georgia, serif");
  node.setAttribute("text-anchor", anchor);
  node.textContent = text;
  return node;
}

function renderTable(ui, rows, total) {
  const wrap = document.createElement("div");
  const table = document.createElement("table");
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const [labelText, className] of [
    ["Country", ""],
    ["Code", ""],
    ["Year", "num"],
    ["Value", "num"],
  ]) {
    const cell = el("th", className ? `col-label ${className}` : "col-label", labelText);
    headRow.append(cell);
  }
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    const country = document.createElement("td");
    const button = el("button", "entity-button", row.entity);
    button.type = "button";
    button.addEventListener("click", () => {
      state.country = row.entity;
      state.page = 0;
      ui.countryInput.value = row.entity;
      refresh(ui);
    });
    country.append(button);
    tr.append(country);
    tr.append(el("td", "", row.code));
    tr.append(el("td", "num", String(row.year)));
    tr.append(el("td", "num", formatNumber(row.value)));
    body.append(tr);
  }
  table.append(head, body);

  const start = state.page * PAGE_SIZE + 1;
  const end = Math.min(total, start + rows.length - 1);
  const pager = el("p", "pager");
  const previous = el("button", "", "Previous");
  previous.type = "button";
  previous.disabled = state.page === 0;
  previous.addEventListener("click", () => {
    state.page -= 1;
    refresh(ui);
  });
  const next = el("button", "", "Next");
  next.type = "button";
  next.disabled = end >= total;
  next.addEventListener("click", () => {
    state.page += 1;
    refresh(ui);
  });
  pager.append(previous, el("span", "", `${formatCount(start)}–${formatCount(end)} of ${formatCount(total)}`), next);
  wrap.append(table, pager);
  return wrap;
}

let shell = null;

async function main() {
  let ui;
  try {
    state.connection = await openDatabase();
    state.metrics = await query(
      state.connection,
      `SELECT * FROM metrics ORDER BY sort_order`,
    );
    const [totals] = await query(
      state.connection,
      `
        SELECT
          (SELECT COUNT(*) FROM metrics) AS metrics,
          (SELECT COUNT(*) FROM observations) AS observations
      `,
    );
    status.textContent = `${formatCount(totals.metrics)} series · ${formatCount(totals.observations)} rows · national.duckdb`;
    const requested = location.hash.replace("#", "");
    state.metric =
      state.metrics.find((metric) => metric.metric_id === requested) || state.metrics[0];
    state.yearFrom = state.metric.year_min;
    state.yearTo = state.metric.year_max;
    ui = buildShell();
    shell = ui;
    window.addEventListener("hashchange", () => {
      const nextId = decodeURIComponent(location.hash.replace("#", ""));
      if (!nextId || nextId === state.metric?.metric_id) return;
      selectMetric(shell, nextId);
    });
    history.replaceState(null, "", `#${state.metric.metric_id}`);
    document.title = `${state.metric.metric_name} · National metrics`;
    renderCatalog(ui);
    renderHeading(ui);
    await refresh(ui);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "The database could not be opened.";
  }
}

main();
