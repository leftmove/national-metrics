import "@fontsource/literata/400.css";
import "@fontsource/literata/500.css";
import "@fontsource/literata/600.css";
import "@fontsource/literata/400-italic.css";
import "./style.css";
import "./correlations.css";
import { openDatabase, query } from "./db.js";
import { formatSigned, summarize } from "./stats.js";
import { renderMap, renderScatter } from "./charts.js";

const GDP = {
  ppp: {
    id: "gdp_per_capita_ppp",
    label: "Modern PPP",
    axis: "GDP per capita, 2021 international $",
    note: "Income is GDP per capita at purchasing-power parity, in 2021 international dollars, from Eurostat, the OECD, the IMF, and the World Bank.",
  },
  long: {
    id: "gdp_per_capita_ppp_long_run",
    label: "Long run",
    axis: "GDP per capita, 2011 international $",
    note: "Income is the Maddison Project’s GDP per capita in 2011 international dollars. The latest-year sample is still a recent cross-section; the long span shows up when every overlapping year is included.",
  },
};

const LATEST_SQL = `
WITH joined AS (
  SELECT
    o.metric_id,
    g.entity,
    g.code,
    g.year,
    g.value AS gdp,
    o.value AS y
  FROM observations g
  JOIN observations o
    ON g.code = o.code
   AND g.year = o.year
  WHERE g.metric_id = ?
    AND o.metric_id <> ?
    AND g.value > 0
    AND o.value IS NOT NULL
    AND regexp_full_match(g.code, '[A-Z]{3}')
)
SELECT metric_id, entity, code, year, gdp, y
FROM joined
QUALIFY row_number() OVER (PARTITION BY metric_id, code ORDER BY year DESC) = 1
`;

const ALL_SQL = `
SELECT
  o.metric_id,
  g.entity,
  g.code,
  g.year,
  g.value AS gdp,
  o.value AS y
FROM observations g
JOIN observations o
  ON g.code = o.code
 AND g.year = o.year
WHERE g.metric_id = ?
  AND o.metric_id <> ?
  AND g.value > 0
  AND o.value IS NOT NULL
  AND regexp_full_match(g.code, '[A-Z]{3}')
`;

const G7_SQL = `
SELECT entity, code, year, value AS gdp
FROM observations
WHERE metric_id = ?
  AND code IN ('CAN', 'FRA', 'DEU', 'ITA', 'JPN', 'GBR', 'USA')
  AND value > 0
QUALIFY row_number() OVER (PARTITION BY code ORDER BY year DESC) = 1
`;

const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");

const state = {
  connection: null,
  metrics: [],
  gdpKey: "ppp",
  sample: "latest",
  order: "strength",
  metricId: null,
  results: [],
  floor: null,
  cache: new Map(),
  floors: new Map(),
};

let requestToken = 0;
let ui = null;

function gdpChoice() {
  return GDP[state.gdpKey];
}

function readUrl() {
  const params = new URLSearchParams(location.search);
  state.gdpKey = params.get("gdp") === "long" ? "long" : "ppp";
  state.sample = params.get("sample") === "all" ? "all" : "latest";
  state.order = params.get("order") === "catalog" ? "catalog" : "strength";
  state.metricId = metricFromHash();
}

