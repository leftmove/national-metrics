const MIN_N = 8;

export function pearson(xs, ys) {
  const n = xs.length;
  if (n !== ys.length || n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  const value = sxy / Math.sqrt(sxx * syy);
  if (!Number.isFinite(value)) return null;
  return Math.max(-1, Math.min(1, value));
}

function averageRanks(values) {
  const indexed = values.map((value, index) => ({ value, index }));
  indexed.sort((a, b) => a.value - b.value || a.index - b.index);
  const ranks = new Array(values.length);
  let start = 0;
  while (start < indexed.length) {
    let end = start;
    while (end + 1 < indexed.length && indexed[end + 1].value === indexed[start].value) end += 1;
    const rank = (start + end) / 2 + 1;
    for (let i = start; i <= end; i++) ranks[indexed[i].index] = rank;
    start = end + 1;
  }
  return ranks;
}

export function spearman(xs, ys) {
  if (xs.length !== ys.length || xs.length < 3) return null;
  return pearson(averageRanks(xs), averageRanks(ys));
}

export function ols(xs, ys) {
  const n = xs.length;
  if (n !== ys.length || n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const r2 = syy === 0 ? null : (sxy * sxy) / (sxx * syy);
  return {
    slope,
    intercept: meanY - slope * meanX,
    r2: r2 === null || !Number.isFinite(r2) ? null : Math.max(0, Math.min(1, r2)),
  };
}

export function fisherInterval(r, n) {
  if (r === null || !Number.isFinite(r) || n < 4 || Math.abs(r) >= 1) return null;
  const z = Math.atanh(r);
  const margin = 1.959963984540054 / Math.sqrt(n - 3);
  return { low: Math.tanh(z - margin), high: Math.tanh(z + margin) };
}

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function prefersLogY(values) {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!(value > 0) || !Number.isFinite(value)) return false;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return Number.isFinite(min) && min > 0 && max / min >= 20;
}

export function fitCurve(intercept, slope, gdpValues, { logY = false } = {}) {
  let min = Infinity;
  let max = -Infinity;
  for (const gdp of gdpValues) {
    if (!(gdp > 0)) continue;
    const log = Math.log(gdp);
    if (log < min) min = log;
    if (log > max) max = log;
  }
  if (!Number.isFinite(min) || min === max) return [];
  return [min, max].map((log) => {
    const outcome = intercept + slope * log;
    return { gdp: Math.exp(log), fitted: logY ? Math.exp(outcome) : outcome };
  });
}

function withinCorrelation(pairs, yOf) {
  const groups = new Map();
  for (const pair of pairs) {
    let group = groups.get(pair.code);
    if (!group) groups.set(pair.code, (group = []));
    group.push(pair);
  }
  const xs = [];
  const ys = [];
  let countries = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const logs = [];
    const outcome = [];
    let usable = true;
    for (const pair of group) {
      const y = yOf(pair.y);
      if (!Number.isFinite(y) || !(pair.gdp > 0)) {
        usable = false;
        break;
      }
      logs.push(Math.log(pair.gdp));
      outcome.push(y);
    }
    if (!usable || logs.length < 2) continue;
    countries += 1;
    let meanX = 0;
    let meanY = 0;
    for (let i = 0; i < logs.length; i++) {
      meanX += logs[i];
      meanY += outcome[i];
    }
    meanX /= logs.length;
    meanY /= logs.length;
    for (let i = 0; i < logs.length; i++) {
      xs.push(logs[i] - meanX);
      ys.push(outcome[i] - meanY);
    }
  }
  if (countries < MIN_N) return null;
  return { r: pearson(xs, ys), countries, n: xs.length };
}

export function yearlyMean(pairs, { minCountries = 8 } = {}) {
  const byYear = new Map();
  for (const pair of pairs) {
    if (!(pair.gdp > 0) || !Number.isFinite(pair.y)) continue;
    let bucket = byYear.get(pair.year);
    if (!bucket) byYear.set(pair.year, (bucket = { gdp: 0, y: 0, n: 0 }));
    bucket.gdp += pair.gdp;
    bucket.y += pair.y;
    bucket.n += 1;
  }
  const means = [];
  for (const [year, bucket] of byYear) {
    if (bucket.n < minCountries) continue;
    means.push({
      year,
      gdp: bucket.gdp / bucket.n,
      y: bucket.y / bucket.n,
      n: bucket.n,
      code: "MEAN",
      entity: "Mean",
    });
  }
  means.sort((a, b) => a.year - b.year);
  return means;
}

export function summarize(pairs, { independent = false, logY = null, minCountries = MIN_N } = {}) {
  const clean = [];
  for (const pair of pairs) {
    if (pair.gdp > 0 && Number.isFinite(pair.gdp) && Number.isFinite(pair.y)) clean.push(pair);
  }
  const countries = new Set(clean.map((pair) => pair.code)).size;
  let yearMin = null;
  let yearMax = null;
  for (const pair of clean) {
    if (yearMin === null || pair.year < yearMin) yearMin = pair.year;
    if (yearMax === null || pair.year > yearMax) yearMax = pair.year;
  }
  const base = {
    n: clean.length,
    countries,
    yearMin,
    yearMax,
    medianYear: clean.length ? median(clean.map((pair) => pair.year)) : null,
    rho: null,
    pearson: null,
    r2: null,
    intercept: null,
    slope: null,
    perDoubling: null,
    elasticity: null,
    logY: false,
    interval: null,
    within: null,
    enough: false,
  };
  if (clean.length < MIN_N || countries < minCountries) return base;

  const gdp = clean.map((pair) => pair.gdp);
  const y = clean.map((pair) => pair.y);
  const logGdp = gdp.map((value) => Math.log(value));
  const useLog = logY === null ? prefersLogY(y) : Boolean(logY) && y.every((value) => value > 0);
  const outcome = useLog ? y.map((value) => Math.log(value)) : y;
  const fit = ols(logGdp, outcome);
  const pearsonR = pearson(logGdp, outcome);
  const oneEach = independent && clean.length === countries;

  return {
    ...base,
    rho: spearman(gdp, y),
    pearson: pearsonR,
    r2: fit ? fit.r2 : null,
    intercept: fit ? fit.intercept : null,
    slope: fit ? fit.slope : null,
    perDoubling: fit && !useLog ? fit.slope * Math.LN2 : null,
    elasticity: fit && useLog ? fit.slope : null,
    logY: useLog,
    interval: oneEach ? fisherInterval(pearsonR, countries) : null,
    within: withinCorrelation(clean, useLog ? (value) => Math.log(value) : (value) => value),
    enough: true,
  };
}

export function formatSigned(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value).toFixed(digits);
  if (value > 0) return `+${abs}`;
  if (value < 0) return `−${abs}`;
  return (0).toFixed(digits);
}
