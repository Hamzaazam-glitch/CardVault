# SECURITY.md

- Uploaded images may contain personal contact info — restrict storage bucket access (Supabase RLS, no public bucket for raw images).
- Sanitize file uploads (type/size limit, e.g. jpg/png only, max 10MB).
- Don't log raw extracted PII (email/phone) in plaintext logs.
- API keys (LLM, Supabase service key) — never exposed to frontend, only used server-side.
