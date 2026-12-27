# AGENTS.md

## Roles
- **OCR Agent (n8n + PaddleOCR)**: image in → raw text + bounding boxes out.
- **Parsing Agent (FastAPI + regex/LLM)**: raw text in → structured JSON (company_name, email, phone, website) out.
- **Validation Agent**: checks email/phone/URL format, flags low-confidence fields.
- **Human Review**: final correction step in frontend before export.

## Handoff contract
Each agent must output valid JSON matching the schema in `API.md`. No agent should silently drop a field — use `null` + confidence score instead.
