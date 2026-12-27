# PROGRESS.md

## Status: Concurrency Hardened, Extraction Guard Active, Config D Benchmarked

- **Last Updated**: October 7, 2026
- **DONE + Verified**:
  - Global OCR inference lock (`_ocr_inference_lock`) fixing native crash on parallel `/extract`.
  - `N8N_WEBHOOK_URL` hardcoded default removed; returns 503 if unset.
  - Fix 3 `/extract` guard: returns 409 Conflict if record exists with `reviewed=true` or non-null fields (verified live: OCR skipped, <0.2s response; PATCH edits preserved).
  - Unique temporary filenames per call (`{image_id}_{uuid}.jpg`, `prep_{image_id}_{uuid}.jpg`) with guaranteed `finally` cleanup (verified 0 remaining temp files).
  - Documentation clean-up and stale note removal.
- **TRIED + REVERTED**:
  - Fix 2 resize before Stage 1 OCR: `resize_optimal` upscaled sub-1200px photos by 1.25x-1.67x, increasing pixel count and slowing down CPU OCR by ~1.8x (Card 43s -> 79s, Paper 69s -> 121s). Reverted back to raw image pass.
- **BENCHMARK (2 photos, 1 run each; panaflex NOT TESTED)**:
  - PaddleOCR pipeline configs A–D evaluated on Card and Paper.
  - Config D (`use_doc_unwarping=False`, `use_doc_orientation_classify=False`, `use_textline_orientation=False`) was fastest: Card 55s (vs 64s on A), Paper 73s (vs 112s on A).
  - Detected line counts (10 on Card, 48 on Paper) and extracted fields remained 100% identical across all configs.
  - NOT applied yet; needs testing on more photos and repeated runs before changing production defaults.
- **KNOWN OPEN**:
  - Parallel same-id `/extract` race condition: guard does not stop simultaneous extractions for the same empty record because neither has committed fields to DB yet.
  - Guard fails open (allows extraction) if DB read errors.

## Phases
- [x] Phase 1 — PaddleOCR setup & test
- [x] Phase 2 — Preprocessing pipeline
- [x] Phase 3 — n8n workflow (image → OCR → raw text)
- [x] Phase 4 — FastAPI wrapper (extraction endpoints)
- [ ] Phase 5 — Field parsing (regex + LLM)
- [ ] Phase 6 — Frontend (upload + review table)
- [ ] Phase 7 — Validation + manual edit
- [x] Phase 8 — Supabase storage + export (CLOSED)
- [ ] Phase 9 — Manual testing by the user on real expo images; results logged by the user in EVALUATION.md
- [ ] Phase 10 — Deploy (Handoff Assets Prepared)
- [ ] Phase 11 — Live Camera Scan (auto-detect, auto-capture, auto-crop)

### Session Wrap-Up Note (Oct 7, 2026)
- **Pending Priority Order**:
  1. Config D validation (more photos + repeat runs).
  2. Phone validator (dots, slash, comma, Ext/x).
  3. Stop logging n8n error body.
  4. CORS FRONTEND_URLS restore.
  5. Dockerfile ($PORT + model warm-up).
  6. Orphan row/temp file cleanup.
  7. n8n Gemini retry.
  8. Accuracy test (EVALUATION.md).
  9. Auth decision.
  10. Pre-commit scan + push.

- **Notes for Next Session:**
  - **Storage**: `STORAGE_BACKEND=supabase`. Local fallback (`records.json` + `uploads/`) is dev-only. `records.json` holds 10 old test records (gitignored).
  - **Server Run Command**: Run server WITHOUT `--reload`:
    `.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000`
  - **Rules**: One phase per session; null never guessed; no raw PII in logs; diagnose root cause before fixing; ask before any write to Supabase beyond what endpoints do.



## Session wrap-up 2026-10-10
Verified with raw output:
- main.py compiles (py_compile exit 0).
- /extract 409 guard live-tested on real server: reviewed row -> 409, row with fields -> 409, body with extra "force" field -> 409. Log shows no PaddleOCR or n8n call on 409.
- `force` param removed from /extract (not in API.md).
- CORS: "*" removed from allow_headers; live preflight: localhost:3000 allowed, random origin rejected (400).
- validate_phone: returns value as-is; None only if letters other than ext/x, or first-segment digit count outside 7-15; 16/16 fake test inputs matched expectation.
- Temp files (ocr_temp_path, prep_temp_path) are deleted in a finally block (code lines read).
- .gitignore covers .env, uploads/, .venv/, records.json, __pycache__/ (git check-ignore -v).
NOT OBSERVED / NOT TESTED:
- Live /extract on an empty record after guard change.
- Whether n8n sends phone with a prefix like "Tel:" (validator would blank it).
- Live CORS with an extra origin from FRONTEND_URLS.
- Docker build. PaddleOCR Config D speed (not applied; panaflex untested).
- Frontend global lock + 409 handling (frontend work, reports only).
Known limits: guard fails open if the DB read errors; two parallel /extract on the same empty id both pass the guard; no authentication; /uploads is an open static dir; n8n error body is still logged (main.py ~526).
Repo state: git init, 0 commits, all files untracked. Earlier diffs in reports were hand-written, not from git.
Next (in order): CLAUDE.md honesty rules, PII scan, baseline commit, Config D validation, stop logging n8n error body, accuracy test, auth decision, one cleanup, private repo push, CEO handoff note.