function metricFromHash() {
  const raw = location.hash.replace(/^#/, "");
  if (!raw || raw === "all") return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function writeUrl() {
  const url = new URL(location.href);
  url.searchParams.set("gdp", state.gdpKey);
  url.searchParams.set("sample", state.sample);
  url.searchParams.set("order", state.order);
  url.hash = state.metricId || "";
  history.replaceState(null, "", url);
}

function formatCount(value) {
  return Number(value).toLocaleString("en-US");
}

function formatGdp(value) {
  return `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function possessive(name) {
  return name.endsWith("s") ? `${name}’` : `${name}’s`;
}

function buildFloor(rows) {
  const members = rows
    .map((row) => ({
      entity: row.entity,
      code: row.code,
      year: Number(row.year),
      gdp: Number(row.gdp),
    }))
    .filter((row) => row.gdp > 0)
    .sort((a, b) => a.gdp - b.gdp || a.entity.localeCompare(b.entity));
  if (!members.length) return null;
  return { ...members[0], members };
}

function g7Roster() {
  const members = state.floor?.members || [];
  return members.map((member) => `${member.entity} ${formatGdp(member.gdp)} (${member.year})`).join(" · ");
}

function formatChange(value, unit) {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const body = abs.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const signed = value < 0 ? `−${body}` : `+${body}`;
  if (!unit) return signed;
  if (/percent/i.test(unit)) return `${signed} percentage points`;
  if (unit.length > 32) return signed;
  return `${signed} ${unit}`;
}

function seriesName(name) {
  if (/^[A-Z0-9]{2}/.test(name)) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function tone(value) {
  if (value === null || !Number.isFinite(value) || value === 0) return "";
  return value < 0 ? "negative" : "positive";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    let list = groups.get(row.metric_id);
    if (!list) groups.set(row.metric_id, (list = []));
    list.push({
      entity: row.entity,
      code: row.code,
      year: Number(row.year),
      gdp: Number(row.gdp),
      y: Number(row.y),
    });
  }
  return groups;
}

function assemble(groups) {
  const gdpId = gdpChoice().id;
  const independent = state.sample === "latest";
  const floor = state.floor;
  return state.metrics
    .filter((metric) => metric.metric_id !== gdpId)
    .map((metric) => {
      const pairs = groups.get(metric.metric_id) || [];
      const summary = summarize(pairs, { independent });
      if (!floor) return { metric, pairs, above: [], summary, advanced: summarize([]), below: summarize([]) };
      const above = pairs.filter((pair) => pair.gdp >= floor.gdp);
      const belowPairs = pairs.filter((pair) => pair.gdp < floor.gdp);
      const forced = { independent, logY: summary.logY };
      return {
        metric,
        pairs,
        above,
        summary,
        advanced: summarize(above, forced),
        below: summarize(belowPairs, forced),
      };
    });
}

function orderedResults() {
  const rows = [...state.results];
  if (state.order === "catalog") {
    rows.sort((a, b) => a.metric.sort_order - b.metric.sort_order);
    return rows;
  }
  rows.sort((a, b) => {
    const ar = a.summary.rho;
    const br = b.summary.rho;
    if (ar === null && br === null) return a.metric.sort_order - b.metric.sort_order;
    if (ar === null) return 1;
    if (br === null) return -1;
    const byStrength = Math.abs(br) - Math.abs(ar);
    if (byStrength !== 0) return byStrength;
    return a.metric.sort_order - b.metric.sort_order;
  });
  return rows;
}

function currentRow() {
  return state.results.find((row) => row.metric.metric_id === state.metricId) || null;
}

function sampleNote() {
  const income = gdpChoice().note;
  const sample =
    state.sample === "latest"
      ? "Each country is one point, in the latest year both series exist."
      : "Every overlapping country-year is a point, so longer histories weigh more.";
  return `${income} ${sample}`;
}

function methodText(withGuide) {
  const match =
    "Countries are matched on ISO alpha-3 codes. Regions and historical aggregates are left out.";
  const sample =
    state.sample === "latest"
      ? "The 95% interval is Fisher’s z interval for Pearson’s r. It treats countries as independent. It describes this cross-section, and it is not a causal test."
      : "Years from the same country are not independent, so the number of points overstates the evidence and no interval is shown. Within-country r is the correlation after each country’s own average is removed.";
  const fit =
    "Spearman’s ρ correlates ranks, so a curve does not hide a monotone relationship. The line is least squares on the logarithm of GDP per capita. When a series is always positive and the top value is at least twenty times the bottom, both axes are logarithmic and the slope is an elasticity.";
  const cut = state.floor
    ? " The advanced cut keeps observations at or above the lowest G7 GDP per capita in this series: Canada, France, Germany, Italy, Japan, the United Kingdom, and the United States. Slopes above and below that line use the same scale as the full sample."
    : "";
  const guide = withGuide
    ? " On that chart the solid line is fit only on those observations, and the dashed line is the full-sample fit drawn through the same income range."
    : "";
  return `${match} ${sample} ${fit}${cut}${guide}`;
}

function slopeSentence(row) {
  const { metric, summary } = row;
  if (summary.rho === null || Math.abs(summary.rho) < 0.2) return "";
  if (summary.elasticity !== null) {
    const change = (Math.pow(1.1, summary.elasticity) - 1) * 100;
    const way = change < 0 ? "lower" : "higher";
    const size = Math.abs(change).toLocaleString("en-US", { maximumFractionDigits: 1 });
    return `The elasticity is ${formatSigned(summary.elasticity)}. A 10% higher GDP per capita lines up with about ${size}% ${way} ${seriesName(metric.metric_name)}.`;
  }
  if (summary.perDoubling !== null) {
    return `A doubling of GDP per capita lines up with ${formatChange(summary.perDoubling, metric.unit)}.`;
  }
  return "";
}

function withinSentence(summary) {
  if (!summary.within || summary.within.r === null || summary.rho === null) return "";
  const gap = Math.abs(summary.rho) - Math.abs(summary.within.r);
  const flipped = summary.rho * summary.within.r < 0 && Math.abs(summary.within.r) >= 0.1;
  if (gap < 0.3 && !flipped) return "";
  const compare = flipped
    ? "the opposite sign from the cross-country gap"
    : "weaker than the cross-country gap";
  return `Inside the same country, across years, the co-movement is ${compare} (r = ${formatSigned(summary.within.r)}).`;
}

function sentence(row) {
  const { metric, summary } = row;
  const name = seriesName(metric.metric_name);
  if (!summary.enough || summary.rho === null) {
    return `Fewer than eight countries have both ${name} and this income series, so the correlation is not reported.`;
  }
  const rho = formatSigned(summary.rho);
  let lead;
  if (summary.rho >= 0.15) {
    lead = `Across ${formatCount(summary.countries)} countries, ${name} is higher where GDP per capita is higher. Spearman’s ρ is ${rho}.`;
  } else if (summary.rho <= -0.15) {
    lead = `Across ${formatCount(summary.countries)} countries, ${name} is lower where GDP per capita is higher. Spearman’s ρ is ${rho}.`;
  } else {
    lead = `Across ${formatCount(summary.countries)} countries, ${name} has little rank association with GDP per capita (Spearman’s ρ is ${rho}).`;
  }
  return [lead, slopeSentence(row), withinSentence(summary)].filter(Boolean).join(" ");
}

function slopeCompare(row) {
  const { metric, summary, advanced, below } = row;
  const aboveSlope = summary.logY ? advanced.elasticity : advanced.perDoubling;
  const fullSlope = summary.logY ? summary.elasticity : summary.perDoubling;
  const belowSlope = below?.enough ? (summary.logY ? below.elasticity : below.perDoubling) : null;
  if (aboveSlope === null || fullSlope === null) return "";
  if (summary.logY) {
    const belowBit = belowSlope === null ? "" : ` and ${formatSigned(belowSlope)} below it`;
    return `The elasticity is ${formatSigned(aboveSlope)} above the line${belowBit}, against ${formatSigned(fullSlope)} for all countries.`;
  }
  const belowBit = belowSlope === null ? "" : ` and ${formatChange(belowSlope, metric.unit)} below it`;
  return `A doubling of GDP per capita lines up with ${formatChange(aboveSlope, metric.unit)} above the line${belowBit}, against ${formatChange(fullSlope, metric.unit)} for all countries.`;
}

function rhoCompare(full, cut) {
  if (cut === null) return "";
  if (full === null) return `Spearman’s ρ is ${formatSigned(cut)}.`;
  const fullAbs = Math.abs(full);
  const cutAbs = Math.abs(cut);
  if (full * cut < 0 && cutAbs >= 0.15 && fullAbs >= 0.15) {
    return `Spearman’s ρ is ${formatSigned(cut)} here, against ${formatSigned(full)} for all countries, so the ranking runs the other way.`;
  }
  if (fullAbs >= 0.25 && cutAbs < 0.15) {
    return `Spearman’s ρ falls from ${formatSigned(full)} for all countries to ${formatSigned(cut)} here. The association does not show up once only these incomes are left.`;
  }
  if (fullAbs - cutAbs >= 0.25) {
    return `Spearman’s ρ falls from ${formatSigned(full)} for all countries to ${formatSigned(cut)} here.`;
  }
  if (fullAbs < 0.2 && cutAbs >= 0.3) {
    return `Spearman’s ρ is ${formatSigned(cut)} here, against ${formatSigned(full)} for all countries. The ranking shows up among these economies.`;
  }
  return `Spearman’s ρ is ${formatSigned(cut)} here, against ${formatSigned(full)} for all countries.`;
}

function advancedWithin(summary) {
  const within = summary.within;
  if (!within || within.r === null || summary.rho === null) return "";
  if (Math.abs(within.r) < 0.25) return "";
  if (Math.abs(within.r) - Math.abs(summary.rho) < 0.2) return "";
  return `Across years inside the same country, the co-movement remains (r = ${formatSigned(within.r)}).`;
}

function advancedSentence(row) {
  const floor = state.floor;
  const { advanced } = row;
  if (!floor) return "";
  const intro = `${possessive(floor.entity)} GDP per capita is the lowest in the G7 in this series, ${formatGdp(floor.gdp)} in ${floor.year}.`;
  const level = state.sample === "all"
    ? " A country-year is included once GDP per capita had reached that level."
    : "";
  if (!advanced.enough || advanced.rho === null) {
    return `${intro}${level} Fewer than eight countries in this comparison are at or above it, so the correlation among advanced economies is not reported.`;
  }
  const reach = advanced.n === advanced.countries
    ? `the ${formatCount(advanced.countries)} countries`
    : `${formatCount(advanced.countries)} countries (${formatCount(advanced.n)} country-years)`;
  return [
    `${intro}${level} Among ${reach} at or above it, ${rhoCompare(row.summary.rho, advanced.rho)}`,
    slopeCompare(row),
    advancedWithin(advanced),
  ].filter(Boolean).join(" ");
}

function advancedCaption(row) {
  const who = state.sample === "latest"
    ? "Each point is a country at or above that income."
    : "Each point is a country-year at or above that income.";
  const sameScale = row.summary.intercept !== null && row.summary.logY === row.advanced.logY;
  const lines = sameScale
    ? "The solid line is fit on these points. The dashed line is the fit for every country, drawn through this income range."
    : "The line is fit on these points.";
  const scale = row.advanced.logY
    ? "Both axes are logarithmic."
    : "Income is on a logarithmic axis.";
  return `${who} ${scale} ${lines}`;
}

function pearsonSub(summary) {
  const base = summary.logY ? "log income and log series" : "log income";
  if (!summary.interval) return base;
  return `${base} · 95% ${formatSigned(summary.interval.low)} to ${formatSigned(summary.interval.high)}`;
}

function figuresFor(row) {
  const { metric, summary } = row;
  if (!summary.enough) return [];
  const items = [
    { label: "Spearman ρ", value: formatSigned(summary.rho), sub: "ranks", tone: tone(summary.rho) },
    { label: "Pearson r", value: formatSigned(summary.pearson), sub: pearsonSub(summary), tone: tone(summary.pearson) },
    {
      label: "R²",
      value: summary.r2 === null ? "—" : summary.r2.toFixed(2),
      sub: summary.logY ? "log-log fit" : "fit on log income",
    },
  ];
  if (summary.logY) {
    items.push({
      label: "Elasticity",
      value: formatSigned(summary.elasticity),
      sub: "both axes logarithmic",
      tone: tone(summary.elasticity),
    });
  } else {
    items.push({
      label: "Per doubling",
      value: formatChange(summary.perDoubling, metric.unit),
      sub: metric.unit && metric.unit.length > 32 ? metric.unit : "fitted line",
      tone: tone(summary.perDoubling),
    });
  }
  const years = summary.yearMin === null
    ? ""
    : summary.yearMin === summary.yearMax
      ? String(summary.yearMin)
      : `${summary.yearMin}–${summary.yearMax}`;
  items.push({
    label: "Countries",
    value: formatCount(summary.countries),
    sub: years,
  });
  if (summary.n !== summary.countries) {
    items.push({ label: "Points", value: formatCount(summary.n), sub: "country-years" });
  }
  if (summary.within) {
    items.push({
      label: "Within countries",
      value: formatSigned(summary.within.r),
      sub: `${formatCount(summary.within.countries)} countries`,
      tone: tone(summary.within.r),
    });
  } else if (summary.medianYear !== null) {
    const year = Number.isInteger(summary.medianYear)
      ? String(summary.medianYear)
      : summary.medianYear.toFixed(1);
    items.push({ label: "Median year", value: year, sub: "latest overlap" });
  }
  return items;
}

function buildShell() {
  const controls = el("div", "controls");
  const income = choiceGroup("Income series", "Income", [
    ["ppp", "Modern PPP"],
    ["long", "Long run"],
  ], state.gdpKey, (key) => {
    if (state.gdpKey === key) return;
    state.gdpKey = key;
    reload();
  });
  const sample = choiceGroup("Sample", "Sample", [
    ["latest", "Latest year"],
    ["all", "All years"],
  ], state.sample, (key) => {
    if (state.sample === key) return;
    state.sample = key;
    reload();
  });
  const order = choiceGroup("Order", "Order", [
    ["strength", "Strength"],
    ["catalog", "Catalog"],
  ], state.order, (key) => {
    if (state.order === key) return;
    state.order = key;
    render(false);
  });
  const note = el("p", "sample-note", sampleNote());
  controls.append(income.group, sample.group, order.group, note);

  const catalog = el("nav", "catalog");
  catalog.setAttribute("aria-label", "Series");
  const reading = el("article", "reading");
  workspace.append(controls, catalog, reading);
  workspace.hidden = false;

  ui = {
    catalog,
    reading,
    note,
    groups: [income, sample, order],
  };
  new ResizeObserver(() => drawChart()).observe(reading);
}

function choiceGroup(label, legend, options, selected, onPick) {
  const group = el("div", "choice");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  group.append(el("span", "choice-label", legend));
  const buttons = options.map(([key, text]) => {
    const button = el("button", "", text);
    button.type = "button";
    button.dataset.key = key;
    button.setAttribute("aria-pressed", key === selected ? "true" : "false");
    button.addEventListener("click", () => onPick(key));
    group.append(button);
    return button;
  });
  return { group, buttons };
}

function syncControls() {
  const selected = [state.gdpKey, state.sample, state.order];
  ui.groups.forEach((group, index) => {
    for (const button of group.buttons) {
      button.setAttribute("aria-pressed", button.dataset.key === selected[index] ? "true" : "false");
    }
  });
  ui.note.textContent = sampleNote();
}

function renderCatalog(rows) {
  ui.catalog.replaceChildren();
  const all = el("button", "all-button", "All relationships");
  all.type = "button";
  if (!state.metricId) all.setAttribute("aria-current", "true");
  all.addEventListener("click", () => {
    state.metricId = null;
    render(false);
  });
  ui.catalog.append(all);
  if (state.floor) {
    ui.catalog.append(
      el("p", "index-note", `Above is ρ at or above ${possessive(state.floor.entity)} income, the lowest in the G7.`),
    );
  }
  const key = el("div", "corr-key");
  key.setAttribute("aria-hidden", "true");
  const aboveHead = el("span", "", "Above");
  aboveHead.title = "Spearman ρ at or above the lowest G7 income";
  key.append(el("span", "", ""), el("span", "", "All"), aboveHead, el("span", "", ""));
  ui.catalog.append(key);

  let lastSection = "";
  for (const row of rows) {
    if (state.order === "catalog" && row.metric.section !== lastSection) {
      ui.catalog.append(el("h2", "section-label", row.metric.section));
      lastSection = row.metric.section;
    }
    const button = el("button", "corr-button");
    button.type = "button";
    const name = el("span", "name");
    name.append(document.createTextNode(row.metric.metric_name));
    if (state.order === "strength") name.append(el("span", "meta", row.metric.section));
    const rho = el("span", `rho ${tone(row.summary.rho)}`.trim(), formatSigned(row.summary.rho));
    const above = el("span", `rho ${tone(row.advanced?.rho)}`.trim(), formatSigned(row.advanced?.rho));
    const track = el("span", "track");
    track.setAttribute("aria-hidden", "true");
    if (row.summary.rho !== null) {
      const tick = el("span", `tick ${tone(row.summary.rho)}`.trim());
      const place = Math.min(100, Math.max(0, ((row.summary.rho + 1) / 2) * 100));
      tick.style.left = `${place}%`;
      track.append(tick);
    }
    button.append(name, rho, above, track);
    if (row.metric.metric_id === state.metricId) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => {
      state.metricId = row.metric.metric_id;
      render(true);
    });
    ui.catalog.append(button);
  }
  const current = ui.catalog.querySelector('[aria-current="true"]');
  if (current && state.metricId) {
    const catalog = ui.catalog;
    const catalogRect = catalog.getBoundingClientRect();
    const buttonRect = current.getBoundingClientRect();
    if (buttonRect.top < catalogRect.top || buttonRect.bottom > catalogRect.bottom) {
      catalog.scrollTop += buttonRect.top - catalogRect.top - catalog.clientHeight / 2 + buttonRect.height / 2;
    }
  }
}

function renderFigures(items) {
  const list = el("dl", "figures");
  for (const item of items) {
    const block = document.createElement("div");
    block.append(el("dt", "", item.label));
    const value = el("dd", item.tone || "", item.value);
    block.append(value);
    if (item.sub) block.append(el("dd", "sub", item.sub));
    list.append(block);
  }
  return list;
}

function chartHost(kind) {
  const host = el("div", "chart-host");
  host.dataset.chart = kind;
  return host;
}

function renderOverview() {
  ui.reading.append(
    el(
      "p",
      "prose",
      "Ranked by how strongly each series moves with GDP per capita. Positive means the series is higher where income is higher. Open a series for the scatter, the fit, and the same relationship among advanced economies.",
    ),
  );
  ui.reading.append(chartHost("map"));
  if (state.floor) {
    ui.reading.append(el("h3", "", "Among advanced economies"));
    const omitted = state.results.filter((row) => row.summary.enough && !row.advanced.enough);
    const omittedText = omitted.length
      ? ` ${omitted.map((row) => row.metric.metric_name).join(", ")} ${omitted.length === 1 ? "has" : "have"} fewer than eight countries above the line and ${omitted.length === 1 ? "is" : "are"} left off.`
      : "";
    ui.reading.append(
      el(
        "p",
        "prose",
        `${possessive(state.floor.entity)} GDP per capita is the lowest in the G7 in this series, ${formatGdp(state.floor.gdp)} in ${state.floor.year}. Each bar is Spearman’s ρ at or above that income, in the same order as the chart above. A short bar is a relationship that fades once countries are already that rich.${omittedText}`,
      ),
    );
    const roster = g7Roster();
    if (roster) ui.reading.append(el("p", "roster", `G7 incomes, latest year in this series: ${roster}.`));
    ui.reading.append(chartHost("advanced-map"));
  }
  ui.reading.append(el("p", "method", methodText(false)));
  document.title = "With GDP per capita · National metrics";
  requestAnimationFrame(() => drawChart());
}

function renderReading(rows, scroll) {
  ui.reading.replaceChildren();
  const row = currentRow();
  if (!row) {
    renderOverview();
    return;
  }

  const back = el("button", "back", "All relationships");
  back.type = "button";
  back.addEventListener("click", () => {
    state.metricId = null;
    render(false);
  });
  ui.reading.append(back);
  ui.reading.append(el("p", "section-label", row.metric.section));
  ui.reading.append(el("h2", "", row.metric.metric_name));
  if (row.metric.unit) ui.reading.append(el("p", "facts", row.metric.unit));
  ui.reading.append(el("p", "prose", sentence(row)));
  const figures = figuresFor(row);
  if (figures.length) ui.reading.append(renderFigures(figures));
  if (row.summary.enough) {
    const caption = row.summary.logY
      ? "Both axes are logarithmic. The line is the elasticity."
      : "Income is on a logarithmic axis. The line is least squares against log income.";
    const who = state.sample === "latest" ? "Each point is a country." : "Each point is a country-year.";
    const floorNote = state.floor ? ` The vertical line is ${possessive(state.floor.entity)} income, the lowest in the G7.` : "";
    ui.reading.append(chartHost("scatter"), el("p", "caption", `${who} ${caption}${floorNote}`));
  }
  if (state.floor) {
    ui.reading.append(el("h3", "", "Among advanced economies"));
    ui.reading.append(el("p", "prose", advancedSentence(row)));
    const roster = g7Roster();
    if (roster) ui.reading.append(el("p", "roster", `G7 incomes, latest year in this series: ${roster}.`));
    const advancedFigures = figuresFor({ metric: row.metric, summary: row.advanced });
    if (advancedFigures.length) ui.reading.append(renderFigures(advancedFigures));
    if (row.advanced.enough) {
      ui.reading.append(chartHost("advanced-scatter"), el("p", "caption", advancedCaption(row)));
    }
  }
  ui.reading.append(el("p", "method", methodText(Boolean(state.floor && row.advanced.enough))));
  requestAnimationFrame(() => drawChart());
  document.title = `${row.metric.metric_name} and GDP per capita · National metrics`;
  if (scroll && window.matchMedia("(max-width: 800px)").matches) {
    ui.reading.scrollIntoView({ block: "start" });
  }
}

function drawChart() {
  if (!ui?.reading) return;
  const row = currentRow();
  const rows = orderedResults();
  for (const host of ui.reading.querySelectorAll(".chart-host")) {
    const width = host.clientWidth;
    if (width === 0 || host.dataset.width === String(width)) continue;
    const kind = host.dataset.chart;
    if (kind === "map") renderMap(host, rows);
    else if (kind === "advanced-map") {
      renderMap(host, rows, {
        rho: (item) => item.advanced?.rho ?? null,
        label: "Spearman ρ above the G7 floor",
      });
    } else if (row && kind === "scatter") {
      renderScatter(host, {
        pairs: row.pairs,
        summary: row.summary,
        metric: row.metric,
        gdpLabel: gdpChoice().axis,
        floor: state.floor,
      });
    } else if (row && kind === "advanced-scatter") {
      renderScatter(host, {
        pairs: row.above,
        summary: row.advanced,
        metric: row.metric,
        gdpLabel: gdpChoice().axis,
        reference: row.summary,
      });
    }
    host.dataset.width = String(width);
  }
}

function render(scroll) {
  if (state.metricId && !currentRow()) state.metricId = null;
  syncControls();
  const rows = orderedResults();
  renderCatalog(rows);
  renderReading(rows, scroll);
  const counted = rows.filter((row) => row.summary.enough).length;
  status.textContent = `${formatCount(counted)} correlations · ${gdpChoice().label} · ${
    state.sample === "latest" ? "latest year" : "all years"
  }`;
  writeUrl();
}

async function reload() {
  const token = ++requestToken;
  const key = `${state.gdpKey}|${state.sample}`;
  if (ui) syncControls();
  if (!state.cache.has(key)) {
    status.textContent = state.sample === "all"
      ? "Pairing every overlapping year."
      : "Pairing the latest year for each country.";
  }
  try {
    const id = gdpChoice().id;
    const pairsPromise = state.cache.has(key)
      ? Promise.resolve(state.cache.get(key))
      : query(state.connection, state.sample === "all" ? ALL_SQL : LATEST_SQL, [id, id]).then((rows) => {
          const groups = groupRows(rows);
          state.cache.set(key, groups);
          return groups;
        });
    const floorPromise = state.floors.has(state.gdpKey)
      ? Promise.resolve(state.floors.get(state.gdpKey))
      : query(state.connection, G7_SQL, [id]).then((rows) => {
          const floor = buildFloor(rows);
          state.floors.set(state.gdpKey, floor);
          return floor;
        });
    const [groups, floor] = await Promise.all([pairsPromise, floorPromise]);
    if (token !== requestToken) return;
    state.floor = floor;
    state.results = assemble(groups);
    render(false);
  } catch (error) {
    if (token !== requestToken) return;
    status.textContent = error instanceof Error ? error.message : "The correlations could not be computed.";
  }
}

async function main() {
  readUrl();
  try {
    state.connection = await openDatabase();
    state.metrics = await query(
      state.connection,
      `
        SELECT sort_order, section, metric_id, metric_name, unit, status
        FROM metrics
        WHERE status <> 'skipped'
        ORDER BY sort_order
      `,
    );
    await document.fonts.ready;
    buildShell();
    window.addEventListener("hashchange", () => {
      const next = metricFromHash();
      if (next === state.metricId) return;
      state.metricId = next;
      render(true);
    });
    await reload();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "The database could not be opened.";
  }
}

main();
