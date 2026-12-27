import csv
import hmac
import io
import logging
import os
import re
import sys
import threading
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Deque, Dict, List, Literal, Optional, Set

# Ensure UTF-8 output on Windows console
if sys.stdout.encoding and sys.stdout.encoding.lower() != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from dotenv import load_dotenv

load_dotenv()

import httpx
from fastapi import Depends, FastAPI, File, Header, HTTPException, Request, Response, UploadFile, status
from fastapi.encoders import jsonable_encoder
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import storage
from services.extractor import (
    attach_ocr_confidence,
    compute_file_hash,
    count_contact_fields,
    enrich_from_official_website,
    enrich_missing_with_google_search,
    extract_fields_native,
    extract_fields_vision_llm,
    find_duplicate_record,
    get_active_llm_provider,
    get_http_client,
    infer_company_name_fallback,
    infer_website_from_email,
    is_groq_search_available,
    is_use_n8n,
    is_web_enrichment_enabled,
    reconcile_company_with_domain,
    reconcile_website_with_email,
    sanitize_csv_cell,
    sanitize_extraction,
    should_trigger_vision,
    strip_email_label,
    validate_company_name,
    validate_email,
    validate_phone,
    validate_website,
)

# Strictly avoid logging raw PII (email, phone) or API keys per SECURITY.md
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("expo_extractor_api")

N8N_WEBHOOK_URL = os.getenv("N8N_WEBHOOK_URL", "").strip()
N8N_TIMEOUT_S = 25.0
N8N_MAX_ATTEMPTS = 2  # 1 initial call + max 1 retry
OCR_MAX_DIM = 1600

# CORS Allowed Origins (never allow wildcard with credentials; omit localhost in production)
APP_ENV = os.getenv("APP_ENV", "development").strip().lower()
DEFAULT_ORIGINS = [] if APP_ENV in ("production", "prod") else [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]
frontend_urls_env = os.getenv("FRONTEND_URLS") or os.getenv("FRONTEND_URL") or ""
custom_origins = [
    o.strip().rstrip("/")
    for o in frontend_urls_env.split(",")
    if o.strip() and o.strip() != "*"
]
allowed_origins = list(dict.fromkeys(DEFAULT_ORIGINS + custom_origins))

# RapidOCR singleton & inference lock
_ocr_instance = None
_ocr_lock = threading.Lock()
_ocr_inference_lock = threading.Lock()

# Early 409 concurrency guard (keyed by image_id and SHA-256 content hash)
_in_flight_lock = threading.Lock()
_in_flight_ids: Set[str] = set()
_in_flight_hashes: Set[str] = set()

# Sliding-window per-IP rate limiter for POST /extract
_rate_limit_lock = threading.Lock()
_rate_limit_hits: Dict[str, Deque[float]] = defaultdict(deque)
_MAX_RATE_LIMIT_BUCKETS = 5000
_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_IMAGE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

_MIME_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


def get_ocr():
    global _ocr_instance
    with _ocr_lock:
        if _ocr_instance is None:
            logger.info("Initializing RapidOCR instance...")
            from rapidocr_onnxruntime import RapidOCR

            _ocr_instance = RapidOCR()
            logger.info("RapidOCR initialized successfully.")
        return _ocr_instance


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.getenv("SKIP_OCR_PRELOAD", "").strip().lower() not in ("1", "true", "yes"):
        logger.info("Application starting up: preloading RapidOCR...")
        get_ocr()
        logger.info("RapidOCR preloaded and ready for extraction requests.")

    mode = "n8n" if is_use_n8n() else "native"
    backend = "local" if storage.is_local_mode() else "supabase"
    llm_provider = get_active_llm_provider()
    logger.info(
        f"Extractor mode={mode}, storage={backend}, llm_provider={llm_provider}, app_env={APP_ENV}"
    )
    if llm_provider == "none" and not is_use_n8n():
        logger.warning(
            "No LLM API key configured (GROQ_API_KEY / GEMINI_API_KEY); "
            "using deterministic domain/OCR fallback for company_name."
        )
    yield
    logger.info("Application shutting down...")


app = FastAPI(
    title="CardVault API",
    version="1.4.0",
    description="FastAPI orchestrator for image upload, RapidOCR, and native Groq/Gemini (or optional n8n) extraction.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-API-Key", "X-Session-ID"],
    expose_headers=["Retry-After", "X-RateLimit-Remaining", "X-RateLimit-Limit"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    return response

# Mount /uploads ONLY in explicit local dev mode (never expose raw images in Supabase/prod mode)
if storage.is_local_mode():
    storage.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    app.mount("/uploads", StaticFiles(directory=str(storage.UPLOAD_DIR)), name="uploads")


def require_api_key(
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
) -> None:
    """Fail-closed API key guard (X-API-Key or Authorization: Bearer)."""
    expected = os.getenv("API_AUTH_KEY", "").strip()
    app_env = os.getenv("APP_ENV", "development").strip().lower()

    if not expected:
        if app_env in ("production", "prod"):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="API authentication is not configured.",
            )
        return

    token = (x_api_key or "").strip()
    if not token and authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()

    if not token or not hmac.compare_digest(token, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key.",
        )


