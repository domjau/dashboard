/* Forecast Value Added (FVA) analytics – reads forecast_snapshot + v_series from Supabase. */
(() => {
"use strict";
const CFG = window.APP_CONFIG;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const mq = window.matchMedia("(max-width: 860px)");
const isMobile = () => mq.matches;

// ------------------------------------------------------------------ Model
const STEPS = [
  { name: "Statistical forecast", short: "Statistical", tiny: "Stat", who: "System model", color: "#8c96a8" },
  { name: "Baseline forecast", short: "Baseline", tiny: "Base", who: "Demand planner", color: "#7a600f" },
  { name: "+ Trials", short: "+ Trials", tiny: "+Trials", who: "Product / application team", color: "#a1b2ff" },
  { name: "+ Open opportunities", short: "+ Opportunities", tiny: "+Opps", who: "Key account / BD", color: "#e0bf3a" },
  { name: "Local sales forecast", short: "Local sales", tiny: "Sales", who: "Local sales team", color: "#d47969" },
  { name: "Consensus demand", short: "Consensus", tiny: "Cons.", who: "S&OP meeting", color: "#173630" },
];
const NS = STEPS.length;
const DIMS = [
  ["region", "Region"], ["country", "Country"], ["channel", "Channel"], ["species", "Species"],
  ["product_format", "Format"], ["product_name", "Product"], ["customer", "Customer"], ["demand_planner", "Demand planner"],
];
const DIM_LABEL = Object.fromEntries(DIMS);
// Dimensions that define the error level (product_code is the product key)
const GRAIN_DIMS = [["region", "Region"], ["country", "Country"], ["channel", "Channel"], ["species", "Species"],
  ["product_format", "Format"], ["product_code", "Product"], ["customer", "Customer"]];
const GRAIN_LABEL = Object.fromEntries(GRAIN_DIMS);
const LEVELS = [
  { name: "Product · Customer · Country", dims: ["product_code", "customer", "country"] },
  { name: "Product · Country", dims: ["product_code", "country"] },
  { name: "Product · Region", dims: ["product_code", "region"] },
  { name: "Product", dims: ["product_code"] },
  { name: "Species · Region", dims: ["species", "region"] },
  { name: "Species", dims: ["species"] },
  { name: "Channel", dims: ["channel"] },
  { name: "Region", dims: ["region"] },
  { name: "Total", dims: [] },
];
const BIAS_PROGRAM = "2026-07-01"; // first target month forecast after the sales bias initiative (sample data)

const S = {
  rows: [], months: [], filters: {}, lag: 1, from: null, to: null, bucket: "M",
  grain: ["product_code", "customer", "country"], metric: "acc", page: "leader",
  hmDim: "region", hier: ["region", "channel", "species", "product_name"], expanded: new Set(), vdStep: 4,
};
DIMS.forEach(([k]) => (S.filters[k] = new Set()));
// Cross-filter focus (Power BI-style): click a row, bar, cell or point to focus every other visual on it.
//  conds  – dimension filters from a clicked table row (src = visual that set them; that visual only highlights)
//  period – a time bucket from the trend chart or the step × month table
//  step   – a process step from the waterfall, step table or charts (highlights the step, drives the value-driver list)
S.focus = { conds: [], src: null, key: null, label: null, period: null, step: null };

// ------------------------------------------------------------------ Helpers
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const fmtN = v => (v == null || !isFinite(v) ? "–" : nf0.format(v));
const fmtKg = v => { const a = Math.abs(v); return a >= 1e6 ? String(+(v / 1e6).toFixed(a >= 1e7 ? 1 : 2)) + "M kg" : a >= 1e3 ? String(+(v / 1e3).toFixed(a >= 1e4 ? 0 : 1)) + "k kg" : fmtN(v) + " kg"; };
const pctS = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v * 100).toFixed(d) + "%");
const pp = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v >= 0 ? "+" : "−") + Math.abs(v * 100).toFixed(d) + " pp");
const signedPct = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v >= 0 ? "+" : "−") + Math.abs(v * 100).toFixed(d) + "%");
const mLabel = iso => { const d = new Date(iso + "T00:00:00Z"); return d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }) + " " + String(d.getUTCFullYear()).slice(2); };
const qLabel = iso => { const d = new Date(iso + "T00:00:00Z"); return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${String(d.getUTCFullYear()).slice(2)}`; };
const bucketOf = iso => (S.bucket === "Q" ? qLabel(iso) : iso);
const bucketLabel = b => (S.bucket === "Q" ? b : mLabel(b));
const recall = k => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
function toast(msg, kind = "") { const t = document.createElement("div"); t.className = "toast " + kind; t.innerHTML = msg; $("#toasts").appendChild(t); setTimeout(() => t.remove(), 5000); }

async function getAll(path, page = 1000) {
  let out = [], off = 0;
  for (;;) {
    const res = await fetch(`${CFG.supabaseUrl}/rest/v1/${path}${path.includes("?") ? "&" : "?"}limit=${page}&offset=${off}`, { headers: { apikey: CFG.supabaseKey } });
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    const chunk = await res.json();
    out = out.concat(chunk);
    if (chunk.length < page) return out;
    off += page;
  }
}

// ------------------------------------------------------------------ Metrics engine
// Sum forecasts and actuals to a grain (key function), then compute error measures per step.
function measure(rows, keyFn) {
  const g = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    let a = g.get(k);
    if (!a) { a = { A: 0, F: new Float64Array(NS) }; g.set(k, a); }
    a.A += r.A;
    for (let i = 0; i < NS; i++) a.F[i] += r.F[i];
  }
  let A = 0; const AE = new Float64Array(NS), SF = new Float64Array(NS);
  const up = new Array(NS).fill(0), dn = new Array(NS).fill(0), gain = new Array(NS).fill(0), loss = new Array(NS).fill(0);
  for (const a of g.values()) {
    A += a.A;
    const tol = 0.005 * Math.max(a.A, a.F[0], 1);
    for (let i = 0; i < NS; i++) {
      const e = Math.abs(a.F[i] - a.A); AE[i] += e; SF[i] += a.F[i];
      if (i) { const d = e - Math.abs(a.F[i - 1] - a.A); if (d < -tol) { up[i]++; gain[i] -= d; } else if (d > tol) { dn[i]++; loss[i] += d; } }
    }
  }
  const out = { A, n: g.size, acc: [], wmape: [], idx: [], bias: [], absErr: [...AE], up, dn, gain, loss };
  for (let i = 0; i < NS; i++) {
    const w = A ? AE[i] / A : null;
    out.wmape.push(w); out.acc.push(w == null ? null : Math.max(0, 1 - w));
    out.idx.push(A ? (SF[i] / A) * 100 : null); out.bias.push(A ? SF[i] / A - 1 : null);
  }
  return out;
}
const grainKey = dims => r => dims.map(d => r[d]).join("|") + "|" + bucketOf(r.period);
const union = (a, b) => [...new Set([...a, ...b])];

function scoped(opts = {}) {
  const lag = opts.lag ?? S.lag;
  return S.rows.filter(r => r.lag === lag && r.period >= S.from && r.period <= S.to && passes(r, opts.skipDim));
}
// Apply the cross-filter focus. `src` = the visual asking; it ignores the row filters it set itself.
function F(rows, src, { period = true } = {}) {
  const f = S.focus;
  const useC = f.conds.length && f.src !== src, useP = period && f.period;
  if (!useC && !useP) return rows;
  return rows.filter(r => {
    if (useC) for (const [d, v] of f.conds) if (r[d] !== v) return false;
    if (useP && bucketOf(r.period) !== f.period) return false;
    return true;
  });
}
const hasFocus = () => S.focus.conds.length > 0 || !!S.focus.period || !!S.focus.step;
function setFocus(patch) {
  Object.assign(S.focus, patch);
  if (patch.step) { S.vdStep = patch.step; const v = $("#vdStep"); if (v) v.value = patch.step; }
  renderFocusBar(); render();
}
function toggleConds(src, key, conds, label) {
  const f = S.focus;
  if (f.src === src && f.key === key) setFocus({ conds: [], src: null, key: null, label: null });
  else setFocus({ conds, src, key, label });
}
const toggleStep = i => setFocus({ step: S.focus.step === i ? null : i });
const togglePeriod = b => setFocus({ period: S.focus.period === b ? null : b });
function clearFocus() { setFocus({ conds: [], src: null, key: null, label: null, period: null, step: null }); }
function renderFocusBar() {
  const f = S.focus, bar = $("#focusbar");
  const chip = (k, txt) => `<span class="fchip"><span>${txt}</span><button data-k="${k}" aria-label="Remove">×</button></span>`;
  const parts = [];
  if (f.conds.length) parts.push(chip("conds", esc(f.label)));
  if (f.period) parts.push(chip("period", esc(bucketLabel(f.period))));
  if (f.step) parts.push(chip("step", `<i class="key" style="background:${STEPS[f.step].color}"></i>${esc(STEPS[f.step].short)}`));
  bar.hidden = !parts.length;
  bar.innerHTML = `<b>Cross-filter</b>${parts.join("")}<button class="linkbtn" id="focusClear">Clear</button><span class="hint">Click again to undo · Esc clears</span>`;
  $$(".fchip button", bar).forEach(b => b.addEventListener("click", () => setFocus(b.dataset.k === "conds" ? { conds: [], src: null, key: null, label: null } : { [b.dataset.k]: null })));
  const c = $("#focusClear"); if (c) c.addEventListener("click", clearFocus);
}
function bindClick(id, fn) { const c = chart(id); c.off("click"); c.on("click", fn); }
const dimOf = i => (S.focus.step && i !== S.focus.step ? 0.28 : 1);

function passes(r, skipDim) {
  for (const [k] of DIMS) { if (k === skipDim) continue; const f = S.filters[k]; if (f.size && !f.has(r[k])) return false; }
  return true;
}

// ------------------------------------------------------------------ Load
async function load() {
  const [series, snaps] = await Promise.all([
    getAll("v_series?select=*&order=product_code"),
    getAll("forecast_snapshot?select=product_code,customer,country,target_period,lag,actual_kg,stat_forecast_kg,baseline_kg,trials_kg,opportunities_kg,local_sales_kg,consensus_kg&order=id"),
  ]);
  const dim = new Map(series.map(s => [`${s.product_code}|${s.customer}|${s.country}`, s]));
  S.rows = snaps.map(x => {
    const d = dim.get(`${x.product_code}|${x.customer}|${x.country}`) || {};
    const b = +x.baseline_kg, t = +x.trials_kg, o = +x.opportunities_kg;
    return { ...d, period: x.target_period, lag: x.lag, A: +x.actual_kg,
      F: [+x.stat_forecast_kg, b, b + t, b + t + o, +x.local_sales_kg, +x.consensus_kg] };
  });
  S.months = [...new Set(S.rows.map(r => r.period))].sort();
  S.from = S.months[0]; S.to = S.months[S.months.length - 1];
  const el = $("#syncStatus"); el.className = "sync ok";
  el.querySelector("span").textContent = `Live · ${S.rows.length.toLocaleString()} snapshots · ${series.length} series`;
}

// ------------------------------------------------------------------ Slicers (same behaviour as the plan app)
let openSlicer = null;
function renderSlicers() {
  const active = DIMS.reduce((a, [k]) => a + (S.filters[k].size ? 1 : 0), 0);
  $("#filterCount").textContent = active || ""; const fc2 = $("#filterCount2"); if (fc2) fc2.textContent = active || "";
  $("#slicers").innerHTML = `<div class="sheet-h"><span class="grab"></span><b>Filters</b><button class="btn primary" id="filtersDone">Done</button></div>` +
    DIMS.map(([k, l]) => { const f = S.filters[k]; const t = f.size === 0 ? "All" : f.size === 1 ? [...f][0] : `${f.size} selected`;
      return `<div class="slicer" data-dim="${k}"><label>${l}</label><button class="slicer-btn ${f.size ? "active" : ""}" title="${esc(t)}">${esc(t)}</button></div>`; }).join("") +
    `<button class="linkbtn clear-all" id="clearAll">Clear all filters</button>`;
  $$(".slicer-btn").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); toggleSlicer(b.parentElement.dataset.dim); }));
  $("#clearAll").addEventListener("click", () => { DIMS.forEach(([k]) => S.filters[k].clear()); onChange(); });
  $("#filtersDone").addEventListener("click", e => { e.stopPropagation(); closeSheet(); });
}
function toggleSlicer(dim) {
  $$(".slicer-pop").forEach(p => p.remove());
  if (openSlicer === dim) { openSlicer = null; return; }
  openSlicer = dim;
  const all = [...new Set(S.rows.map(r => r[dim]))].sort();
  const avail = new Set(S.rows.filter(r => passes(r, dim)).map(r => r[dim]));
  const pop = document.createElement("div");
  pop.className = "slicer-pop";
  pop.innerHTML = `<input type="search" placeholder="Search"><div class="slicer-list">${all.map(v => `<label class="slicer-item ${avail.has(v) ? "" : "dim"}"><input type="checkbox" value="${esc(v)}" ${S.filters[dim].has(v) ? "checked" : ""}>${esc(v)}</label>`).join("")}</div>
    <div class="slicer-actions"><button class="linkbtn" data-a="all">Select all</button><button class="linkbtn" data-a="clear">Clear</button></div>`;
  $(`.slicer[data-dim="${dim}"]`).appendChild(pop);
  pop.addEventListener("click", e => e.stopPropagation());
  const q = $("input[type=search]", pop); if (!isMobile()) q.focus();
  q.addEventListener("input", () => $$(".slicer-item", pop).forEach(i => (i.style.display = i.textContent.toLowerCase().includes(q.value.toLowerCase()) ? "" : "none")));
  $$(".slicer-item input", pop).forEach(cb => cb.addEventListener("change", () => { cb.checked ? S.filters[dim].add(cb.value) : S.filters[dim].delete(cb.value); onChange(true); }));
  $$(".slicer-actions button", pop).forEach(b => b.addEventListener("click", () => {
    if (b.dataset.a === "clear") S.filters[dim].clear();
    else $$(".slicer-item", pop).filter(i => i.style.display !== "none" && !i.classList.contains("dim")).forEach(i => S.filters[dim].add(i.querySelector("input").value));
    onChange();
  }));
}
function closeSheet() { const fb = $("#filterBtn"); if (fb) fb.classList.remove("on"); $$(".slicer-pop").forEach(p => p.remove()); openSlicer = null; $("#slicers").classList.remove("open"); $("#sheetBackdrop").classList.remove("open"); renderSlicers(); }
document.addEventListener("click", () => { if (openSlicer) { $$(".slicer-pop").forEach(p => p.remove()); openSlicer = null; renderSlicers(); } });
function onChange(keepPop) {
  if (!keepPop) { $$(".slicer-pop").forEach(p => p.remove()); openSlicer = null; renderSlicers(); }
  else {
    const n = DIMS.reduce((a, [k]) => a + (S.filters[k].size ? 1 : 0), 0) || ""; $("#filterCount").textContent = n; const fc2 = $("#filterCount2"); if (fc2) fc2.textContent = n;
    DIMS.forEach(([k]) => { const b = $(`.slicer[data-dim="${k}"] .slicer-btn`); const f = S.filters[k]; b.textContent = f.size === 0 ? "All" : f.size === 1 ? [...f][0] : `${f.size} selected`; b.classList.toggle("active", f.size > 0); });
  }
  render();
}

// ------------------------------------------------------------------ Controls
function renderControls() {
  const opts = S.months.map(m => `<option value="${m}">${mLabel(m)}</option>`).join("");
  $("#fromM").innerHTML = opts; $("#toM").innerHTML = opts;
  $("#fromM").value = S.from; $("#toM").value = S.to;
  $("#levelPreset").innerHTML = LEVELS.map((l, i) => `<option value="${i}">${l.name}</option>`).join("") + `<option value="custom">Custom…</option>`;
  syncGrainUI();
  $("#hmDim").innerHTML = DIMS.filter(([k]) => !["product_name", "customer"].includes(k)).map(([k, l]) => `<option value="${k}">${l}</option>`).join("");
  $("#hmDim").value = S.hmDim;
  $("#vdStep").innerHTML = STEPS.slice(1).map((s, i) => `<option value="${i + 1}">${s.name} (${s.who})</option>`).join("");
  $("#vdStep").value = S.vdStep;
  renderHier();
}
function syncGrainUI() {
  const idx = LEVELS.findIndex(l => l.dims.length === S.grain.length && l.dims.every(d => S.grain.includes(d)));
  $("#levelPreset").value = idx >= 0 && !S.customLevel ? idx : "custom";
  $(".levelbox").classList.toggle("custom", idx < 0 || !!S.customLevel);
  $("#grainChips").innerHTML = GRAIN_DIMS.map(([k, l]) => `<button class="chip ${S.grain.includes(k) ? "on" : ""}" data-k="${k}" aria-pressed="${S.grain.includes(k)}">${l}</button>`).join("");
  $$("#grainChips .chip").forEach(c => c.addEventListener("click", () => {
    const k = c.dataset.k; S.grain = S.grain.includes(k) ? S.grain.filter(x => x !== k) : [...S.grain, k];
    syncGrainUI(); render();
  }));
}
const grainName = (dims = S.grain) => (dims.length ? dims.map(d => GRAIN_LABEL[d]).join(" · ") : "Total");
function renderHier() {
  const opts = (sel, i) => `<select data-i="${i}" aria-label="Drill level ${i + 1}"><option value="">–</option>${DIMS.map(([k, l]) => `<option value="${k}" ${sel === k ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  $("#hier").innerHTML = [0, 1, 2, 3].map(i => opts(S.hier[i], i)).join('<span class="arrow">›</span>');
  $$("#hier select").forEach(s => s.addEventListener("change", () => {
    const h = [0, 1, 2, 3].map(i => $(`#hier select[data-i="${i}"]`).value).filter(Boolean);
    S.hier = [...new Set(h)]; S.expanded.clear(); renderHier(); renderDrill();
  }));
}

