// Shared by api/submit.js and api/status.js. Vercel doesn't turn files starting with _ into endpoints.
// The API keys stay here on the server: set them in the Vercel project's Environment Variables.

export const PLATFORMS = {
  v1: { name: "Atlas V1", base: process.env.ATLAS_V1_BASE || "https://api.mothquantum.com",
        engine: process.env.ATLAS_V1_ENGINE || "entanglement-shader-v1", keyVar: "MOTH_API_KEY_V1" },
  v2: { name: "Atlas V2", base: process.env.ATLAS_V2_BASE || "https://api.mothquantum.cloud",
        engine: process.env.ATLAS_V2_ENGINE || "entanglement-shader-staging", keyVar: "MOTH_API_KEY_V2" },
};

export function platform(id) {
  const p = PLATFORMS[id];
  if (!p) throw Object.assign(new Error("platform must be v1 or v2"), { status: 400 });
  return p;
}

export async function atlas(p, path, init = {}) {
  const key = process.env[p.keyVar];
  if (!key) throw Object.assign(new Error(`${p.name} isn't set up on this site yet (${p.keyVar} is missing in Vercel).`), { status: 503 });
  let r;
  try {
    r = await fetch(p.base.replace(/\/$/, "") + path, {
      ...init,
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers || {}) },
    });
  } catch {
    const why = p === PLATFORMS.v2 ? " Atlas V2 is only reachable on Moth's Tailscale network, so pick Atlas V1." : " Try again in a minute.";
    throw Object.assign(new Error(`Couldn't reach ${p.name} at ${p.base}.${why}`), { status: 504 });
  }
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { detail: text }; }
  if (!r.ok) {
    const extra = (body.errors || []).map(e => `${e.location || ""} ${e.message || ""}`.trim()).join("; ");
    throw Object.assign(new Error(`${p.name} ${r.status}: ${body.detail || body.title || text}${extra ? ` (${extra})` : ""}`), { status: r.status });
  }
  return body;
}

// If APP_PASSCODE is set, running a job needs it. Presets and the reverb itself never do.
export function passcodeOk(req) {
  const want = process.env.APP_PASSCODE;
  return !want || req.headers["x-passcode"] === want;
}

// The Prism Shader notebook's read_hdr: the first channel of a Radiance .hdr table (flat or run-length rows).
export function readHdr(bytes) {
  let i = 0;
  while (!(bytes[i] === 10 && bytes[i + 1] === 10)) i++;
  i += 2;
  let line = "";
  while (bytes[i] !== 10) line += String.fromCharCode(bytes[i++]);
  i++;
  const [, h, , w] = line.trim().split(/\s+/).map(Number);
  const out = [];
  for (let y = 0; y < h; y++) {
    const r = new Uint8Array(w), e = new Uint8Array(w);
    if (bytes[i] === 2 && bytes[i + 1] === 2) {
      i += 4;
      for (let c = 0; c < 4; c++) {
        const ch = c === 0 ? r : c === 3 ? e : new Uint8Array(w);
        let x = 0;
        while (x < w) {
          const n = bytes[i++];
          if (n > 128) { ch.fill(bytes[i++], x, x + n - 128); x += n - 128; }
          else { ch.set(bytes.subarray(i, i + n), x); i += n; x += n; }
        }
      }
    } else {
      for (let x = 0; x < w; x++) { r[x] = bytes[i + 4 * x]; e[x] = bytes[i + 4 * x + 3]; }
      i += 4 * w;
    }
    out.push(Array.from(r, (v, x) => (e[x] > 0 ? v * 2 ** (e[x] - 136) : 0)));
  }
  return out;
}