def get_session_id(
    x_session_id: Optional[str] = Header(default=None, alias="X-Session-ID"),
) -> Optional[str]:
    """Optional validated per-visitor session ID for record isolation."""
    if x_session_id is None or not x_session_id.strip():
        return None
    val = x_session_id.strip()
    if not _SESSION_ID_RE.fullmatch(val):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid X-Session-ID format.",
        )
    return val


def _belongs_to_session(record: Optional[Dict[str, Any]], session_id: Optional[str]) -> bool:
    """Fail-closed session isolation: omitted X-Session-ID only matches unscoped legacy records."""
    if not record:
        return False
    conf = record.get("confidence")
    rec_session = conf.get("_session_id") if isinstance(conf, dict) else None
    if session_id is None:
        return rec_session is None
    return rec_session == session_id


def _get_client_ip(request: Request) -> str:
    """Resolves client IP safely using TRUSTED_PROXY_HOPS (0 = ignore X-Forwarded-For)."""
    raw_hops = os.getenv("TRUSTED_PROXY_HOPS", "0").strip()
    try:
        hops = max(0, int(raw_hops))
    except ValueError:
        hops = 0

    if hops > 0:
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if len(parts) >= hops:
                candidate = parts[-hops]
                if candidate and len(candidate) <= 64:
                    return candidate
    return request.client.host if request.client else "unknown"


def enforce_extract_rate_limit(request: Request, response: Response) -> None:
    """Bounded sliding-window per-IP rate limiter for POST /extract."""
    raw_limit = os.getenv("RATE_LIMIT_PER_HOUR", "25").strip()
    try:
        limit = int(raw_limit)
    except ValueError:
        limit = 25
    if limit <= 0:
        return

    now = time.monotonic()
    window = 3600.0
    ip = _get_client_ip(request)
    with _rate_limit_lock:
        if ip not in _rate_limit_hits and len(_rate_limit_hits) >= _MAX_RATE_LIMIT_BUCKETS:
            # Prune expired buckets first, then evict oldest IP to cap memory usage
            expired = [k for k, dq in _rate_limit_hits.items() if not dq or (now - dq[-1]) >= window]
            for k in expired:
                del _rate_limit_hits[k]
            if len(_rate_limit_hits) >= _MAX_RATE_LIMIT_BUCKETS:
                oldest_ip = min(_rate_limit_hits, key=lambda k: _rate_limit_hits[k][-1] if _rate_limit_hits[k] else 0.0)
                del _rate_limit_hits[oldest_ip]

        hits = _rate_limit_hits[ip]
        while hits and (now - hits[0]) >= window:
            hits.popleft()
        if len(hits) >= limit:
            retry_after = max(1, int(window - (now - hits[0])))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Rate limit exceeded ({limit} extractions/hour). Please retry later.",
                headers={
                    "Retry-After": str(retry_after),
                    "X-RateLimit-Limit": str(limit),
                    "X-RateLimit-Remaining": "0",
                },
            )
        hits.append(now)
        remaining = max(0, limit - len(hits))
    response.headers["X-RateLimit-Limit"] = str(limit)
    response.headers["X-RateLimit-Remaining"] = str(remaining)


# Schemas
class UploadResponse(BaseModel):
    image_id: str
    storage_url: str


class ExtractRequest(BaseModel):
    image_id: str
    source_type: Optional[Literal["card", "paper", "panaflex"]] = "card"


class ExtractResponse(BaseModel):
    image_id: str
    company_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    confidence: Dict[str, Any] = Field(default_factory=dict)
    source_type: str = "card"
    vision_used: bool = False
    enriched_fields: List[str] = Field(default_factory=list)
    is_duplicate: bool = False
    duplicate_of: Optional[str] = None


class RecordPatchRequest(BaseModel):
    company_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    confidence: Optional[Dict[str, Any]] = None
    source_type: Optional[Literal["card", "paper", "panaflex"]] = None
    reviewed: Optional[bool] = None


class RecordResponse(BaseModel):
    id: str
    image_id: str
    company_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    website: Optional[str] = None
    confidence: Dict[str, Any] = Field(default_factory=dict)
    source_type: Optional[str] = "card"
    reviewed: bool = False
    storage_url: Optional[str] = None
    vision_used: bool = False
    enriched_fields: List[str] = Field(default_factory=list)
    is_duplicate: bool = False
    duplicate_of: Optional[str] = None


