# Drape

A digital wardrobe with virtual try-on. Upload a photo of yourself and photos of your clothes, pick an outfit, and Drape generates an image of you wearing it.

<!-- Add a screenshot or GIF of a try-on here: it's the first thing visitors look at. -->

## Features

- **Virtual try-on** with [CatVTON](https://huggingface.co/zhengchong/CatVTON), a diffusion-based try-on model: the person's clothing region is masked automatically (DensePose + SCHP human parsing) and repainted with the chosen garment.
- **Full outfits:** pick several items and they're applied one after another, each try-on result becoming the input for the next garment.
- **Wardrobe:** clothes are sorted into tops, bottoms and shoes from their names.
- **Drape Stylist:** rule-based outfit suggestions from your wardrobe (runs in the browser, no AI API).
- **AI styling feedback (optional):** Claude looks at the generated image and gives style, colour and occasion ratings plus a styling tip.

## Architecture

```
Browser (public/)  →  Node/Express (server.js)  →  ngrok tunnel  →  Flask on a Kaggle GPU (inference/)
                            │                                         ├─ AutoMasker (DensePose + SCHP)
                            │                                         └─ CatVTON pipeline (SD inpainting)
                            └─ Claude API (optional styling feedback)
```

The try-on model needs a GPU, so it runs in a Kaggle notebook (free GPU) behind an ngrok tunnel. The Node server is the only thing the browser talks to: it forwards try-on requests to the GPU backend and keeps any API credentials on the server.

| Route | What it does |
| --- | --- |
| `GET /health` | Checks the GPU backend is reachable (5 s timeout) |
| `POST /api/tryon` | Multipart upload (`person`, `garment`, `cloth_type`, `seed`) → base64 PNG result (3 min timeout) |
| `POST /api/analyse` | `{ items, image, media_type }` → styling feedback text. Returns 503 if Claude isn't configured |

There are two frontends: `public/drape-app.html` (the full app: wardrobe, outfits, stylist) and `public/index.html` (a simpler single-page version, served at `/`).

## Running it

You need Node.js 18+, a [Kaggle](https://www.kaggle.com) account (for the free GPU) and an [ngrok](https://ngrok.com) account with a free static domain.

### 1. Start the GPU backend on Kaggle

1. Create a Kaggle notebook from `inference/drape_catvton_api.ipynb`, with a **GPU accelerator** and **internet** turned on.
2. In **Add-ons → Secrets**, add `NGROK_TOKEN` (your ngrok auth token) and `NGROK_DOMAIN` (your static domain, e.g. `something.ngrok-free.app`).
3. Run all cells. Building detectron2 and downloading the models takes about 10–15 minutes the first time. The last cell keeps the server alive.

### 2. Start the web app

```bash
npm install
cp .env.example .env    # then set KAGGLE_URL to https://<your NGROK_DOMAIN>
npm start
```

Open http://localhost:3000 (simple version) or http://localhost:3000/drape-app.html (full app). Each try-on takes about 30–90 seconds on Kaggle's GPU.

### 3. Optional: AI styling feedback

The server uses the [Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript), which picks up credentials automatically:

```bash
ant auth login          # or set ANTHROPIC_API_KEY in .env
```

Without credentials everything else still works; the styling panel just stays hidden.

## Notes and limitations

- The Kaggle backend has to be running for try-on to work, and Kaggle sessions time out, so this isn't a permanently hosted demo.
- Best results come from a front-facing, well-lit **full-body** photo and a garment photographed flat on a plain background.
- Tops and dresses work best. Pants need a head-to-toe photo: if the photo cuts off at the knees, the model has nowhere to draw the lower legs and the result looks like shorts.
- The generated garment follows the shape of the clothing area in the person's photo, so length can be off (for example, a long vest can come out cropped if the person is wearing a short top).
- Images are processed in memory and not stored on the server. Wardrobe items stay in the browser.
- The CatVTON pipeline's NSFW safety checker is left on.

## Credits and license

- Try-on model and code: [CatVTON](https://huggingface.co/zhengchong/CatVTON) by Zheng Chong et al., licensed **CC BY-NC-SA 4.0** (non-commercial use only). This project downloads the model and code at runtime and doesn't redistribute them.
- Human parsing: DensePose and SCHP, as bundled with CatVTON.
