# CardVault

AI business card, printed flyer, and panaflex banner extractor that turns messy photos into verified Excel and CSV leads.

## Stack and architecture

- Frontend (`frontend/`): Next.js 16.5.3, React 19, TypeScript, Tailwind CSS v4, and `write-excel-file` (zero WebGL, zero `xlsx` CVE baggage). Uses an Obsidian Vault Glass dark theme by default with an Alabaster Pearl light mode toggle.
- Backend (`backend/`): FastAPI, `rapidocr-onnxruntime`, `opencv-python-headless`, and Pillow. Native Python extraction runs by default (`USE_N8N=false`) with Groq (`openai/gpt-oss-20b`), optional Gemini 2.5 Flash Vision/Search fallback, and optional legacy n8n workflow support (`USE_N8N=true`).
- Storage: Supabase Postgres (`public.records`) plus a private Storage bucket, with explicit local JSON/disk fallback for development (`STORAGE_BACKEND=local`).

## What it does

- Runs 4-field structured extraction (`company_name`, `email`, `phone`, `website`) from uploaded JPG, PNG, and WebP photos (capped at 1600px longest side before OCR).
- Retries RapidOCR at 90° and 270° when the original orientation yields zero contact fields.
- Cleans OCR artifacts: strips glued email labels (for example, `Emailinfo@` or leading phone digits), recovers simple `@` misreads, normalizes dot-separated phone numbers, and runs Levenshtein typo checks between company names, email domains, and websites.
- Performs optional SSRF-safe Tier 1 enrichment (`ENABLE_WEB_ENRICHMENT=true`) by fetching the company's own website and tagging auto-filled fields as `Web Enriched`.
- Flags content-level duplicates across different photos of the same company or email.
- Includes two synthetic demo cards in `frontend/public/samples/` (`novagrid-systems.png`, `kestrel-cloud-labs.png`) so visitors can test the full pipeline in one click.
- Isolates visitor data using `X-Session-ID` and shows real per-IP quota from `X-RateLimit-Remaining` inside the sidebar Session Shield card.
- Exports formula-safe `.csv` and `.xlsx` files named `cardvault-leads_YYYY-MM-DD.*`.

## Security hardening and known trade-offs

- Uploads validate real magic bytes (JPEG, PNG, WebP) and reject SVG, HTML, XML, and script payloads. Pillow sets `MAX_IMAGE_PIXELS = 25_000_000` against decompression bombs.
- Omitted `X-Session-ID` fails closed and only matches unscoped legacy records; invalid headers return `400`.
- Rate limiting on `POST /extract` respects `TRUSTED_PROXY_HOPS` (`0` locally, `1` behind Hugging Face Spaces) to prevent `X-Forwarded-For` spoofing, caps memory at `5000` IP buckets, and emits `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
- Website enrichment blocks embedded credentials, private/loopback/IPv4-mapped IPv6 addresses, redirect loops, non-HTML content types, and compressed responses (`Accept-Encoding: identity`), and reads at most `250KB` with a `5s` timeout.
- LLM prompts delimit raw OCR as untrusted data, strip ASCII control characters, and cap length at `8000` characters.
- Both FastAPI and Next.js emit `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`. Next.js also sends a `Content-Security-Policy`.
- `npm audit --omit=dev` reports `0` vulnerabilities. `backend/test_phase1.py` covers extraction, validation, session isolation, upload checks, SSRF guards, rate limits, and security headers.
- Trade-off: `NEXT_PUBLIC_API_KEY` is embedded in client JavaScript bundles when set. That is acceptable for a rate-limited public demo, but commercial deployments should route authenticated backend calls through a server-side Next.js BFF proxy so `API_AUTH_KEY` stays off the browser.

## Local setup

### Backend

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate  # or: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env  # or: cp .env.example .env
```

For quick local testing without Supabase, set `STORAGE_BACKEND=local`, `APP_ENV=development`, and `USE_N8N=false` in `backend/.env` (optionally add `GROQ_API_KEY` or `GEMINI_API_KEY`). Then start the API:

```bash
uvicorn main:app --host 127.0.0.1 --port 8000
```

### Frontend

```bash
cd frontend
npm install
copy .env.example .env.local  # or: cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`.

## Deployment

### Frontend (Vercel)

1. Import this repository into Vercel and set Root Directory to `frontend`.
2. Add environment variables:
   - `NEXT_PUBLIC_API_URL` (your deployed backend origin, no trailing slash)
   - `NEXT_PUBLIC_API_KEY` (optional, must match backend `API_AUTH_KEY`)
3. Deploy.

### Backend (Hugging Face Spaces, Docker)

1. Create a Docker Space matching `backend/README.md` (`title: CardVault API`, `sdk: docker`, `app_port: 7860`).
2. Push only `backend/` to the Space:

```bash
git remote add hf <YOUR_HF_SPACE_GIT_URL>
git subtree push --prefix=backend hf main
```

3. Set these Space Secrets and Variables:
   - `GROQ_API_KEY`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `API_AUTH_KEY`
   - `FRONTEND_URLS` (exact Vercel origin, no trailing slash)
   - `USE_N8N=false`
   - `ENABLE_WEB_ENRICHMENT=true`
   - `TRUSTED_PROXY_HOPS=1`
   - `RATE_LIMIT_PER_HOUR=25`
   - `PORT=7860`
   - `APP_ENV=production`
   - `STORAGE_BACKEND=supabase`

See [backend/DEPLOYMENT.md](backend/DEPLOYMENT.md) for more detail.