def _encode_jpeg_bytes(image_array, quality: int = 85) -> bytes:
    import cv2

    ok, buf = cv2.imencode(".jpg", image_array, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError("Failed to encode image as JPEG.")
    return buf.tobytes()


def decode_image_bytes(image_bytes: bytes):
    """Decodes JPEG/PNG/WebP bytes into a BGR numpy array (OpenCV with Pillow fallback)."""
    import cv2
    import numpy as np

    nparr = np.frombuffer(image_bytes, np.uint8)
    img_cv = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img_cv is not None:
        return img_cv

    # Pillow fallback handles WebP and edge-case color modes cleanly (capped against bombs)
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = 25_000_000
    with Image.open(io.BytesIO(image_bytes)) as pil_img:
        rgb = pil_img.convert("RGB")
        return cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)


def _extract_storage_path(raw_image_url: Optional[str]) -> Optional[str]:
    if not raw_image_url:
        return None
    raw = raw_image_url.strip()
    prefix = f"{storage.SUPABASE_BUCKET}/"
    if raw.startswith(prefix):
        return raw[len(prefix):]
    if "/" not in raw:
        return raw
    return raw.split("/")[-1]


def _build_conflict_response(existing_record: Dict[str, Any], image_id: str) -> JSONResponse:
    rec_id = str(existing_record.get("id") or existing_record.get("image_id") or image_id)
    p = _extract_storage_path(existing_record.get("raw_image_url"))
    s_url = None
    if storage.use_supabase() and p:
        client = storage.get_supabase_client()
        if client:
            try:
                s_res = client.storage.from_(storage.SUPABASE_BUCKET).create_signed_url(p, 3600)
                if isinstance(s_res, dict):
                    s_url = s_res.get("signedURL") or s_res.get("signedUrl")
                elif hasattr(s_res, "signed_url"):
                    s_url = getattr(s_res, "signed_url", None) or getattr(s_res, "signedURL", None)
            except Exception as e:
                logger.warning(f"Signed URL generation failed for conflict record {p}: {type(e).__name__}")

    record_obj = RecordResponse(
        id=rec_id,
        image_id=str(existing_record.get("image_id") or rec_id),
        company_name=existing_record.get("company_name"),
        email=existing_record.get("email"),
        phone=existing_record.get("phone"),
        website=existing_record.get("website"),
        confidence=existing_record.get("confidence") or {},
        source_type=existing_record.get("source_type") or "card",
        reviewed=bool(existing_record.get("reviewed", False)),
        storage_url=s_url,
    )
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={
            "detail": f"Extraction already completed for image_id={image_id}.",
            "record": jsonable_encoder(record_obj),
        },
    )


def _record_is_populated(record: Optional[Dict[str, Any]]) -> bool:
    if not record:
        return False
    return bool(record.get("reviewed", False)) or any(
        record.get(f) is not None for f in ("company_name", "email", "phone", "website")
    )


