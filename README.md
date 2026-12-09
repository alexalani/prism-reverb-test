# Prism Reverb

A reverb whose walls are a quantum stack of layers. Moth's Prism Shader engine (simulated: `entanglement-shader-v1` on Atlas V1, or `entanglement-shader-staging` on Atlas V2) gives the stack's reflectance and transmittance. The browser turns that into a reverb and applies it to your audio. This is the web version of `prism_reverb.ipynb`, and the same preset with the same seed gives the same sound in both.

## Files

| File | What it is | Notebook step |
|---|---|---|
| `index.html` | The page | |
| `app.js` | Controls, plots, players, talking to `/api` | 2, 5, 8 |
| `dsp.js` | The reverb maths, a line-for-line port | 4 (`as_data`), 6 |
| `api/submit.js` | Server: sends one shader job to Atlas | 4 |
| `api/status.js` | Server: checks the job, then unzips the shader and returns the R and T tables | 4 |
| `api/_atlas.js` | Server helpers: the key, the Atlas calls, `read_hdr` | 4 |
| `presets/default.json` | Loaded when the page opens (optional). Use any `preset_*.json` from the notebook's step 10 | 10 |

Only the server functions see the API key. Audio never leaves the browser.

## Vercel settings

- Framework preset: **Other**. No build command, no output directory.
- Environment variables:
  - `MOTH_API_KEY_V1`: an Atlas V1 (production) key. Needed for the "V1" button, the default.
  - `MOTH_API_KEY_V2` (optional): an Atlas V2 key. V2 (`api.mothquantum.cloud`) is only reachable on Moth's Tailscale, so from Vercel it says it can't reach Atlas V2.
  - `APP_PASSCODE` (optional, recommended): if set, running a new stack needs this passcode. The reverb and presets never need it.
  - `ATLAS_V1_BASE`, `ATLAS_V1_ENGINE`, `ATLAS_V2_BASE`, `ATLAS_V2_ENGINE` (optional): defaults `https://api.mothquantum.com`, `entanglement-shader-v1`, `https://api.mothquantum.cloud`, `entanglement-shader-staging`.

## Limits

- Audio longer than 60 s is cut to the first minute.
- Jobs are cached per browser, so running the same stack again comes back at once. Finished results are also cached by Vercel.
