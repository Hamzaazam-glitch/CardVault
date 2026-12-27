---
title: CardVault API
emoji: 📇
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# CardVault API (Backend)

FastAPI and RapidOCR (`rapidocr-onnxruntime`) backend that extracts company name, email, phone, and website from business cards, printed flyers, and panaflex banners. Uses native Python extraction (`USE_N8N=false`) with Groq (`openai/gpt-oss-20b`) by default and optional Gemini Vision fallback.

## Hugging Face Spaces Secrets (Docker)

Configure these in **Space Settings -> Variables and secrets**:

| Key | Required | Notes |
|---|---|---|
| `GROQ_API_KEY` | Recommended | Groq API key for 4-field extraction (server-side only) |
| `GEMINI_API_KEY` | Optional | Gemini 2.5 Flash fallback and optional Vision/Search grounding |
| `SUPABASE_URL` | Yes (prod) | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (prod) | Service role secret (also accepts `SUPABASE_SERVICE_KEY`) |
| `API_AUTH_KEY` | Yes (prod) | Shared key checked via `X-API-Key` or `Authorization: Bearer` |
| `FRONTEND_URLS` | Yes (prod) | Exact Vercel origin(s), comma-separated, no trailing slash |
| `USE_N8N` | Yes | `false` (default native mode; `true` for optional n8n webhook) |
| `ENABLE_WEB_ENRICHMENT` | Optional | `true` for SSRF-safe Tier 1 official website fetch |
| `TRUSTED_PROXY_HOPS` | Yes (prod) | `1` behind HF Spaces proxy (`0` locally) |
| `RATE_LIMIT_PER_HOUR` | Optional | Default `25` per client IP on `POST /extract` |
| `PORT` | Yes | `7860` (matches `app_port: 7860`) |
| `APP_ENV` | Recommended | `production` (disables localhost CORS, fails closed if `API_AUTH_KEY` unset) |
| `STORAGE_BACKEND` | Recommended | `supabase` (avoid `local` in production) |
| `SUPABASE_BUCKET` | Optional | Default: `expo-images` |
| `N8N_WEBHOOK_URL` | Only if `USE_N8N=true` | Production n8n webhook URL |

## Quick local run

```bash
python -m venv .venv
.venv\Scripts\activate  # or source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8000
```

See [DEPLOYMENT.md](DEPLOYMENT.md) for Vercel frontend pairing and full deploy steps.
