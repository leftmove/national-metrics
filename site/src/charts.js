import * as Plot from "@observablehq/plot";
import { fitCurve, formatSigned, prefersLogY } from "./stats.js";

const INK = "#1a1714";
const MUTED = "#5e574e";
const ACCENT = "#8c3d2c";
const GRID = "#e4ddd0";
const FONT = "Literata, Palatino, Georgia, serif";

function plotStyle() {
  return {
    background: "transparent",
    color: INK,
    fontFamily: FONT,
    fontSize: "13px",
    overflow: "visible",
  };
}

function gdpTick(value) {
  if (value >= 1000) {
    const thousands = value / 1000;
    const digits = thousands >= 10 || Number.isInteger(thousands) ? 0 : 1;
    return `$${thousands.toFixed(digits)}k`;
  }
  return `$${Math.round(value)}`;
}

function gdpValue(value) {
  return `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function metricValue(value) {
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 10 ? 1 : 2;
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function yTick(value) {
  const abs = Math.abs(value);
  if (abs >= 1000) {
    return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
  }
  if (abs >= 10) return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function yAxisLabel(metric, width) {
  if (width < 560) return null;
  if (!metric.unit || metric.unit.length > 46) return metric.metric_name;
  return `${metric.metric_name} (${metric.unit})`;
}

export function renderMap(host, rows, { rho = (row) => row.summary.rho, label = "Spearman ρ" } = {}) {
  host.replaceChildren();
  const width = host.clientWidth;
  if (width < 560 || rows.length === 0) return;
  const topToBottom = rows.filter((row) => rho(row) !== null);
  if (topToBottom.length === 0) return;
  const domain = topToBottom.map((row) => row.metric.metric_id);
  const names = new Map(topToBottom.map((row) => [row.metric.metric_id, row.metric.metric_name]));
  const longest = Math.max(...topToBottom.map((row) => row.metric.metric_name.length));
  const marginLeft = Math.min(width * 0.48, Math.max(148, longest * 6.5 + 20));
  const plot = Plot.plot({
    width,
    height: topToBottom.length * 26 + 58,
    marginTop: 10,
    marginRight: 36,
    marginBottom: 44,
    marginLeft,
    style: plotStyle(),
    x: {
      domain: [-1.28, 1.28],
      ticks: [-1, -0.5, 0, 0.5, 1],
      tickFormat: (value) => value.toFixed(1),
      label,
      labelArrow: "none",
    },
    y: {
      domain,
      label: null,
      tickFormat: (id) => names.get(id) ?? id,
      padding: 0.28,
      tickSize: 0,
    },
    marks: [
      Plot.gridX({ stroke: GRID, strokeOpacity: 1 }),
      Plot.ruleX([0], { stroke: INK }),
      Plot.barX(topToBottom, {
        y: (row) => row.metric.metric_id,
        x: (row) => rho(row),
        fill: (row) => (rho(row) >= 0 ? INK : ACCENT),
        href: (row) => `#${row.metric.metric_id}`,
        insetTop: 4,
        insetBottom: 4,
      }),
      Plot.text(topToBottom.filter((row) => rho(row) >= 0), {
        y: (row) => row.metric.metric_id,
        x: (row) => rho(row),
        text: (row) => formatSigned(rho(row)),
        textAnchor: "start",
        dx: 7,
        fill: MUTED,
        fontSize: 11,
      }),
      Plot.text(topToBottom.filter((row) => rho(row) < 0), {
        y: (row) => row.metric.metric_id,
        x: (row) => rho(row),
        text: (row) => formatSigned(rho(row)),
        textAnchor: "end",
        dx: -7,
        fill: MUTED,
        fontSize: 11,
      }),
    ],
  });
  host.append(plot);
}