// ------------------------------------------------------------------ Charts
const charts = {};
echarts.registerTheme("brand", { textStyle: { fontFamily: getComputedStyle(document.body).getPropertyValue("--font") || "sans-serif" } });
const chart = id => (charts[id] ||= echarts.init(document.getElementById(id), "brand", { renderer: "svg" }));
window.addEventListener("resize", () => Object.values(charts).forEach(c => c.resize()));
const axis = { axisLine: { lineStyle: { color: "#c9cfcb" } }, axisTick: { show: false }, axisLabel: { color: "#4a5250", fontSize: 11 }, splitLine: { lineStyle: { color: "#eef1ee" } } };
const tip = { backgroundColor: "#fff", borderColor: "#e4e8e5", textStyle: { color: "#0b0b0b", fontSize: 12 }, extraCssText: "box-shadow:0 4px 14px rgba(0,0,0,.12);border-radius:4px;", confine: true };
const legend = { top: 0, left: 0, itemWidth: 14, itemHeight: 3, icon: "rect", itemGap: 10, textStyle: { color: "#4a5250", fontSize: 12 } };

// ------------------------------------------------------------------ Leadership
function renderLeader() {
  const base = scoped();
  const rows = F(base, "kpi");
  const m = measure(rows, grainKey(S.grain));
  const fva = m.acc.map((a, i) => (i ? a - m.acc[i - 1] : null));
  const total = m.acc[NS - 1] - m.acc[0];
  let best = 1, worst = 1;
  for (let i = 1; i < NS; i++) { if (fva[i] > fva[best]) best = i; if (fva[i] < fva[worst]) worst = i; }
  // trend: first vs last 3 buckets
  const tb = trendData(F(base, "trend", { period: false }));
  const k = Math.min(3, Math.floor(tb.labels.length / 2));
  const avg = (arr, a, b) => { const v = arr.slice(a, b).filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const consAcc = tb.acc[NS - 1];
  const delta = k ? avg(consAcc, consAcc.length - k, consAcc.length) - avg(consAcc, 0, k) : null;
  const cls = v => (v == null ? "" : v >= 0 ? "up" : "down");
  const filtered = S.focus.conds.length || S.focus.period;
  $("#kpis").innerHTML = `
    <div class="kpi hero"><div class="lbl">Consensus accuracy</div><div class="val">${pctS(m.acc[NS - 1])}</div><div class="foot">Lag ${S.lag} · ${esc(grainName())}${filtered ? ' · <b class="focus-tag">cross-filtered</b>' : ""}</div></div>
    <div class="kpi"><div class="lbl">Value added vs statistical</div><div class="val ${cls(total)}">${pp(total)}</div><div class="foot">Statistical forecast ${pctS(m.acc[0])}</div></div>
    <div class="kpi"><div class="lbl">Forecast index</div><div class="val">${m.idx[NS - 1] == null ? "–" : m.idx[NS - 1].toFixed(0)}</div><div class="foot">${m.idx[NS - 1] > 100 ? "Over" : "Under"}-forecasting by ${pctS(Math.abs(m.bias[NS - 1]))}</div></div>
    <div class="kpi"><div class="lbl">Biggest gain · biggest loss</div><div class="val sm"><span class="${cls(fva[best])}">${esc(STEPS[best].short)} ${pp(fva[best])}</span></div><div class="foot">${fva[worst] < 0 ? `<span class="down">${esc(STEPS[worst].short)} ${pp(fva[worst])}</span>` : "No step lost accuracy"}</div></div>`;

  // ---- stair-step
  $("#stairSub").textContent = `Lag ${S.lag} · error measured at ${grainName()} × ${S.bucket === "Q" ? "quarter" : "month"} · ${fmtKg(m.A)} actual`;
  // waterfall: statistical accuracy, then each step moves it up (blue) or down (red), ending at consensus
  const catsM = ["Stat", ...STEPS.slice(1).map(x => x.tiny), "Final"];
  const label = (i) => (isMobile() ? catsM[i] : (i === 0 ? "Statistical" : i === NS ? "Final\nconsensus" : STEPS[i].short.replace(" ", "\n").replace("+\n", "+ ")));
  const inv = [], upB = [], dnB = [], ends = [];
  for (let i = 0; i <= NS; i++) {
    if (i === 0 || i === NS) { const v = m.acc[i === 0 ? 0 : NS - 1]; ends.push({ value: v, itemStyle: { color: i === 0 ? "#8c96a8" : "#173630", borderRadius: [3, 3, 0, 0] } }); inv.push("-"); upB.push("-"); dnB.push("-"); continue; }
    const f = fva[i], lo2 = Math.min(m.acc[i], m.acc[i - 1]);
    ends.push("-"); inv.push(lo2); upB.push(f >= 0 ? Math.max(f, 0.0004) : "-"); dnB.push(f < 0 ? Math.max(-f, 0.0004) : "-");
  }
  const lo = Math.min(...m.acc.filter(v => v != null)), hi = Math.max(...m.acc.filter(v => v != null));
  const yMin = Math.max(0, Math.floor((lo - Math.max(0.01, (hi - lo) * 0.6)) * 50) / 50);
  const yMax = Math.min(1, Math.ceil((hi + Math.max(0.006, (hi - lo) * 0.25)) * 100) / 100);
  const stepLbl = { show: true, fontSize: 11, formatter: p => pp(fva[p.dataIndex]) };
  chart("chStair").setOption({
    animationDuration: 300,
    grid: { left: 8, right: 8, top: 24, bottom: 4, containLabel: true },
    tooltip: { ...tip, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(0,0,0,.03)" } },
      formatter: ps => { const i = ps[0].dataIndex;
        if (i === 0) return `<b>Statistical forecast</b><br>Accuracy ${pctS(m.acc[0])}<br>Forecast index ${m.idx[0].toFixed(0)}`;
        if (i === NS) return `<b>Consensus demand</b><br>Accuracy ${pctS(m.acc[NS - 1])}<br>Total FVA ${pp(total)}`;
        return `<b>${STEPS[i].name}</b> <span style="color:#4a5250">· ${STEPS[i].who}</span><br>${fva[i] >= 0 ? "Improved" : "Worsened"} accuracy by <b style="color:${fva[i] >= 0 ? "#2e7d5b" : "#c0604f"}">${pp(fva[i])}</b><br>${pctS(m.acc[i - 1])} → ${pctS(m.acc[i])}<br>Forecast index ${m.idx[i - 1].toFixed(0)} → ${m.idx[i].toFixed(0)}<br><span style="color:#4a5250">Better in ${pctS(m.up[i] / m.n, 0)} of forecasts, worse in ${pctS(m.dn[i] / m.n, 0)}</span><br><i style="color:#7c8482">Click to focus on this step</i>`; } },
    xAxis: { type: "category", data: [...Array(NS + 1).keys()].map(label), ...axis, axisLabel: { ...axis.axisLabel, interval: 0 }, splitLine: { show: false } },
    yAxis: { type: "value", min: yMin, max: yMax, ...axis, axisLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: v => (v * 100).toFixed(0) + "%" } },
    series: [
      { type: "bar", stack: "w", data: inv, itemStyle: { color: "transparent" }, emphasis: { disabled: true }, barWidth: "56%" },
      { type: "bar", stack: "w", data: upB.map((v, i) => (v === "-" ? v : { value: v, itemStyle: { opacity: dimOf(i) } })), cursor: "pointer", itemStyle: { color: "#2e7d5b", borderRadius: 2 }, label: { ...stepLbl, position: "top", color: "#2e7d5b", fontWeight: 600 } },
      { type: "bar", stack: "w", data: dnB.map((v, i) => (v === "-" ? v : { value: v, itemStyle: { opacity: dimOf(i) } })), cursor: "pointer", itemStyle: { color: "#c0604f", borderRadius: 2 }, label: { ...stepLbl, position: "bottom", color: "#c0604f", fontWeight: 600 } },
      { type: "bar", stack: "w", data: ends, label: { show: true, position: "top", fontSize: 12, fontWeight: 600, color: "#0b0b0b", formatter: p => pctS(p.value) } },
    ],
  }, true);

  bindClick("chStair", p => { const i = p.dataIndex; if (i > 0 && i < NS) toggleStep(i); });

  // ---- step table
  $("#stepTable").innerHTML = `<table class="t"><thead><tr><th>Step · owner</th><th class="num">Accuracy</th><th class="num">FVA</th><th class="hl-col hide-m">Forecasts better / worse</th><th class="num">Index</th></tr></thead><tbody>
    ${STEPS.map((s, i) => `<tr class="${i ? "clickable" : ""} ${S.focus.step === i ? "sel" : ""}" data-step="${i}"><td><i class="key" style="background:${s.color}"></i>${esc(s.short)}<div class="who">${esc(s.who)}</div></td><td class="num">${pctS(m.acc[i])}</td>
      <td class="num ${i ? cls(fva[i]) : ""}">${i ? (fva[i] >= 0 ? "▲ " : "▼ ") + pp(fva[i]) : "–"}</td><td class="hide-m">${i ? hitBar(m, i) : '<span class="muted">starting point</span>'}</td><td class="num">${m.idx[i].toFixed(0)}</td></tr>`).join("")}
    <tr class="total"><td colspan="2">Total value added</td><td class="num ${cls(total)}">${pp(total)}</td><td class="hide-m"></td><td></td></tr></tbody></table>`;

  $$("#stepTable tr.clickable").forEach(tr => tr.addEventListener("click", () => toggleStep(+tr.dataset.step)));

  // ---- step x time
  renderStepTime(tb);
  // ---- trend
  renderTrend(tb);
  // ---- heatmap
  renderHeatmap(F(base, "heat"));
}
function hitBar(m, i) {
  const u = m.up[i] / m.n, d = m.dn[i] / m.n, z = 1 - u - d;
  return `<div class="hit" title="Better: ${pctS(u, 0)} · Unchanged: ${pctS(z, 0)} · Worse: ${pctS(d, 0)}"><span class="hb up" style="width:${u * 100}%"></span><span class="hb same" style="width:${z * 100}%"></span><span class="hb dn" style="width:${d * 100}%"></span></div><div class="hit-l"><span class="up">${pctS(u, 0)}</span><span class="down">${pctS(d, 0)}</span></div>`;
}
// How often does each step help? share of forecast cells better / worse, and kg of error removed / added
function renderHitChart(m) {
  const idx = [...Array(NS - 1).keys()].map(i => i + 1).reverse();
  const names = idx.map(i => (isMobile() ? STEPS[i].tiny : STEPS[i].short));
  $("#hitSub").textContent = `${fmtN(m.n)} forecasts at ${grainName()} × ${S.bucket === "Q" ? "quarter" : "month"}. Unchanged forecasts left out.`;
  chart("chHit").setOption({
    animationDuration: 300,
    grid: { left: 8, right: 36, top: 30, bottom: 4, containLabel: true },
    legend: { ...legend, icon: "roundRect", itemHeight: 10, data: ["Worse", "Better"] },
    tooltip: { ...tip, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(0,0,0,.03)" } },
      formatter: ps => { const i = idx[ps[0].dataIndex];
        return `<b>${STEPS[i].name}</b><br><span style="color:#2e7d5b">Better: ${pctS(m.up[i] / m.n, 0)} of forecasts, −${fmtKg(m.gain[i])} error</span><br><span style="color:#c0604f">Worse: ${pctS(m.dn[i] / m.n, 0)} of forecasts, +${fmtKg(m.loss[i])} error</span><br>Unchanged: ${pctS(1 - (m.up[i] + m.dn[i]) / m.n, 0)}<br>Net FVA <b>${pp(m.acc[i] - m.acc[i - 1])}</b>`; } },
    xAxis: { type: "value", ...axis, axisLabel: { ...axis.axisLabel, formatter: v => Math.abs(v * 100).toFixed(0) + "%" } },
    yAxis: { type: "category", data: names, ...axis, axisLine: { show: false } },
    series: [
      { name: "Worse", type: "bar", stack: "h", barWidth: "55%", data: idx.map(i => ({ value: -m.dn[i] / m.n, itemStyle: { opacity: dimOf(i) } })), cursor: "pointer", itemStyle: { color: "#c0604f", borderRadius: [2, 0, 0, 2] },
        label: { show: true, position: "left", color: "#c0604f", fontSize: 11, formatter: p => (p.value ? pctS(-p.value, 0) : "") } },
      { name: "Better", type: "bar", stack: "h", data: idx.map(i => ({ value: m.up[i] / m.n, itemStyle: { opacity: dimOf(i) } })), cursor: "pointer", itemStyle: { color: "#2e7d5b", borderRadius: [0, 2, 2, 0] },
        label: { show: true, position: "right", color: "#2e7d5b", fontSize: 11, formatter: p => (p.value ? pctS(p.value, 0) : "") } },
    ],
  }, true);
  bindClick("chHit", p => toggleStep(idx[p.dataIndex]));
}
// FVA of each step in each month/quarter: where and when did a step help or hurt?
function renderStepTime(tb) {
  const P = S.focus.period;
  const head = `<tr><th>Step</th>${tb.labels.map((l, j) => `<th class="num clickable ${tb.keys[j] === P ? "selcol" : ""}" data-b="${tb.keys[j]}" title="Focus on ${esc(l)}">${esc(l)}</th>`).join("")}<th class="num" title="Number of time buckets in which the step improved accuracy">Helped</th></tr>`;
  const n = tb.labels.length;
  const row = (i) => {
    let pos = 0, cnt = 0;
    const cells = tb.labels.map((l, j) => { const a = tb.acc[i][j], b = tb.acc[i - 1][j]; if (a == null || b == null) return `<td class="num">–</td>`;
      const f = a - b; cnt++; if (f > 0.0005) pos++; const c = divColor(f, 0.03);
      return `<td class="num hm clickable ${tb.keys[j] === P ? "selcol" : ""}" data-b="${tb.keys[j]}" data-step="${i}" style="background:${c.bg};color:${c.fg}" title="${esc(STEPS[i].name)} · ${esc(l)}: ${pp(f)} (${pctS(b)} → ${pctS(a)}). Click to focus.">${(f >= 0 ? "+" : "−") + Math.abs(f * 100).toFixed(1)}</td>`; }).join("");
    return `<tr class="${S.focus.step === i ? "sel" : ""}"><td class="clickable" data-step="${i}"><i class="key" style="background:${STEPS[i].color}"></i>${esc(isMobile() ? STEPS[i].tiny : STEPS[i].short)}</td>${cells}<td class="num">${pos}/${cnt}</td></tr>`;
  };
  const tot = tb.labels.map((l, j) => { const f = tb.acc[NS - 1][j] - tb.acc[0][j]; const c = divColor(f, 0.06);
    return `<td class="num hm strong clickable ${tb.keys[j] === P ? "selcol" : ""}" data-b="${tb.keys[j]}" style="background:${c.bg};color:${c.fg}">${(f >= 0 ? "+" : "−") + Math.abs(f * 100).toFixed(1)}</td>`; }).join("");
  const totPos = tb.labels.filter((_, j) => tb.acc[NS - 1][j] - tb.acc[0][j] > 0.0005).length;
  $("#stepTime").innerHTML = `<table class="t heat steptime"><thead>${head}</thead><tbody>${[...Array(NS - 1).keys()].map(i => row(i + 1)).join("")}
    <tr class="total"><td>Total (consensus vs stat)</td>${tot}<td class="num">${totPos}/${n}</td></tr></tbody></table>`;
  $$("#stepTime .clickable").forEach(el => el.addEventListener("click", () => {
    const b = el.dataset.b || null, st = el.dataset.step ? +el.dataset.step : null;
    if (b && st) { const same = S.focus.period === b && S.focus.step === st; setFocus({ period: same ? null : b, step: same ? null : st }); }
    else if (b) togglePeriod(b); else if (st) toggleStep(st);
  }));
}
function trendData(rows) {
  const byB = new Map();
  for (const r of rows) { const b = bucketOf(r.period); (byB.get(b) || byB.set(b, []).get(b)).push(r); }
  const keys = [...byB.keys()].sort((a, b) => (S.bucket === "Q" ? a.slice(3) + a[1] > b.slice(3) + b[1] ? 1 : -1 : a < b ? -1 : 1));
  const per = keys.map(k => measure(byB.get(k), grainKey(S.grain)));
  return { keys, labels: keys.map(bucketLabel), acc: STEPS.map((_, i) => per.map(p => p.acc[i])), idx: STEPS.map((_, i) => per.map(p => p.idx[i])), bias: STEPS.map((_, i) => per.map(p => p.bias[i])) };
}
function renderTrend(tb) {
  const met = S.metric;
  const data = met === "fva" ? tb.acc.map((arr, i) => arr.map((v, j) => (i && v != null && tb.acc[i - 1][j] != null ? v - tb.acc[i - 1][j] : null))) : tb[met];
  const fmt = met === "acc" ? v => pctS(v) : met === "idx" ? v => v.toFixed(0) : met === "fva" ? v => pp(v) : v => signedPct(v);
  $("#trendSub").textContent = met === "acc" ? "Higher is better" : met === "idx" ? "100 = no bias, above 100 = over-forecasting" : met === "fva" ? "Above 0 = the step improved the forecast, below 0 = it made it worse" : "0% = no bias";
  const progIdx = tb.keys.findIndex(k => (S.bucket === "Q" ? false : k === BIAS_PROGRAM));
  chart("chTrend").setOption({
    animationDuration: 300,
    grid: { left: 8, right: isMobile() ? 12 : 118, top: isMobile() ? 64 : 40, bottom: 4, containLabel: true },
    legend: { ...legend, data: STEPS.slice(met === "fva" ? 1 : 0).map(s => s.name) },
    tooltip: { ...tip, trigger: "axis", valueFormatter: v => (v == null ? "–" : fmt(v)) },
    xAxis: { type: "category", data: tb.labels, boundaryGap: true, ...axis, splitLine: { show: false } },
    yAxis: { type: "value", scale: true, ...axis, axisLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: v => (met === "idx" ? v.toFixed(0) : met === "fva" ? (v > 0 ? "+" : "") + (v * 100).toFixed(0) + " pp" : (v * 100).toFixed(0) + "%") } },
    series: STEPS.map((s, i) => ({
      name: s.name, type: "line", data: data[i], symbol: "circle", symbolSize: i === 0 || i === NS - 1 ? 7 : 5,
      lineStyle: { width: S.focus.step === i ? 3.5 : i === 0 || i === NS - 1 ? 2.5 : 1.5, color: s.color, opacity: S.focus.step && S.focus.step !== i ? 0.25 : 1 },
      itemStyle: { color: s.color, opacity: S.focus.step && S.focus.step !== i ? 0.25 : 1 },
      emphasis: { focus: "series" },
      ...(i === NS - 1 ? { markLine: { silent: true, symbol: "none", lineStyle: { color: "#7c8482", type: "solid", width: 1 },
        label: { color: "#4a5250", fontSize: 11, formatter: "{b}" },
        data: [
          ...(met !== "acc" ? [{ name: met === "idx" ? "No bias (100)" : met === "fva" ? "No value added" : "No bias", yAxis: met === "idx" ? 100 : 0, label: { position: "insideEndTop" } }] : []),
          ...(progIdx > 0 ? [{ name: "Sales bias programme", xAxis: tb.labels[progIdx], label: { position: "insideEndTop" } }] : []),
        ] },
        ...(S.focus.period && tb.keys.includes(S.focus.period) ? { markArea: { silent: true, itemStyle: { color: "rgba(191,230,196,.45)" },
          data: [[{ xAxis: tb.labels[tb.keys.indexOf(S.focus.period)] }, { xAxis: tb.labels[tb.keys.indexOf(S.focus.period)] }]] } } : {}) } : {}),
    })).map((s, i) => (i === NS - 1 || i === 0 ? { ...s, data: s.data.map((v, j) => (j === s.data.length - 1 && !isMobile() ? { value: v, label: { show: true, position: "right", formatter: p => `${STEPS[i].short} ${fmt(p.value)}`, color: "#0b0b0b", fontSize: 11 } } : v)) } : s)),
  }, true);
  const c = chart("chTrend");
  if (!c.__wired) {
    c.__wired = true;
    c.getZr().on("click", e => {
      const pt = [e.offsetX, e.offsetY];
      if (!c.containPixel("grid", pt)) return;
      const j = Math.round(c.convertFromPixel({ xAxisIndex: 0 }, pt[0]));
      const keys = c.__keys || [];
      if (keys[j]) togglePeriod(keys[j]);
    });
  }
  c.__keys = tb.keys;
}
function divColor(v, scale = 0.05) {
  const t = Math.max(-1, Math.min(1, v / scale));
  const mix = (a, b, k) => a.map((x, i) => Math.round(x + (b[i] - x) * k));
  const N = [246, 247, 246], c = t >= 0 ? (t < 0.5 ? mix(N, [191, 230, 196], t * 2) : mix([191, 230, 196], [23, 54, 48], (t - 0.5) * 2)) : (t > -0.5 ? mix(N, [246, 214, 207], -t * 2) : mix([246, 214, 207], [212, 121, 105], (-t - 0.5) * 2));
  return { bg: `rgb(${c})`, fg: t > 0.5 ? "#fff" : "#0b0b0b" };
}
function renderHeatmap(rows) {
  const dim = S.hmDim;
  const vals = [...new Set(rows.map(r => r[dim]))].sort();
  const g = union(S.grain, [dim]);
  const data = vals.map(v => { const sub = rows.filter(r => r[dim] === v); const m = measure(sub, grainKey(g)); return { v, m }; }).sort((a, b) => b.m.A - a.m.A);
  const head = `<tr><th>${esc(DIM_LABEL[dim])}</th><th class="num">Actual</th><th class="num">Statistical<br><span class="muted">accuracy</span></th>${STEPS.slice(1).map(s => `<th class="num">${esc(s.short)}<br><span class="muted">FVA</span></th>`).join("")}<th class="num">Total FVA</th><th class="num">Consensus<br><span class="muted">accuracy</span></th><th class="num">Index</th></tr>`;
  const body = data.map(({ v, m }) => {
    const cells = STEPS.slice(1).map((_, j) => { const i = j + 1; const f = m.acc[i] - m.acc[i - 1]; const c = divColor(f, 0.04);
      return `<td class="num hm ${S.focus.step === i ? "selcol" : ""}" data-step="${i}" style="background:${c.bg};color:${c.fg}" title="${esc(v)} · ${esc(STEPS[i].name)}: ${pp(f)}. Click to focus.">${pp(f)}</td>`; }).join("");
    const tot = m.acc[NS - 1] - m.acc[0]; const ct = divColor(tot, 0.08);
    const key = dim + "=" + v;
    return `<tr class="clickable ${S.focus.src === "heat" && S.focus.key === key ? "sel" : ""}" data-v="${esc(v)}"><td>${esc(v)}</td><td class="num">${fmtKg(m.A)}</td><td class="num">${pctS(m.acc[0])}</td>${cells}<td class="num hm strong" style="background:${ct.bg};color:${ct.fg}">${pp(tot)}</td><td class="num">${pctS(m.acc[NS - 1])}</td><td class="num">${m.idx[NS - 1].toFixed(0)}</td></tr>`;
  }).join("");
  $("#heatmap").innerHTML = `<table class="t heat"><thead>${head}</thead><tbody>${body}</tbody></table>`;
  $$("#heatmap tr.clickable").forEach(tr => tr.addEventListener("click", e => {
    const v = tr.dataset.v, key = dim + "=" + v, td = e.target.closest("td[data-step]");
    if (td && S.focus.src === "heat" && S.focus.key === key) { toggleStep(+td.dataset.step); return; }
    if (td) setFocus({ conds: [[dim, v]], src: "heat", key, label: `${DIM_LABEL[dim]}: ${v}`, step: +td.dataset.step });
    else toggleConds("heat", key, [[dim, v]], `${DIM_LABEL[dim]}: ${v}`);
  }));
}

