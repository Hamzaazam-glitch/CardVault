# TODO.md

## Phase 1 — PaddleOCR setup & test
- [x] Install PaddleOCR, run on 3-5 sample images (card/paper/panaflex)
- [x] Confirm raw text output quality

## Phase 2 — Preprocessing
- [x] Deskew, denoise, resize before OCR

## Phase 3 — n8n workflow
- [x] Build: webhook trigger → preprocess → PaddleOCR → parse → return JSON (core n8n pipeline verified & published)

## Phase 4 — FastAPI wrapper
- [x] /upload, /extract, /records/{id}, /export endpoints
- [x] GET /records endpoint with signed URLs and ?reviewed filter
- [x] Strict Literal source_type validation on PATCH /records/{id}
- [x] ?reviewed filter on GET /export
- [x] Explicit reviewed boolean handling on PATCH (removed auto-true) & null-clearing support
- [x] Extraction quality control: thin safety check blanking bad/invalid fields to null with confidence 0.0 & optional EXTRACT_MIN_CONFIDENCE
- [x] POST /extract strict source_type validation (Literal["card", "paper", "panaflex"], returns HTTP 422 on invalid values)

## Phase 5 — Field parsing
- [ ] Regex for email/phone/website
- [ ] LLM prompt for company_name (see PROMPTS.md)

## Phase 6 — Frontend
- [ ] Drag-n-drop upload UI
- [ ] Review/edit table

## Phase 7 — Validation
- [ ] Format checks + low-confidence flagging in UI

## Phase 8 — Storage & export (CLOSED)
- [x] Supabase schema (`supabase/schema.sql`) & RLS
- [x] `storage.py` module (supabase-py + local backend switch)
- [x] CSV export working
- [x] Live Supabase DB & private storage bucket verification passed
- [x] Service key rotated and test data cleaned from Supabase
- [x] `.gitignore` created and unused legacy files moved to `_old/`

## Phase 9 — Testing
- [ ] Manual testing by the user on real expo images; results logged by the user in EVALUATION.md

## Phase 10 — Deploy
- [x] GitHub handoff preparation: secrets audit, clean .gitignore (no images/PII/secrets), requirements.txt, Dockerfile, live supabase/schema.sql, deployment README
- [ ] Container build and deployment verification on cloud host (Render/Railway/Fly)

## Phase 11 — Live Camera Scan
- [ ] Browser camera access & live viewfinder
- [ ] Client-side document boundary/card detection & auto-capture
- [ ] Perspective transform & auto-crop before sending to /upload

## Open Issues / Priority Order for Next Session
1. **Config D Validation**: Validate PaddleOCR Config D (unwarping, doc orientation, textline orientation off) with additional photos and repeat runs before adopting.
2. **Phone Validator**: Improve phone validation handling (dots, slash, comma, Ext/x) to prevent over-blanking valid phone numbers.
3. **Stop Logging n8n Error Body**: Stop logging raw n8n error response body to prevent potential PII exposure.
4. **CORS FRONTEND_URLS Restore**: Restore and verify strict FRONTEND_URLS production configuration.
5. **Dockerfile**: Verify `$PORT` binding and model pre-warming in Docker container build.
6. **Orphan Cleanup**: Implement orphan DB row and storage temp file cleanup.
7. **n8n Gemini Retry**: Configure Retry On Fail + On Error=Continue on the Gemini node in n8n workflow.
8. **Accuracy Test (EVALUATION.md)**: Accuracy test on full batch of real photos -> record metrics in `EVALUATION.md`.
9. **Auth Decision**: Decide and implement authentication strategy for API endpoints.
10. **Pre-commit Scan + Push**: Scan tracked files for secrets/PII, clean git state, and push to private repository.

