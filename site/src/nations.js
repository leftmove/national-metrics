import "@fontsource/literata/400.css";
import "@fontsource/literata/500.css";
import "@fontsource/literata/600.css";
import "@fontsource/literata/400-italic.css";
import "./style.css";
import "./correlations.css";
import "./nations.css";
import { openDatabase, query } from "./db.js";
import { formatSigned, summarize, yearlyMean } from "./stats.js";
import { renderHistory, renderTrail } from "./charts.js";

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
    note: "Income is the Maddison Project’s GDP per capita in 2011 international dollars.",
  },
};

const GDP_IDS = new Set(["gdp_per_capita_ppp", "gdp_per_capita_ppp_long_run"]);
const G7 = new Set(["CAN", "FRA", "DEU", "ITA", "JPN", "GBR", "USA"]);

const NATION_SQL = `
SELECT entity, code, year, value AS gdp
FROM observations
WHERE metric_id = ?
  AND value > 0
  AND regexp_full_match(code, '[A-Z]{3}')
QUALIFY row_number() OVER (PARTITION BY code ORDER BY year DESC) = 1
ORDER BY entity
`;

const PAIRS_SQL = `
SELECT g.entity, g.code, g.year, g.value AS gdp, o.value AS y
FROM observations g
JOIN observations o
  ON g.code = o.code
 AND g.year = o.year
WHERE g.metric_id = ?
  AND o.metric_id = ?
  AND g.value > 0
  AND o.value IS NOT NULL
  AND regexp_full_match(g.code, '[A-Z]{3}')
`;

const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");

const state = {
  connection: null,
  metrics: [],
  nations: [],
  floor: null,
  gdpKey: "ppp",
  metricId: "life_expectancy",
  nationId: "mean",
  filter: "",
  pack: null,
  cache: new Map(),
  nationCache: new Map(),
};

let requestToken = 0;
let ui = null;

function gdpChoice() {
  return GDP[state.gdpKey];
}

function metricById(id) {
  return state.metrics.find((metric) => metric.metric_id === id) || null;
}

function readUrl() {
  const params = new URLSearchParams(location.search);
  state.gdpKey = params.get("gdp") === "long" ? "long" : "ppp";
  const metric = params.get("metric");
  if (metric) state.metricId = metric;
  state.nationId = nationFromHash();
}

function nationFromHash() {
  const raw = location.hash.replace(/^#/, "");
  if (!raw) return "mean";
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    id = raw;
  }
  if (id === "mean" || id === "advanced") return id;
  if (/^[A-Za-z]{3}$/.test(id)) return id.toUpperCase();
  return "mean";
}

function writeUrl() {
  const url = new URL(location.href);
  url.searchParams.set("gdp", state.gdpKey);
  url.searchParams.set("metric", state.metricId);
  url.hash = state.nationId;
  history.replaceState(null, "", url);
}

function formatCount(value) {
  return Number(value).toLocaleString("en-US");
}