// ------------------------------------------------------------------ Deep-dive
function renderDeep() {
  const base = scoped();
  const rows = F(base, "deep");
  // levels
  const lv = LEVELS.map(l => ({ l, m: measure(rows, grainKey(l.dims)) }));
  const curIdx = LEVELS.findIndex(l => l.dims.length === S.grain.length && l.dims.every(d => S.grain.includes(d)));
  chart("chLevels").setOption({
    animationDuration: 300,
    grid: { left: 8, right: 16, top: isMobile() ? 64 : 62, bottom: 4, containLabel: true },
    legend: { ...legend, data: STEPS.map(s => s.name), selected: Object.fromEntries(STEPS.map((s, i) => [s.name, [0, 1, 4, 5].includes(i)])) },
    tooltip: { ...tip, trigger: "axis", valueFormatter: v => pctS(v) },
    xAxis: { type: "category", data: LEVELS.map(l => l.name.replace(/ · /g, "·\n")), ...axis, axisLabel: { ...axis.axisLabel, interval: 0, fontSize: 10 }, splitLine: { show: false } },
    yAxis: { type: "value", scale: true, ...axis, axisLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: v => (v * 100).toFixed(0) + "%" } },
    series: STEPS.map((s, i) => ({ name: s.name, type: "line", data: lv.map(x => x.m.acc[i]), symbol: "circle", symbolSize: 6,
      lineStyle: { width: i === 0 || i === NS - 1 ? 2.5 : 1.5, color: s.color }, itemStyle: { color: s.color },
      ...(i === NS - 1 && curIdx >= 0 ? { markLine: { silent: true, symbol: "none", lineStyle: { color: "#0b0b0b", width: 1 }, label: { formatter: "Selected level", color: "#0b0b0b", fontSize: 11, position: "insideEndTop" }, data: [{ xAxis: curIdx }] } } : {}) })),
  }, true);
  // lags
  const lagM = [1, 2, 3].map(l => measure(F(scoped({ lag: l }), "deep"), grainKey(S.grain)));
  const lagColors = ["#173630", "#5f9a83", "#bfe6c4"];
  chart("chLags").setOption({
    animationDuration: 300,
    grid: { left: 8, right: 8, top: 34, bottom: 4, containLabel: true },
    legend: { ...legend, icon: "roundRect", itemHeight: 10, data: ["Lag 1", "Lag 2", "Lag 3"] },
    tooltip: { ...tip, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(0,0,0,.03)" } }, valueFormatter: v => pctS(v) },
    xAxis: { type: "category", data: STEPS.map(s => isMobile() ? s.tiny : s.short.replace(" ", "\n").replace("+\n", "+ ")), ...axis, axisLabel: { ...axis.axisLabel, interval: 0 }, splitLine: { show: false } },
    yAxis: { type: "value", scale: true, ...axis, axisLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: v => (v * 100).toFixed(0) + "%" } },
    series: [0, 1, 2].map(j => ({ name: `Lag ${j + 1}`, type: "bar", barGap: "10%", data: lagM[j].acc, itemStyle: { color: lagColors[j], borderRadius: [2, 2, 0, 0] } })),
  }, true);
  bindClick("chLevels", p => { const l = LEVELS[p.dataIndex]; if (l) { S.grain = [...l.dims]; syncGrainUI(); render(); } });
  bindClick("chLags", p => { S.lag = p.seriesIndex + 1; $$(".lagseg button").forEach(x => x.classList.toggle("on", +x.dataset.v === S.lag)); render(); });
  renderDrill(F(base, "drill"));
  renderValueDrivers(F(base, "vd"));
}
function renderDrill(rows = F(scoped(), "drill")) {
  const H = S.hier;
  if (!H.length) { $("#drill").innerHTML = `<div class="empty">Pick at least one drill level.</div>`; return; }
  const out = [];
  const total = measure(rows, grainKey(S.grain));
  out.push({ depth: -1, label: "Total", m: total, path: "" });
  const walk = (subset, depth, path, pathDims) => {
    const dim = H[depth];
    const groups = new Map();
    for (const r of subset) (groups.get(r[dim]) || groups.set(r[dim], []).get(r[dim])).push(r);
    const nodes = [...groups.entries()].map(([v, rs]) => ({ v, rs, m: measure(rs, grainKey(union(S.grain, [...pathDims, dim].map(d => (d === "product_name" ? "product_code" : d)).filter(d => d !== "demand_planner")))) }))
      .sort((a, b) => b.m.A - a.m.A);
    for (const n of nodes) {
      const p = path + "\u0001" + n.v;
      out.push({ depth, label: n.v, m: n.m, path: p, canExpand: depth < H.length - 1, dim });
      if (S.expanded.has(p) && depth < H.length - 1) walk(n.rs, depth + 1, p, [...pathDims, dim]);
    }
  };
  walk(rows, 0, "", []);
  const cls = v => (v == null ? "" : v >= 0 ? "up" : "down");
  $("#drill").innerHTML = `<table class="t drill"><thead><tr><th>${H.map(h => esc(DIM_LABEL[h])).join(" › ")}</th><th class="num">Actual</th>${STEPS.map(s => `<th class="num"><i class="key" style="background:${s.color}"></i>${esc(s.short)}</th>`).join("")}<th class="num">Total FVA</th><th class="num">Index</th></tr></thead><tbody>
    ${out.map(n => { const tot = n.m.acc[NS - 1] - n.m.acc[0]; const ct = divColor(tot, 0.08);
      const sel = S.focus.src === "drill" && S.focus.key === n.path;
      return `<tr class="${n.depth < 0 ? "total" : ""} clickable ${sel ? "sel" : ""}" data-p="${esc(n.path)}" data-d="${n.depth}"><td style="padding-left:${10 + Math.max(0, n.depth) * 18}px">${n.canExpand ? `<button class="tw" data-p="${esc(n.path)}" aria-expanded="${S.expanded.has(n.path)}">${S.expanded.has(n.path) ? "▾" : "▸"}</button>` : n.depth >= 0 ? '<span class="tw-sp"></span>' : ""}${esc(n.label)}</td>
      <td class="num">${fmtKg(n.m.A)}</td>${n.m.acc.map((a, i) => `<td class="num ${i && a - n.m.acc[i - 1] < -0.005 ? "down" : ""}" title="${i ? "FVA " + pp(a - n.m.acc[i - 1]) : ""}">${pctS(a)}</td>`).join("")}
      <td class="num hm strong" style="background:${ct.bg};color:${ct.fg}">${pp(tot)}</td><td class="num">${n.m.idx[NS - 1].toFixed(0)}</td></tr>`; }).join("")}
    </tbody></table>`;
  $$("#drill .tw").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); const p = b.dataset.p; S.expanded.has(p) ? S.expanded.delete(p) : S.expanded.add(p); renderDrill(); }));
  $$("#drill tr.clickable").forEach(tr => tr.addEventListener("click", () => {
    const d = +tr.dataset.d, p = tr.dataset.p;
    if (d < 0) { setFocus({ conds: [], src: null, key: null, label: null }); return; }
    const vals = p.split("\u0001").slice(1);
    const conds = H.slice(0, d + 1).map((h, i) => [h, vals[i]]);
    toggleConds("drill", p, conds, conds.map(([h, v]) => `${DIM_LABEL[h]}: ${v}`).join(" › "));
  }));
}
function renderValueDrivers(rows) {
  const i = S.vdStep;
  const ser = new Map();
  for (const r of rows) {
    const k = `${r.product_code}|${r.customer}|${r.country}`;
    let s = ser.get(k); if (!s) { s = { r, buckets: new Map() }; ser.set(k, s); }
    const b = bucketOf(r.period); let a = s.buckets.get(b); if (!a) { a = { A: 0, P: 0, C: 0 }; s.buckets.set(b, a); }
    a.A += r.A; a.P += r.F[i - 1]; a.C += r.F[i];
  }
  const list = [...ser.values()].map(s => { let A = 0, eP = 0, eC = 0; for (const a of s.buckets.values()) { A += a.A; eP += Math.abs(a.P - a.A); eC += Math.abs(a.C - a.A); } return { r: s.r, A, eP, eC, d: eC - eP }; });
  const table = arr => `<table class="t"><thead><tr><th>Product</th><th>Customer</th><th>Country</th><th class="num">Actual</th><th class="num">Error change</th><th class="num">FVA</th></tr></thead><tbody>
    ${arr.map(x => { const key = `${x.r.product_name}|${x.r.customer}|${x.r.country}`; return `<tr class="clickable ${S.focus.src === "vd" && S.focus.key === key ? "sel" : ""}" data-k="${esc(key)}" title="${esc(x.r.demand_planner)} · ${esc(x.r.channel)}. Click to focus."><td>${esc(x.r.product_name)}</td><td>${esc(x.r.customer)}</td><td>${esc(x.r.country)}</td><td class="num">${fmtKg(x.A)}</td>
      <td class="num ${x.d <= 0 ? "up" : "down"}">${x.d <= 0 ? "−" : "+"}${fmtKg(Math.abs(x.d))}</td><td class="num ${x.d <= 0 ? "up" : "down"}">${pp(x.A ? -x.d / x.A : null)}</td></tr>`; }).join("") || `<tr><td colspan="6" class="empty">Nothing in scope.</td></tr>`}</tbody></table>`;
  $("#vdAdd").innerHTML = table(list.filter(x => x.d < 0).sort((a, b) => a.d - b.d).slice(0, 8));
  $("#vdDestroy").innerHTML = table(list.filter(x => x.d > 0).sort((a, b) => b.d - a.d).slice(0, 8));
  $$("#vdAdd tr.clickable, #vdDestroy tr.clickable").forEach(tr => tr.addEventListener("click", () => {
    const [pn, cu, co] = tr.dataset.k.split("|");
    toggleConds("vd", tr.dataset.k, [["product_name", pn], ["customer", cu], ["country", co]], `${pn} · ${cu} · ${co}`);
  }));
}