export function renderScatter(host, { pairs, summary, metric, gdpLabel, reference = null, floor = null }) {
  host.replaceChildren();
  const width = host.clientWidth;
  if (width < 280 || !summary.enough || summary.intercept === null) return;
  const gdpValues = pairs.map((pair) => pair.gdp);
  const line = fitCurve(summary.intercept, summary.slope, gdpValues, { logY: summary.logY });
  const dense = pairs.length > 450;
  const narrow = width < 560;
  const marks = [
    Plot.gridX({ stroke: GRID, strokeOpacity: 1 }),
    Plot.gridY({ stroke: GRID, strokeOpacity: 1 }),
  ];
  if (floor && floor.gdp > 0) {
    marks.push(Plot.ruleX([floor.gdp], { stroke: MUTED, strokeDasharray: "3 3" }));
    marks.push(
      Plot.text([{ gdp: floor.gdp }], {
        x: "gdp",
        text: () => "G7 floor",
        frameAnchor: "top",
        dy: 12,
        dx: 6,
        textAnchor: "start",
        fill: MUTED,
        fontSize: 11,
      }),
    );
  }
  if (reference && reference.intercept !== null && reference.logY === summary.logY) {
    const guide = fitCurve(reference.intercept, reference.slope, gdpValues, { logY: summary.logY });
    if (guide.length > 1) {
      marks.push(
        Plot.line(guide, {
          x: "gdp",
          y: "fitted",
          stroke: MUTED,
          strokeWidth: 1.25,
          strokeDasharray: "5 4",
        }),
      );
    }
  }
  if (line.length > 1) {
    marks.push(
      Plot.line(line, {
        x: "gdp",
        y: "fitted",
        stroke: ACCENT,
        strokeWidth: 1.75,
      }),
    );
  }
  marks.push(
    Plot.dot(pairs, {
      x: "gdp",
      y: "y",
      fill: INK,
      fillOpacity: dense ? 0.28 : 0.82,
      stroke: dense ? "none" : "#f3efe6",
      strokeWidth: dense ? 0 : 0.7,
      r: dense ? 2 : 3.4,
      channels: { Country: "entity", Year: "year" },
      tip: {
        fontFamily: FONT,
        fontSize: 13,
        lineHeight: 1.35,
        pathFilter: null,
        fill: "#f3efe6",
        stroke: INK,
        format: {
          x: (value) => gdpValue(value),
          y: (value) => metricValue(value),
          Country: true,
          Year: (value) => String(value),
        },
      },
    }),
  );
  const plot = Plot.plot({
    width,
    height: Math.max(420, Math.min(540, Math.round(width * 0.62))),
    marginTop: 16,
    marginRight: narrow ? 12 : 20,
    marginBottom: narrow ? 46 : 52,
    marginLeft: narrow ? 44 : 68,
    style: plotStyle(),
    x: {
      type: "log",
      label: gdpLabel,
      labelArrow: "none",
      tickFormat: gdpTick,
    },
    y: {
      type: summary.logY ? "log" : "linear",
      label: yAxisLabel(metric, width),
      labelArrow: "none",
      tickFormat: summary.logY ? undefined : yTick,
    },
    marks,
  });
  host.append(plot);
}

function tagRuns(rows, maxGap = 8) {
  const byCode = new Map();
  for (const row of rows) {
    let list = byCode.get(row.code);
    if (!list) byCode.set(row.code, (list = []));
    list.push(row);
  }
  const tagged = [];
  for (const list of byCode.values()) {
    list.sort((a, b) => a.year - b.year);
    let run = 0;
    let previous = null;
    for (const row of list) {
      if (previous && row.year - previous.year > maxGap) run += 1;
      tagged.push({ ...row, run: `${row.code}-${run}` });
      previous = row;
    }
  }
  return tagged;
}

function historyPlot({ width, height, marginLeft, marginBottom, domain, rows, mean, y, type, label, tickFormat, stroke, single }) {
  const marks = [
    Plot.gridX({ stroke: GRID, strokeOpacity: 1 }),
    Plot.gridY({ stroke: GRID, strokeOpacity: 1 }),
  ];
  if (!single) {
    marks.push(
      Plot.line(rows, {
        x: "year",
        y,
        z: "run",
        stroke: MUTED,
        strokeOpacity: 0.28,
        strokeWidth: 1,
      }),
    );
  }
  const main = single ? rows : mean;
  if (main.length > 1) {
    marks.push(
      Plot.line(main, {
        x: "year",
        y,
        z: "run",
        stroke,
        strokeWidth: single ? 1.75 : 2.4,
      }),
    );
  }
  if (single && rows.length <= 160) {
    marks.push(
      Plot.dot(rows, {
        x: "year",
        y,
        fill: stroke,
        r: 2.4,
        channels: { Year: "year" },
        tip: {
          fontFamily: FONT,
          fontSize: 13,
          lineHeight: 1.35,
          pathFilter: null,
          fill: "#f3efe6",
          stroke: INK,
          format: {
            x: (value) => String(Math.round(value)),
            y: (value) => (y === "gdp" ? gdpValue(value) : metricValue(value)),
            Year: (value) => String(value),
          },
        },
      }),
    );
  }
  return Plot.plot({
    width,
    height,
    marginTop: 12,
    marginRight: width < 560 ? 12 : 18,
    marginBottom,
    marginLeft,
    style: plotStyle(),
    x: {
      domain,
      label: marginBottom > 36 ? "Year" : null,
      labelAnchor: "center",
      labelArrow: "none",
      tickFormat: (value) => String(Math.round(value)),
    },
    y: {
      type,
      label,
      labelArrow: "none",
      tickFormat,
    },
    marks,
  });
}