def _call_n8n_webhook(webhook_url: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    http = get_http_client()
    for attempt in range(1, N8N_MAX_ATTEMPTS + 1):
        try:
            logger.info(f"Invoking n8n webhook (attempt {attempt}/{N8N_MAX_ATTEMPTS})...")
            response = http.post(
                webhook_url,
                json=payload,
                headers={"Content-Type": "application/json"},
                timeout=N8N_TIMEOUT_S,
            )
            if response.status_code == 200:
                return response.json()
            logger.warning(f"n8n webhook returned HTTP {response.status_code}")
            if response.status_code < 500 and response.status_code != 429:
                return None
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning(f"Attempt {attempt} failed communicating with n8n webhook: {type(exc).__name__}")
        if attempt < N8N_MAX_ATTEMPTS:
            time.sleep(1.5)
    return None


def _run_ocr_on_array(ocr, image_array):
    """Runs RapidOCR on an in-memory numpy array, returning (texts, scores)."""
    with _ocr_inference_lock:
        raw = ocr(image_array)
    items = raw[0] if isinstance(raw, tuple) else raw
    if not items:
        return [], []
    texts: List[str] = []
    scores: List[float] = []
    for entry in items:
        if not entry or len(entry) < 3:
            continue
        text = str(entry[1]).strip()
        if not text:
            continue
        texts.append(text)
        scores.append(float(entry[2]))
    return texts, scores


def _run_ocr_with_rotation_retry(ocr, image_array, rotate_fn):
    """Runs RapidOCR on image_array; if 0 contact fields found, retries 90° and 270°."""
    best_img = image_array
    best_texts, best_scores = _run_ocr_on_array(ocr, image_array)
    best_contacts = count_contact_fields("\n".join(best_texts))
    if best_contacts > 0:
        return best_img, best_texts, best_scores, 0

    best_angle = 0
    for angle in (90, 270):
        rotated = rotate_fn(image_array, angle)
        r_texts, r_scores = _run_ocr_on_array(ocr, rotated)
        r_contacts = count_contact_fields("\n".join(r_texts))
        if (r_contacts, len(r_texts)) > (best_contacts, len(best_texts)):
            best_img, best_texts, best_scores = rotated, r_texts, r_scores
            best_contacts, best_angle = r_contacts, angle
    return best_img, best_texts, best_scores, best_angle


@app.get("/health")
def health_check():
    """Public liveness/readiness endpoint."""
    return {
        "status": "ok",
        "mode": "n8n" if is_use_n8n() else "native",
        "storage": "local" if storage.is_local_mode() else "supabase",
        "llm_provider": get_active_llm_provider(),
    }


@app.post(
    "/upload",
    response_model=UploadResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_api_key)],
)
async def upload_image(
    file: UploadFile = File(...),
    session_id: Optional[str] = Depends(get_session_id),
):
    """Accepts multipart image file (jpg/jpeg/png/webp, max 10MB)."""
    filename = file.filename or ""
    content_type = file.content_type or ""

    total_bytes = 0
    chunks: List[bytes] = []
    try:
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > storage.MAX_FILE_SIZE:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="File exceeds maximum allowed size of 10MB.",
                )
            chunks.append(chunk)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to read uploaded image stream: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to read upload stream.",
        )

    try:
        ext = storage.validate_file(filename, content_type, total_bytes)
        file_bytes = b"".join(chunks)
        ext = storage.validate_image_magic_bytes(file_bytes)
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    image_id = str(uuid.uuid4())
    stored_filename = f"{image_id}{ext}"
    mime = _MIME_BY_EXT.get(ext, "image/jpeg")

    try:
        raw_image_path, storage_url = storage.upload_image_file(file_bytes, stored_filename, mime)
    except RuntimeError as e:
        logger.error(f"Storage unavailable on upload: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    except Exception as e:
        logger.error(f"Storage upload failed: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to save uploaded image.",
        )

    initial_record = {
        "id": image_id,
        "image_id": image_id,
        "raw_image_url": raw_image_path,
        "source_type": "card",
        "confidence": {"_session_id": session_id} if session_id else {},
        "reviewed": False,
    }
    try:
        storage.insert_record(initial_record)
    except Exception as e:
        logger.warning(f"Could not insert initial record in /upload: {type(e).__name__}")

    logger.info(f"Image uploaded successfully: image_id={image_id}, size={total_bytes} bytes")
    return UploadResponse(image_id=image_id, storage_url=storage_url)


@app.post(
    "/extract",
    response_model=ExtractResponse,
    dependencies=[Depends(require_api_key), Depends(enforce_extract_rate_limit)],
)
def extract_fields(
    req: ExtractRequest,
    session_id: Optional[str] = Depends(get_session_id),
):
    """Runs capped in-memory RapidOCR and native Groq/Gemini (or optional n8n) extraction."""
    image_id = req.image_id.strip()
    if not _IMAGE_ID_RE.fullmatch(image_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image_id format.",
        )

    # Early 409 guard by image_id before hitting DB, OCR, or Gemini
    with _in_flight_lock:
        if image_id in _in_flight_ids:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Extraction already in progress for image_id={image_id}.",
            )
        _in_flight_ids.add(image_id)

    file_hash: Optional[str] = None
    try:
        # Fail-closed guard lookup
        try:
            existing_record = storage.get_record(image_id)
        except Exception as e:
            logger.error(f"Guard lookup failed for {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Temporarily unavailable. Please retry.",
            )

        if _record_is_populated(existing_record):
            if session_id and not _belongs_to_session(existing_record, session_id):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Image not found for this session.",
                )
            logger.info(f"Extraction guard triggered for image_id={image_id}; returning 409.")
            return _build_conflict_response(existing_record, image_id)

        use_n8n = is_use_n8n()
        webhook_url = os.getenv("N8N_WEBHOOK_URL", "").strip() or N8N_WEBHOOK_URL
        if use_n8n and not webhook_url:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Extraction webhook service is not configured.",
            )

        total_start = time.perf_counter()

        # 1. Retrieve image bytes
        try:
            image_bytes, target_filename = storage.retrieve_image_bytes(image_id)
        except ValueError as ve:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(ve),
            )
        except FileNotFoundError:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Image not found for given image_id in storage.",
            )
        except RuntimeError as e:
            logger.error(f"Storage unavailable retrieving {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Storage service is temporarily unavailable.",
            )
        except Exception as e:
            logger.error(f"Failed to retrieve image for {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to retrieve image from storage.",
            )

        # Early 409 guard by image SHA-256 hash (stops duplicate uploads racing concurrently)
        digest = compute_file_hash(image_bytes)
        with _in_flight_lock:
            if digest in _in_flight_hashes:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Extraction for an identical image is already in progress.",
                )
            _in_flight_hashes.add(digest)
            file_hash = digest

        # 2. Decode in memory (OpenCV + Pillow fallback for WebP) & cap max side at 1600px
        try:
            img_cv = decode_image_bytes(image_bytes)
        except Exception as e:
            logger.error(f"Failed to decode image {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Failed to decode image data for OCR processing.",
            )

        from preprocess import cap_max_dimension, preprocess_image, rotate_image

        capped_img, scale_cap = cap_max_dimension(img_cv, max_dim=OCR_MAX_DIM)
        if scale_cap < 1.0:
            logger.info(
                f"Capped image {image_id} before OCR: {img_cv.shape[1]}x{img_cv.shape[0]} -> "
                f"{capped_img.shape[1]}x{capped_img.shape[0]}"
            )

        # 3. Stage 1 - In-memory RapidOCR (auto-retries 90°/270° if 0 contact fields found)
        t0_raw = time.perf_counter()
        try:
            ocr = get_ocr()
            capped_img, texts, scores, chosen_angle = _run_ocr_with_rotation_retry(
                ocr, capped_img, rotate_image
            )
            if chosen_angle:
                logger.info(f"Rotation retry selected {chosen_angle}° for image_id={image_id}")
        except Exception as e:
            logger.error(f"RapidOCR execution failed: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="OCR execution failed.",
            )
        t_raw_ocr = time.perf_counter() - t0_raw

        # 4. Stage 2 - Preprocessing fallback only if minimal text (< 3 lines) detected
        if len(texts) < 3:
            try:
                prep_img, _ = preprocess_image(capped_img)
                prep_texts, prep_scores = _run_ocr_on_array(ocr, prep_img)
                if len(prep_texts) > len(texts):
                    texts, scores = prep_texts, prep_scores
            except Exception as pe:
                logger.warning(f"Preprocessing fallback failed: {type(pe).__name__}")

        raw_text = "\n".join(texts)
        source_type = req.source_type or "card"

        # 5. Stage 3 - Native Python extraction (default) or optional n8n webhook
        t0_parse = time.perf_counter()
        vision_used = False
        enriched_fields: List[str] = []
        if use_n8n:
            resp_data = _call_n8n_webhook(
                webhook_url,
                {"image_id": image_id, "raw_text": raw_text, "source_type": source_type},
            )
            if not resp_data:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Failed to obtain response from n8n extraction workflow.",
                )
            resp_data["confidence"] = attach_ocr_confidence(resp_data, texts, scores)
        else:
            resp_data = extract_fields_native(
                image_id=image_id,
                raw_text=raw_text,
                source_type=source_type,
                ocr_lines=texts,
                ocr_scores=scores,
            )

            # Hybrid Stage 2: Vision fallback (Groq Llama 4 Scout or Gemini 2.5 Flash)
            ocr_mean = float((resp_data.get("confidence") or {}).get("ocr_mean", 0.0))
            if get_active_llm_provider() != "none" and should_trigger_vision(resp_data, ocr_mean):
                try:
                    jpeg_bytes = _encode_jpeg_bytes(capped_img)
                    vision_data = extract_fields_vision_llm(jpeg_bytes, mime_type="image/jpeg")
                except Exception as ve:
                    logger.warning(f"Vision fallback skipped ({type(ve).__name__}).")
                    vision_data = None
                if vision_data:
                    vision_used = True
                    # Merge only missing fields (never overwrite valid regex-verified fields)
                    v_checks = {
                        "company_name": lambda v: v if validate_company_name(v) else None,
                        "email": lambda v: v if validate_email(v) else None,
                        "phone": validate_phone,
                        "website": lambda v: v if validate_website(v) else None,
                    }
                    for field, checker in v_checks.items():
                        if not resp_data.get(field) and vision_data.get(field):
                            cleaned_v = checker(vision_data[field])
                            if cleaned_v:
                                resp_data[field] = cleaned_v
                                resp_data["confidence"][field] = max(
                                    float(resp_data["confidence"].get(field, 0.0)),
                                    0.9,
                                )
                                if field == "company_name":
                                    resp_data["_company_inferred"] = False
                    resp_data["website"] = reconcile_website_with_email(
                        resp_data.get("email"),
                        resp_data.get("website"),
                        email_conf=float(resp_data["confidence"].get("email", 0.0)),
                        website_conf=float(resp_data["confidence"].get("website", 0.0)),
                    )

            # Final zero-empty deterministic website & company_name safeguards
            if not resp_data.get("website") and resp_data.get("email"):
                inferred_web = infer_website_from_email(resp_data["email"])
                if inferred_web:
                    resp_data["website"] = inferred_web
                    resp_data["confidence"]["website"] = 0.65

            if not resp_data.get("company_name"):
                fallback_name = infer_company_name_fallback(
                    texts, resp_data.get("email"), resp_data.get("website")
                )
                if fallback_name:
                    resp_data["company_name"] = fallback_name
                    resp_data["confidence"]["company_name"] = 0.65
                    resp_data["_company_inferred"] = True

            # Stage 3: Fast zero-hallucination enrichment (Tier 1 official site fetch -> optional Tier 2 Search)
            if is_web_enrichment_enabled():
                # Tier 1: Direct official website fetch (<5s, SSRF-safe, 250KB cap)
                if resp_data.get("website") and any(
                    not resp_data.get(k) for k in ("company_name", "email", "phone")
                ):
                    site_found = enrich_from_official_website(
                        resp_data["website"],
                        need_company=not resp_data.get("company_name"),
                        need_email=not resp_data.get("email"),
                        need_phone=not resp_data.get("phone"),
                    )
                    for k, val in site_found.items():
                        if val and not resp_data.get(k):
                            resp_data[k] = val
                            resp_data["confidence"][k] = 0.85
                            enriched_fields.append(k)
                            if k == "company_name":
                                resp_data["_company_inferred"] = True

                # Tier 2: Gemini Google Search grounding (if GEMINI_API_KEY set) when website/phone still missing
                if (
                    os.getenv("GEMINI_API_KEY", "").strip()
                    and resp_data.get("company_name")
                    and (not resp_data.get("website") or not resp_data.get("phone"))
                ):
                    enriched = enrich_missing_with_google_search(
                        resp_data["company_name"],
                        need_website=not resp_data.get("website"),
                        need_phone=not resp_data.get("phone"),
                    )
                    for k, val in enriched.items():
                        if val and not resp_data.get(k):
                            resp_data[k] = val
                            resp_data["confidence"][k] = 0.75
                            enriched_fields.append(k)
        t_parse = time.perf_counter() - t0_parse
        t_total = time.perf_counter() - total_start

        logger.info(
            f"[TIMING] image_id={image_id} mode={'n8n' if use_n8n else 'native'} "
            f"vision={vision_used} enriched={len(enriched_fields)} "
            f"ocr={t_raw_ocr:.2f}s parse={t_parse:.2f}s total={t_total:.2f}s lines={len(texts)}"
        )

        raw_image_url = (
            f"{storage.SUPABASE_BUCKET}/{target_filename}"
            if not storage.is_local_mode()
            else f"/uploads/{target_filename}"
        )

        min_conf_env = os.getenv("EXTRACT_MIN_CONFIDENCE", "").strip()
        try:
            min_confidence = float(min_conf_env) if min_conf_env else None
        except ValueError:
            min_confidence = None

        # Validate web-enriched/vision/deterministic-fallback fields cleanly
        skip_raw_grounding = bool(vision_used or enriched_fields or resp_data.get("_company_inferred"))
        clean_fields, clean_conf, blanked_counts = sanitize_extraction(
            company_name=resp_data.get("company_name"),
            email=resp_data.get("email"),
            phone=resp_data.get("phone"),
            website=resp_data.get("website"),
            confidence=resp_data.get("confidence") or {},
            min_confidence=min_confidence,
            raw_text=None if skip_raw_grounding else raw_text,
        )

        # FINAL unbypassable safeguard: run deterministic fallback & typo fix AFTER sanitize/grounding
        if not clean_fields.get("company_name"):
            final_fallback = infer_company_name_fallback(
                texts, clean_fields.get("email"), clean_fields.get("website")
            )
            if final_fallback:
                clean_fields["company_name"] = final_fallback
                clean_conf["company_name"] = 0.65
                clean_conf["_company_inferred"] = True
        else:
            clean_fields["company_name"] = reconcile_company_with_domain(
                clean_fields["company_name"],
                clean_fields.get("email"),
                clean_fields.get("website"),
            )
        # Keep only enriched fields that survived validation
        enriched_fields = [f for f in enriched_fields if clean_fields.get(f)]
        if vision_used:
            clean_conf["_vision_used"] = True
        if enriched_fields:
            clean_conf["_enriched_fields"] = enriched_fields

        # Content-level duplicate check strictly within caller's session
        duplicate_of: Optional[str] = None
        try:
            existing_all = [
                r for r in storage.list_records() if _belongs_to_session(r, session_id)
            ]
            duplicate_of = find_duplicate_record(clean_fields, existing_all, exclude_id=image_id)
        except Exception as dup_exc:
            logger.warning(f"Duplicate check skipped ({type(dup_exc).__name__}).")
        is_duplicate = duplicate_of is not None
        if is_duplicate:
            clean_conf["_is_duplicate"] = True
            clean_conf["_duplicate_of"] = duplicate_of
            logger.info(f"Content duplicate detected: image_id={image_id} duplicate_of={duplicate_of}")
        if session_id:
            clean_conf["_session_id"] = session_id
        blanked_parts = [f"{k}={v}" for k, v in blanked_counts.items() if v > 0]
        logger.info(f"Blanked fields: {', '.join(blanked_parts) if blanked_parts else 'none'}")

        structured_record = {
            "id": image_id,
            "image_id": resp_data.get("image_id", image_id),
            "company_name": clean_fields["company_name"],
            "email": clean_fields["email"],
            "phone": clean_fields["phone"],
            "website": clean_fields["website"],
            "confidence": clean_conf,
            "source_type": resp_data.get("source_type", source_type),
            "raw_image_url": raw_image_url,
            "reviewed": False,
        }

        # Pre-save re-check
        try:
            curr = storage.get_record(image_id)
        except Exception as e:
            logger.error(f"Pre-save check failed for {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Temporarily unavailable. Please retry.",
            )
        if _record_is_populated(curr):
            return _build_conflict_response(curr, image_id)

        try:
            storage.insert_record(structured_record)
        except Exception as e:
            logger.error(f"Failed to persist record for {image_id}: {type(e).__name__}")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Could not save the extraction result. Please retry.",
            )

        return ExtractResponse(
            image_id=structured_record["image_id"],
            company_name=structured_record["company_name"],
            email=structured_record["email"],
            phone=structured_record["phone"],
            website=structured_record["website"],
            confidence=structured_record["confidence"],
            source_type=structured_record["source_type"],
            vision_used=vision_used,
            enriched_fields=enriched_fields,
            is_duplicate=is_duplicate,
            duplicate_of=duplicate_of,
        )
    finally:
        with _in_flight_lock:
            _in_flight_ids.discard(image_id)
            if file_hash is not None:
                _in_flight_hashes.discard(file_hash)