// ------------------------------------------------------------------ Method
function renderMethod() {
  $("#process").innerHTML = STEPS.map((s, i) => `<div class="pstep"><div class="pnum" style="background:${s.color}">${i + 1}</div><div><b>${esc(s.name)}</b><span>${esc(s.who)}</span><span class="muted">${[
    "Statistical model run on cleansed history",
    "Planner corrects outliers, seasonality and known one-offs",
    "Adds incremental volume from customer trials",
    "Adds weighted pipeline of open opportunities",
    "Local sales team's full view including customer insight",
    "Agreed demand after the S&OP consensus meeting",
  ][i]}</span></div></div>`).join('<div class="parrow">→</div>');
}

// ------------------------------------------------------------------ Page / render
function showPage(p) {
  if (S.page !== p && isMobile()) window.scrollTo(0, 0);
  S.page = p;
  $$(".page").forEach(x => x.classList.toggle("active", x.id === "page-" + p));
  $$(".navbtn[data-page]").forEach(x => x.classList.toggle("active", x.dataset.page === p));
  $$("#pageTabs > button").forEach(x => x.classList.toggle("on", x.dataset.page === p));
  render();
}
function render() {
  if (!S.rows.length) return;
  if ((S.focus.conds.length || S.focus.period) && !F(scoped(), "none").length) {
    Object.assign(S.focus, { conds: [], src: null, key: null, label: null, period: null });
    toast("Cross-filter cleared: nothing matches the current filters.");
    renderFocusBar();
  }
  if (S.page === "leader") renderLeader();
  else if (S.page === "deep") renderDeep();
  else renderMethod();
  requestAnimationFrame(() => Object.values(charts).forEach(c => c.resize()));
}

