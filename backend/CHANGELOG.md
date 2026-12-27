# CHANGELOG.md

## [Unreleased]
- Added: `POST /extract` guard returning HTTP 409 Conflict if record is reviewed or has extracted fields, preventing redundant OCR/n8n re-runs.
- Added: Unique UUID-suffixed temp filenames for OCR with guaranteed deletion in `finally` block.
- Reverted: Stage 1 `resize_optimal()` call before OCR (upscaled images and slowed CPU OCR ~1.8x; restored raw image pass).
- Added: OCR inference lock (fixes native crash on parallel `/extract`).
- Changed: `N8N_WEBHOOK_URL` no default; returns HTTP 503 if unset/empty.
- Added: `PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT=0` to `.env.example`.

## [Session Wrap-Up] - Verification, Safety Blanking & Benchmark
- Verified live end-to-end: null-blanking + HTTP 422 validation on `POST /extract` (live, verified).
- Verified `PATCH /records/{id}` explicit `reviewed` flag and field null-clearing (`{"field": null}` sets NULL).
- Verified `GET /records` returning ordered rows with fresh signed URLs.
- Completed handoff preparation: `README.md`, `requirements.txt`, `Dockerfile`, `supabase/schema.sql`, `.gitignore`, `git init` (no commit).
- Established isolated benchmark in `ocr-bench`: downloaded real bucket photos, configured RapidOCR in dedicated venv, started PaddleOCR Config A vs Config B evaluation.

## [Handoff Preparation] - GitHub Clean State & Containerization
- Cleaned test uploads from private bucket `expo-images` (0 records in DB, only `.emptyFolderPlaceholder` in storage).
- Performed zero-PII security audit across all files; verified workflow `n8n/expo-extract.json` contains no embedded secrets.
- Hardened `.gitignore` to exclude all secrets (`.env*`), test/eval results (`*results*.json`, `records.json`), raw image folders (`samples/`, `uploads/`, `preprocessed/`, `output/`), virtual environment (`.venv/`), and build artifacts.
- Created `requirements.txt` with pinned versions of direct application dependencies.
- Synced `supabase/schema.sql` to live production schema (RLS enabled without public policies, private `expo-images` bucket creation).
- Updated `README.md` with complete architecture, latency benchmarks, environment configuration table, setup instructions, and production gaps.
- Created `Dockerfile` (Python 3.12-slim with OpenCV/PaddleOCR system libraries) and `.dockerignore`.
- Initialized clean git repository on `main` branch and verified dry-run staged file list.

## [Phase 9 Preparation] - Endpoint Enhancements & Review Flow
- Added `GET /records` endpoint: returns records ordered by `created_at DESC` with fresh signed `storage_url` (3600s expiry; null in local fallback), optional `?reviewed=true|false` filter, and omitting internal `raw_image_url`/`created_at`.
- Added strict `Literal["card", "paper", "panaflex"]` validation on `PATCH /records/{id}` returning HTTP 422 on invalid values.
- Added strict `Literal["card", "paper", "panaflex"]` validation on `POST /extract` returning HTTP 422 on invalid values.
- Verified live running server against `http://127.0.0.1:8000`: 422 rejection on invalid source_type, `GET /docs` (200), `GET /records` (200, []), round-trip upload/extract/patch/get with `Card1.jpeg`, followed by targeted deletion of test record and image verification.
- Updated `PATCH /records/{id}` to accept optional `reviewed` boolean, updating `reviewed` only when sent (removed automatic `reviewed=true`).
- Verified field null-clearing on `PATCH` (`{"field": null}` clears column to `NULL`, while omitted fields remain untouched).
- Verified `PATCH` confidence behavior: replaces the entire jsonb object with the submitted payload.
- Added optional `?reviewed=true|false` filter to `GET /export` while keeping CSV columns and format unchanged.
- Added thin safety validation on `POST /extract` to blank invalid fields (email without valid domain/TLD, phone without 7-15 digits, website with spaces/no TLD, company without letters) to `null` with confidence `0.0`.
- Added support for optional `EXTRACT_MIN_CONFIDENCE` environment variable to blank extractions below confidence threshold (disabled by default; placeholder in `.env.example`).
- Added zero-PII logging of blanked field counts per extract request.
- Verified against live Supabase backend and n8n webhook using real sample `samples/CARDS/Card1.jpeg`.
- Created `supabase/schema.sql` defining `records` table (`id` UUID PK, `company_name`, `email`, `phone`, `website`, `source_type`, `raw_image_url`, `confidence` JSONB, `reviewed` boolean default false, `created_at` timestamp with timezone default now()).
- Enabled Row Level Security (RLS) on `records` table with explicit `service_role` policy and private bucket creation instructions for `expo-images` (public = false).
- Created `storage.py` using `supabase-py` for private bucket image upload, signed URL generation, and Postgres `records` table CRUD operations with strict zero-PII plaintext logging.
- Added `STORAGE_BACKEND=local|supabase` environment switch to allow seamless local operation (`records.json` + `uploads/`) when Supabase is unreachable or unconfigured.
- Migrated `main.py` endpoints to use `storage.py`:
  - `POST /upload`: Streams raw image to Supabase Storage private bucket, returning `{ "image_id": "...", "storage_url": "..." }` per `API.md`.
  - `POST /extract`: Fetches image from local cache / Supabase Storage, runs PaddleOCR + preprocessing fallback, invokes n8n webhook, and persists structured record to DB.
  - `PATCH /records/{id}`: Performs targeted field updates in database and sets `reviewed = true`.
  - `GET /export`: Queries all records and streams CSV export matching `API.md`.
