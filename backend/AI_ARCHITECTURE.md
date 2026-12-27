# AI_ARCHITECTURE.md

## Extraction pipeline
1. **OCR**: PaddleOCR — image → raw text + layout/boxes.
2. **Field parsing**:
   - Email/phone/website → regex on raw text (deterministic, no LLM needed).
   - Company name → LLM (short prompt, given raw OCR text, since name isn't reliably pattern-matchable).
3. **Confidence**: PaddleOCR gives per-line confidence — surface low-confidence lines to review UI.

## Why not pure LLM-vision (v1 decision)
Chose OCR (PaddleOCR) + regex/LLM-parsing over sending raw image to a vision-LLM, per cost/control preference. Revisit if OCR accuracy on panaflex/angled photos proves insufficient — see `EVALUATION.md`.

## Prompts
See `PROMPTS.md`.
