# TESTING.md

## Test set
Collect ~20-30 real sample images from the actual expo batch (mix of card/paper/panaflex, varied angles/lighting) as the golden test set.

## What to check per phase
- Phase 1 (OCR): raw text visually matches image content.
- Phase 4-5 (parsing): each field correctly extracted or correctly null (never fabricated).
- Phase 7 (validation): malformed email/phone/url flagged, not silently accepted.

## Accuracy tracking
See `EVALUATION.md` for how extraction accuracy is measured across the test set.