- Created `.env.example` with environment variable placeholders (`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_BUCKET`, `STORAGE_BACKEND`).
- Updated `migrate_records.py` to use `storage.py` for migrating historical `records.json` entries into Supabase.
- Built test suite (`test_supabase_integration.py` - 6/6 passing).
- Executed real live verification against live Supabase project `expo-card-extractor` (`records` table insertion and updates, private bucket `expo-images` storage, signed URL validation, and real process restart test).
- Rotated Supabase service key and cleaned test rows from Supabase.
- Created `.gitignore` (.env, .env.*, !.env.example, .venv/, __pycache__/, node_modules/, uploads/, records.json, *.log, _old/) and moved legacy unused files (`supabase_client.py`, root `supabase_schema.sql`) to `_old/`.
- Closed Phase 8; handed off to Phase 9 (manual testing by the user on real expo images; results logged by the user in `EVALUATION.md`).
- Updated `PROGRESS.md`, `TODO.md`, and `CHANGELOG.md`.

## [Phase 4] - FastAPI Wrapper & Pipeline Integration
- Built FastAPI application (`main.py`) exposing the full orchestration API matching `API.md`.
- Implemented `POST /upload` with multipart file upload validation (JPG/PNG only, 10MB limit per `SECURITY.md`), local `uploads/` persistence, and static file mounting.
- Implemented `POST /extract` orchestrating OpenCV preprocessing, preloaded PaddleOCR text extraction, and forwarding payload to the production n8n webhook (`https://your-n8n-host/webhook/expo-extract`) with retry logic and exact `API.md` response formatting.
- Integrated application `lifespan` handler to pre-load PaddleOCR model weights at FastAPI startup, eliminating request-time blocking and connection dropouts.
- Implemented `PATCH /records/{id}` with in-memory / `records.json` persistence for manual corrections.
- Implemented `GET /export` generating downloadable CSV files of all stored records.
- Enforced zero raw PII plaintext logging across console and server outputs per `SECURITY.md`.
- Resolved Card1.jpeg `company_name: null` regression by using original image text as primary (preventing CLAHE/bilateral over-smoothing from corrupting text lines) with adaptive preprocessing fallback.
- Executed real integration tests across all 4 endpoints with sample expo card, verifying `company_name: "COMTECH ASSOCIATES"`.
- Added `CORSMiddleware` with configurable `FRONTEND_URLS` environment variable support (allowing both `http://localhost:3000` and `http://127.0.0.1:3000` by default, methods: `GET, POST, PATCH, OPTIONS`, headers: `Content-Type`).
- Added optional `source_type` (`card | paper | panaflex`) parameter to `POST /extract` request body, routing dynamically into n8n and returned response.
- Scoped Phase 11 (Live Camera Scan: auto-detect, auto-capture, auto-crop) as client-side capability in `REQUIREMENTS.md`, `ARCHITECTURE.md`, `TODO.md`, and `PROGRESS.md`.
- Updated `API.md` and `ENVIRONMENT.md`.

