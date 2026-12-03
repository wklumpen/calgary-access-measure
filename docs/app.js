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
    { group: "Transit service", key: "trips", label: "Trips within 400 m", windowed: true,
      desc: "Unique transit trips departing any stop within 400 m of the hex centre during the 2-hour window." },
    { group: "Transit service", key: "stops_400m", label: "Stops within 400 m", windowed: false,
      desc: "Number of transit stops within 400 m of the hex centre." },
    { group: "Land use", key: "jobs", label: "Jobs (2021)", windowed: false,
      desc: "Jobs located in the hex: 2021 Census place-of-work counts, apportioned from dissemination areas by area." },
    { group: "Land use", key: "population", label: "Population (2021)", windowed: false,
      desc: "Residents of the hex: 2021 Census population, apportioned from dissemination areas by area." },
    { group: "Land use", key: "grocery_stores", label: "Grocery stores", windowed: false,
      desc: "Grocery stores in the hex (OpenStreetMap)." },
  ];

  // Sequential blue ramp (light -> dark), 7 classes; darker = more / better
  const RAMP = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
  const NONE = "#ededed";
  const ML_COLOR = "#f47230";
  const SEL_COLOR = "#191919";
  // Marda Loop: 33 Ave SW & 20 St SW, plus its six neighbours
  const ML_CENTRE = [51.0235, -114.1043];

  const state = { measure: "jobs_c45", window: "am_peak", selected: null, hideEdge: false };
  let hexes = [];          // [{h3, city_share, population, ...values}]
  let byH3 = new Map();
  let mlCells = [];
  let map;
  let hoverId = null;

  // ---- Helpers -------------------------------------------------------------
  const $ = (s) => document.querySelector(s);
  const measureDef = (k = state.measure) => MEASURES.find((m) => m.key === k);
  const column = (m = measureDef(), w = state.window) => (m.windowed ? `${m.key}_${w}` : m.key);

  function fmt(v, m = measureDef()) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    if (m.unit === "min") return `${Math.round(v)} min`;
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (a >= 1e4) return Math.round(v / 1e3) + "k";
    if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
    return String(Math.round(v));
  }

  function el(tag, attrs = {}, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function visible(h) { return !state.hideEdge || h.city_share >= 0.5; }

  function quantile(sorted, q) {
    const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  // Population-weighted percentile: share of people in hexes with worse values
  function popPercentile(col, value, lowerIsBetter) {
    if (value === null || Number.isNaN(value)) return null;
    let worse = 0, total = 0;
    for (const h of hexes) {
      const p = h.population || 0;
      if (!p) continue;
      total += p;
      const v = h[col];
      const isWorse = v === null ? true : lowerIsBetter ? v > value : v < value;
      if (isWorse) worse += p;
    }
    return total ? (100 * worse) / total : null;
  }

  function popMedian(col, lowerIsBetter) {
    const vals = hexes.filter((h) => h.population > 0)
      .map((h) => [h[col] === null ? (lowerIsBetter ? Infinity : -Infinity) : h[col], h.population])
      .sort((a, b) => a[0] - b[0]);
    const total = vals.reduce((s, x) => s + x[1], 0);
    let acc = 0;
    for (const [v, p] of vals) { acc += p; if (acc >= total / 2) return Number.isFinite(v) ? v : null; }
    return null;
  }

  function mlValue(col) {
    const vals = mlCells.map((c) => byH3.get(c)).filter(Boolean).map((h) => h[col]).filter((v) => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }

  // ---- Classification ------------------------------------------------------
  function classify() {
    const m = measureDef(), col = column();
    const vals = hexes.filter(visible).map((h) => h[col]).filter((v) => v !== null);
    const zeroClass = !m.lowerIsBetter && vals.some((v) => v <= 0);
    const pos = (zeroClass ? vals.filter((v) => v > 0) : vals).sort((a, b) => a - b);
    let breaks = [];
    for (let k = 1; k < RAMP.length; k++) breaks.push(quantile(pos, k / RAMP.length));
    breaks = breaks.map((b) => (b >= 100 ? Math.round(b) : Math.round(b * 10) / 10));
    breaks = [...new Set(breaks)].filter((b) => b > (pos[0] ?? 0));
    const colors = m.lowerIsBetter ? [...RAMP].reverse() : RAMP;
    const used = colors.length - 1 - breaks.length;
    const cls = m.lowerIsBetter ? colors.slice(0, breaks.length + 1) : colors.slice(used);
    return { col, breaks, colors: cls, zeroClass, min: pos[0], max: pos[pos.length - 1] };
  }

  function fillExpression(c) {
    const step = ["step", ["get", c.col], c.colors[0]];
    c.breaks.forEach((b, i) => step.push(b, c.colors[i + 1]));
    const isNum = ["==", ["typeof", ["get", c.col]], "number"];
    if (c.zeroClass) return ["case", ["!", isNum], NONE, ["<=", ["get", c.col], 0], NONE, step];
    return ["case", ["!", isNum], NONE, step];
  }

  // ---- Rendering: map ------------------------------------------------------
  function render() {
    const c = classify();
    if (map && map.getLayer("hex-fill")) {
      map.setPaintProperty("hex-fill", "fill-color", fillExpression(c));
      map.setFilter("hex-fill", state.hideEdge ? [">=", ["get", "city_share"], 0.5] : null);
    }
    renderLegend(c);
    renderHistogram(c);
    renderCompare();
    renderControls();
  }

  function renderLegend(c) {
    const m = measureDef(), box = $("#legend");
    box.replaceChildren();
    const edges = [c.min, ...c.breaks, c.max];
    const rows = c.colors.map((col, i) => ({ col, text: `${fmt(edges[i], m)} – ${fmt(edges[i + 1], m)}` }));
    // Darkest (best) class first: colors ascend light->dark unless lower is better
    if (!m.lowerIsBetter) rows.reverse();
    for (const r of rows) {
      const row = el("div", { class: "row" });
      const sw = el("span", { class: "sw" }); sw.style.background = r.col;
      row.append(sw, el("span", {}, r.text));
      box.append(row);
    }
    const none = el("div", { class: "row" });
    const sw = el("span", { class: "sw" }); sw.style.background = NONE;
    none.append(sw, el("span", {}, m.lowerIsBetter ? "Fewer than 3 within 90 min" : "None"));
    if (m.lowerIsBetter || c.zeroClass) box.append(none);
    box.append(el("div", { class: "note" },
      `Classes are quantiles of ${state.hideEdge ? "in-city" : "all"} hexes${c.zeroClass ? " with a non-zero value" : ""}. ` +
      (m.lowerIsBetter ? "Darker = shorter trip." : "Darker = higher.")));
  }

  function renderHistogram(c) {
    const m = measureDef(), col = c.col, box = $("#histogram");
    const vals = hexes.filter(visible).map((h) => h[col]).filter((v) => v !== null).sort((a, b) => a - b);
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
      if (v === null || v === undefined || Number.isNaN(v)) return;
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
    marker(mlValue(col), ML_COLOR, false, `Marda Loop ${fmt(mlValue(col), m)}`, 0);
    if (state.selected) {
      const sv = byH3.get(state.selected)?.[col];
      marker(sv, SEL_COLOR, true, `Selected ${fmt(sv, m)}`, 1);
    }
    box.replaceChildren(svg);
  }

  function renderCompare() {
    const tbody = $("#compare tbody");
    tbody.replaceChildren();
    const sel = state.selected ? byH3.get(state.selected) : null;
    for (const m of MEASURES) {
      const col = column(m);
      const tr = el("tr", m.key === state.measure ? { class: "current" } : {});
      tr.append(el("th", { scope: "row" }, m.label));
      const cell = (v) => {
        const td = el("td", {}, fmt(v, m));
        if (m.group === "Access" || m.group === "Transit service") {
          const p = popPercentile(col, v, m.lowerIsBetter);
          if (p !== null && v !== null) td.append(el("span", { class: "pct" }, `p${Math.round(p)}`));
        }
        return td;
      };
      tr.append(cell(mlValue(col)), cell(sel ? sel[col] : null), cell(popMedian(col, m.lowerIsBetter)));
      tbody.append(tr);
    }
    const win = WINDOWS.find((w) => w.key === state.window);
    $("#selected-note").textContent = (sel ? `Selected hex ${sel.h3}. ` : "No hex selected — click the map. ") +
      `Time-dependent rows show ${win.label} (${win.hint}). Marda Loop = mean of 7 hexes around 33 Ave & 20 St SW; city median is population-weighted.`;
  }

  function renderControls() {
    const m = measureDef();
    for (const b of document.querySelectorAll("#measures button")) b.setAttribute("aria-checked", b.dataset.key === state.measure);
    for (const b of document.querySelectorAll("#windows button")) {
      b.setAttribute("aria-checked", b.dataset.key === state.window);
      b.disabled = !m.windowed;
    }
    $("#window-section").classList.toggle("disabled", !m.windowed);
    $("#measure-desc").textContent = m.desc;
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
    const wbox = $("#windows");
    for (const w of WINDOWS) {
      const b = el("button", { type: "button", role: "radio", "data-key": w.key, title: w.hint }, w.label);
      b.addEventListener("click", () => { state.window = w.key; render(); });
      wbox.append(b);
    }
    const vis = (id, layers) => $(id).addEventListener("change", (e) => {
      for (const l of layers) if (map.getLayer(l)) map.setLayoutProperty(l, "visibility", e.target.checked ? "visible" : "none");
    });
    vis("#tog-routes", ["routes-bus", "routes-lrt"]);
    vis("#tog-grocery", ["grocery"]);
    vis("#tog-ml", ["ml-outline"]);
    $("#tog-edge").addEventListener("change", (e) => { state.hideEdge = e.target.checked; render(); });
  }

  // ---- Data ----------------------------------------------------------------
  async function loadHexes() {
    const text = await (await fetch("data/hexes.csv")).text();
    const lines = text.trim().split(/\r?\n/);
    const head = lines[0].split(",");
    hexes = lines.slice(1).map((line) => {
      const cells = line.split(",");
      const h = { h3: cells[0] };
      for (let i = 1; i < head.length; i++) h[head[i]] = cells[i] === "" ? null : Number(cells[i]);
      return h;
    });
    byH3 = new Map(hexes.map((h) => [h.h3, h]));
    mlCells = h3.gridDisk(h3.latLngToCell(ML_CENTRE[0], ML_CENTRE[1], 9), 1);
  }

  function hexGeoJSON() {
    return {
      type: "FeatureCollection",
      features: hexes.map((h, i) => {
        const ring = h3.cellToBoundary(h.h3, true);
        const props = { ...h };
        return { type: "Feature", id: i, properties: props, geometry: { type: "Polygon", coordinates: [ring] } };
      }),
    };
  }

  // ---- Map -----------------------------------------------------------------
  function firstSymbolLayer() {
    return map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  }

  function showTooltip(e, nodes) {
    const tip = $("#tooltip");
    tip.replaceChildren(...nodes);
    tip.hidden = false;
    const { x, y } = e.point, wrap = map.getContainer();
    const left = Math.min(x + 14, wrap.clientWidth - tip.offsetWidth - 8);
    const top = Math.min(y + 14, wrap.clientHeight - tip.offsetHeight - 8);
    tip.style.left = `${left}px`; tip.style.top = `${top}px`;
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

    map.on("load", async () => {
      const before = firstSymbolLayer();
      map.addSource("hexes", { type: "geojson", data: hexGeoJSON() });
      map.addLayer({ id: "hex-fill", type: "fill", source: "hexes",
        paint: { "fill-color": NONE, "fill-opacity": 0.82, "fill-antialias": false } }, before);
      map.addLayer({ id: "hex-line", type: "line", source: "hexes",
        paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0, 13, 0.6], "line-opacity": 0.7 } }, before);
      map.addLayer({ id: "hex-hover", type: "line", source: "hexes",
        paint: { "line-color": SEL_COLOR, "line-width": ["case", ["boolean", ["feature-state", "hover"], false], 1.5, 0] } });

      const [routes, grocery] = await Promise.all([
        fetch("data/routes.geojson").then((r) => r.json()),
        fetch("data/grocery.geojson").then((r) => r.json()),
      ]);
      map.addSource("routes", { type: "geojson", data: routes });
      map.addLayer({ id: "routes-bus", type: "line", source: "routes", filter: ["==", ["get", "mode"], "bus"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#3a3a3a", "line-opacity": 0.45,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2] } });
      map.addLayer({ id: "routes-lrt", type: "line", source: "routes", filter: ["==", ["get", "mode"], "lrt"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#191919", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 14, 5] } });

      map.addSource("grocery", { type: "geojson", data: grocery });
      map.addLayer({ id: "grocery", type: "circle", source: "grocery", layout: { visibility: "none" },
        paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 6], "circle-color": "#ffffff",
          "circle-stroke-color": "#191919", "circle-stroke-width": 1.5 } });

      map.addSource("ml", { type: "geojson", data: {
        type: "Feature", properties: {},
        geometry: { type: "MultiPolygon", coordinates: h3.cellsToMultiPolygon(mlCells, true) } } });
      map.addLayer({ id: "ml-outline", type: "line", source: "ml",
        paint: { "line-color": ML_COLOR, "line-width": 3 } });

      map.addSource("selected", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "selected", type: "line", source: "selected",
        paint: { "line-color": SEL_COLOR, "line-width": 2.5, "line-dasharray": [2, 1] } });

      wireInteractions();
      render();
      $("#loading").hidden = true;
    });
  }

  function wireInteractions() {
    map.on("mousemove", (e) => {
      const feats = map.queryRenderedFeatures(e.point, { layers: ["grocery", "routes-lrt", "routes-bus", "hex-fill"]
        .filter((l) => map.getLayoutProperty(l, "visibility") !== "none") });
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
        showTooltip(e, [el("div", { class: "v" }, fmt(v === undefined ? null : v, m)),
          el("div", { class: "l" }, m.label + (m.windowed ? ` · ${win.label}` : ""))]);
      }
      map.getCanvas().style.cursor = "pointer";
    });
    map.getCanvas().addEventListener("mouseleave", hideTooltip);
    map.on("click", "hex-fill", (e) => {
      const h = e.features[0].properties.h3;
      state.selected = state.selected === h ? null : h;
      map.getSource("selected").setData(state.selected ? {
        type: "Feature", properties: {},
        geometry: { type: "Polygon", coordinates: [h3.cellToBoundary(state.selected, true)] } }
        : { type: "FeatureCollection", features: [] });
      render();
    });
  }

  // ---- Boot ----------------------------------------------------------------
  buildControls();
  renderControls();
  loadHexes().then(initMap).catch((err) => {
    $("#loading").textContent = "Could not load data: " + err.message;
  });
})();
