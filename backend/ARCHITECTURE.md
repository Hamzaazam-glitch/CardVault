# ARCHITECTURE.md

```
User (drag-n-drop / upload)
        |
   Next.js Frontend (App Router + Canvas2D bg + write-excel-file)
        |  (POST /upload, POST /extract, PATCH /records/{id}, GET /records)
   FastAPI Backend (API_AUTH_KEY guarded; /health public)
        |
   Supabase Private Storage (expo-images, no persistent local cache in prod)
        |
   In-Memory OCR & Extraction Pipeline
        |-- Decode (OpenCV + Pillow fallback for .webp) & cap max side at 1600px
        |-- RapidOCR ONNX Runtime (singleton in lifespan, real per-line scores)
        |-- Stage 2 Preprocess fallback ONLY if < 3 lines detected
        |-- USE_N8N=false (default): Native Python regex + Gemini 2.5 Flash REST
        |     (thinkingBudget=0, temperature=0, 25s timeout, max 1 retry, grounding check)
        |-- USE_N8N=true (optional): n8n webhook (aligned regex + Gemini 2.5 Flash)
        |-- Validate & sanitize fields + compute real per-field / ocr_mean / ocr_min
        |
   Supabase Postgres (public.records, RLS enabled)
        |
   Frontend Review Table (real OCR confidence badges, inline edit w/ PATCH re-validation)
        |
   Export (formula-safe RFC-4180 CSV / write-excel-file XLSX)
```

## Components
- **Frontend**: Next.js 16, React 19, TypeScript, Tailwind CSS v4, lightweight Canvas2D ambient backdrop (no Three.js), `write-excel-file` (no vulnerable `xlsx`).
- **Backend**: FastAPI + Uvicorn (non-root slim Docker, `${PORT:-8000}`, `/health` `HEALTHCHECK`).
- **OCR**: `rapidocr-onnxruntime` (in-memory `np.ndarray`, real confidence scores).
- **Extraction**: Native Python (`services/extractor.py`) by default; optional `USE_N8N=true` legacy workflow (`n8n/expo-extract.json`).
- **DB/Storage**: Supabase Postgres + private Storage bucket (`DATABASE.md`), strict fail-closed (`503`) on errors. Local fallback (`uploads/` + `records.json`) active **only** when `STORAGE_BACKEND=local`.