## [Phase 3] - n8n Orchestration Workflow
- Deployed and published n8n production webhook at `https://your-n8n-host/webhook/expo-extract`.
- Configured workflow: Webhook → Regex Field Extraction → Gemini - Extract Company Name → Merge + Confidence Score → Validate → Webhook Response.
- Fixed `Regex Field Extraction` node to handle nested `body.raw_text`, `body.image_id`, and `body.source_type` inputs.
- Resolved Google Gemini API 404 error by migrating endpoint from deprecated `gemini-1.5-flash` to active `gemini-2.5-flash` on `v1beta`.
- Hardened `PROMPTS.md` and Gemini prompt with strict negative constraint against inferring company names from email addresses or website domains.
- Verified pipeline against 3 end-to-end test cases: explicit company name extraction, null fallback for missing company names, and regression confirmation.

## [Phase 2] - Preprocessing Pipeline
- Created `preprocess.py` with standard OpenCV functions:
  - Text skew angle estimation using contour moments / `minAreaRect` and rotation via `cv2.getRotationMatrix2D`.
  - Glare mitigation and illumination normalization via CLAHE on the LAB L-channel.
  - Edge-preserving denoising via bilateral filtering.
  - Optimal DPI/resolution scaling (1.25x scaling for sub-1200px images).
- Re-evaluated all 7 expo samples (`samples/CARDS/`) comparing raw vs preprocessed OCR.
- Recovered missing URL prefix and boosted confidence on `paper3.jpeg` line 10 (`www.soulwhisperstapp`, 0.906 vs 0.899).
- Logged full metrics in `phase2_results.json`.

## [Phase 1] - PaddleOCR Setup & Real Image Testing
- Set up Python 3.12 virtual environment (`.venv`) with PaddlePaddle 3.3.1, PaddleX 3.7.2, and PaddleOCR 3.7.0.
- Resolved Windows CPU PIR executor / oneDNN incompatibility via `PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT=0`.
- Created and verified `test_ocr.py` test harness for per-image batch processing.
- Executed real OCR on 7 sample expo images (4 cards, 3 printed papers) from `samples/CARDS/`.
- Validated high-accuracy extraction for target fields (Company Name, Email, Phone, Website).



## [Unreleased] 2026-10-10
- Removed `force` param from POST /extract; 409 guard now always applies.
- CORS: removed "*" from allow_headers.
- validate_phone: now returns the original value (no reformatting); blanks only on letters or digit count outside 7-15.
- Added/confirmed: N8N_WEBHOOK_URL read from env only (no hardcoded default).

## [Unreleased] 2026-10-10 (session 2)
- No code changes. Verified CLAUDE.md honesty rules present; ran read-only PII/secret scan on 33 untracked files.

## [Unreleased] 2026-10-12
- Stopped logging the n8n response body and exception text.
- /extract guard now fails closed (503) if the record lookup errors.
- /extract re-checks the record right before saving; a concurrent result returns 409 and is not overwritten. The 409 builder is now a helper.
- /extract returns 503 if saving the result fails (was a fake 200).

## [Phase 1] - 2026-12-27 (Self-Contained FastAPI Pipeline, Security & Latency)
- Added `services/extractor.py` with native Python regex + direct Gemini 2.5 Flash REST extraction (`USE_N8N=false` default, `thinkingBudget: 0`, `25s` timeout, max `1` retry, delimiter sanitization, and code-level anti-hallucination grounding check).
- Updated `n8n/expo-extract.json` for `USE_N8N=true` parity (removed 3 leading spaces in Gemini URL, added `25000ms` timeout, `maxTries: 2`, `thinkingBudget: 0`, email-safe website regex, and PK/UAN/`0092`/slash phone regex).
- Added `API_AUTH_KEY` fail-closed auth (`X-API-Key` / `Authorization: Bearer`) on all API routes and public `GET /health`.
- Gated `/uploads` static mount to explicit `STORAGE_BACKEND=local`, stopped persistent local image caching in Supabase mode, enforced true fail-closed DB/storage errors (`503`), added `image_id` path-traversal validation, fixed `bucket` `UnboundLocalError`, hardened CORS, and added CSV formula-injection neutralization.
- Added early `409` concurrency guard keyed by both `image_id` and image SHA-256 hash.
- Added `.webp` upload & Pillow decode fallback, `1600px` max-dimension cap (`preprocess.cap_max_dimension`), in-memory `np.ndarray` PaddleOCR calls, and real `rec_scores` per-field + `ocr_mean`/`ocr_min` confidence reporting.
- Fixed `validate_phone` label stripping (`Tel:`, `Mob:`, `Cell:`, `Ph:`, `(WhatsApp)`), slash-separated dual numbers, `0092`, and UAN support; excluded email domains from website regex.
- Switched HTTP client from `requests` to pooled `httpx.Client`, replaced `opencv-contrib-python` with `opencv-python-headless`, and pinned `Pillow==12.3.0` in `requirements.txt`.
- Updated `.env.example` and added `test_phase1.py`.