export function renderHistory(host, { rows, mean = [], metric, gdpLabel, single = false, logMetric = null }) {
  host.replaceChildren();
  const width = host.clientWidth;
  if (width < 280 || rows.length === 0) return;
  const tagged = tagRuns(rows);
  const meanTagged = tagRuns(mean);
  let yearMin = Infinity;
  let yearMax = -Infinity;
  for (const row of tagged) {
    if (row.year < yearMin) yearMin = row.year;
    if (row.year > yearMax) yearMax = row.year;
  }
  const pad = Math.max(1, (yearMax - yearMin) * 0.03);
  const domain = [yearMin - pad, yearMax + pad];
  const marginLeft = width < 560 ? 46 : 68;
  const height = Math.max(210, Math.min(280, Math.round(width * 0.34)));
  const metricIsLog = logMetric === null ? prefersLogY(tagged.map((row) => row.y)) : logMetric;
  const shared = { width, height, marginLeft, domain, rows: tagged, mean: meanTagged, single };
  host.append(
    historyPlot({
      ...shared,
      marginBottom: 28,
      y: "gdp",
      type: "log",
      label: width < 560 ? null : gdpLabel,
      tickFormat: gdpTick,
      stroke: INK,
    }),
    historyPlot({
      ...shared,
      marginBottom: 46,
      y: "y",
      type: metricIsLog ? "log" : "linear",
      label: yAxisLabel(metric, width),
      tickFormat: metricIsLog ? undefined : yTick,
      stroke: ACCENT,
    }),
  );
}

export function renderTrail(host, { pairs, summary, metric, gdpLabel }) {
  host.replaceChildren();
  const width = host.clientWidth;
  if (width < 280 || !summary?.enough || summary.intercept === null || pairs.length === 0) return;
  const tagged = tagRuns(pairs);
  const line = fitCurve(
    summary.intercept,
    summary.slope,
    pairs.map((pair) => pair.gdp),
    { logY: summary.logY },
  );
  const narrow = width < 560;
  const sorted = [...pairs].sort((a, b) => a.year - b.year);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const marks = [
    Plot.gridX({ stroke: GRID, strokeOpacity: 1 }),
    Plot.gridY({ stroke: GRID, strokeOpacity: 1 }),
    Plot.line(tagged, {
      x: "gdp",
      y: "y",
      z: "run",
      stroke: MUTED,
      strokeWidth: 1.25,
    }),
  ];
  if (line.length > 1) {
    marks.push(Plot.line(line, { x: "gdp", y: "fitted", stroke: ACCENT, strokeWidth: 1.75 }));
  }
  const channels = { Year: "year" };
  const format = {
    x: (value) => gdpValue(value),
    y: (value) => metricValue(value),
    Year: (value) => String(value),
  };
  if (pairs.some((pair) => pair.n)) {
    channels.Countries = "n";
    format.Countries = (value) => String(value);
  }
  marks.push(
    Plot.dot(pairs, {
      x: "gdp",
      y: "y",
      fill: INK,
      fillOpacity: pairs.length > 80 ? 0.45 : 0.9,
      stroke: pairs.length > 80 ? "none" : "#f3efe6",
      strokeWidth: pairs.length > 80 ? 0 : 0.7,
      r: pairs.length > 80 ? 2.2 : 3.2,
      channels,
      tip: {
        fontFamily: FONT,
        fontSize: 13,
        lineHeight: 1.35,
        pathFilter: null,
        fill: "#f3efe6",
        stroke: INK,
        format,
      },
    }),
  );
  if (first && last && first.year !== last.year) {
    marks.push(
      Plot.text([first], {
        x: "gdp",
        y: "y",
        text: (pair) => String(pair.year),
        textAnchor: "end",
        dx: -8,
        dy: -6,
        fill: MUTED,
        fontSize: 11,
      }),
      Plot.text([last], {
        x: "gdp",
        y: "y",
        text: (pair) => String(pair.year),
        textAnchor: "start",
        dx: 8,
        dy: -6,
        fill: MUTED,
        fontSize: 11,
      }),
    );
  }
  const plot = Plot.plot({
    width,
    height: Math.max(380, Math.min(500, Math.round(width * 0.56))),
    marginTop: 16,
    marginRight: narrow ? 16 : 24,
    marginBottom: narrow ? 46 : 52,
    marginLeft: narrow ? 46 : 68,
    style: plotStyle(),
    x: {
      type: "log",
      label: gdpLabel,
      labelArrow: "none",
      tickFormat: gdpTick,
    },
    y: {
      type: summary.logY ? "log" : "linear",
      label: yAxisLabel(metric, width),
      labelArrow: "none",
      tickFormat: summary.logY ? undefined : yTick,
    },
    marks,
  });
  host.append(plot);
}
