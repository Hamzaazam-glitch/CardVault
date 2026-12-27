# AUDIT_REPORT.md — ITCNA Expo Card Extractor

- **Audit Date:** 2026-12-27
- **Mode:** Strictly Read-Only (no code, schema, or database rows modified)
- **Workspace Root:** `C:\Users\Hamza\Desktop\SAP expo card extractor`
- **Sub-repositories:** `expo-card-extractor-backend-main/` (FastAPI + PaddleOCR + n8n + Supabase), `expo-card-extractor-frontend-master/` (Next.js 16.3.6 + React 19.2.8 + TypeScript + Tailwind v4)

> **Evidence & Observation Limits (`NOT OBSERVED`):**
> - **Git History:** Neither root nor either sub-directory contains a `.git` folder (`fatal: not a git repository`). Commit history cited in `PROGRESS.md` (`ed9c8ee`, `adb6759`, `9a45a7f`, `f455a86`, `1125418`) is **NOT VERIFIED** from Git.
> - **Runtime Env / Live Services:** No `.env` or `.env.local` files exist in the workspace. Live Supabase DB/Storage, live n8n webhook, live Gemini API, Docker build/run, and live PaddleOCR inference benchmarks were **NOT OBSERVED**.
> - **Verified via Execution:** Only pure unit checks on `validate_phone` (Python 3.12) and n8n regexes (Node.js) were executed read-only. Secret regex scan ran read-only across workspace files — **0 hardcoded API keys, JWTs, or live Supabase/n8n secrets found**.

---

## 1. Verified Architecture & Exact Data Flow

### Actual Implemented Stack
- **Frontend (`expo-card-extractor-frontend-master`):** Next.js `16.3.6` (App Router, client-side SPA in `src/app/page.tsx`), React `19.2.8`, TypeScript `5`, Tailwind CSS `4`, `framer-motion`, `three` (`ThreeCanvas.tsx`), `xlsx@0.18.5`. No API routes, no auth layer, no `Dockerfile`.
- **Backend (`expo-card-extractor-backend-main`):** FastAPI `0.141.1`, Uvicorn `0.54.0`, Pydantic `2.13.5`, `supabase==2.32.0`, `requests==2.34.2`, `opencv-contrib-python==4.10.0.84`, `paddlepaddle==3.3.1`, `paddleocr==3.7.0`, Python `3.12-slim` (`Dockerfile`).
- **Workflow (`n8n/expo-extract.json`):** Webhook (`POST /expo-extract`) → Code (`Regex Field Extraction`) → HTTP Request (`Gemini - Extract Company Name`, `gemini-2.5-flash`) → Code (`Merge + Confidence Score`) → Code (`Validate (Flag, Don't Reject)`) → Respond to Webhook.
- **Database & Storage (`supabase/schema.sql`):** Postgres `public.records` table (RLS enabled, 0 public policies) + private storage bucket `expo-images` (`public = false`, 10 MB limit, `image/jpeg`, `image/png`, `image/pjpeg`). Local fallback: `records.json` + `uploads/`.

