# ENVIRONMENT.md

## Required env vars
```
SUPABASE_URL=
SUPABASE_SERVICE_KEY=
N8N_WEBHOOK_URL=https://your-n8n-host/webhook/expo-extract
OPENAI_API_KEY=        # or GEMINI_API_KEY, for company-name parsing
FRONTEND_URLS=http://localhost:3000,http://127.0.0.1:3000   # Comma-separated allowed frontend origins
```

## Local setup
- Python 3.10+ (PaddleOCR + FastAPI)
- Node 18+ (Next.js frontend)
- n8n (self-hosted via Docker, or n8n cloud)
- Supabase project (DB + storage bucket for raw images)
