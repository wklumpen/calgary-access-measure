/* Calgary Access Explorer */
(() => {
  "use strict";

  // ---- Configuration -------------------------------------------------------
  const WINDOWS = [
    { key: "am_peak", label: "Weekday AM", hint: "Tue 7–9" },
    { key: "midday", label: "Midday", hint: "Tue 11–13" },
    { key: "pm_peak", label: "Weekday PM", hint: "Tue 16–18" },
    { key: "sat_morning", label: "Saturday", hint: "Sat 9–11" },
    { key: "sun_morning", label: "Sunday", hint: "Sun 9–11" },
  ];

  const MEASURES = [
    { group: "Access", key: "jobs_c45", label: "Jobs within 45 min", windowed: true,
      desc: "Jobs reachable by transit and walking within 45 minutes (hard cutoff), median departure across the 2-hour window." },
    { group: "Access", key: "jobs_exp30", label: "Jobs, decay-weighted", windowed: true,
      desc: "Jobs weighted by exp(−ln2·t/30): a job 30 minutes away counts half, 60 minutes a quarter. Destinations beyond 90 minutes are excluded." },
    { group: "Access", key: "pop_c45", label: "People within 45 min", windowed: true,
      desc: "2021 Census population reachable within 45 minutes (hard cutoff)." },
    { group: "Access", key: "pop_exp30", label: "People, decay-weighted", windowed: true,
      desc: "Population weighted by exp(−ln2·t/30), half weight at 30 minutes." },
    { group: "Access", key: "grocery_3rd", label: "Time to 3rd-closest grocery", windowed: true, lowerIsBetter: true, unit: "min",
      desc: "Travel time in minutes to the third-closest grocery store (OSM supermarkets, grocers and Costco). Grey: fewer than three within 90 minutes." },
    { group: "Access", key: "hospital_1st", label: "Time to nearest hospital", windowed: true, lowerIsBetter: true, unit: "min",
      marker: "hospital",
      desc: "Travel time in minutes to the nearest adult acute-care hospital: Foothills, Rockyview, Peter Lougheed or South Health Campus. Grey: none within 90 minutes." },
    { group: "Access", key: "tower", label: "Time to Calgary Tower", windowed: true, lowerIsBetter: true, unit: "min",
      marker: "tower",
      desc: "Travel time in minutes from each hex to the Calgary Tower hex: an isochrone of downtown. Grey: more than 90 minutes." },
    { group: "Transit service", key: "trips", label: "Trips within 400 m", windowed: true,
      desc: "Unique transit trips departing any stop within 400 m of the hex centre during the 2-hour window." },
    { group: "Transit service", key: "stops_400m", label: "Stops within 400 m", windowed: false,
      desc: "Number of transit stops within 400 m of the hex centre." },
    { group: "Land use", key: "jobs", label: "Jobs (2021)", windowed: false, sum: true,
      desc: "Jobs located in the hex: 2021 Census place-of-work counts, apportioned from dissemination areas by area." },
    { group: "Land use", key: "population", label: "Population (2021)", windowed: false, sum: true,
      desc: "Residents of the hex: 2021 Census population, apportioned from dissemination areas by area." },
    { group: "Land use", key: "pop_density", label: "Population density", windowed: false, mean: true, unit: "/km²",
      desc: "Residents per km² of hex (2021 Census). Hexes on the city edge, partly outside any dissemination area, read low." },
    { group: "Land use", key: "grocery_stores", label: "Grocery stores", windowed: false, sum: true,
      desc: "Grocery stores in the hex (OpenStreetMap)." },
  ];

  const SCALES = [
    { key: "linear", label: "Linear",
      desc: "Colour is proportional to the value (top 1% clipped), so a large colour jump between neighbours means a large jump in the measure. Low-value areas look flat when the distribution is skewed." },
    { key: "percentile", label: "Percentile",
      desc: "Colour follows each hex's rank, so every part of the range gets equal colour contrast. Good for spotting differences in low-value areas; a step in colour is a step in rank, not in value." },
  ];

  const VIEWS = [
    { key: "value", label: "Value" },
    { key: "density", label: "vs population density" },
  ];

  // Diverging blue <-> red with neutral grey midpoint (dataviz reference pair), for
  // mismatch = access percentile - density percentile, in [-100, 100]
  const DIVERGING = [[-100, "#8f1d1e"], [-60, "#ec4647"], [-20, "#f6b8b6"], [0, "#efefef"],
                     [20, "#b6d5f8"], [60, "#338ced"], [100, "#0f4a96"]];

  // Full sequential blue ramp, light -> dark (dataviz reference palette, steps 100-700)
  const RAMP = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced",
                "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];
  const NONE = "#ededed";
  const COMM_COLOR = "#f47230";
  const SEL_COLOR = "#191919";

  const state = { measure: "jobs_c45", window: "am_peak", scale: "linear", view: "value", selected: null, hideEdge: false };
  let mismatch = new Map();  // h3 -> { pa, pd, mm } for the current measure (density view)
  let scatterPoints = [];    // [x, y, h3] in canvas CSS pixels, for hover/click
  let hexes = [];
  let byH3 = new Map();
  let map;
  let hoverId = null;

  // ---- Helpers -------------------------------------------------------------
  const $ = (s) => document.querySelector(s);
  const measureDef = (k = state.measure) => MEASURES.find((m) => m.key === k);
  const column = (m = measureDef(), w = state.window) => (m.windowed ? `${m.key}_${w}` : m.key);
  const isNum = (v) => typeof v === "number" && !Number.isNaN(v);

  const comparable = (m = measureDef()) => m.group !== "Land use";
  const densityView = () => state.view === "density" && comparable();

  function fmt(v, m = measureDef()) {
    if (!isNum(v)) return "—";
    if (m.unit === "min") return `${Math.round(v)} min`;
    if (m.unit === "/km²") return `${Math.round(v).toLocaleString()}/km²`;
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (a >= 1e4) return Math.round(v / 1e3) + "k";
    if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
    if (a > 0 && a < 10 && !Number.isInteger(v)) return v.toFixed(1);
    return String(Math.round(v));
  }

  function el(tag, attrs = {}, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  const visible = (h) => !state.hideEdge || h.city_share >= 0.5;

  function quantile(sorted, q) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  // Population-weighted percentile: share of people in hexes with worse values
  function popPercentile(col, value, lowerIsBetter) {
    if (!isNum(value)) return null;
    let worse = 0, total = 0;
    for (const h of hexes) {
      const p = h.population || 0;
      if (!p) continue;
      total += p;
      const v = h[col];
      if (!isNum(v) || (lowerIsBetter ? v > value : v < value)) worse += p;
    }
    return total ? (100 * worse) / total : null;
  }

  function popMedian(col, lowerIsBetter) {
    const vals = hexes.filter((h) => h.population > 0)
      .map((h) => [isNum(h[col]) ? h[col] : (lowerIsBetter ? Infinity : -Infinity), h.population])
      .sort((a, b) => a[0] - b[0]);
    const total = vals.reduce((s, x) => s + x[1], 0);
    let acc = 0;
    for (const [v, p] of vals) { acc += p; if (acc >= total / 2) return Number.isFinite(v) ? v : null; }
    return null;
  }

  // Community aggregate: sum for land use, population-weighted mean otherwise
  function communityValue(name, m) {
    if (!name) return null;
    const col = column(m);
    const rows = hexes.filter((h) => h.community === name && isNum(h[col]));
    if (!rows.length) return null;
    if (m.sum) return rows.reduce((s, h) => s + h[col], 0);
    if (m.mean) return rows.reduce((s, h) => s + h[col], 0) / rows.length;
    const w = rows.reduce((s, h) => s + (h.population || 0), 0);
    if (w > 0) return rows.reduce((s, h) => s + h[col] * (h.population || 0), 0) / w;
    return rows.reduce((s, h) => s + h[col], 0) / rows.length;
  }

  // ---- Access vs density ---------------------------------------------------
  // Percentile rank (0-100, ties averaged) of each [key, value] pair
  function rankPct(pairs) {
    const sorted = [...pairs].sort((a, b) => a[1] - b[1]);
    const out = new Map(), n = sorted.length;
    for (let i = 0; i < n;) {
      let j = i;
      while (j + 1 < n && sorted[j + 1][1] === sorted[i][1]) j++;
      const pct = n > 1 ? (100 * (i + j) / 2) / (n - 1) : 50;
      for (let k = i; k <= j; k++) out.set(sorted[k][0], pct);
      i = j + 1;
    }
    return out;
  }

  // For populated hexes: access percentile (better = higher), density percentile,
  // and mismatch = access pct - density pct
  function computeMismatch() {
    const m = measureDef(), col = column();
    const rows = hexes.filter((h) => visible(h) && h.population > 0);
    const acc = (h) => (isNum(h[col]) ? (m.lowerIsBetter ? -h[col] : h[col]) : -Infinity);
    const pa = rankPct(rows.map((h) => [h.h3, acc(h)]));
    const pd = rankPct(rows.map((h) => [h.h3, h.pop_density]));
    mismatch = new Map(rows.map((h) => {
      const a = pa.get(h.h3), d = pd.get(h.h3);
      return [h.h3, { pa: a, pd: d, mm: a - d }];
    }));
  }

  const divergingColor = (() => {
    // Lab-free linear blend in sRGB is fine for small canvas dots
    const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const stops = DIVERGING.map(([v, c]) => [v, hex(c)]);
    return (v) => {
      let k = 0;
      while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
      const [v0, c0] = stops[k], [v1, c1] = stops[k + 1];
      const t = Math.min(1, Math.max(0, (v - v0) / (v1 - v0)));
      return `rgb(${c0.map((x, i) => Math.round(x + (c1[i] - x) * t)).join(",")})`;
    };
  })();

  function applyMismatchToMap() {
    hexes.forEach((h, i) => map.setFeatureState({ source: "hexes", id: i }, { mm: mismatch.get(h.h3)?.mm ?? null }));
    const mm = ["feature-state", "mm"];
    map.setPaintProperty("hex-fill", "fill-color", ["case", ["==", ["typeof", mm], "number"],
      ["interpolate-lab", ["linear"], mm, ...DIVERGING.flat()], "rgba(255,255,255,0)"]);
  }

  // ---- Colour scale --------------------------------------------------------
  function buildScale() {
    const m = measureDef(), col = column();
    const vals = hexes.filter(visible).map((h) => h[col]).filter(isNum);
    const zeroIsNone = !m.lowerIsBetter && vals.some((v) => v <= 0);
    const pos = (zeroIsNone ? vals.filter((v) => v > 0) : vals).sort((a, b) => a - b);
    const colors = m.lowerIsBetter ? [...RAMP].reverse() : RAMP;
    const n = colors.length - 1;
    let stops;
    if (state.scale === "percentile") {
      stops = colors.map((c, k) => [quantile(pos, k / n), c]);
    } else {
      const lo = pos[0], hi = quantile(pos, 0.99);
      stops = colors.map((c, k) => [lo + ((hi - lo) * k) / n, c]);
    }
    // interpolate needs strictly ascending inputs
    const clean = [];
    for (const [v, c] of stops) if (!clean.length || v > clean[clean.length - 1][0]) clean.push([v, c]);
    return { col, stops: clean, zeroIsNone, min: pos[0], max: pos[pos.length - 1], pos };
  }

  function fillExpression(s) {
    const value = ["get", s.col];
    const ramp = s.stops.length > 1
      ? ["interpolate-lab", ["linear"], value, ...s.stops.flat()]
      : s.stops[0]?.[1] ?? NONE;
    const num = ["==", ["typeof", value], "number"];
    return s.zeroIsNone ? ["case", ["!", num], NONE, ["<=", value, 0], NONE, ramp] : ["case", ["!", num], NONE, ramp];
  }

  // ---- Rendering -----------------------------------------------------------
  function render() {
    const s = buildScale();
    const dv = densityView();
    if (dv) computeMismatch();
    if (map && map.getLayer("hex-fill")) {
      if (dv) applyMismatchToMap();
      else map.setPaintProperty("hex-fill", "fill-color", fillExpression(s));
      map.setFilter("hex-fill", state.hideEdge ? [">=", ["get", "city_share"], 0.5] : null);
      updateMarkers();
    }
    if (dv) renderDivergingLegend(); else renderLegend(s);
    $("#hist-section").hidden = dv;
    $("#scatter-section").hidden = !dv;
    if (dv) renderScatter(); else renderHistogram(s);
    renderCompare();
    renderControls();
  }

  function updateMarkers() {
    const kind = measureDef().marker || "";
    for (const l of ["dest-point", "dest-label"]) {
      if (map.getLayer(l)) map.setFilter(l, ["==", ["get", "kind"], kind]);
    }
  }

  function renderDivergingLegend() {
    const m = measureDef(), box = $("#legend");
    box.replaceChildren();
    const bar = el("div", { class: "bar", role: "img", "aria-label": "Access minus density percentile colour scale" });
    bar.style.background = `linear-gradient(to right, ${DIVERGING.map(([v, c]) => `${c} ${(v + 100) / 2}%`).join(", ")})`;
    const ticks = el("div", { class: "ticks" });
    for (const [v, txt] of [[-100, "−100"], [0, "0"], [100, "+100"]]) {
      const t = el("span", {}, txt); t.style.left = `${(v + 100) / 2}%`; ticks.append(t);
    }
    const axis = el("div", { class: "axis-note" });
    axis.append(el("span", {}, "dense, less access"), el("span", {}, "matched"), el("span", {}, "more access than density"));
    const none = el("div", { class: "none" });
    const sw = el("i"); sw.style.background = "transparent"; sw.style.border = "1px solid #cfcfcf";
    none.append(sw, el("span", {}, "No residents (not shown)"));
    box.append(bar, ticks, axis, none);
    $("#scale-desc").textContent =
      `Access percentile (${m.label.toLowerCase()}) minus population-density percentile, ranked across populated hexes. ` +
      "Red: denser than its access would suggest. Blue: more access than its density. Grey: in step — which can mean high/high or low/low; the scatter separates those.";
  }

  function renderScatter() {
    const m = measureDef(), canvas = $("#scatter");
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 340, H = W;  // square
    canvas.width = W * dpr; canvas.height = H * dpr; canvas.style.height = `${H}px`;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const pad = { l: 30, r: 8, t: 8, b: 30 };
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const px = (d) => pad.l + (d / 100) * pw, py = (a) => pad.t + (1 - a / 100) * ph;

    // Quadrant guides and diagonal
    ctx.strokeStyle = "#e4e4e4"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(px(50), py(0)); ctx.lineTo(px(50), py(100));
    ctx.moveTo(px(0), py(50)); ctx.lineTo(px(100), py(50)); ctx.stroke();
    ctx.setLineDash([3, 3]); ctx.strokeStyle = "#bdbdbd";
    ctx.beginPath(); ctx.moveTo(px(0), py(0)); ctx.lineTo(px(100), py(100)); ctx.stroke(); ctx.setLineDash([]);

    // Points
    const pts = [];
    for (const [h, r] of mismatch) {
      const x = px(r.pd), y = py(r.pa);
      ctx.fillStyle = divergingColor(r.mm);
      ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
      pts.push([x, y, h]);
    }
    scatterPoints = pts;

    // Selected hex: ring with a surface gap
    const sel = state.selected && mismatch.get(state.selected);
    if (sel) {
      const x = px(sel.pd), y = py(sel.pa);
      ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = SEL_COLOR; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 7.5, 0, Math.PI * 2); ctx.stroke();
    }

    // Quadrant labels and axes (text in ink tokens, not series colours)
    ctx.font = "11px -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.fillStyle = "#666666";
    const haloText = (t, x, y, align) => {
      ctx.textAlign = align; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.lineJoin = "round"; ctx.strokeText(t, x, y); ctx.fillStyle = "#191919"; ctx.fillText(t, x, y);
      ctx.fillStyle = "#666666";
    };
    ctx.font = "600 11px -apple-system, Segoe UI, Roboto, sans-serif";
    haloText("High access, low density", px(1), py(97), "left");
    haloText("High access, high density", px(99), py(97), "right");
    haloText("Low access, low density", px(1), py(2), "left");
    haloText("Low access, high density", px(99), py(2), "right");
    ctx.font = "11px -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.textAlign = "center"; ctx.fillText("Population density percentile →", px(50), H - 8);
    ctx.save(); ctx.translate(11, py(50)); ctx.rotate(-Math.PI / 2);
    ctx.fillText(`Access percentile →`, 0, 0); ctx.restore();
    ctx.textAlign = "right";
    ctx.fillText("0", pad.l - 4, py(0) + 4); ctx.fillText("100", pad.l - 4, py(100) + 8);
    ctx.textAlign = "left"; ctx.fillText("0", px(0), H - 20);
    ctx.textAlign = "right"; ctx.fillText("100", px(100), H - 20);
    $("#scatter-note").textContent = `${mismatch.size.toLocaleString()} populated hexes · ${m.label}` +
      (m.windowed ? ` · ${WINDOWS.find((w) => w.key === state.window).label}` : "") + ". Click a dot to select its hex.";
  }

  function renderLegend(s) {
    const m = measureDef(), box = $("#legend");
    box.replaceChildren();
    // Bar: stops evenly spaced (percentile) or by value (linear)
    const lo = s.stops[0][0], hi = s.stops[s.stops.length - 1][0];
    const pctPos = (i, v) => (state.scale === "percentile" ? (100 * i) / (s.stops.length - 1) : (100 * (v - lo)) / (hi - lo || 1));
    const grad = s.stops.map(([v, c], i) => `${c} ${pctPos(i, v).toFixed(1)}%`).join(", ");
    const bar = el("div", { class: "bar", role: "img", "aria-label": `${m.label} colour scale` });
    bar.style.background = s.stops.length > 1 ? `linear-gradient(to right, ${grad})` : s.stops[0][1];
    const ticks = el("div", { class: "ticks" });
    const qs = state.scale === "percentile" ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.25, 0.5, 0.75, 1];
    for (const q of qs) {
      const v = state.scale === "percentile" ? quantile(s.pos, q) : lo + (hi - lo) * q;
      const t = el("span", {}, fmt(v, m) + (state.scale === "linear" && q === 1 && s.max > hi ? "+" : ""));
      t.style.left = `${q * 100}%`;
      ticks.append(t);
    }
    const axis = el("div", { class: "axis-note" });
    axis.append(el("span", {}, state.scale === "percentile" ? "0th pct" : ""),
      el("span", {}, m.lowerIsBetter ? "darker = shorter trip" : "darker = higher"),
      el("span", {}, state.scale === "percentile" ? "100th" : ""));
    box.append(bar, ticks, axis);
    if (m.lowerIsBetter || s.zeroIsNone) {
      const none = el("div", { class: "none" });
      none.append(el("i"), el("span", {}, m.lowerIsBetter ? "Fewer than 3 within 90 min" : "Zero"));
      box.append(none);
    }
    $("#scale-desc").textContent = SCALES.find((x) => x.key === state.scale).desc;
  }

  function renderHistogram(s) {
    const m = measureDef(), col = s.col, box = $("#histogram");
    const vals = hexes.filter(visible).map((h) => h[col]).filter(isNum).sort((a, b) => a - b);
    const W = 340, H = 124, pad = { l: 4, r: 4, t: 32, b: 18 };
    const lo = vals[0], hi = quantile(vals, 0.995);
    const nb = 32, bw = (hi - lo) / nb || 1;
    const bins = new Array(nb).fill(0);
    for (const v of vals) bins[Math.min(nb - 1, Math.max(0, Math.floor((v - lo) / bw)))]++;
    const ymax = Math.max(...bins);
    const x = (v) => pad.l + ((Math.min(Math.max(v, lo), hi) - lo) / (hi - lo || 1)) * (W - pad.l - pad.r);
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `Distribution of ${m.label} across hexes`);
    const slot = (W - pad.l - pad.r) / nb;
    bins.forEach((n, i) => {
      if (!n) return;
      const h = Math.max(1, (n / ymax) * (H - pad.t - pad.b));
      const r = document.createElementNS(ns, "rect");
      r.setAttribute("x", pad.l + i * slot + 1); r.setAttribute("width", Math.max(1, slot - 2));
      r.setAttribute("y", H - pad.b - h); r.setAttribute("height", h);
      r.setAttribute("rx", 1.5); r.setAttribute("fill", "#9dc8f7");
      const t = document.createElementNS(ns, "title");
      t.textContent = `${fmt(lo + i * bw, m)} – ${fmt(lo + (i + 1) * bw, m)}: ${n} hexes`;
      r.append(t); svg.append(r);
    });
    const axis = document.createElementNS(ns, "line");
    axis.setAttribute("x1", pad.l); axis.setAttribute("x2", W - pad.r);
    axis.setAttribute("y1", H - pad.b); axis.setAttribute("y2", H - pad.b);
    axis.setAttribute("stroke", "#cfcfcf"); svg.append(axis);
    const label = (txt, xx, anchor) => {
      const t = document.createElementNS(ns, "text");
      t.setAttribute("x", xx); t.setAttribute("y", H - 4); t.setAttribute("text-anchor", anchor);
      t.textContent = txt; svg.append(t);
    };
    label(fmt(lo, m), pad.l, "start");
    label(fmt(hi, m) + (vals[vals.length - 1] > hi ? "+" : ""), W - pad.r, "end");

    const marker = (v, color, dash, txt, row) => {
      if (!isNum(v)) return;
      const xx = x(v);
      const ln = document.createElementNS(ns, "line");
      ln.setAttribute("x1", xx); ln.setAttribute("x2", xx);
      ln.setAttribute("y1", row === 0 ? 13 : 27); ln.setAttribute("y2", H - pad.b);
      ln.setAttribute("stroke", color); ln.setAttribute("stroke-width", 2);
      if (dash) ln.setAttribute("stroke-dasharray", "3 2");
      svg.append(ln);
      const t = document.createElementNS(ns, "text");
      t.setAttribute("x", xx);
      t.setAttribute("y", row === 0 ? 10 : 24);
      t.setAttribute("text-anchor", xx > W * 0.7 ? "end" : xx < W * 0.3 ? "start" : "middle");
      t.style.fill = "#191919"; t.style.fontWeight = "600";
      t.textContent = txt; svg.append(t);
    };
    const sel = state.selected ? byH3.get(state.selected) : null;
    if (sel) {
      if (!m.sum && sel.community) {
        const cv = communityValue(sel.community, m);
        marker(cv, COMM_COLOR, false, `${sel.community} ${fmt(cv, m)}`, 0);
      }
      marker(sel[col], SEL_COLOR, true, `Selected ${fmt(sel[col], m)}`, 1);
    }
    box.replaceChildren(svg);
  }

  function renderCompare() {
    const tbody = $("#compare tbody");
    tbody.replaceChildren();
    const sel = state.selected ? byH3.get(state.selected) : null;
    const comm = sel?.community || "";
    $("#comm-head").textContent = comm || "Community";
    for (const m of MEASURES) {
      const col = column(m);
      const tr = el("tr", m.key === state.measure ? { class: "current" } : {});
      tr.append(el("th", { scope: "row" }, m.label));
      const cell = (v, pct = true) => {
        const td = el("td", {}, fmt(v, m));
        if (pct && comparable(m) && isNum(v)) {
          const p = popPercentile(col, v, m.lowerIsBetter);
          if (p !== null) td.append(el("span", { class: "pct" }, `p${Math.round(p)}`));
        }
        return td;
      };
      tr.append(cell(sel ? sel[col] : null), cell(communityValue(comm, m)),
        cell(m.sum ? null : popMedian(col, m.lowerIsBetter)));
      tbody.append(tr);
    }
    const win = WINDOWS.find((w) => w.key === state.window);
    const mm = densityView() && sel ? mismatch.get(sel.h3) : null;
    $("#selected-note").textContent = (sel ? `Hex ${sel.h3}${comm ? " in " + comm : ""}. ` : "No hex selected — click the map. ") +
      (mm ? `Access p${Math.round(mm.pa)}, density p${Math.round(mm.pd)} (mismatch ${mm.mm > 0 ? "+" : ""}${Math.round(mm.mm)}). ` : "") +
      `Time-dependent rows show ${win.label} (${win.hint}).`;
  }

  function renderControls() {
    const m = measureDef();
    for (const b of document.querySelectorAll("#measures button")) b.setAttribute("aria-checked", b.dataset.key === state.measure);
    for (const b of document.querySelectorAll("#windows button")) {
      b.setAttribute("aria-checked", b.dataset.key === state.window);
      b.disabled = !m.windowed;
    }
    for (const b of document.querySelectorAll("#scales button")) {
      b.setAttribute("aria-checked", b.dataset.key === state.scale);
      b.disabled = densityView();
    }
    for (const b of document.querySelectorAll("#views button")) {
      b.setAttribute("aria-checked", b.dataset.key === (comparable(m) ? state.view : "value"));
      b.disabled = !comparable(m);
    }
    $("#window-section").classList.toggle("disabled", !m.windowed);
    $("#measure-desc").textContent = m.desc;
  }

  function radioGroup(container, items, onPick) {
    for (const it of items) {
      const b = el("button", { type: "button", role: "radio", "data-key": it.key, title: it.hint || "" }, it.label);
      b.addEventListener("click", () => onPick(it.key));
      container.append(b);
    }
  }

  function buildControls() {
    const box = $("#measures");
    let group = null;
    for (const m of MEASURES) {
      if (m.group !== group) { group = m.group; box.append(el("div", { class: "measure-group" }, group)); }
      const b = el("button", { type: "button", role: "radio", "data-key": m.key }, m.label);
      b.addEventListener("click", () => { state.measure = m.key; render(); });
      box.append(b);
    }
    radioGroup($("#windows"), WINDOWS, (k) => { state.window = k; render(); });
    radioGroup($("#scales"), SCALES, (k) => { state.scale = k; render(); });
    if ($("#views")) radioGroup($("#views"), VIEWS, (k) => { state.view = k; render(); });
    wireScatter();
    // Controls are looked up defensively so a stale cached index.html can't break the page
    const on = (id, fn) => $(id)?.addEventListener("change", fn);
    const vis = (id, layers) => on(id, (e) => {
      for (const l of layers) if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", e.target.checked ? "visible" : "none");
    });
    vis("#tog-comm", ["comm-line", "comm-label"]);
    vis("#tog-routes", ["routes-bus", "routes-lrt"]);
    vis("#tog-grocery", ["grocery"]);
    on("#tog-edge", (e) => { state.hideEdge = e.target.checked; render(); });
  }

  function nearestScatterPoint(ev, maxPx = 10) {
    const r = ev.target.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = maxPx * maxPx;
    for (const p of scatterPoints) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function wireScatter() {
    const canvas = $("#scatter"), tip = $("#scatter-tip");
    if (!canvas) return;
    canvas.addEventListener("pointermove", (ev) => {
      const p = nearestScatterPoint(ev);
      if (!p) { tip.hidden = true; canvas.style.cursor = ""; return; }
      const h = byH3.get(p[2]), r = mismatch.get(p[2]), m = measureDef();
      tip.replaceChildren(
        el("div", { class: "v" }, `${fmt(h[column()], m)} · ${fmt(h.pop_density, measureDef("pop_density"))}`),
        el("div", { class: "l" }, `${h.community || "No community"} · access p${Math.round(r.pa)}, density p${Math.round(r.pd)}`));
      tip.hidden = false;
      tip.style.left = `${Math.min(p[0] + 10, canvas.clientWidth - tip.offsetWidth)}px`;
      tip.style.top = `${p[1] + 10}px`;
      canvas.style.cursor = "pointer";
    });
    canvas.addEventListener("pointerleave", () => { tip.hidden = true; });
    canvas.addEventListener("click", (ev) => {
      const p = nearestScatterPoint(ev);
      if (!p) return;
      if (state.selected !== p[2]) selectHex(p[2]);
      const [lat, lng] = h3.cellToLatLng(p[2]);
      map.easeTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 12.5) });
    });
  }

  // ---- Data ----------------------------------------------------------------
  const TEXT_COLUMNS = new Set(["h3_id", "community"]);

  async function loadHexes() {
    const text = await (await fetch("data/hexes.csv")).text();
    const lines = text.trim().split(/\r?\n/);
    const head = lines[0].split(",");
    hexes = lines.slice(1).map((line) => {
      const cells = line.split(",");
      const h = {};
      head.forEach((col, i) => {
        if (col === "h3_id") h.h3 = cells[i];
        else if (TEXT_COLUMNS.has(col)) h[col] = cells[i];
        else h[col] = cells[i] === "" ? null : Number(cells[i]);
      });
      return h;
    });
    byH3 = new Map(hexes.map((h) => [h.h3, h]));
  }

  function hexGeoJSON() {
    return {
      type: "FeatureCollection",
      features: hexes.map((h, i) => ({
        type: "Feature", id: i, properties: { ...h },
        geometry: { type: "Polygon", coordinates: [h3.cellToBoundary(h.h3, true)] },
      })),
    };
  }

  // ---- Map -----------------------------------------------------------------
  function showTooltip(e, nodes) {
    const tip = $("#tooltip");
    tip.replaceChildren(...nodes);
    tip.hidden = false;
    const { x, y } = e.point, wrap = map.getContainer();
    tip.style.left = `${Math.min(x + 14, wrap.clientWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.min(y + 14, wrap.clientHeight - tip.offsetHeight - 8)}px`;
  }
  const hideTooltip = () => { $("#tooltip").hidden = true; };

  function initMap() {
    map = new maplibregl.Map({
      container: "map",
      style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
      bounds: [[-114.32, 50.84], [-113.86, 51.22]],  // City of Calgary
      fitBoundsOptions: { padding: 10 },
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("error", (e) => {
      if (!map.loaded()) $("#loading").textContent = "Map failed to load: " + (e.error?.message || "unknown error");
    });

    map.on("load", async () => {
      const symbols = map.getStyle().layers.filter((l) => l.type === "symbol");
      const before = symbols[0]?.id;
      const font = symbols.map((l) => l.layout?.["text-font"]).find((f) => Array.isArray(f)) || ["Open Sans Regular"];

      map.addSource("hexes", { type: "geojson", data: hexGeoJSON() });
      map.addLayer({ id: "hex-fill", type: "fill", source: "hexes",
        paint: { "fill-color": NONE, "fill-opacity": 0.85, "fill-antialias": false } }, before);
      map.addLayer({ id: "hex-hover", type: "line", source: "hexes",
        paint: { "line-color": SEL_COLOR, "line-width": ["case", ["boolean", ["feature-state", "hover"], false], 1.5, 0] } });

      const [routes, grocery, communities, destinations] = await Promise.all(
        ["routes", "grocery", "communities", "destinations"].map((f) => fetch(`data/${f}.geojson`).then((r) => r.json())));

      map.addSource("communities", { type: "geojson", data: communities });
      map.addLayer({ id: "comm-line", type: "line", source: "communities",
        filter: ["==", ["get", "kind"], "area"],
        paint: { "line-color": "#191919", "line-opacity": 0.55,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.4, 14, 1.4] } });
      map.addLayer({ id: "comm-selected", type: "line", source: "communities",
        filter: ["==", ["get", "name"], ""],
        paint: { "line-color": COMM_COLOR, "line-width": 3 } });

      map.addSource("routes", { type: "geojson", data: routes });
      map.addLayer({ id: "routes-bus", type: "line", source: "routes", filter: ["==", ["get", "mode"], "bus"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#3a3a3a", "line-opacity": 0.4,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2] } });
      map.addLayer({ id: "routes-lrt", type: "line", source: "routes", filter: ["==", ["get", "mode"], "lrt"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#191919", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 14, 5] } });

      map.addSource("grocery", { type: "geojson", data: grocery });
      map.addLayer({ id: "grocery", type: "circle", source: "grocery", layout: { visibility: "none" },
        paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 6], "circle-color": "#ffffff",
          "circle-stroke-color": "#191919", "circle-stroke-width": 1.5 } });

      map.addSource("selected", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "selected", type: "line", source: "selected",
        paint: { "line-color": SEL_COLOR, "line-width": 2.5, "line-dasharray": [2, 1] } });

      map.addLayer({ id: "comm-label", type: "symbol", source: "communities", minzoom: 11.5,
        filter: ["all", ["==", ["get", "kind"], "label"], ["==", ["get", "class"], "Residential"]],
        layout: { "text-field": ["get", "name"], "text-font": font, "text-size": 11.5,
          "text-max-width": 8, "text-padding": 4 },
        paint: { "text-color": "#191919", "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.5 } });

      // Destination markers (hospitals / Calgary Tower), shown with their measure
      map.addSource("destinations", { type: "geojson", data: destinations });
      map.addLayer({ id: "dest-point", type: "circle", source: "destinations", filter: ["==", ["get", "kind"], ""],
        paint: { "circle-radius": 7, "circle-color": SEL_COLOR, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5 } });
      map.addLayer({ id: "dest-label", type: "symbol", source: "destinations", filter: ["==", ["get", "kind"], ""],
        layout: { "text-field": ["get", "name"], "text-font": font, "text-size": 12.5, "text-offset": [0, 1.3],
          "text-anchor": "top", "text-allow-overlap": true },
        paint: { "text-color": "#191919", "text-halo-color": "#ffffff", "text-halo-width": 2 } });

      wireInteractions();
      render();
      $("#loading").hidden = true;
    });
  }

  function selectHex(h) {
    state.selected = state.selected === h ? null : h;
    const sel = state.selected ? byH3.get(state.selected) : null;
    map.getSource("selected").setData(sel ? {
      type: "Feature", properties: {},
      geometry: { type: "Polygon", coordinates: [h3.cellToBoundary(sel.h3, true)] } }
      : { type: "FeatureCollection", features: [] });
    map.setFilter("comm-selected", ["all", ["==", ["get", "kind"], "area"], ["==", ["get", "name"], sel?.community || ""]]);
    render();
  }

  function wireInteractions() {
    map.on("mousemove", (e) => {
      const layers = ["grocery", "routes-lrt", "routes-bus", "hex-fill"]
        .filter((l) => map.getLayoutProperty(l, "visibility") !== "none");
      const feats = map.queryRenderedFeatures(e.point, { layers });
      if (hoverId !== null) map.setFeatureState({ source: "hexes", id: hoverId }, { hover: false });
      hoverId = null;
      if (!feats.length) { hideTooltip(); map.getCanvas().style.cursor = ""; return; }
      const f = feats[0];
      if (f.layer.id === "grocery") {
        showTooltip(e, [el("div", { class: "v" }, f.properties.name), el("div", { class: "l" }, "Grocery store")]);
      } else if (f.layer.id.startsWith("routes")) {
        const p = f.properties;
        showTooltip(e, [el("div", { class: "v" }, `Route ${p.route}`), el("div", { class: "l" }, p.name),
          el("div", { class: "l" }, `${p.trips} trips on a weekday`)]);
      } else {
        hoverId = f.id;
        map.setFeatureState({ source: "hexes", id: hoverId }, { hover: true });
        const m = measureDef(), v = f.properties[column()];
        const win = WINDOWS.find((w) => w.key === state.window);
        const nodes = [el("div", { class: "v" }, fmt(isNum(v) ? v : null, m)),
          el("div", { class: "l" }, m.label + (m.windowed ? ` · ${win.label}` : ""))];
        if (f.properties.community) nodes.push(el("div", { class: "l" }, f.properties.community));
        showTooltip(e, nodes);
      }
      map.getCanvas().style.cursor = "pointer";
    });
    map.getCanvas().addEventListener("mouseleave", hideTooltip);
    map.on("click", "hex-fill", (e) => selectHex(e.features[0].properties.h3));
  }

  // ---- Boot ----------------------------------------------------------------
  buildControls();
  renderControls();
  loadHexes().then(initMap).catch((err) => {
    $("#loading").textContent = "Could not load data: " + err.message;
  });
})();