### Exact End-to-End Data Flow
```
User (UploadZone.tsx)
  └─▶ 1. POST {API_BASE_URL}/upload  (multipart file; extractorService.ts:105)
        ├─ Validates ext/MIME (.jpg/.jpeg/.png) & size ≤10 MB (storage.py:25-27, 63-79)
        ├─ ALWAYS writes local copy to uploads/{uuid}{ext} (storage.py:121-126)
        ├─ Uploads bytes to Supabase private bucket + creates 3600s signed URL (storage.py:129-147)
        └─ Inserts initial empty row in records (main.py:231-241; failure only logs warning)

  └─▶ 2. POST {API_BASE_URL}/extract  ({ image_id, source_type }; extractorService.ts:169)
        ├─ Guard: storage.get_record(image_id) → 503 on error, 409 if reviewed or any field non-null (main.py:397-415)
        ├─ Checks N8N_WEBHOOK_URL → 503 if empty (main.py:417-422)
        ├─ Reads image bytes (local uploads/ first, else Supabase download + caches locally; storage.py:166-198)
        ├─ Decodes via cv2.imdecode, writes temp JPEG uploads/{id}_{uuid}.jpg (main.py:442-456)
        ├─ Stage 1: Raw PaddleOCR under global _ocr_inference_lock; discards rec_scores (main.py:463-468)
        ├─ Stage 2: ONLY if len(texts) < 3 → preprocess_image() → temp JPEG → PaddleOCR again (main.py:479-496)
        ├─ Stage 3: Blocking requests.post(N8N_WEBHOOK_URL, timeout=45) up to 3x retries (main.py:513-532)
        │     ├─ n8n Regex extracts email, phone (1st match), website (n8n/expo-extract.json:21-25)
        │     ├─ n8n calls Gemini 2.5 Flash for company_name only (n8n/expo-extract.json:39-73)
        │     └─ n8n Merge sets heuristic confidence (1.0/0.90/0.0) & Validate lowers bad fields to 0.3
        ├─ sanitize_extraction() blanks invalid fields to null / 0.0 (main.py:303-348, 572-580)
        ├─ Pre-save re-check get_record() → 409 if concurrently populated (main.py:598-605)
        ├─ storage.insert_record() upsert → 503 on failure (main.py:607-612)
        └─ finally: deletes ocr_temp_path & prep_temp_path (main.py:623-633)

  └─▶ 3. Review & Export (ReviewTable.tsx, ExportBar.tsx, exportUtils.ts)
        ├─ Mount / Refresh / Export / Retry-check: GET /records (returns fresh 3600s signed URLs)
        ├─ Inline edit / Reviewed checkbox: PATCH /records/{id} (per-row client queue; no server validation on fields)
        └─ Export CSV / Excel: fetches fresh GET /records then builds file client-side (GET /export unused by UI)
```

---

## 2. 12-Point Security & Bug Verification Table