## Session 2 wrap-up 2026-10-10
Verified with raw output:
- CLAUDE.md: "Honesty rules" section exists (line 22), file has 29 lines. Non-ASCII chars only on lines 1, 8, 9 (original em dash/arrow, not corruption). No append was needed.
- PII/secret scan (read-only, 33 untracked files, 0 binary files): 0 hits for jwt, sk-, AIza, hstgr.cloud, supabase ref. .env, uploads/, .venv/, records.json, __pycache__/ are NOT in the candidate list.
NOT OBSERVED / NOT DONE:
- Scan hits not yet checked line by line: API.md:77, n8n/expo-extract.json:53, PROMPTS.md:13, test_supabase_integration.py:63,65,66 (masked check pending).
- Baseline git commit: NOT DONE (repo still 0 commits).
- PROGRESS.md top line still says "Status: Not started" (stale, not edited).
Next (in order): masked check of scan hits, baseline commit (specific files only), stop logging n8n error body (main.py ~526), guard fail-closed, Config D speed test, accuracy test, auth decision, one cleanup, private repo push, CEO handoff note.

## Session 3 wrap-up 2026-10-12
Verified with raw output (commits: ed9c8ee baseline, adb6759, 9a45a7f, f455a86, 1125418):
- n8n error body and exception text are no longer logged (git diff shown, py_compile exit 0).
- Guard fails closed: 503 if the record lookup errors (TESTCLIENT test, not live).
- Pre-save re-check: a concurrent extract returns 409 and does not overwrite (TESTCLIENT test, not live).
- If saving the result fails, /extract returns 503 instead of a fake 200 (TESTCLIENT test, not live).
- n8n phone regex does not capture labels like Tel: or Mob: (code read + run on fake inputs), so validate_phone never sees them.
- Server started on 127.0.0.1:8000 (ready + startup complete in raw log). Earlier starts crashed during model load (access violation c0000005) while free RAM was very low; cause not proven.
NOT OBSERVED / NOT TESTED:
- Live concurrent requests, live /extract on an empty record, PaddleOCR Config D speed, Docker build.
- Frontend lock and 409 handling beyond manual UI testing by the owner.
Known limits: no authentication; /uploads static mount is always on (main.py:119); if the Supabase client cannot be created the guard falls back to local records; PATCH confidence is replaced in Supabase but merged locally; n8n takes only the first phone-like match; worst-case /extract about 250 s vs frontend timeout 180 s; orphan rows and images possible; confidence values are heuristic (1.0 / 0.9 / 0.0), not OCR scores.
Next: /uploads mount local-only, auth (Supabase login), accuracy test on real expo photos, Config D, cleanup, CEO handoff note.

