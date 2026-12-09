// POST /api/submit  {platform: "v1"|"v2", style, layers, incoming_rays, reflectance, interaction, absorption?, resolution}
// Sends one Prism Shader job to Atlas V1 or V2 and returns {job_id}. The browser then polls /api/status.
import { atlas, passcodeOk, platform } from "./_atlas.js";

const STYLES = ["peaked", "frustrated", "3-body", "constrained"];

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!passcodeOk(req)) return res.status(401).json({ error: "Wrong or missing passcode." });
  const p = req.body || {};
  const num = (v, lo, hi) => Number.isFinite(+v) && +v >= lo && +v <= hi;
  const int = (v, lo, hi) => Number.isInteger(+v) && +v >= lo && +v <= hi;
  const problems = [
    !STYLES.includes(p.style) && `style must be one of ${STYLES.join(", ")}`,
    !int(p.layers, 1, 6) && "layers must be a whole number 1-6",
    !int(p.incoming_rays, 1, 12) && "incoming_rays must be a whole number 1-12",
    +p.incoming_rays < +p.layers && "incoming_rays must be at least layers",
    !num(p.reflectance, 0, 1) && "reflectance must be 0-1",
    !num(p.interaction, -5, 5) && "interaction must be -5 to 5",
    p.absorption != null && p.absorption !== "" && !num(p.absorption, 0, 1) && "absorption must be 0-1",
    !int(p.resolution, 8, 256) && "resolution must be a whole number 8-256",
  ].filter(Boolean);
  if (problems.length) return res.status(400).json({ error: problems.join("; ") });

  // Only these keys are ever sent, so nobody can use this endpoint for other engines or parameters.
  const params = { style: p.style, layers: +p.layers, incoming_rays: +p.incoming_rays,
                   reflectance: +p.reflectance, interaction: +p.interaction, resolution: +p.resolution };
  if (p.absorption != null && p.absorption !== "") params.absorption = +p.absorption;
  try {
    const pf = platform(p.platform);
    const job = await atlas(pf, `/api/v1/engines/${pf.engine}/process`, { method: "POST", body: JSON.stringify({ params }) });
    res.status(200).json({ job_id: job.job_id, engine: pf.engine, platform: p.platform, params });
  } catch (e) {
    res.status(e.status === 422 || e.status === 400 ? 400 : e.status === 503 || e.status === 504 ? e.status : 502).json({ error: e.message });
  }
}
