# PROMPTS.md

## Company name extraction (from raw OCR text)
```
You will receive raw OCR text extracted from a business card, printed paper,
or panaflex banner. Extract ONLY the company name.

Rules:
- The company name must be explicitly stated in the text (e.g. a line with
  "Inc", "Ltd", "Pvt", "Associates", "Technologies", "Solutions", or a
  standalone brand/organization name).
- CRITICAL: Do NOT guess, infer, or derive the company name from an email
  address or website domain (e.g. if the text contains "support@sharktech.net"
  or "www.sharktech.net" without an explicit company header, do NOT infer
  "Sharktech").
- Do NOT mistake job titles or departments (e.g. "Customer Support Desk",
  "Manager Sales") for a company name.
- If no explicit company name exists in the text, return null.
- Return strict JSON: {"company_name": string | null}

OCR TEXT:
<<<{raw_text}>>>
```

## (Optional) Full-field fallback prompt (if regex misses something)
```
Given this raw OCR text, extract: company_name, email, phone, website.
Return strict JSON with null for any field not present. Do not fabricate values.

OCR TEXT:
<<<{raw_text}>>>
```
