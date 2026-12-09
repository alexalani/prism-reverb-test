// Prism Reverb: the page. Step 2 of the notebook is the controls, step 4 is /api, steps 6-8 are dsp.js.
import * as D from "./dsp.js";

const $ = id => document.getElementById(id);
const C = { tile: "#252423", rule: "#4e4d4c", muted: "#bebdbc", text: "#e8e7e6", emph: "#fbfaf9",
            accent: "#00bbff", quantum: "#c58cff", bad: "#ff6050" };
const MAX_SECONDS = 60;   // longer files are cut to the first minute, to keep the browser quick

const STACK = ["style", "layers", "incoming_rays", "reflectance", "interaction"];
const REVERB = ["angle_deg", "quantum", "gap_ms", "decay_s", "damping", "width", "predelay_ms", "mix", "seed"];
const UNITS = { angle_deg: "°", quantum: "%", gap_ms: " ms", decay_s: " s", damping: "%", width: "%", predelay_ms: " ms", mix: "%" };

const state = { lut: null, fixedData: null, stack: null, jobId: null, engine: null, source: "", audio: null, curve: "R", platform: "v1", urls: [] };
const ENGINES = { v1: "entanglement-shader-v1", v2: "entanglement-shader-staging" };

// ---------- controls ----------
function readouts() {
  for (const id of [...STACK, ...REVERB]) {
    const el = $(id), out = el.parentElement.querySelector("span:last-child");
    if (out && el.type === "range") out.textContent = el.value + (UNITS[id] || "");
  }
}
const stackParams = () => ({ style: $("style").value, layers: +$("layers").value, incoming_rays: +$("incoming_rays").value,
                             reflectance: +$("reflectance").value, interaction: +$("interaction").value, resolution: 60 });
const reverbSettings = () => Object.fromEntries([["curve", state.curve], ...REVERB.map(id => [id, +$(id).value])]);
const setStatus = (id, text, bad = false) => { $(id).textContent = text; $(id).classList.toggle("bad", bad); };

function setPlatform(v) {
  state.platform = v;
  for (const b of $("platform").children) b.classList.toggle("on", b.dataset.v === v);
  $("run").textContent = `Run on Atlas ${v.toUpperCase()} (about 1 min)`;
}

function setCurve(v) {
  state.curve = v;
  for (const b of $("curve").children) b.classList.toggle("on", b.dataset.v === v);
}

// ---------- presets (the notebook's step 10 files) ----------
function applyPreset(p, label) {
  if (p.lut) { state.lut = p.lut; state.fixedData = null; }
  else if (p.data) { state.lut = null; state.fixedData = p.data; }
  else throw new Error("this file has no engine data (lut or data)");
  const ep = p.engine?.params || {};
  for (const k of STACK) if (ep[k] != null && $(k)) $(k).value = ep[k];
  state.stack = ep; state.jobId = p.engine?.job_id || null; state.engine = p.engine?.id || null;
  const r = p.reverb || {};
  if (r.curve) setCurve(r.curve);
  for (const k of REVERB) if (r[k] != null) $(k).value = r[k];
  $("angle_deg").disabled = !state.lut;
  state.source = label;
  readouts();
  rebuild();
}

function presetFromState() {
  const s = reverbSettings();
  return {
    name: `${$("style").value} · ${$("layers").value} layers · ${$("incoming_rays").value} rays · reflectance ${$("reflectance").value} · interaction ${$("interaction").value}`,
    engine: { id: state.engine || ENGINES[state.platform], params: state.stack || stackParams(), job_id: state.jobId },
    lut: state.lut,
    data: currentData(),
    reverb: s,
    dsp: { nfft: D.NFFT, hop: D.HOP, r_min: D.R_MIN, r_max: D.R_MAX, rt_min: D.RT_MIN, rt_max_x: D.RT_MAX_X,
           damp_hz: D.DAMP_HZ, ir_max_s: D.IR_MAX_S, fade_ms: D.FADE_MS },
  };
}

// ---------- the quantum stack: /api/submit, then poll /api/status ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } },
                set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