function wire() {
  $$(".navbtn[data-page], #pageTabs > button").forEach(b => b.addEventListener("click", () => showPage(b.dataset.page)));
  $$(".lagseg button").forEach(b => b.addEventListener("click", () => { S.lag = +b.dataset.v; $$(".lagseg button").forEach(x => x.classList.toggle("on", +x.dataset.v === S.lag)); render(); }));
  $$("#bucketSeg button").forEach(b => b.addEventListener("click", () => { S.bucket = b.dataset.v; S.focus.period = null; renderFocusBar(); $$("#bucketSeg button").forEach(x => x.classList.toggle("on", x === b)); render(); }));
  $$("#metricSeg button").forEach(b => b.addEventListener("click", () => { S.metric = b.dataset.v; $$("#metricSeg button").forEach(x => x.classList.toggle("on", x === b)); renderLeader(); }));
  $("#fromM").addEventListener("change", e => { S.from = e.target.value; if (S.to < S.from) { S.to = S.from; $("#toM").value = S.to; } render(); });
  $("#toM").addEventListener("change", e => { S.to = e.target.value; if (S.from > S.to) { S.from = S.to; $("#fromM").value = S.from; } render(); });
  $("#levelPreset").addEventListener("change", e => {
    S.customLevel = e.target.value === "custom";
    if (!S.customLevel) { S.grain = [...LEVELS[+e.target.value].dims]; render(); }
    syncGrainUI();
  });
  $("#filterBtn").addEventListener("click", e => { e.stopPropagation(); const o = !$("#slicers").classList.contains("open"); $("#slicers").classList.toggle("open", o); $("#filterBtn").classList.toggle("on", o); });
  $("#hmDim").addEventListener("change", e => { S.hmDim = e.target.value; renderHeatmap(F(scoped(), "heat")); });
  $("#vdStep").addEventListener("change", e => { S.vdStep = +e.target.value; renderValueDrivers(F(scoped(), "vd")); });
  $("#filterToggle").addEventListener("click", e => { e.stopPropagation(); $("#slicers").classList.add("open"); $("#sheetBackdrop").classList.add("open"); });
  $("#sheetBackdrop").addEventListener("click", closeSheet);
  $("#slicers").addEventListener("click", e => e.stopPropagation());
  document.addEventListener("keydown", e => { if (e.key !== "Escape") return; if ($("#slicers").classList.contains("open")) closeSheet(); else if (hasFocus()) clearFocus(); });
  mq.addEventListener("change", () => { closeSheet(); render(); });
}
async function boot() {
  wire();
  try { await load(); }
  catch (e) {
    $("#syncStatus").className = "sync err"; $("#syncStatus span").textContent = "Connection failed";
    $("#loading").innerHTML = `<div style="max-width:440px;text-align:center"><b>Could not reach Supabase.</b><br>${esc(e.message)}</div>`;
    return;
  }
  renderSlicers(); renderControls(); renderMethod();
  showPage(recall("fva.page") && ["leader", "deep", "method"].includes(recall("fva.page")) ? recall("fva.page") : "leader");
  $$(".navbtn[data-page], #pageTabs > button").forEach(b => b.addEventListener("click", () => store("fva.page", b.dataset.page)));
  $("#loading").classList.add("hide");
}
boot();
})();
