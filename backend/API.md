# API.md

## POST /upload
Body: multipart image file (`file`)
- Accepts `.jpg`, `.jpeg`, `.png` (max 10MB).
- Returns: `{ "image_id": "uuid", "storage_url": "..." }` (Status `201 Created`).
- Errors: `400 Bad Request` if file is not JPG/PNG; `413 Request Entity Too Large` if >10MB.

## POST /extract
Body: `{ "image_id": "uuid", "source_type": "card | paper | panaflex" }` (note: `source_type` is optional, defaults to `"card"`)
Triggers PaddleOCR and n8n workflow, saves structured record, and returns:
```json
{
  "image_id": "uuid",
  "company_name": "string | null",
  "email": "string | null",
  "phone": "string | null",
  "website": "string | null",
  "confidence": { "company_name": 0.0, "email": 0.0, "phone": 0.0, "website": 0.0 },
  "source_type": "card | paper | panaflex"
}
```
- Note: Invalid/low-quality fields come back null with confidence 0.0.
- Errors: `404 Not Found` if `image_id` does not exist in storage or local cache; `422 Unprocessable Entity` if `source_type` is invalid; `502 Bad Gateway` if n8n extraction fails after retries.

## GET /records
Query params: `?reviewed=true|false` (optional; if omitted, returns all records).
Returns JSON array of records ordered by `created_at DESC`. Each record includes a fresh signed storage URL (`storage_url` valid for 3600s; `null` in local fallback mode or on signing error):
```json
[
  {
    "id": "uuid",
    "image_id": "uuid",
    "company_name": "string | null",
    "email": "string | null",
    "phone": "string | null",
    "website": "string | null",
    "confidence": { "company_name": 0.0, "email": 0.0, "phone": 0.0, "website": 0.0 },
    "source_type": "card | paper | panaflex",
    "reviewed": false,
    "storage_url": "https://... or null"
  }
]
```

## PATCH /records/{id}
Manual correction from review UI.
Body: any subset of:
```json
{
  "company_name": "string | null",
  "email": "string | null",
  "phone": "string | null",
  "website": "string | null",
  "confidence": { "company_name": 0.0, "email": 0.0, "phone": 0.0, "website": 0.0 },
  "source_type": "card | paper | panaflex",
  "reviewed": "boolean"
}
```
- Validation: `source_type` strictly must be one of `"card"`, `"paper"`, or `"panaflex"`.
- Side effects:
  - `reviewed` is updated ONLY when explicitly sent in the request body (e.g. `{"reviewed": true}`). If omitted, the existing `reviewed` value is preserved.
  - Any field explicitly sent as `null` (e.g. `{"email": null}`) clears that field to `NULL` in the database.
  - Fields omitted from the request body remain untouched.
- Response: Returns the full updated record row:
```json
{
  "id": "uuid",
  "company_name": "string | null",
  "email": "string | null",
  "phone": "string | null",
  "website": "string | null",
  "source_type": "card | paper | panaflex",
  "raw_image_url": "expo-images/<image_id>.jpg",
  "confidence": { ... },
  "reviewed": true,
  "created_at": "2026-10-04T00:00:00+00:00"
}
```
- Errors: `404 Not Found` if record `id` does not exist; `422 Unprocessable Entity` if `source_type` is invalid.

## GET /export
Query params: `?reviewed=true|false` (optional; if omitted, exports all records).
Returns CSV of records matching the filter (`Content-Type: text/csv`, attachment filename `records.csv`).
CSV Columns:
`id,image_id,company_name,email,phone,website,source_type,confidence_company_name,confidence_email,confidence_phone,confidence_website,raw_image_url`