async function runStack() {
  const params = stackParams(), pf = state.platform, cacheKey = `prism-job:${pf}:` + JSON.stringify(params);
  $("run").disabled = true;
  const started = Date.now();
  try {
    let jobId = store.get(cacheKey);
    if (!jobId) {
      setStatus("jobStatus", `Sending the job to Atlas ${pf.toUpperCase()}…`);
      const r = await fetch("/api/submit", { method: "POST", body: JSON.stringify({ ...params, platform: pf }),
        headers: { "Content-Type": "application/json", "x-passcode": $("passcode").value } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      jobId = j.job_id;
      store.set(cacheKey, jobId);
    }
    for (;;) {
      const r = await fetch(`/api/status?platform=${pf}&job_id=${jobId}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      if (j.status === "completed") {
        state.stack = params;
        applyPreset({ lut: { R: j.R, T: j.T }, engine: { id: ENGINES[pf], params, job_id: jobId }, reverb: reverbSettings() },
                    `Atlas ${pf.toUpperCase()} job ${jobId.slice(0, 8)}`);
        setStatus("jobStatus", `Done: job ${jobId.slice(0, 8)} in ${((Date.now() - started) / 1000).toFixed(0)} s.`);
        return;
      }
      if (j.status === "failed" || j.status === "cancelled") {
        try { localStorage.removeItem(cacheKey); } catch {}
        throw new Error(`job ${j.status}: ${j.error}`);
      }
      setStatus("jobStatus", `Job ${jobId.slice(0, 8)} ${j.status} (${((Date.now() - started) / 1000).toFixed(0)} s)…`);
      await sleep(4000);
    }
  } catch (e) {
    setStatus("jobStatus", e.message, true);
  } finally {
    $("run").disabled = false;
  }
}

// ---------- audio ----------
async function loadAudio(file) {
  setStatus("audioStatus", `Decoding ${file.name}…`);
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    ctx.close();
    const n = Math.min(buf.length, Math.floor(MAX_SECONDS * buf.sampleRate));
    const chans = [...Array(Math.min(2, buf.numberOfChannels)).keys()].map(c => buf.getChannelData(c).slice(0, n));
    state.audio = { chans, sr: buf.sampleRate, name: file.name.replace(/\.[^.]+$/, "") };
    setStatus("audioStatus", `${file.name}: ${chans.length === 1 ? "mono" : "stereo"} · ${(buf.sampleRate / 1000).toFixed(1)} kHz · ${(n / buf.sampleRate).toFixed(2)} s` +
              (buf.length > n ? ` (first ${MAX_SECONDS} s)` : ""));
    rebuild();
  } catch (e) {
    setStatus("audioStatus", `Couldn't decode that file: ${e.message}`, true);
  }
}

// ---------- the reverb ----------
function currentData() {
  return state.lut ? D.asData(state.lut.R, state.lut.T, +$("angle_deg").value) : state.fixedData;
}

let timer = null;
function rebuild() {
  readouts();
  clearTimeout(timer);
  timer = setTimeout(doRebuild, 120);
}

function doRebuild() {
  const data = currentData();
  if (!data) return;
  const s = reverbSettings();
  const o = { gap_ms: s.gap_ms, decay_s: s.decay_s, damping: s.damping / 100, width: s.width / 100,
              predelay_ms: s.predelay_ms, mix: s.mix / 100 };
  const sr = state.audio?.sr || 48000;
  const { classical, curve } = D.makeCurve(data, s.curve, s.quantum / 100);
  const flat = D.makeCurve(data, s.curve, 0).curve;
  const q = D.buildIR(sr, curve, classical, o, s.seed);
  const c = D.buildIR(sr, flat, classical, o, s.seed);
  drawPlots(data, s, o, classical, curve, q, c);
  $("qLabel").textContent = `Quantum ${s.quantum}%`;

  const band = [...q.freqs].map((f, k) => [f, k]).filter(([f]) => f >= 100 && f <= 10000).map(([, k]) => k);
  const range = rts => { const v = band.map(k => rts[0][k]); return `${Math.min(...v).toFixed(2)} – ${Math.max(...v).toFixed(2)} s`; };
  const stats = [["RT60 quantum", range(q.rts)], ["RT60 classical", range(c.rts)], [`Classical ${s.curve}`, classical.toFixed(3)],
                 ["Colour repeats", `every ${(1000 / s.gap_ms).toFixed(0)} Hz`], ["IR length", `${(q.ir[0].length / sr).toFixed(2)} s`],
                 ["Engine data", state.source || "–"]];

  if (!state.audio) {
    $("stats").innerHTML = stats.map(([k, v]) => `<div class="stat"><div>${k}</div><div>${v}</div></div>`).join("");
    setStatus("renderStatus", "Drop an audio file to hear it.");
    return;
  }
  setStatus("renderStatus", "Rendering…");
  setTimeout(() => {
    const { chans, name } = state.audio;
    const rq = D.render(chans, q.ir, o), rc = D.render(chans, c.ir, o);
    stats.push(["Peak trim", rq.trimDb < 0 ? `${rq.trimDb.toFixed(1)} dB` : "none"]);
    $("stats").innerHTML = stats.map(([k, v]) => `<div class="stat"><div>${k}</div><div>${v}</div></div>`).join("");
    state.urls.forEach(u => URL.revokeObjectURL(u));
    const peak = Math.max(...q.ir.map(ch => ch.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
    const tag = `${s.curve}_q${s.quantum}${state.lut ? `_${s.angle_deg}deg` : ""}`;
    const files = [["pDry", "dDry", D.wav(chans.length === 2 ? chans : [chans[0], chans[0]], sr), `${name}_dry.wav`],
                   ["pCls", "dCls", D.wav(rc.out, sr), `${name}_prism_${s.curve}_classical.wav`],
                   ["pQ", "dQ", D.wav(rq.out, sr), `${name}_prism_${tag}.wav`],
                   [null, "dIR", D.wav(q.ir.map(ch => ch.map(v => v / peak * D.CEIL)), sr), `prism_IR_${tag}.wav`]];
    state.urls = files.map(([player, link, blob, fname]) => {
      const url = URL.createObjectURL(blob);
      if (player) $(player).src = url;
      $(link).href = url; $(link).download = fname;
      return url;
    });
    setStatus("renderStatus", "");
  }, 30);
}

// ---------- plots ----------
function canvasCtx(cv) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.height / (cv._dpr || 1);
  cv._dpr = dpr; cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + "px";
  const g = cv.getContext("2d"); g.scale(dpr, dpr);
  g.fillStyle = C.tile; g.fillRect(0, 0, w, h);
  return { g, w, h };
}

function axes(g, w, h, { title, xlabel, ylabel, x0, x1, y0, y1, xticks, logx }) {
  const L = 46, R = 10, T = 40, B = 34, pw = w - L - R, ph = h - T - B;
  const X = x => L + (logx ? (Math.log10(x) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0)) : (x - x0) / (x1 - x0)) * pw;
  const Y = y => T + (1 - (y - y0) / (y1 - y0)) * ph;
  g.font = "11px Inter, -apple-system, sans-serif"; g.strokeStyle = C.rule; g.lineWidth = 0.6; g.fillStyle = C.muted;
  for (const [v, lab] of xticks) { g.beginPath(); g.moveTo(X(v), T); g.lineTo(X(v), T + ph); g.stroke(); g.textAlign = "center"; g.fillText(lab, X(v), T + ph + 14); }
  for (let i = 0; i <= 4; i++) { const v = y0 + (y1 - y0) * i / 4; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke();
    g.textAlign = "right"; g.fillText(+v.toFixed(2), L - 5, Y(v) + 4); }
  g.fillStyle = C.emph; g.textAlign = "left"; g.font = "600 12px Inter, -apple-system, sans-serif"; g.fillText(title, L, 16);
  g.font = "11px Inter, -apple-system, sans-serif"; g.fillStyle = C.muted; g.textAlign = "center"; g.fillText(xlabel, L + pw / 2, h - 4);
  g.save(); g.translate(11, T + ph / 2); g.rotate(-Math.PI / 2); g.fillText(ylabel, 0, 0); g.restore();
  return { X, Y, L, T, pw, ph };
}

function line(g, X, Y, xs, ys, color, width = 1.5, dash = []) {
  g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath();
  xs.forEach((x, i) => (i ? g.lineTo(X(x), Y(ys[i])) : g.moveTo(X(x), Y(ys[i])))); g.stroke(); g.setLineDash([]);
}

function legend(g, w, items) {
  g.font = "11px Inter, -apple-system, sans-serif"; g.textAlign = "left";
  let x = w - 10 - items.reduce((s, [t]) => s + g.measureText(t).width + 26, 0);
  for (const [t, col, dash] of items) {
    g.strokeStyle = col; g.lineWidth = 2; g.setLineDash(dash || []); g.beginPath(); g.moveTo(x, 29); g.lineTo(x + 14, 29); g.stroke(); g.setLineDash([]);
    g.fillStyle = C.text; g.fillText(t, x + 18, 33); x += g.measureText(t).width + 26;
  }
}

const span = (arrs, pad = 0.08) => { let lo = Infinity, hi = -Infinity; for (const a of arrs) for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); } const p = (hi - lo || 1) * pad; return [lo - p, hi + p]; };
const MAGMA = [[0, 0, 4], [59, 15, 112], [140, 41, 129], [222, 73, 104], [254, 159, 109], [252, 253, 191]];
const magma = t => { t = Math.max(0, Math.min(1, t)) * (MAGMA.length - 1); const i = Math.min(MAGMA.length - 2, Math.floor(t)), f = t - i;
  return MAGMA[i].map((v, k) => Math.round(v + (MAGMA[i + 1][k] - v) * f)); };
const PI_TICKS = [[0, "0"], [Math.PI / 2, "π/2"], [Math.PI, "π"], [3 * Math.PI / 2, "3π/2"], [2 * Math.PI, "2π"]];

function drawPlots(data, s, o, classical, curve, q, c) {
  const phase = data.phase.values, X0 = s.curve;
  const total = data[X0].total, quant = data[X0].quantum, cls = total.map((v, i) => v - quant[i]);
  { // 1. the curve over phase
    const { g, w, h } = canvasCtx($("cPhase"));
    const [y0, y1] = span([total, quant, cls]);
    const a = axes(g, w, h, { title: `${X0}${state.lut ? ` at ${s.angle_deg}°` : ""} over phase`, xlabel: "inter-layer phase φ", ylabel: "per incoming ray",
                              x0: 0, x1: 2 * Math.PI, y0, y1, xticks: PI_TICKS });
    line(g, a.X, a.Y, phase, quant, C.quantum); line(g, a.X, a.Y, phase, cls, C.muted, 1.2, [5, 4]); line(g, a.X, a.Y, phase, total, C.emph, 2);
    legend(g, w, [["total", C.emph], ["classical", C.muted, [5, 4]], ["quantum", C.quantum]]);
  }
  { // 2. the whole table
    const { g, w, h } = canvasCtx($("cTable"));
    const a = axes(g, w, h, { title: state.lut ? `${X0} table: angle × phase` : "No angle table in this preset", xlabel: "inter-layer phase φ",
                              ylabel: "angle (°)", x0: 0, x1: 2 * Math.PI, y0: 0, y1: 90, xticks: PI_TICKS });
    if (state.lut) {
      const lut = state.lut[X0], rows = lut.length, cols = lut[0].length, [lo, hi] = span([lut.flat()], 0);
      const img = g.createImageData(cols, rows);
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const [r, gg, b] = magma((lut[y][x] - lo) / (hi - lo || 1)), p = ((rows - 1 - y) * cols + x) * 4;
        img.data.set([r, gg, b, 255], p);
      }
      const tmp = document.createElement("canvas"); tmp.width = cols; tmp.height = rows; tmp.getContext("2d").putImageData(img, 0, 0);
      g.imageSmoothingEnabled = false; g.drawImage(tmp, a.L, a.T, a.pw, a.ph);
      g.strokeStyle = C.accent; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.beginPath();
      g.moveTo(a.L, a.Y(s.angle_deg)); g.lineTo(a.L + a.pw, a.Y(s.angle_deg)); g.stroke(); g.setLineDash([]);
    }
  }
  { // 3. the prism: curve against frequency
    const { g, w, h } = canvasCtx($("cPrism"));
    const fs = Array.from({ length: 800 }, (_, i) => i * 2000 / 799);
    const left = fs.map(f => D.curveAt(curve, D.phaseOf(f, o.gap_ms))), right = fs.map(f => D.curveAt(curve, D.phaseOf(f, o.gap_ms, o.width * Math.PI)));
    const [y0, y1] = span([left, right, [classical]]);
    const a = axes(g, w, h, { title: "The prism: curve against frequency", xlabel: "frequency (Hz)", ylabel: `${X0} at that frequency`,
                              x0: 0, x1: 2000, y0, y1, xticks: [0, 500, 1000, 1500, 2000].map(v => [v, String(v)]) });
    line(g, a.X, a.Y, [0, 2000], [classical, classical], C.muted, 1, [5, 4]);
    line(g, a.X, a.Y, fs, right, C.accent, 1); line(g, a.X, a.Y, fs, left, C.quantum, 1.6);
    legend(g, w, [["left", C.quantum], ["right", C.accent], ["classical", C.muted, [5, 4]]]);
  }
  { // 4. decay time per frequency
    const { g, w, h } = canvasCtx($("cRT"));
    const sr = (q.freqs[q.freqs.length - 1]) * 2, k0 = 1;
    const fs = [...q.freqs].slice(k0).filter(f => f >= 20), off = q.freqs.length - fs.length;
    const rq = [...q.rts[0]].slice(off), rc = [...c.rts[0]].slice(off);
    const a = axes(g, w, h, { title: "Decay time per frequency (left)", xlabel: "frequency (Hz)", ylabel: "RT60 (s)", logx: true,
                              x0: 20, x1: sr / 2, y0: 0, y1: span([rq, rc])[1], xticks: [[20, "20"], [100, "100"], [1000, "1k"], [10000, "10k"]] });
    line(g, a.X, a.Y, fs, rq, C.quantum, 1); line(g, a.X, a.Y, fs, rc, C.muted, 1.4, [5, 4]);
    legend(g, w, [[`quantum ${s.quantum}%`, C.quantum], ["classical only", C.muted, [5, 4]]]);
  }
}

// ---------- wiring ----------
for (const id of REVERB) $(id).addEventListener("input", rebuild);
for (const id of STACK) $(id).addEventListener("input", readouts);
for (const b of $("curve").children) b.addEventListener("click", () => { setCurve(b.dataset.v); rebuild(); });
for (const b of $("platform").children) b.addEventListener("click", () => setPlatform(b.dataset.v));
$("run").addEventListener("click", runStack);
$("loadPreset").addEventListener("click", () => $("presetFile").click());
$("presetFile").addEventListener("change", async e => {
  const f = e.target.files[0]; if (!f) return;
  try { applyPreset(JSON.parse(await f.text()), f.name); setStatus("jobStatus", `Loaded ${f.name}.`); }
  catch (err) { setStatus("jobStatus", `Couldn't load ${f.name}: ${err.message}`, true); }
});
$("savePreset").addEventListener("click", () => {
  if (!currentData()) return setStatus("jobStatus", "Nothing to save yet.", true);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(presetFromState(), null, 1)], { type: "application/json" }));
  a.download = "prism_reverb_preset.json"; a.click();
});
const drop = $("drop");
drop.addEventListener("click", () => $("file").click());
$("file").addEventListener("change", e => e.target.files[0] && loadAudio(e.target.files[0]));
drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("over"); e.dataTransfer.files[0] && loadAudio(e.dataTransfer.files[0]); });
window.addEventListener("resize", rebuild);

readouts();
fetch("presets/default.json")
  .then(r => (r.ok ? r.json() : Promise.reject()))
  .then(p => { applyPreset(p, "default preset"); setStatus("jobStatus", "Loaded the default preset. Press Run to try a new stack."); })
  .catch(() => setStatus("jobStatus", "No default preset yet: press Run to make one (about 1 minute)."));