| # | Issue | Status | Evidence (`file:line`) | Risk |
|---|---|---|---|---|
| 1 | **Unauthenticated `/uploads` static mount & Supabase Storage permissions** | **FAIL** (local mount) / **PASS** (Supabase RLS) | `main.py:119` mounts `/uploads` unconditionally even when `STORAGE_BACKEND=supabase`; `storage.py:121-126` always writes every uploaded card locally to `uploads/`. `supabase/schema.sql:31,40` correctly enables RLS with no public policies and sets `expo-images` `public = false`. | **High** — Any caller who guesses/learns a filename or UUID can read raw PII card photos without auth in prod; unbounded local disk PII retention. |
| 2 | **Unauthenticated FastAPI endpoints & lack of rate limiting** | **FAIL** | `main.py:173` (`POST /upload`), `main.py:387` (`POST /extract`), `main.py:636` (`PATCH /records/{id}`), `main.py:676` (`GET /records`), `main.py:747` (`GET /export`). Zero auth middleware, API key, JWT, or rate-limit checks. | **Critical** — Public URL exposure leaks all collected expo leads + signed image URLs, allows arbitrary edits, storage flooding, and Gemini quota exhaustion. |
| 3 | **Fail-closed `/extract` guard behavior** | **PARTIAL** | `main.py:397-402` and `main.py:598-602` correctly return `HTTP 503` if `storage.get_record()` raises. **However**, `storage.py:303-319` silently falls through to local `records.json` (returning `None` → fails **open**) if `get_supabase_client()` returns `None` on init error or if `STORAGE_BACKEND` is misnamed (e.g. typo). | **High** — Transient Supabase client init failure bypasses the 409 guard and overwrites/re-runs OCR against local empty state. |
| 4 | **CORS (`FRONTEND_URLS` vs wildcard)** | **PARTIAL** | No wildcard `*` in `allow_origins` or `allow_headers` (`main.py:110-116`, `allow_headers=["Content-Type", "Authorization"]`). **However**, `main.py:48-55` unconditionally merges `DEFAULT_ORIGINS` (`localhost:3000`, `127.0.0.1:3000`) into `allowed_origins` even in production, with `allow_credentials=True`, and does not strip `*` if accidentally put in `FRONTEND_URLS`. | **Medium** — Localhost origins remain trusted in production; typoed wildcard env breaks credentials or widens access. |
| 5 | **Concurrent / empty `/extract` & `HTTP 409` conflict handling** | **PARTIAL** | Non-empty/reviewed rows return `409` skipping OCR/n8n (`main.py:404-415`); frontend handles `409` recovery cleanly (`page.tsx:419-486`, `extractorService.ts:187-218`). **However**, two parallel `POST /extract` calls on the same *empty* `image_id` both pass the initial guard, both run full OCR + n8n + Gemini sequentially under `_ocr_inference_lock`, and only the second is stopped by the pre-save re-check (`main.py:598-605`). All-`null` completed extractions also bypass `409` forever. TOCTOU window remains between `get_record` and `upsert` (`storage.py:225`). | **Medium** — Wasted CPU/Gemini calls and duplicate billing on concurrent empty requests; re-extraction loop on unreadable cards. |
| 6 | **`tel:` prefix handling & `validate_phone` (PK + intl)** | **FAIL** | Tested live (Python 3.12 + Node.js): `n8n/expo-extract.json:21` strips `Tel:`/`Mob:` prefixes before returning, so normal flow avoids it — **but** direct `validate_phone('Tel: +92 300 1234567')` or `Mob:` returns `None`, `PATCH /records/{id}` does not validate phones at all (`main.py:637-661`), and `validate_phone` **blanks** `'021-35831234/35831235'` → `None` (`main.py:268` regex misses `/` without spaces) and `'+92 300 1234567 (WhatsApp)'` → `None`. n8n regex truncates `'0092 300 1234567'` → `'0092 300 1234'` and misses PK UAN `'111-222-333'` → `null`. | **High** — Valid Pakistani landlines, dual numbers, `0092` numbers, and UAN numbers are silently dropped or truncated. |
| 7 | **Temp-file cleanup (`finally` block)** | **PASS** (OCR temps) / **FAIL** (cache) | `main.py:623-633` deletes both unique-UUID `ocr_temp_path` and `prep_temp_path` inside `finally:`. **However**, `storage.py:121-126` & `189-192` permanently cache original uploaded images in `uploads/{image_id}{ext}` with zero eviction/TTL. | **Low–Medium** — OCR temp leak is fixed; persistent local cache leaks disk and retains PII indefinitely. |
| 8 | **Orphaned DB row & storage cleanup** | **FAIL** | In `POST /upload` (`main.py:239-241`), if `storage.insert_record()` fails it only logs a warning and returns `201 Created`, leaving an orphaned image in Supabase Storage. Failed `/extract` leaves an empty DB row + uploaded image forever. `page.tsx:897` (`handleDeleteRow`) only removes from React state; no `DELETE /records/{id}` endpoint or cleanup job exists. | **Medium** — Storage and DB accumulate orphaned PII records and images over time. |
| 9 | **`null` `company_name` & LLM hallucination guard** | **FAIL** (prompt-only) | `n8n/expo-extract.json:51` instructs Gemini not to infer from email/domain and returns `null` when absent, and `main.py:293-300` only checks `any(c.isalpha() for c in v)`. There is **no code-level grounding check** verifying the returned `company_name` appears in `raw_text` (or doesn't match the email/website domain). Also raw OCR text is concatenated directly inside `<<<...>>>` (prompt injection vector). | **Medium** — Hallucinated or prompt-injected company names pass validation with fake `0.90` confidence. |
| 10 | **Fake vs real OCR confidence reporting** | **FAIL** | `main.py:468` & `490` extract `rec_texts` and **discard `rec_scores` completely**. `n8n/expo-extract.json:77` fabricates confidence (`1.0`/`0.0` for regex fields, `0.90`/`0.0` for Gemini, `0.3` on failed sanity check). `ReviewTable.tsx` never displays or highlights low-confidence values (only empty fields). `EXTRACT_MIN_CONFIDENCE` (`main.py:566`) therefore filters against heuristic flags, not OCR quality. | **Medium** — Operators have no real OCR certainty signal to prioritize manual review. |
| 11 | **Docker configuration validity** | **FAIL** (prod readiness) | `Dockerfile:23` hardcodes `--port 8000` (ignores cloud `$PORT`). No `HEALTHCHECK` and no `/health` endpoint in `main.py`. No PaddleOCR model warm-up during build (downloads models on every cold start). Runs as `root` (no `USER`). Uses `opencv-contrib-python==4.10.0.84` instead of slim headless wheel. `FLAGS_use_onednn=0` missing from `Dockerfile:3-5` (only in `main.py:19`). Frontend has no `Dockerfile`. Build itself: **NOT OBSERVED**. | **High** — Fails PaaS port binding (Render/Railway/Cloud Run), slow cold starts/OOM risk, missing health probes. |
| 12 | **Additional defects found in audit (n8n regex, CSV injection, upload mismatch, deps, bug)** | **FAIL** | • **Email→Website bug:** `n8n/expo-extract.json:21` website regex has no `@` lookbehind → Node test confirmed `'info@acme.com'` yields `website: "acme.com"` (also misses `.co`/`.de`/`.uk`/`.ae`).<br>• **Leading spaces in Gemini URL:** `n8n/expo-extract.json:39` has `"   https://generativelanguage..."`.<br>• **CSV/Excel Formula Injection (CWE-1236):** `exportUtils.ts:147-153` and `main.py:782-795` do not escape leading `= + - @ \t \r` (note: `+92...` phone numbers can trigger formula parsing in Excel).<br>• **WebP mismatch:** `UploadZone.tsx:18,41,110` accepts `.webp`, backend `storage.py:25` rejects it with `400`.<br>• **UnboundLocalError risk:** `main.py:701,712` references `bucket` in `except` if `client.storage.from_()` fails.<br>• **Vulnerable dep:** `package.json:20` pins `xlsx@0.18.5` (known SheetJS CVEs; unpatched on npm).<br>• **No security headers:** `next.config.ts` is empty. | **High** — Corrupted website exports, Excel formula injection on untrusted card text, broken WebP uploads, unpatched npm dependency. |

---

## 3. Performance Bottlenecks (Ranked by Impact on Response Time)

| Rank | Bottleneck | Evidence (`file:line`) | Impact & Details |
|---|---|---|---|
| **1** | **Unoptimized PaddleOCR pipeline + global serialization lock** | `main.py:63, 74, 463-468, 487-490` | PaddleOCR **IS** initialized once as a singleton in `lifespan` (`main.py:84-88`, good — NOT per-request). However: (a) `PaddleOCR(use_angle_cls=True, lang="en")` leaves doc unwarping & orientation classifiers enabled (per `PROGRESS.md`, disabling them cut Paper 112s → 73s and Card 64s → 55s on CPU, though **NOT OBSERVED** here); (b) `_ocr_inference_lock` holds a single global mutex across **both** Stage 1 and Stage 2 OCR, serializing all concurrent requests. |
| **2** | **No downscaling before Stage 1 OCR + double OCR fallback + upscaling trap** | `main.py:463-496`, `preprocess.py:80-104` | Raw phone photos (often 12 MP / 4000×3000 px) go straight into Stage 1 PaddleOCR with no max-dimension cap, causing massive CPU latency and RAM spikes. On `<3` detected lines, Stage 2 runs `preprocess_image()` (CPU `bilateralFilter` + `CLAHE` + `minAreaRect` skew) **and** `resize_optimal()` upscales sub-1200px images (`target_min_dim=1200`), which previously slowed CPU OCR ~1.8× (`PROGRESS.md`). |
| **3** | **Retry multiplication & missing timeouts (FastAPI ↔ n8n ↔ Gemini)** | `main.py:513-532`, `n8n/expo-extract.json:54,64-65`, `extractorService.ts:9` | FastAPI uses blocking `requests.post(timeout=45)` with 3 retries + linear sleep (`1.5s`, `3.0s`) = up to **139.5s** just for n8n (retries even on `4xx` / bad JSON, and creates a new TCP/TLS connection per call without `requests.Session`). Meanwhile n8n HTTP Request has **no `timeout`** and `retryOnFail: true` (default 3 tries, 2s wait) → up to **9 Gemini calls** per card. Combined worst case (~240–330s) exceeds frontend `TIMEOUT_EXTRACT_MS = 180_000` (180s), causing client aborts while backend keeps processing and saves orphaned results. |
| **4** | **`gemini-2.5-flash` default thinking latency** | `n8n/expo-extract.json:39,49` | `generationConfig` only sets `response_mime_type: "application/json"` without `thinkingConfig: { thinkingBudget: 0 }`. Default reasoning tokens on `gemini-2.5-flash` add avoidable seconds and cost for a single-field extraction task. |
| **5** | **Unnecessary disk I/O round-trips for OCR** | `main.py:451-456, 486` | `extract_fields` decodes image bytes to `img_cv`, re-encodes to JPEG on disk (`cv2.imwrite`), and passes the file path to PaddleOCR — twice if fallback triggers — even though `test_preprocess.py:39` shows `ocr.predict(input=np.ndarray)` accepts in-memory arrays directly. |
| **6** | **Redundant full-table `GET /records` fetches & unpaginated signed-URL signing** | `page.tsx:180,204,295,427`, `ExportBar.tsx:35`, `main.py:676-744` | `GET /records` has no pagination/limit and batch-signs every historical image on every page load, manual refresh, retry pre-check, 409 fallback, and export. On a 1,000-card expo, this grows linearly in latency and payload size. |
| **7** | **Frontend continuous WebGL RAF loop & heavy background** | `ThreeCanvas.tsx:96,129-156` | `linesMaterial` is allocated and never used; `requestAnimationFrame` keeps firing continuously even when `document.hidden === true` (skips draw only). Minor CPU/battery drain on laptops. |

---

## 4. Deployment Blockers

Must be resolved **before** exposing this app to real ITCNA expo users or public internet:

1. **Zero API Authentication + Unauthenticated `/uploads` Static Mount** (`main.py:119, 173, 387, 636, 676, 747`) — Immediate PII data breach risk.
2. **Dockerfile Production Gaps** (`Dockerfile:23`) — Hardcoded `--port 8000` (fails `$PORT`-based PaaS), no `/health` endpoint or `HEALTHCHECK`, no build-time model warm-up (slow cold start / memory spike), running as `root`.
3. **Timeout Mismatch & Retry Storm** (`main.py:513-532`, `n8n/expo-extract.json:54,64`, `extractorService.ts:9`) — Backend worst-case exceeds 180s frontend timeout; n8n URL has 3 leading spaces (`n8n/expo-extract.json:39`) and no HTTP timeout.
4. **Silent Data Corruption in Parsing/Export** (`n8n/expo-extract.json:21`, `main.py:268`, `exportUtils.ts:147`, `main.py:782`) — Emails turn into websites, valid PK dual/UAN/`0092` numbers are dropped/truncated, and CSV/Excel exports lack formula-injection escaping (`+92...`).
5. **No `.git` History & Missing Production Env Validation** — Workspace has no `.git` metadata (cannot audit diffs/rollbacks or verify `PROGRESS.md` commits); `extractorService.ts:4` silently falls back to `http://127.0.0.1:8000` if `NEXT_PUBLIC_API_URL` is unset.
6. **Fail-Open Storage Fallback & Unbounded Local Disk Cache** (`storage.py:121-126, 303-319`) — Client init failure silently falls back to empty `records.json`; uploaded images stay in `uploads/` forever.

---

## 5. Docs vs Code Mismatch Summary

All 23 markdown files across both repos were checked (backend: `AGENTS.md`, `AI_ARCHITECTURE.md`, `API.md`, `ARCHITECTURE.md`, `CHANGELOG.md`, `CLAUDE.md`, `DATABASE.md`, `DEPLOYMENT.md`, `ENVIRONMENT.md`, `EVALUATION.md`, `PRODUCT_SPEC.md`, `PROGRESS.md`, `PROMPTS.md`, `README.md`, `REQUIREMENTS.md`, `SECURITY.md`, `TESTING.md`, `TODO.md`; frontend: `AGENTS.md`, `CLAUDE.md`, `README.md`, `UI_UX.md`, `WIREFRAMES.md`). Key mismatches:

| Doc File | Claim in Doc | Actual Code Reality |
|---|---|---|
| `ARCHITECTURE.md:11-28`, `AGENTS.md:4-5` | Says **n8n** owns preprocessing + PaddleOCR and **FastAPI** is a thin wrapper for parsing. | **Inverted:** FastAPI owns preprocessing (`preprocess.py`) + PaddleOCR (`main.py:463-496`), while n8n only runs Regex + Gemini (`n8n/expo-extract.json`). |
| `AI_ARCHITECTURE.md:8`, `UI_UX.md:14` | Claims real per-line PaddleOCR confidence is surfaced and low-confidence fields highlighted with yellow border in UI. | `rec_scores` are discarded (`main.py:468`); confidence is fake/heuristic (`1.0`/`0.90`/`0.3`/`0.0`); `ReviewTable.tsx` never reads `confidence`. |
| `API.md:23-24, 59-79`, `TODO.md:21` | `PATCH /records/{id}` & `POST /extract` examples/notes match mostly, **but** `POST /extract` actually returns `409 Conflict` and `503` (neither documented in `API.md:23-24`), and `PATCH` has a Supabase vs local confidence difference (replace vs merge in `storage.py:276-280`). | `API.md` omits `409` and `503` on `/extract`, and `DELETE /records/{id}` doesn't exist despite UI delete button (`ReviewTable.tsx`). |
| `ENVIRONMENT.md:8` | Lists `OPENAI_API_KEY= # or GEMINI_API_KEY` as backend env var. | Backend never reads either key; Gemini key lives only inside n8n credentials (`Header Auth`). Also omits `SUPABASE_BUCKET`, `STORAGE_BACKEND`, `EXTRACT_MIN_CONFIDENCE`, `PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT`. |
| `n8n/expo-extract.json:73,87` | Node notes say `"Calls Gemini 1.5 Flash"` and `"0.8/0.0 for LLM"`. | Actually calls `gemini-2.5-flash` (`line 39`) and assigns `0.90` (`line 77`). |
| `PROGRESS.md:3-10, 41, 88` | References git commits (`ed9c8ee`, etc.) and `.gitignore` checks; top says Concurrency Hardened, Session 2 says top line said "Not started", Session 3 says `validate_phone` is fine for n8n. | No `.git` exists in workspace; `PROGRESS.md` is internally stale across sessions; `TODO.md:23-32` still leaves Phases 5/6/7 unchecked despite implemented code. |
| `frontend/README.md` | Generic unmodified `create-next-app` template. | Does not document `NEXT_PUBLIC_API_URL` or backend dependency. |
| `SECURITY.md:1-4` | Requires restricted storage access, no raw PII exposure, JPG/PNG only. | Supabase RLS is aligned, **but** unconditional `/uploads` mount (`main.py:119`), unauthenticated APIs, and frontend accepting `.webp` (`UploadZone.tsx:18`) violate it. |
| `CLAUDE.md` (backend) | Defines honesty/verification rules (added 2026-10-10) and references `PROGRESS.md` / `TODO.md`. | **Aligned** as process guidance; honored in this audit. Frontend `CLAUDE.md` is simply `@AGENTS.md` (Next.js autogenerated note). |

---

## 6. Proposed Phase-Wise Fix Plan (3–4 Short Phases)

> Do **not** start any phase until approved. Recommended execution order:

### Phase 1 — Security & Deployment Blockers (Highest Priority)
- Remove or gate `/uploads` static mount to `STORAGE_BACKEND=local` only (`main.py:119`), and stop keeping permanent copies in `uploads/` in Supabase mode (`storage.py:121-126`).
- Add API authentication (Supabase JWT verification or signed backend API key header) + basic rate limiting on all FastAPI endpoints, plus strict fail-closed handling when `STORAGE_BACKEND=supabase` and `get_supabase_client()` is `None` (`storage.py:303-319`).
- Restrict CORS in production (remove hardcoded `localhost` defaults when `APP_ENV=production`, reject `*` with credentials), add `/health` endpoint, update `Dockerfile` for `$PORT`, `FLAGS_use_onednn=0`, non-root `USER`, `HEALTHCHECK`, headless OpenCV, and build-time model warm-up.
- Add CSV/Excel formula-injection neutralization (`'`, tab, `= + - @`) in both `main.py:782` and `exportUtils.ts:147`, and replace/upgrade `xlsx@0.18.5` (or switch to `exceljs`).

### Phase 2 — Extraction Accuracy, Validation & Bug Fixes
- Fix `n8n/expo-extract.json`: trim leading spaces in Gemini URL (`line 39`), add negative lookbehind `(?<![@\w.-])` to website regex + expand TLDs (`.co`, `.uk`, `.ae`, `.de`, `.biz`, `.info`), fix `0092` & UAN phone regexes, set HTTP timeout (`20s`), limit retries, and set `thinkingConfig: { thinkingBudget: 0 }` on `gemini-2.5-flash`.
- Fix `validate_phone` (`main.py:254-279`) to strip optional `Tel:`/`Mob:`/`Fax:`/`(WhatsApp)` noise, split `/` with or without spaces (`021-35831234/35831235`), and optionally validate fields on `PATCH`.
- Add deterministic post-check grounding `company_name` against `raw_text` (rejecting domain-only hallucinations and sanitizing `<<<`/`>>>` prompt delimiters).
- Fix `UploadZone.tsx` (align accepted types with backend JPG/PNG), `main.py:701` (`bucket = None` guard before `try`), and add `DELETE /records/{id}` + orphan upload cleanup on failed `insert_record` (`main.py:239`).

### Phase 3 — Performance & Real Confidence Pipeline
- Add **max-dimension downscaling** (e.g. cap longest side at `1600–2000 px`, never upscale blindly on Stage 1) and pass in-memory `np.ndarray` directly to `ocr.predict()` (drop disk JPEG round-trips).
- Benchmark and enable lightweight PaddleOCR flags (Config D: disable unused doc unwarping/orientation classifiers) on a real card/paper/panaflex test set (`EVALUATION.md`).
- Switch `requests.post` to a pooled `requests.Session`, avoid retrying `4xx`, align timeouts (FastAPI ≤ 25s × 2 = ~50s, n8n Gemini timeout ≤ 15s, frontend timeout = 120s), and add an in-flight per-`image_id` lock dict to prevent concurrent duplicate OCR on empty records.
- Capture real PaddleOCR `rec_scores` (mapped per matched field line) instead of discarding them, persist true confidence scores, and highlight low-confidence fields in `ReviewTable.tsx`.

### Phase 4 — Pagination, Hygiene & Docs Sync
- Add pagination (`?limit=&offset=`) to `GET /records` and reduce redundant client refetches; clean up unused `linesMaterial` and pause RAF properly when hidden in `ThreeCanvas.tsx`.
- Sync `ARCHITECTURE.md`, `API.md` (document `409`/`503`/auth), `ENVIRONMENT.md`, `AI_ARCHITECTURE.md`, `n8n` node notes, and `frontend/README.md` with actual code.
- Re-initialize proper Git tracking with `.gitignore` verification and add automated unit tests for `validate_phone`, n8n regexes, `409` concurrency, CSV escaping, and `PATCH` confidence merging.
