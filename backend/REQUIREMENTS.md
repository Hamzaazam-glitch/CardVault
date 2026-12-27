# REQUIREMENTS.md

## Functional
- FR1: User can upload or drag-n-drop image(s).
- FR2: System extracts company_name, email, phone, website from image.
- FR3: User can view and edit extracted fields before saving.
- FR4: User can export all records as CSV/Excel.
- FR5: Bulk upload supported.
- FR6: User can scan cards live via camera with auto-detect/auto-capture and auto-crop/straighten, in addition to file upload.

## Non-functional
- Should handle varied image quality (phone camera photos, different angles).
- No hard 100% accuracy guarantee — manual review step is mandatory.
- Should run on Karachi-based dev setup: Python, Node, n8n (self-hosted or cloud), Supabase.
