// server.js
// Drape backend: sends person + garment images to a Kaggle-hosted
// CatVTON inference server (exposed via ngrok) and returns the result.
// Optionally asks Claude for styling feedback on the generated image.

const express = require('express');
const multer = require('multer');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk').default;
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const KAGGLE_URL = process.env.KAGGLE_URL;
if (!KAGGLE_URL) {
  console.error('KAGGLE_URL is not set in .env (see .env.example)');
  process.exit(1);
}

// Uses ANTHROPIC_API_KEY, or a profile from `ant auth login`.
// Styling analysis is optional: if no credentials are found, /api/analyse
// returns 503 and the frontend simply hides the analysis panel.
const anthropic = new Anthropic();

const HEALTH_TIMEOUT_MS = 5_000;
const INFER_TIMEOUT_MS = 180_000; // inference takes ~30-90 s on a Kaggle GPU

// ── Middleware ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Multer keeps uploads in memory (no disk writes) so they can go straight to base64
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB per file
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only image files are allowed'));
    }
    cb(null, true);
  },
});

// ── GET /health: proxies the Kaggle backend's health endpoint ────────────────
app.get('/health', async (req, res) => {
  try {
    const response = await fetch(`${KAGGLE_URL}/health`, {
      headers: { 'ngrok-skip-browser-warning': '1' },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });

    if (!response.ok) {
      return res.status(502).json({
        status: 'error',
        message: `Kaggle backend returned ${response.status}`,
      });
    }

    res.json(await response.json());
  } catch (err) {
    res.status(503).json({
      status: 'error',
      message: 'Kaggle backend unreachable',
      detail: err.message,
    });
  }
});

// ── POST /api/tryon: accepts uploads, calls Kaggle, returns the result image ─
app.post(
  '/api/tryon',
  upload.fields([
    { name: 'person', maxCount: 1 },
    { name: 'garment', maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      if (!req.files?.person || !req.files?.garment) {
        return res.status(400).json({
          status: 'error',
          message: 'Both person and garment images are required',
        });
      }

      const clothType = ['upper', 'lower', 'overall'].includes(req.body.cloth_type)
        ? req.body.cloth_type
        : 'upper';
      const seed = Number.parseInt(req.body.seed, 10);

      const kaggleResponse = await fetch(`${KAGGLE_URL}/infer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': '1',
        },
        body: JSON.stringify({
          person_image: req.files.person[0].buffer.toString('base64'),
          garment_image: req.files.garment[0].buffer.toString('base64'),
          cloth_type: clothType,
          seed: Number.isFinite(seed) ? seed : 42,
        }),
        signal: AbortSignal.timeout(INFER_TIMEOUT_MS),
      });

      if (!kaggleResponse.ok) {
        return res.status(502).json({
          status: 'error',
          message: `Kaggle backend returned ${kaggleResponse.status}`,
          detail: await kaggleResponse.text(),
        });
      }

      const result = await kaggleResponse.json();
      if (result.status !== 'ok') {
        return res.status(500).json({
          status: 'error',
          message: result.message || 'Inference failed on Kaggle backend',
        });
      }

      res.json({ status: 'ok', result_image: result.result_image }); // base64 PNG
    } catch (err) {
      const timedOut = err.name === 'TimeoutError';
      console.error('Try-on error:', err);
      res.status(timedOut ? 504 : 500).json({
        status: 'error',
        message: timedOut
          ? 'The try-on backend took too long to respond'
          : 'Failed to generate try-on image',
        detail: err.message,
      });
    }
  }
);

// ── POST /api/analyse: optional styling feedback from Claude ─────────────────
// Body: { items: ["Blue denim jacket", ...], image: <base64>, media_type: "image/png" }
// The prompt is built here, on the server, so this route can't be used as an
// open proxy to the Claude API, and no API key ever reaches the browser.
const ALLOWED_MEDIA = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

app.post('/api/analyse', async (req, res) => {
  const { items, image, media_type: mediaType } = req.body || {};

  if (!Array.isArray(items) || items.length === 0 || typeof image !== 'string') {
    return res.status(400).json({ error: 'items (array) and image (base64) are required' });
  }

  const outfit = items
    .slice(0, 10)
    .map((name) => String(name).slice(0, 80))
    .join(', ');

  try {
    const response = await anthropic.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: ALLOWED_MEDIA.includes(mediaType) ? mediaType : 'image/png',
                data: image,
              },
            },
            {
              type: 'text',
              text:
                `You are a personal fashion stylist. This image shows a person who has just virtually tried on this outfit: ${outfit}.\n\n` +
                'In 3-4 sentences describe how this outfit looks on this person: colour harmony, fit, and overall style.\n\n' +
                'Then write exactly one line in this format:\nRATINGS: Style: X/10 | Color: X/10 | Occasion: X/10\n\n' +
                'Then write "Tip:" followed by one specific, actionable styling suggestion.',
            },
          ],
        },
      ],
    });

    if (response.stop_reason === 'refusal') {
      return res.status(422).json({ error: 'The stylist could not analyse this image' });
    }

    const text = response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    res.json({ text });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return res.status(503).json({ error: 'Styling analysis is not configured' });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ error: 'Too many requests, try again shortly' });
    }
    if (err instanceof Anthropic.APIError) {
      console.error('Claude API error:', err.status, err.message);
      return res.status(502).json({ error: 'Styling analysis failed' });
    }
    // No credentials at all surfaces here (the client can't build a request)
    console.error('Styling analysis unavailable:', err.message);
    res.status(503).json({ error: 'Styling analysis is not configured' });
  }
});

// ── Start server ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`Drape server running at http://localhost:${PORT}`);
  console.log(`Kaggle backend: ${KAGGLE_URL}`);
});