@app.patch(
    "/records/{id}",
    response_model=Dict[str, Any],
    dependencies=[Depends(require_api_key)],
)
def patch_record(
    id: str,
    patch_data: RecordPatchRequest,
    session_id: Optional[str] = Depends(get_session_id),
):
    """Updates any subset of extracted fields, re-validating contact fields & session ownership."""
    clean_id = id.strip()
    updates = patch_data.model_dump(exclude_unset=True)

    # Re-validate non-null edited contact fields first (null explicitly clears a field)
    if "email" in updates and updates["email"] is not None:
        email_val = strip_email_label(updates["email"])
        if not validate_email(email_val):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid email format.",
            )
        updates["email"] = email_val

    if "website" in updates and updates["website"] is not None:
        web_val = updates["website"].strip()
        if not validate_website(web_val):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid website format.",
            )
        updates["website"] = web_val

    if "phone" in updates and updates["phone"] is not None:
        normalized_phone = validate_phone(updates["phone"])
        if normalized_phone is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid phone format.",
            )
        updates["phone"] = normalized_phone

    try:
        if not _belongs_to_session(storage.get_record(clean_id), session_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Record '{clean_id}' not found.",
            )
    except HTTPException:
        raise
    except RuntimeError as e:
        logger.error(f"Storage unavailable reading record {clean_id}: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    if session_id is not None and "confidence" in updates and isinstance(updates["confidence"], dict):
        # Preserve _session_id when frontend sends full confidence replacement
        updates["confidence"]["_session_id"] = session_id

    try:
        updated = storage.update_record(clean_id, updates)
        if updated is not None:
            logger.info(f"Record {clean_id} updated successfully.")
            return updated
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Record '{clean_id}' not found.",
        )
    except HTTPException:
        raise
    except RuntimeError as e:
        logger.error(f"Storage unavailable updating record {clean_id}: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    except Exception as e:
        logger.error(f"Error updating record {clean_id}: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to update record.",
        )


@app.get(
    "/records",
    response_model=List[RecordResponse],
    dependencies=[Depends(require_api_key)],
)
def get_records(
    reviewed: Optional[bool] = None,
    session_id: Optional[str] = Depends(get_session_id),
):
    """Returns records ordered by created_at DESC (scoped to X-Session-ID when sent)."""
    try:
        records_list = [
            r for r in storage.list_records(reviewed=reviewed)
            if _belongs_to_session(r, session_id)
        ]
    except RuntimeError as e:
        logger.error(f"Storage unavailable listing records: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    except Exception as e:
        logger.error(f"Failed to query records: {type(e).__name__}")
        records_list = []

    signed_map: Dict[str, str] = {}
    if storage.use_supabase() and records_list:
        paths_to_sign: List[str] = []
        for r in records_list:
            p = _extract_storage_path(r.get("raw_image_url"))
            if p and p not in paths_to_sign:
                paths_to_sign.append(p)

        if paths_to_sign:
            client = storage.get_supabase_client()
            if client:
                bucket = None
                try:
                    bucket = client.storage.from_(storage.SUPABASE_BUCKET)
                    signed_results = bucket.create_signed_urls(paths_to_sign, 3600)
                    for item in signed_results:
                        if isinstance(item, dict):
                            p = item.get("path")
                            s_url = item.get("signedURL") or item.get("signedUrl")
                            if p and s_url:
                                signed_map[p] = s_url
                except Exception as e:
                    logger.warning(f"Batch signed URL generation failed: {type(e).__name__}")
                    if bucket is not None:
                        for p in paths_to_sign:
                            try:
                                s_res = bucket.create_signed_url(p, 3600)
                                s_url = None
                                if isinstance(s_res, dict):
                                    s_url = s_res.get("signedURL") or s_res.get("signedUrl")
                                elif hasattr(s_res, "signed_url"):
                                    s_url = getattr(s_res, "signed_url", None) or getattr(s_res, "signedURL", None)
                                if s_url:
                                    signed_map[p] = s_url
                            except Exception as ex_single:
                                logger.warning(f"Signed URL generation failed for {p}: {type(ex_single).__name__}")

    response: List[RecordResponse] = []
    for r in records_list:
        rec_id = str(r.get("id") or r.get("image_id"))
        p = _extract_storage_path(r.get("raw_image_url"))
        s_url = signed_map.get(p) if (storage.use_supabase() and p) else None
        conf = r.get("confidence") or {}
        raw_enriched = conf.get("_enriched_fields") if isinstance(conf, dict) else None
        enriched_list = [str(x) for x in raw_enriched] if isinstance(raw_enriched, list) else []
        response.append(
            RecordResponse(
                id=rec_id,
                image_id=str(r.get("image_id") or rec_id),
                company_name=r.get("company_name"),
                email=r.get("email"),
                phone=r.get("phone"),
                website=r.get("website"),
                confidence=conf,
                source_type=r.get("source_type") or "card",
                reviewed=bool(r.get("reviewed", False)),
                storage_url=s_url,
                vision_used=bool(conf.get("_vision_used", False)) if isinstance(conf, dict) else False,
                enriched_fields=enriched_list,
                is_duplicate=bool(conf.get("_is_duplicate", False)) if isinstance(conf, dict) else False,
                duplicate_of=str(conf["_duplicate_of"]) if isinstance(conf, dict) and conf.get("_duplicate_of") else None,
            )
        )
    return response


@app.delete(
    "/records/{id}",
    response_model=Dict[str, Any],
    dependencies=[Depends(require_api_key)],
)
def delete_single_record(
    id: str,
    session_id: Optional[str] = Depends(get_session_id),
):
    """Deletes a single record owned by the caller's session."""
    clean_id = id.strip()
    try:
        existing = storage.get_record(clean_id)
        if not existing or not _belongs_to_session(existing, session_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Record '{clean_id}' not found.",
            )
        deleted = storage.delete_record(clean_id)
        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Record '{clean_id}' not found.",
            )
        return {"deleted": True, "id": clean_id}
    except HTTPException:
        raise
    except RuntimeError as e:
        logger.error(f"Storage unavailable deleting {clean_id}: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )


@app.delete(
    "/records",
    response_model=Dict[str, int],
    dependencies=[Depends(require_api_key)],
)
def delete_all_records(session_id: Optional[str] = Depends(get_session_id)):
    """Permanently clears stored records (scoped to caller's X-Session-ID when sent)."""
    try:
        owned = [
            r for r in storage.list_records()
            if _belongs_to_session(r, session_id)
        ]
        deleted = 0
        for r in owned:
            rec_id = str(r.get("id") or r.get("image_id") or "")
            if rec_id and storage.delete_record(rec_id):
                deleted += 1
        return {"deleted": deleted}
    except RuntimeError as e:
        logger.error(f"Storage unavailable deleting records: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    except Exception as e:
        logger.error(f"Failed to delete records: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to delete records.",
        )


@app.get(
    "/export",
    dependencies=[Depends(require_api_key)],
)
def export_records(
    reviewed: Optional[bool] = None,
    session_id: Optional[str] = Depends(get_session_id),
):
    """Returns formula-injection-safe CSV of records matching optional reviewed & session filter."""
    try:
        records_list = [
            r for r in storage.list_records(reviewed=reviewed)
            if _belongs_to_session(r, session_id)
        ]
    except RuntimeError as e:
        logger.error(f"Storage unavailable exporting records: {type(e).__name__}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Storage service is temporarily unavailable.",
        )
    except Exception as e:
        logger.error(f"Failed to query records for export: {type(e).__name__}")
        records_list = []

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "id",
        "image_id",
        "company_name",
        "email",
        "phone",
        "website",
        "source_type",
        "confidence_company_name",
        "confidence_email",
        "confidence_phone",
        "confidence_website",
        "raw_image_url",
    ])

    for r in records_list:
        conf = r.get("confidence") or {}
        r_id = r.get("id") or r.get("image_id", "")
        writer.writerow([
            sanitize_csv_cell(r_id),
            sanitize_csv_cell(r.get("image_id", r_id)),
            sanitize_csv_cell(r.get("company_name") or ""),
            sanitize_csv_cell(r.get("email") or ""),
            sanitize_csv_cell(r.get("phone") or ""),
            sanitize_csv_cell(r.get("website") or ""),
            sanitize_csv_cell(r.get("source_type") or "card"),
            conf.get("company_name", 0.0),
            conf.get("email", 0.0),
            conf.get("phone", 0.0),
            conf.get("website", 0.0),
            sanitize_csv_cell(r.get("raw_image_url") or ""),
        ])

    logger.info(f"Exported {len(records_list)} records as CSV.")
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=records.csv"},
    )