## Phase 1 wrap-up 2026-12-27 (Backend Self-Contained Pipeline, Security & Latency)
Verified with raw `pytest` + `dependency-doctor` output:
- Native Python extraction (`services/extractor.py`) enabled by default via `USE_N8N=false`; direct Gemini 2.5 Flash REST via pooled `httpx.Client` (`thinkingBudget: 0`, `temperature: 0`, `25s` timeout, max `1` retry) + delimiter escaping + anti-hallucination domain-grounding check.
- Legacy `USE_N8N=true` path preserved; `n8n/expo-extract.json` fixed (leading URL spaces trimmed, `25000ms` timeout, `maxTries: 2`, `thinkingBudget: 0`, consistent phone/website regexes).
- Security & reliability: `API_AUTH_KEY` guard (`X-API-Key` / `Authorization: Bearer`, constant-time compare, fail-closed `503` in prod when unset, `/health` public), `/uploads` mounted in explicit `local` mode only, no persistent local caching in Supabase mode, true fail-closed Supabase storage (`503` instead of silent fallback to `records.json`), `image_id` path-traversal rejection, `bucket` `UnboundLocalError` fixed, early `409` in-flight guard keyed by `image_id` and SHA-256 content hash, CSV formula-injection escaping (`sanitize_csv_cell`), CORS wildcard/prod-localhost hardening.
- Accuracy & OCR speed: website regex excludes email domains; phone regex & `validate_phone` support `0092`, `+92`, `03xx`, landlines, Pakistani UANs (`111-xxx-xxx`), slash-separated dual numbers, and strip `Tel:`/`Mob:`/`Cell:`/`Ph:`/`(WhatsApp)`; `.webp` accepted with Pillow decode fallback; max `1600px` resize cap (`cap_max_dimension`); in-memory `np.ndarray` OCR (no temp JPEG disk round-trips); real PaddleOCR `rec_scores` captured per field plus `ocr_mean`/`ocr_min`.
- `requirements.txt` cleaned (`requests` removed, `opencv-python-headless`, `Pillow==12.3.0` added); `dependency-doctor` offline check: 0 findings.
NOT OBSERVED / NOT TESTED:
- Live PaddleOCR inference benchmark with `cv2`/`numpy`/`paddleocr` (not installed in host global Python env).
- Live Gemini 2.5 Flash, live Supabase, live n8n webhook, Docker build/run.
- Frontend changes (reserved for Phase 2).

## Phase 2 wrap-up 2026-12-27 (RapidOCR Swap, Frontend De-Bloat & Hardened Docker)
- Backend: replaced `paddlepaddle`/`paddleocr` with `rapidocr-onnxruntime>=1.4,<2`; updated `main.py` singleton lifespan + `_run_ocr_on_array()` for `(result, elapse)` tuples on in-memory `np.ndarray`; added contact field re-validation (`email`/`website`/`phone`, `422` on invalid, `null` allowed to clear) to `PATCH /records/{id}`; removed obsolete MKLDNN/oneDNN env vars; hardened `Dockerfile` (minimal `libgl1`/`libglib2.0-0`, non-root `appuser`, `${PORT:-8000}`, stdlib `/health` `HEALTHCHECK`).
- Frontend: removed `xlsx@0.18.5` (CVE) → `write-excel-file`; removed `three` + `@types/three` → lightweight Canvas2D + CSS ambient `ThreeCanvas.tsx`; added formula-injection neutralization (`neutralizeFormulaCell`) for CSV & XLSX while keeping `+92...` phone numbers readable; added optional `NEXT_PUBLIC_API_KEY` (`X-API-Key`) + clean `401`/`503` handling in `extractorService.ts`; surfaced real `ocr_mean` & low-confidence (<75%) field indicators in `ReviewTable.tsx`; added defensive security headers in `next.config.ts`.
- Docs updated: `ARCHITECTURE.md`, `PROGRESS.md`, `CHANGELOG.md`.

## Phase 3 wrap-up 2026-12-27 (Live Local E2E & Deployment Prep)
Verified with raw command output:
- **Docker:** Daemon NOT running (`npipe:////./pipe/dockerDesktopLinuxEngine` unavailable), so backend ran in isolated `.venv` (`requirements.txt` installed cleanly). Note: `rapidocr-onnxruntime 1.4.4` pulled `opencv-python 5.1.0.95` alongside `opencv-python-headless 4.10.0.84` (worth deduplicating in Docker).
- **Real RapidOCR Latency (synthetic PNG card, CPU):** Init `432.6 ms`, cold inference `2204.4 ms`, warm inference `1122.6 ms` (~40×–60× faster than historical PaddleOCR 43s–112s). Detected 4/4 lines (`ocr_mean: 0.9973`, `ocr_min: 0.9946`); regexes extracted `info@acmetech.pk`, `0300-1234567` (from `Tel:0300-1234567`), and `www.acmetech.pk`.
- **Live Playwright CLI E2E (`http://localhost:3000` → `http://127.0.0.1:8000`):** `GET /health` returned `200 OK` (`{"status":"ok","mode":"native","storage":"local"}`). Full upload → extract → `ReviewTable` render finished in **`3492 ms`**; email, phone, website, and `OCR 100%` badge rendered; both `expo_cards_export_2026-12-27.csv` and `expo_cards_export_2026-12-27.xlsx` downloaded cleanly; **`errors: []`**, **`failedResponses: []`**.
- **Deployment Config:** HF Spaces Docker YAML frontmatter (`sdk: docker`, `app_port: 7860`) and secrets list added to backend `README.md` & `DEPLOYMENT.md`; `storage.py` now accepts `SUPABASE_SERVICE_ROLE_KEY` as alias for `SUPABASE_SERVICE_KEY`; `frontend/vercel.json` added.
- **Cleanup:** Stopped both background servers; deleted synthetic test image, local `uploads/` test image, `records.json`, and `.playwright-cli/` artifacts.
NOT OBSERVED:
- `docker build` (Docker Desktop daemon was stopped).
- Live Gemini 2.5 Flash call (`GEMINI_API_KEY` not set locally, so `company_name` remained `null` honestly).
- Live Supabase DB/Storage round-trip.

