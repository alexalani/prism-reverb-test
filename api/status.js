// GET /api/status?platform=v1|v2&job_id=...
// While the job runs: {status}. When it's done: {status: "completed", R, T}, the two lookup tables
// (rows: angle of incidence 0-90°, columns: phase). A finished job never changes, so that answer is cached.
import { unzipSync } from "fflate";
import { atlas, platform, readHdr } from "./_atlas.js";

export default async function handler(req, res) {
  const id = String(req.query.job_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: "job_id must be a job UUID" });
  try {
    const pf = platform(String(req.query.platform || "v1"));
    const s = await atlas(pf, `/api/v1/jobs/${id}/status`);
    if (s.status === "failed" || s.status === "cancelled") {
      return res.status(200).json({ status: s.status, error: s.error?.message || s.error || "job failed" });
    }
    if (s.status !== "completed") return res.status(200).json({ status: s.status });

    const result = await atlas(pf, `/api/v1/jobs/${id}/result`);
    const out = (result.outputs || []).find(o => /zip/.test(`${o.content_type} ${o.filename}`)) || (result.outputs || [])[0];
    if (!out) throw new Error("the job finished without an output file");
    const url = out.url || (await atlas(pf, `/api/v1/assets/${out.output_asset_id}/download`)).download_url;
    const zip = unzipSync(new Uint8Array(await (await fetch(url)).arrayBuffer()));
    const find = name => {
      const k = Object.keys(zip).find(f => f.endsWith(name));
      if (!k) throw new Error(`${name} isn't in the shader ZIP (it has ${Object.keys(zip).join(", ")})`);
      return readHdr(zip[k]);
    };
    res.setHeader("Cache-Control", "public, s-maxage=31536000, immutable");
    res.status(200).json({ status: "completed", job_id: id, R: find("R_lut.hdr"), T: find("T_lut.hdr") });
  } catch (e) {
    res.status(e.status === 400 ? 400 : e.status === 503 || e.status === 504 ? e.status : 502).json({ error: e.message });
  }
}