function formatGdp(value) {
  return `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function formatMetric(value) {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function formatChange(value, unit) {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const body = abs.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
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

function possessive(name) {
  return name.endsWith("s") ? `${name}’` : `${name}’s`;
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

function buildFloor(nations) {
  const members = nations
    .filter((nation) => G7.has(nation.code))
    .sort((a, b) => a.gdp - b.gdp || a.entity.localeCompare(b.entity));
  if (!members.length) return null;
  return { ...members[0], members };
}

function groupPairs(rows) {
  const groups = new Map();
  for (const row of rows) {
    const code = row.code;
    let group = groups.get(code);
    if (!group) {
      groups.set(code, (group = { entity: row.entity, code, pairs: [] }));
    }
    group.pairs.push({
      entity: row.entity,
      code,
      year: Number(row.year),
      gdp: Number(row.gdp),
      y: Number(row.y),
    });
  }
  for (const group of groups.values()) group.pairs.sort((a, b) => a.year - b.year);
  return groups;
}

function buildPack(groups, nations, floor) {
  const allPairs = [];
  for (const group of groups.values()) {
    group.summary = summarize(group.pairs, { minCountries: 1 });
    allPairs.push(...group.pairs);
  }
  const advancedCodes = new Set(
    floor ? nations.filter((nation) => nation.gdp >= floor.gdp).map((nation) => nation.code) : [],
  );
  const advancedPairs = allPairs.filter((pair) => advancedCodes.has(pair.code));
  const meanPairs = yearlyMean(allPairs);
  const advancedMean = yearlyMean(advancedPairs);
  return {
    groups,
    allPairs,
    advancedPairs,
    advancedCodes,
    meanPairs,
    advancedMean,
    meanSummary: summarize(meanPairs, { minCountries: 1 }),
    advancedSummary: summarize(advancedMean, { minCountries: 1 }),
    pooled: summarize(allPairs),
    advancedPooled: summarize(advancedPairs),
  };
}

function currentView() {
  const pack = state.pack;
  if (!pack) return null;
  if (state.nationId === "advanced") {
    return {
      mode: "many",
      id: "advanced",
      title: "Advanced economies",
      kicker: "Group",
      rows: pack.advancedPairs,
      mean: pack.advancedMean,
      summary: pack.advancedSummary,
      within: pack.advancedPooled.within,
      countries: new Set(pack.advancedPairs.map((pair) => pair.code)).size,
      members: pack.advancedCodes.size,
    };
  }
  if (state.nationId === "mean") {
    return {
      mode: "many",
      id: "mean",
      title: "All countries",
      kicker: "Mean",
      rows: pack.allPairs,
      mean: pack.meanPairs,
      summary: pack.meanSummary,
      within: pack.pooled.within,
      countries: pack.groups.size,
      members: state.nations.length,
    };
  }
  const group = pack.groups.get(state.nationId);
  const nation = state.nations.find((item) => item.code === state.nationId);
  return {
    mode: "one",
    id: state.nationId,
    title: group?.entity || nation?.entity || state.nationId,
    kicker: state.nationId,
    rows: group?.pairs || [],
    mean: null,
    summary: group?.summary || summarize([]),
    within: null,
    countries: group ? 1 : 0,
    members: group ? 1 : 0,
  };
}

function slopeSentence(summary, metric, income) {
  if (!summary.enough || summary.rho === null || Math.abs(summary.rho) < 0.2) return "";
  if (summary.elasticity !== null) {
    const change = (Math.pow(1.1, summary.elasticity) - 1) * 100;
    const way = change < 0 ? "lower" : "higher";
    const size = Math.abs(change).toLocaleString("en-US", { maximumFractionDigits: 1 });
    return `The elasticity is ${formatSigned(summary.elasticity)}. A 10% higher ${income} lines up with about ${size}% ${way} ${seriesName(metric.metric_name)}.`;
  }
  if (summary.perDoubling !== null) {
    return `A doubling of ${income} lines up with ${formatChange(summary.perDoubling, metric.unit)}.`;
  }
  return "";
}

function spanSentence(pairs, metric, mean) {
  if (!pairs.length) return "";
  const sorted = [...pairs].sort((a, b) => a.year - b.year);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first.year === last.year) return "";
  const income = mean ? "mean GDP per capita" : "GDP per capita";
  const series = mean ? `mean ${seriesName(metric.metric_name)}` : seriesName(metric.metric_name);
  return `From ${first.year} to ${last.year}, ${income} went from ${formatGdp(first.gdp)} to ${formatGdp(last.gdp)}, and ${series} from ${formatMetric(first.y)} to ${formatMetric(last.y)}.`;
}

function viewSentence(view, metric) {
  const name = seriesName(metric.metric_name);
  if (view.mode === "one" && view.rows.length === 0) {
    return `${view.title} has no overlapping years for this series and this income measure.`;
  }
  if (view.mode === "many" && view.rows.length === 0) {
    return "None of these countries have overlapping years for this series.";
  }
  const setup = view.id === "advanced"
    ? advancedSetup(view)
    : view.id === "mean"
      ? `Each faint line is a country. The solid line is the unweighted mean in years when at least eight countries have both series. ${formatCount(view.countries)} countries are drawn.`
      : "";
  if (view.mode === "many" && view.mean.length === 0) {
    return [setup, "No year has eight of these countries with both series, so the mean is not drawn."]
      .filter(Boolean)
      .join(" ");
  }
  if (!view.summary.enough || view.summary.rho === null) {
    return [setup, "Fewer than eight years have both series, so the correlation over time is not reported."]
      .filter(Boolean)
      .join(" ");
  }
  const who = view.mode === "one" ? `${possessive(view.title)} ${name}` : `the unweighted mean of ${name}`;
  let motion;
  if (view.summary.rho >= 0.15) motion = `${who} is higher in the years when income is higher`;
  else if (view.summary.rho <= -0.15) motion = `${who} is lower in the years when income is higher`;
  else motion = `${who} has little rank association with income across these years`;
  const lead = `Across ${formatCount(view.summary.n)} years, ${motion}. Spearman’s ρ is ${formatSigned(view.summary.rho)}.`;
  const caveat = view.mode === "many" ? "This is the path of the averages, not the cross-country correlation." : "";
  const income = view.mode === "many" ? "mean GDP per capita" : "GDP per capita";
  const within = view.within?.r !== null && view.within?.r !== undefined
    ? `Inside a country, after its own average is removed, r = ${formatSigned(view.within.r)}.`
    : "";
  return [setup, lead, caveat, slopeSentence(view.summary, metric, income), spanSentence(view.mode === "many" ? view.mean : view.rows, metric, view.mode === "many"), within]
    .filter(Boolean)
    .join(" ");
}

function advancedSetup(view) {
  const floor = state.floor;
  const floorText = floor
    ? `${possessive(floor.entity)} GDP per capita, ${formatGdp(floor.gdp)} in ${floor.year}, is the lowest in the G7. `
    : "";
  return `${floorText}This group is the countries at or above that income. ${formatCount(view.countries)} of them have both series. Each faint line is one of those countries, and the solid line is their unweighted mean in years when at least eight are present.`;
}

function figuresFor(view, metric) {
  const summary = view.summary;
  if (!summary.enough) return [];
  const items = [
    { label: "Spearman ρ", value: formatSigned(summary.rho), sub: "across years", tone: tone(summary.rho) },
    {
      label: "Pearson r",
      value: formatSigned(summary.pearson),
      sub: summary.logY ? "log income and log series" : "log income",
      tone: tone(summary.pearson),
    },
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
      sub: "along the path",
      tone: tone(summary.elasticity),
    });
  } else {
    items.push({
      label: "Per doubling",
      value: formatChange(summary.perDoubling, metric.unit),
      sub: "along the path",
      tone: tone(summary.perDoubling),
    });
  }
  const span = summary.yearMin === summary.yearMax ? String(summary.yearMin) : `${summary.yearMin}–${summary.yearMax}`;
  items.push({ label: "Years", value: formatCount(summary.n), sub: span });
  if (view.mode === "many") {
    items.push({ label: "Countries", value: formatCount(view.countries), sub: "with both series" });
  }
  if (view.within?.r !== null && view.within?.r !== undefined) {
    items.push({
      label: "Within countries",
      value: formatSigned(view.within.r),
      sub: `${formatCount(view.within.countries)} countries`,
      tone: tone(view.within.r),
    });
  }
  return items;
}

function methodText(view) {
  const shared = "The correlation is across years. A series and income can rise together because both trend upward, even when the year-to-year link is loose. Gaps longer than eight years break the line.";
  if (!view || view.mode === "one") {
    return `One point is a year in which both series exist for this country. ${shared}`;
  }
  const group = view.id === "advanced"
    ? " Advanced economies are the countries whose latest GDP per capita, in this income series, is at least the lowest in the G7: Canada, France, Germany, Italy, Japan, the United Kingdom, and the United States."
    : "";
  return `Each faint line is a country. The mean is unweighted, and only years with at least eight countries are included, so the set of countries can change along the line. Within-country r removes each country’s own average. ${shared}${group}`;
}

function chartHost(kind) {
  const host = el("div", "chart-host");
  host.dataset.chart = kind;
  return host;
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
  const metricWrap = el("label", "choice");
  metricWrap.append(el("span", "choice-label", "Metric"));
  const select = el("select", "metric-select");
  select.setAttribute("aria-label", "Metric");
  for (const metric of state.metrics) {
    if (GDP_IDS.has(metric.metric_id)) continue;
    const option = el("option", "", metric.metric_name);
    option.value = metric.metric_id;
    select.append(option);
  }
  if (!metricById(state.metricId) || GDP_IDS.has(state.metricId)) {
    state.metricId = select.options[0]?.value || "life_expectancy";
  }
  select.value = state.metricId;
  select.addEventListener("change", () => {
    if (state.metricId === select.value) return;
    state.metricId = select.value;
    reload();
  });
  metricWrap.append(select);
  const note = el("p", "sample-note", gdpChoice().note);
  controls.append(income.group, metricWrap, note);

  const catalog = el("nav", "catalog");
  catalog.setAttribute("aria-label", "Nations");
  const filter = el("input", "nation-filter");
  filter.type = "search";
  filter.placeholder = "Filter countries";
  filter.setAttribute("aria-label", "Filter countries");
  filter.addEventListener("input", () => {
    state.filter = filter.value;
    renderNationList();
  });
  const list = el("div", "nation-list");
  catalog.append(filter, list);

  const reading = el("article", "reading");
  workspace.append(controls, catalog, reading);
  workspace.hidden = false;
  ui = { catalog, list, filter, reading, note, income, select };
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
  for (const button of ui.income.buttons) {
    button.setAttribute("aria-pressed", button.dataset.key === state.gdpKey ? "true" : "false");
  }
  if (ui.select.value !== state.metricId) ui.select.value = state.metricId;
  ui.note.textContent = gdpChoice().note;
}

function nationButton(id, name, meta, rho) {
  const button = el("button", "nation-button");
  button.type = "button";
  const label = el("span", "name");
  label.append(document.createTextNode(name));
  if (meta) label.append(el("span", "meta", meta));
  const figure = el("span", `rho ${tone(rho)}`.trim(), formatSigned(rho));
  button.append(label, figure);
  if (id === state.nationId) button.setAttribute("aria-current", "true");
  button.addEventListener("click", () => {
    state.nationId = id;
    render(true);
  });
  return button;
}

function renderNationList(reveal) {
  const scroll = ui.catalog.scrollTop;
  ui.list.replaceChildren();
  const pack = state.pack;
  ui.list.append(el("p", "index-note", "ρ is across years. For the two groups, it is the path of the mean."));
  const key = el("div", "nation-key");
  key.setAttribute("aria-hidden", "true");
  key.append(el("span", "", ""), el("span", "", "ρ"));
  ui.list.append(key);
  ui.list.append(nationButton("mean", "All countries", "Unweighted mean", pack?.meanSummary.rho ?? null));
  const advanced = nationButton("advanced", "Advanced economies", "At or above the G7 floor", pack?.advancedSummary.rho ?? null);
  advanced.classList.add("special-end");
  ui.list.append(advanced);

  const query = state.filter.trim().toLowerCase();
  const matches = state.nations.filter((nation) => {
    if (!query) return true;
    return nation.entity.toLowerCase().includes(query) || nation.code.toLowerCase().includes(query);
  });
  if (query && matches.length === 0) ui.list.append(el("p", "index-note", "No country matches."));
  for (const nation of matches) {
    const rho = pack?.groups.get(nation.code)?.summary.rho ?? null;
    ui.list.append(nationButton(nation.code, nation.entity, null, rho));
  }
  ui.catalog.scrollTop = scroll;
  const current = ui.list.querySelector('[aria-current="true"]');
  if (reveal && current) {
    const catalogRect = ui.catalog.getBoundingClientRect();
    const buttonRect = current.getBoundingClientRect();
    if (buttonRect.top < catalogRect.top || buttonRect.bottom > catalogRect.bottom) {
      ui.catalog.scrollTop += buttonRect.top - catalogRect.top - ui.catalog.clientHeight / 2 + buttonRect.height / 2;
    }
  }
}

function renderFigures(items) {
  const list = el("dl", "figures");
  for (const item of items) {
    const block = document.createElement("div");
    block.append(el("dt", "", item.label));
    block.append(el("dd", item.tone || "", item.value));
    if (item.sub) block.append(el("dd", "sub", item.sub));
    list.append(block);
  }
  return list;
}

function renderReading(scroll) {
  ui.reading.replaceChildren();
  const view = currentView();
  const metric = metricById(state.metricId);
  if (!view || !metric) return;
  ui.reading.append(el("p", "section-label", view.kicker));
  ui.reading.append(el("h2", "", view.title));
  if (metric.unit) ui.reading.append(el("p", "facts", metric.unit));
  ui.reading.append(el("p", "prose", viewSentence(view, metric)));
  if (view.id === "advanced" && state.floor) {
    const roster = state.floor.members
      .map((member) => `${member.entity} ${formatGdp(member.gdp)} (${member.year})`)
      .join(" · ");
    ui.reading.append(el("p", "roster", `G7 incomes, latest year in this series: ${roster}.`));
  }
  const figures = figuresFor(view, metric);
  if (figures.length) ui.reading.append(renderFigures(figures));
  if (view.rows.length) {
    const history = chartHost("history");
    history.classList.add("history");
    const historyCaption = view.mode === "one"
      ? "GDP per capita above, and the series below, in the years both exist."
      : "Each faint line is a country. GDP per capita is above, and the series is below. The solid line is the unweighted mean.";
    ui.reading.append(history, el("p", "caption", historyCaption));
    if (view.summary.enough) {
      const trailCaption = view.mode === "one"
        ? "Each point is a year, joined in order. The straight line is least squares on log income."
        : "Each point is a year of the unweighted mean, joined in order. The straight line is least squares on log income.";
      ui.reading.append(chartHost("trail"), el("p", "caption", trailCaption));
    }
  }
  ui.reading.append(el("p", "method", methodText(view)));
  document.title = `${view.title} · ${metric.metric_name} · National metrics`;
  requestAnimationFrame(() => drawChart());
  if (scroll && window.matchMedia("(max-width: 800px)").matches) {
    ui.reading.scrollIntoView({ block: "start" });
  }
}

function drawChart() {
  if (!ui?.reading) return;
  const view = currentView();
  const metric = metricById(state.metricId);
  if (!view || !metric) return;
  for (const host of ui.reading.querySelectorAll(".chart-host")) {
    const width = host.clientWidth;
    if (width === 0 || host.dataset.width === String(width)) continue;
    if (host.dataset.chart === "history") {
      renderHistory(host, {
        rows: view.rows,
        mean: view.mean || [],
        metric,
        gdpLabel: gdpChoice().axis,
        single: view.mode === "one",
        logMetric: view.summary.logY,
      });
    } else if (host.dataset.chart === "trail") {
      renderTrail(host, {
        pairs: view.mode === "one" ? view.rows : view.mean,
        summary: view.summary,
        metric,
        gdpLabel: gdpChoice().axis,
      });
    }
    host.dataset.width = String(width);
  }
}

function render(scroll) {
  if (state.nationId !== "mean" && state.nationId !== "advanced" && !state.nations.some((nation) => nation.code === state.nationId)) {
    state.nationId = "mean";
  }
  syncControls();
  renderNationList(scroll);
  renderReading(scroll);
  const metric = metricById(state.metricId);
  status.textContent = `${formatCount(state.nations.length)} countries · ${gdpChoice().label} · ${metric ? metric.metric_name : ""}`;
  writeUrl();
}

async function reload() {
  const token = ++requestToken;
  const nationKey = state.gdpKey;
  const pairKey = `${state.gdpKey}|${state.metricId}`;
  if (ui) syncControls();
  if (!state.cache.has(pairKey)) status.textContent = "Pairing the series with income.";
  try {
    const id = gdpChoice().id;
    const nationsPromise = state.nationCache.has(nationKey)
      ? Promise.resolve(state.nationCache.get(nationKey))
      : query(state.connection, NATION_SQL, [id]).then((rows) => {
          const nations = rows.map((row) => ({
            entity: row.entity,
            code: row.code,
            year: Number(row.year),
            gdp: Number(row.gdp),
          }));
          const packed = { nations, floor: buildFloor(nations) };
          state.nationCache.set(nationKey, packed);
          return packed;
        });
    const pairsPromise = state.cache.has(pairKey)
      ? Promise.resolve(state.cache.get(pairKey))
      : query(state.connection, PAIRS_SQL, [id, state.metricId]).then((rows) => {
          const groups = groupPairs(rows);
          state.cache.set(pairKey, groups);
          return groups;
        });
    const [nationsPacked, groups] = await Promise.all([nationsPromise, pairsPromise]);
    if (token !== requestToken) return;
    state.nations = nationsPacked.nations;
    state.floor = nationsPacked.floor;
    state.pack = buildPack(groups, state.nations, state.floor);
    render(false);
  } catch (error) {
    if (token !== requestToken) return;
    status.textContent = error instanceof Error ? error.message : "The series could not be paired.";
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
      const next = nationFromHash();
      if (next === state.nationId) return;
      state.nationId = next;
      render(true);
    });
    await reload();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "The database could not be opened.";
  }
}

main();