## Phase 4 wrap-up 2026-12-27 (Hybrid Vision Fallback, Web Enrichment, Reset All & Studio UI)
Verified with raw output (`pytest test_phase1.py -v`, `npm run build`, Playwright CLI E2E):
- **Backend:** Added Stage 2 Gemini 2.5 Flash Vision fallback (`extract_fields_vision_gemini`, inline JPEG, `thinkingBudget: 0`, `temperature: 0`, triggers on any missing field or `ocr_mean < 0.85`), optional Stage 3 Google Search grounding (`ENABLE_WEB_ENRICHMENT=true`, `tools: [{"google_search": {}}]`, tags `enriched_fields`), and `API_AUTH_KEY`-protected `DELETE /records` (`{"deleted": count}`) in `storage.py`/`main.py`. Persists `_vision_used` and `_enriched_fields` inside `confidence` JSONB (zero Supabase schema migration required).
- **Frontend:** Upgraded `HeroHeader`, `UploadZone`, `ProcessingTracker`, `ReviewTable`, `ExportBar`, `globals.css`, and pure-CSS `ThreeCanvas` into a clean dark/light Extraction Studio (Obsidian & Brass dark default + Warm Stone light toggle persisted in `localStorage`). Added `Vision` and `Web Enriched` provenance badges alongside `OCR xx%` confidence. Wired **Reset All** confirmation modal → `DELETE /records` + storage clear.
- **Verification:** `pytest test_phase1.py -v`: **45 passed** in `2.50s`. `npm run build`: clean (`7` JS chunks, `828.1 KB` total, down from `835.4 KB`). Playwright CLI E2E: `hasOcrBadge: true`, `isLight: true`, `tableCountAfterReload: 0`, `backendRecordCount: 0`, `errors: []`, `failedResponses: []`.
- **Security audit notes:** `DELETE /records` enforces `require_api_key` (`401` unauthenticated, `503` if unset in prod), local file deletion checks `is_relative_to(UPLOAD_DIR.resolve())`, CORS allows `DELETE` only for configured origins, `company_name` sanitized before Search prompt, inline Vision sends capped `<=1600px` JPEG with strict anti-hallucination prompt. Known limit: `NEXT_PUBLIC_API_KEY` remains visible in browser bundles (use Supabase Auth JWTs for true multi-user auth).


## Phase 5 wrap-up 2026-12-27 (Public-Ready Backend + Executive Studio Dashboard)
Verified with raw output (`pytest test_phase1.py -v`, `npm run build`, Playwright CLI E2E):
- **Backend cleanup:** Deleted dead legacy PaddleOCR/migration scripts (`run_all_preprocessed.py`, `test_ocr.py`, `test_preprocess.py`, `migrate_records.py`).
- **Multi-user isolation & rate limiting:** Added validated `X-Session-ID` header (`^[A-Za-z0-9_-]{8,64}$`), scoped `GET /records`, duplicate check, `PATCH /records/{id}`, `DELETE /records/{id}`, and `DELETE /records` (stored in `confidence._session_id` — zero DB migration); added single-record `DELETE /records/{id}`; added sliding-window per-IP rate limiter (`RATE_LIMIT_PER_HOUR`, default `25`) returning `HTTP 429` + `Retry-After` on `POST /extract`.
- **Frontend Executive Bento Dashboard:** Upgraded `globals.css`, `HeroHeader`, `UploadZone` (`Try 2 Sample Cards`), `ReviewTable` (`Duplicates` tab + split Lightbox/editor modal), `ProcessingTracker`, `page.tsx`, and `extractorService.ts` (`X-Session-ID` + `429` toast).
- **Synthetic sample cards:** Generated `public/samples/novagrid-systems.png` and `public/samples/kestrel-cloud-labs.png` (100% fictional).
- **Verification:** `pytest test_phase1.py -v`: **70 passed** in `4.31s`. `npm run build`: clean (`7` JS chunks, `837.6 KB`). Playwright CLI E2E: `hasNova: true`, `hasKestrel: true`, `sessionIdPresent: true`, `tableCountAfterReload: 0`, `errors: []`, `failedResponses: []`.
