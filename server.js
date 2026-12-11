// server.js
// Drape backend — sends person + garment images to a Kaggle-hosted
// CatVTON inference server (exposed via ngrok) and returns the result.

const express = require('express');
const multer  = require('multer');
const fetch = (...args) =>
  import('node-fetch').then(({default: fetch}) => fetch(...args));
const path    = require('path');
require('dotenv').config();

const app  = express();
const PORT = process.env.PORT || 3000;

const KAGGLE_URL = process.env.KAGGLE_URL;
if (!KAGGLE_URL) {
  console.error('❌ KAGGLE_URL is not set in .env');
  process.exit(1);
}

// ── Middleware ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Multer — memory storage (no disk writes, straight to base64) ────────────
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

// ── GET /health — proxies Kaggle's health endpoint ───────────────────────────
app.get('/health', async (req, res) => {
  try {
    const response = await fetch(`${KAGGLE_URL}/health`, {
      method: 'GET',
      headers: { 'ngrok-skip-browser-warning': '1' },
      timeout: 5000,
    });

    if (!response.ok) {
      return res.status(502).json({
        status: 'error',
        message: `Kaggle backend returned ${response.status}`,
      });
    }

    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(503).json({
      status: 'error',
      message: 'Kaggle backend unreachable',
      detail: err.message,
    });
  }
});

// ── POST /api/tryon — accepts uploads, calls Kaggle, returns result image ───
app.post(
  '/api/tryon',
  upload.fields([
    { name: 'person',  maxCount: 1 },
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

      const personBuffer  = req.files.person[0].buffer;
      const garmentBuffer = req.files.garment[0].buffer;

      const clothType = req.body.cloth_type || 'upper';
      const seed      = req.body.seed ? parseInt(req.body.seed, 10) : 42;

      // Convert to base64
      const personBase64  = personBuffer.toString('base64');
      const garmentBase64  = garmentBuffer.toString('base64');

      // Send to Kaggle /infer
      const kaggleResponse = await fetch(`${KAGGLE_URL}/infer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': '1',
        },
        body: JSON.stringify({
          person_image:  personBase64,
          garment_image: garmentBase64,
          cloth_type:    clothType,
          seed:          seed,
        }),
        timeout: 180000, // 3 min — inference takes ~30-90s on Kaggle GPU
      });

      if (!kaggleResponse.ok) {
        const text = await kaggleResponse.text();
        return res.status(502).json({
          status: 'error',
          message: `Kaggle backend returned ${kaggleResponse.status}`,
          detail: text,
        });
      }

      const result = await kaggleResponse.json();

      if (result.status !== 'ok') {
        return res.status(500).json({
          status: 'error',
          message: result.message || 'Inference failed on Kaggle backend',
        });
      }

      // Return the generated image to the frontend
      res.json({
        status: 'ok',
        result_image: result.result_image, // base64 PNG
      });

    } catch (err) {
      console.error('Try-on error:', err);
      res.status(500).json({
        status: 'error',
        message: 'Failed to generate try-on image',
        detail: err.message,
      });
    }
  }
);

// ── Start server ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`🚀 Drape server running at http://localhost:${PORT}`);
  console.log(`   Kaggle backend: ${KAGGLE_URL}`);
});