## [Phase 2] - 2026-12-27 (RapidOCR, Full-Stack De-Bloat, Frontend Security & Docker)
- Replaced `paddlepaddle`/`paddleocr` with `rapidocr-onnxruntime` in `requirements.txt` and `main.py` (in-memory `np.ndarray`, real tuple confidence scores).
- Added server-side contact field re-validation (`email`, `website`, `phone`) on `PATCH /records/{id}` returning HTTP 422 on invalid edits (preserving `null` clearing).
- Hardened `Dockerfile`: minimal apt deps, non-root `appuser`, `${PORT:-8000}`, stdlib `/health` `HEALTHCHECK`.
- Removed `xlsx@0.18.5` and `three`/`@types/three` from frontend `package.json`; replaced with `write-excel-file` and Canvas2D/CSS `ThreeCanvas.tsx`.
- Added formula-injection neutralization in `exportUtils.ts`, `NEXT_PUBLIC_API_KEY` + `401`/`503` handling in `extractorService.ts`, real OCR confidence badges in `ReviewTable.tsx`, and security headers in `next.config.ts`.
- Updated `ARCHITECTURE.md`, `PROGRESS.md`, `CHANGELOG.md`, and `test_phase1.py`.

## [Phase 3] - 2026-12-27 (Live Local E2E Verification & Deployment Prep)
- Verified real RapidOCR ONNX Runtime performance in isolated `.venv` (init `432.6 ms`, cold `2204.4 ms`, warm `1122.6 ms`, `ocr_mean: 0.9973` on synthetic card).
- Verified live full-stack Playwright CLI E2E flow (`3492 ms` upload → extract → table render, `OCR 100%` badge, CSV + XLSX downloads, 0 console errors, 0 HTTP errors).
- Added Hugging Face Spaces Docker YAML frontmatter (`sdk: docker`, `app_port: 7860`) and secrets documentation to backend `README.md` and `DEPLOYMENT.md`.
- Added `SUPABASE_SERVICE_ROLE_KEY` fallback alias in `storage.py` and added `vercel.json` in frontend root.

## [Phase 4] - 2026-12-27 (Hybrid Vision, Google Search Enrichment, Reset All & Studio UI)
- Added Stage 2 Gemini 2.5 Flash Vision fallback (`should_trigger_vision` + `extract_fields_vision_gemini`) on missing fields or `ocr_mean < 0.85`.
- Added optional Stage 3 Google Search grounding (`ENABLE_WEB_ENRICHMENT=true`, `enrich_missing_with_google_search`) tagging `enriched_fields` separately from raw OCR/Vision text.
- Added authenticated `DELETE /records` endpoint + `storage.delete_all_records()` (local + Supabase) returning `{"deleted": count}`.
- Persisted `vision_used` and `enriched_fields` inside `confidence` JSONB (no DB migration needed) and exposed them on `ExtractResponse` and `RecordResponse`.
- Upgraded frontend UI into a cohesive dark/light Extraction Studio (`globals.css`, pure-CSS `ThreeCanvas.tsx`, `HeroHeader`, `UploadZone`, `ProcessingTracker`, `ReviewTable`, `ExportBar`) with `OCR xx%`, `Vision`, and `Web Enriched` badges, plus confirmation modal wired to `DELETE /records`.
- Added tests for Vision fallback, Search enrichment tagging, and authenticated `DELETE /records` (`45/45` passing).

## [Phase 5] - 2026-12-27 (Public-Ready Backend + Executive Studio Dashboard)
- Deleted dead legacy scripts (`run_all_preprocessed.py`, `test_ocr.py`, `test_preprocess.py`, `migrate_records.py`).
- Added `X-Session-ID` multi-user record isolation (`confidence._session_id`), single-record `DELETE /records/{id}`, and per-IP sliding-window rate limiter (`RATE_LIMIT_PER_HOUR`, `HTTP 429` + `Retry-After`) on `POST /extract`.
- Upgraded frontend to Executive Bento Studio Dashboard (live telemetry strip, `Try 2 Sample Cards` 1-click demo with synthetic PNGs, `Duplicates` filter tab, split Lightbox preview + inline edit modal, shimmer loading state, `X-Session-ID` persistence, and `429` toast).
- Added unit tests for session isolation and rate limiting (`70/70` passing).
