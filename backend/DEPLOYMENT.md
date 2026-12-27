# DEPLOYMENT.md

## Target stack
- Backend: Hugging Face Spaces (Docker, `app_port: 7860`) or Render/Railway (`${PORT:-8000}`).
- Frontend: Vercel (Next.js App Router, Root Directory: `frontend`).
- Database and storage: Supabase Postgres (`public.records`, RLS enabled) plus a private Storage bucket (`expo-images`).
- LLM: Groq (`openai/gpt-oss-20b` default) or Google Gemini 2.5 Flash REST API (called natively from FastAPI when `USE_N8N=false`).

## Backend: Hugging Face Spaces (Docker)
Space YAML frontmatter (top of `backend/README.md`):
```yaml
---
title: CardVault API
emoji: 📇
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---
```

Push the `backend/` folder from the monorepo root:
```bash
git remote add hf <YOUR_HF_SPACE_GIT_URL>
git subtree push --prefix=backend hf main
```

Required secrets and variables on Hugging Face Spaces:
- `APP_ENV=production`
- `STORAGE_BACKEND=supabase`
- `USE_N8N=false`
- `ENABLE_WEB_ENRICHMENT=true`
- `TRUSTED_PROXY_HOPS=1`
- `RATE_LIMIT_PER_HOUR=25`
- `PORT=7860`
- `GROQ_API_KEY=<secret>` (or `GEMINI_API_KEY=<secret>` for Gemini fallback/vision)
- `SUPABASE_URL=<https://your-project.supabase.co>`
- `SUPABASE_SERVICE_ROLE_KEY=<secret>` (also accepts `SUPABASE_SERVICE_KEY`)
- `SUPABASE_BUCKET=expo-images`
- `API_AUTH_KEY=<strong-random-secret>`
- `FRONTEND_URLS=<https://your-app.vercel.app>` (exact origin, comma-separated, no trailing slash)

Health check endpoint: `GET /health` (public, returns `status`, `mode`, `storage`, `llm_provider`).

## Frontend: Vercel (Next.js)
1. Import the `CardVault` repository in Vercel (framework: Next.js).
2. Set Root Directory to `frontend`.
3. Set Environment Variables in Project Settings:
   - `NEXT_PUBLIC_API_URL=https://<your-space>.hf.space` (no trailing slash)
   - `NEXT_PUBLIC_API_KEY=<same value as API_AUTH_KEY>` (Note: `NEXT_PUBLIC_*` values are visible in browser bundles; for commercial use, move API auth behind a server-side Next.js BFF proxy.)
4. Redeploy after changing `NEXT_PUBLIC_*` values because Next.js inlines them at build time.
