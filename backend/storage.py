import os
import re
import json
import logging
import threading
from pathlib import Path
from typing import Optional, Dict, Any, List, Tuple
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("storage")

# Configuration & environment variables per ENVIRONMENT.md
SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_SERVICE_KEY = (
    os.getenv("SUPABASE_SERVICE_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""
).strip()
SUPABASE_BUCKET = os.getenv("SUPABASE_BUCKET", "expo-images").strip()
STORAGE_BACKEND = os.getenv("STORAGE_BACKEND", "supabase").strip().lower()

# Local storage paths
UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
RECORDS_FILE = Path("records.json")
_records_lock = threading.Lock()

ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/pjpeg", "image/webp"}
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10MB per SECURITY.md

# Supabase client singleton
_supabase_client = None
_client_lock = threading.Lock()


def is_supabase_configured() -> bool:
    """Checks whether both SUPABASE_URL and SUPABASE_SERVICE_KEY are provided."""
    return bool(SUPABASE_URL and SUPABASE_SERVICE_KEY)


def get_supabase_client():
    """Returns singleton Supabase client initialized with service role key."""
    global _supabase_client
    if not is_supabase_configured():
        return None
    with _client_lock:
        if _supabase_client is None:
            try:
                from supabase import create_client
                _supabase_client = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
                logger.info("Supabase client initialized.")
            except Exception as e:
                logger.error(f"Failed to initialize Supabase client: {e}")
                return None
        return _supabase_client


def is_local_mode() -> bool:
    """True only when explicitly configured for local development storage."""
    return STORAGE_BACKEND == "local"


def use_supabase() -> bool:
    """Determine whether to use Supabase based on STORAGE_BACKEND and configuration."""
    if is_local_mode():
        return False
    return is_supabase_configured()


def _require_supabase_client():
    """Returns initialized Supabase client or raises RuntimeError (fail-closed)."""
    if not is_supabase_configured():
        raise RuntimeError("Supabase is not configured (missing URL or service key).")
    client = get_supabase_client()
    if client is None:
        raise RuntimeError("Failed to initialize Supabase client.")
    return client


def _should_fail_closed_supabase() -> bool:
    """Fail closed whenever not explicitly running in local mode."""
    return not is_local_mode()


def validate_file(filename: str, content_type: str, file_size: int) -> str:
    """
    Validates file extension, mime type, and file size.
    Returns normalized extension (e.g. '.jpg', '.png', or '.webp').
    """
    orig_ext = Path(filename or "").suffix.lower()
    ctype = (content_type or "").lower()

    if orig_ext not in ALLOWED_EXTENSIONS and ctype not in ALLOWED_MIME_TYPES:
        raise ValueError("Invalid file type. Only JPG, PNG, and WebP images are supported.")

    if file_size > MAX_FILE_SIZE:
        raise ValueError("File exceeds maximum allowed size of 10MB.")

    if orig_ext in ALLOWED_EXTENSIONS:
        return orig_ext
    if "png" in ctype:
        return ".png"
    if "webp" in ctype:
        return ".webp"
    return ".jpg"


def validate_image_magic_bytes(data: bytes) -> str:
    """Validates actual image file signature (blocks SVG/HTML/XML/scripts disguised as images)."""
    if not data or len(data) < 12:
        raise ValueError("Uploaded file is empty or corrupted.")

    head = data[:64].lstrip().lower()
    if any(head.startswith(sig) for sig in (b"<svg", b"<?xml", b"<!doc", b"<html", b"<script")):
        raise ValueError("SVG, HTML, and XML uploads are not allowed.")

    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    raise ValueError("File content does not match a supported image format (JPG, PNG, or WebP).")


# =============================================================================
# Local Stopgap Operations (records.json)
# =============================================================================

def load_local_records() -> Dict[str, Any]:
    with _records_lock:
        if not RECORDS_FILE.exists():
            return {}
        try:
            with open(RECORDS_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            logger.error(f"Error loading records from {RECORDS_FILE}: {e}")
            return {}


def save_local_records(records: Dict[str, Any]) -> None:
    with _records_lock:
        try:
            with open(RECORDS_FILE, "w", encoding="utf-8") as f:
                json.dump(records, f, indent=2, ensure_ascii=False)
        except Exception as e:
            logger.error(f"Error saving records to {RECORDS_FILE}: {e}")
            raise


# =============================================================================
# Image Storage Operations (Upload, Download, Signed URL)
# =============================================================================

def upload_image_file(file_bytes: bytes, filename: str, content_type: str = "image/jpeg") -> Tuple[str, str]:
    """
    Uploads raw image bytes to storage.
    - In Supabase mode: uploads directly to private bucket without persistent local caching.
    - In explicit local mode: writes to uploads/ and returns local paths.
    """
    if not is_local_mode():
        client = _require_supabase_client()
        storage_bucket = client.storage.from_(SUPABASE_BUCKET)
        storage_bucket.upload(
            path=filename,
            file=file_bytes,
            file_options={"content-type": content_type, "upsert": "true"}
        )
        raw_image_path = f"{SUPABASE_BUCKET}/{filename}"

        signed_res = storage_bucket.create_signed_url(filename, 3600)
        signed_url = None
        if isinstance(signed_res, dict):
            signed_url = signed_res.get("signedURL") or signed_res.get("signedUrl")
        elif hasattr(signed_res, "signed_url"):
            signed_url = getattr(signed_res, "signed_url", None) or getattr(signed_res, "signedURL", None)

        storage_url = signed_url or f"{SUPABASE_URL}/storage/v1/object/authenticated/{SUPABASE_BUCKET}/{filename}"
        logger.info(f"Image uploaded to Supabase Storage: {raw_image_path} ({len(file_bytes)} bytes)")
        return raw_image_path, storage_url

    # Explicit local dev mode
    local_path = UPLOAD_DIR / filename
    with open(local_path, "wb") as f:
        f.write(file_bytes)
    local_url = f"/uploads/{filename}"
    logger.info(f"Stored image locally: {filename} ({len(file_bytes)} bytes)")
    return local_url, local_url


def retrieve_image_bytes(image_id: str) -> Tuple[bytes, str]:
    """
    Retrieves image bytes and filename for a given image_id.
    - In Supabase mode: downloads directly from private bucket (no persistent local cache).
    - In explicit local mode: reads from uploads/.
    """
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", image_id or ""):
        raise ValueError("Invalid image_id format.")

    if not is_local_mode():
        client = _require_supabase_client()
        storage_bucket = client.storage.from_(SUPABASE_BUCKET)
        for ext in (".jpeg", ".jpg", ".png", ".webp"):
            candidate_name = f"{image_id}{ext}"
            try:
                data = storage_bucket.download(candidate_name)
                if data:
                    return data, candidate_name
            except Exception:
                continue
        raise FileNotFoundError(f"Image not found for image_id: {image_id}")

    uploads_root = UPLOAD_DIR.resolve()
    matches = [
        p for p in UPLOAD_DIR.glob(f"{image_id}.*")
        if p.is_file() and p.resolve().is_relative_to(uploads_root)
    ]
    if matches:
        target_path = matches[0]
        with open(target_path, "rb") as f:
            return f.read(), target_path.name

    raise FileNotFoundError(f"Image not found for image_id: {image_id}")


# =============================================================================
# Database / Records Operations (Postgres via Supabase or records.json)
# =============================================================================

def insert_record(record: Dict[str, Any]) -> Dict[str, Any]:
    """
    Persists a structured record to Postgres 'records' table or local records.json.
    Schema matches DATABASE.md exactly:
    id, company_name, email, phone, website, source_type, raw_image_url, confidence, reviewed
    """
    rec_id = str(record.get("id") or record.get("image_id"))
    row = {
        "id": rec_id,
        "company_name": record.get("company_name"),
        "email": record.get("email"),
        "phone": record.get("phone"),
        "website": record.get("website"),
        "source_type": record.get("source_type", "card"),
        "raw_image_url": record.get("raw_image_url"),
        "confidence": record.get("confidence") or {},
        "reviewed": bool(record.get("reviewed", False)),
    }

    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        res = client.table("records").upsert(row).execute()
        logger.info(f"Record successfully upserted into Supabase records table: id={rec_id}")
        if res.data and len(res.data) > 0:
            return res.data[0]
        return row

    # Local fallback
    records = load_local_records()
    records[rec_id] = row
    save_local_records(records)
    logger.info(f"Record stored in records.json: id={rec_id}")
    return row


def update_record(record_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Updates an existing record in Postgres 'records' table or local records.json.
    Updates only the fields provided in updates.
    """
    clean_id = record_id.strip()
    payload = dict(updates)

    if not payload:
        return get_record(clean_id)

    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        res = client.table("records").update(payload).eq("id", clean_id).execute()
        if res.data and len(res.data) > 0:
            logger.info(f"Record {clean_id} updated in Supabase.")
            return res.data[0]
        return None

    # Local fallback
    records = load_local_records()
    rec_key = None
    if clean_id in records:
        rec_key = clean_id
    else:
        for k, v in records.items():
            if v.get("image_id") == clean_id or v.get("id") == clean_id:
                rec_key = k
                break

    if not rec_key:
        return None

    record = records[rec_key]
    for field_name, new_val in payload.items():
        if field_name == "confidence" and isinstance(new_val, dict):
            existing_conf = record.get("confidence") or {}
            existing_conf.update(new_val)
            record["confidence"] = existing_conf
        else:
            record[field_name] = new_val

    records[rec_key] = record
    save_local_records(records)
    logger.info(f"Record {clean_id} updated in local store.")
    return record


def get_record(record_id: str) -> Optional[Dict[str, Any]]:
    """
    Retrieves a single record by ID.
    """
    clean_id = record_id.strip()

    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        res = client.table("records").select("*").eq("id", clean_id).execute()
        if res.data and len(res.data) > 0:
            return res.data[0]
        return None

    # Local fallback
    records = load_local_records()
    if clean_id in records:
        return records[clean_id]
    for v in records.values():
        if v.get("image_id") == clean_id or v.get("id") == clean_id:
            return v
    return None


def list_records(reviewed: Optional[bool] = None) -> List[Dict[str, Any]]:
    """
    Retrieves records ordered by created_at descending, optionally filtered by reviewed status.
    """
    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        query = client.table("records").select("*")
        if reviewed is not None:
            query = query.eq("reviewed", reviewed)
        res = query.order("created_at", desc=True).execute()
        if res.data is not None:
            logger.info(f"Retrieved {len(res.data)} records from Supabase (reviewed filter: {reviewed}).")
            return res.data
        return []

    # Local fallback
    records_map = load_local_records()
    records_list = list(records_map.values())
    if reviewed is not None:
        records_list = [r for r in records_list if bool(r.get("reviewed", False)) == reviewed]
    logger.info(f"Retrieved {len(records_list)} records from local store (reviewed filter: {reviewed}).")
    return records_list


def delete_all_records() -> int:
    """Deletes all records and associated stored images. Returns number of deleted records."""
    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        existing = client.table("records").select("id, raw_image_url").execute().data or []
        count = len(existing)
        paths = []
        prefix = f"{SUPABASE_BUCKET}/"
        for row in existing:
            raw = (row.get("raw_image_url") or "").strip()
            p = raw[len(prefix):] if raw.startswith(prefix) else (raw.split("/")[-1] if "/" in raw else raw)
            if p:
                paths.append(p)
        if paths:
            try:
                client.storage.from_(SUPABASE_BUCKET).remove(paths)
            except Exception as exc:
                logger.warning(f"Bucket cleanup partial failure on reset: {type(exc).__name__}")
        client.table("records").delete().neq("id", "00000000-0000-0000-0000-000000000000").execute()
        logger.info(f"Deleted {count} records from Supabase.")
        return count

    # Explicit local dev mode
    records = load_local_records()
    count = len(records)
    save_local_records({})
    if UPLOAD_DIR.exists():
        root = UPLOAD_DIR.resolve()
        for f in UPLOAD_DIR.iterdir():
            if f.is_file() and f.resolve().is_relative_to(root):
                try:
                    f.unlink()
                except OSError:
                    pass
    logger.info(f"Deleted {count} records from local store.")
    return count


def delete_record(record_id: str) -> bool:
    """Deletes a single record and its stored image. Returns True if deleted."""
    clean_id = record_id.strip()
    if _should_fail_closed_supabase():
        client = _require_supabase_client()
        existing = get_record(clean_id)
        if not existing:
            return False
        raw = (existing.get("raw_image_url") or "").strip()
        prefix = f"{SUPABASE_BUCKET}/"
        path = raw[len(prefix):] if raw.startswith(prefix) else (raw.split("/")[-1] if "/" in raw else raw)
        if path:
            try:
                client.storage.from_(SUPABASE_BUCKET).remove([path])
            except Exception as exc:
                logger.warning(f"Bucket cleanup failed deleting {clean_id}: {type(exc).__name__}")
        client.table("records").delete().eq("id", clean_id).execute()
        return True

    records = load_local_records()
    rec_key = clean_id if clean_id in records else next(
        (k for k, v in records.items() if v.get("image_id") == clean_id or v.get("id") == clean_id),
        None,
    )
    if not rec_key:
        return False
    rec = records.pop(rec_key)
    save_local_records(records)
    raw = (rec.get("raw_image_url") or "").strip()
    if UPLOAD_DIR.exists():
        root = UPLOAD_DIR.resolve()
        if raw.startswith("/uploads/"):
            fname = raw[len("/uploads/"):]
            if re.fullmatch(r"[A-Za-z0-9._-]{1,128}", fname):
                target = (UPLOAD_DIR / fname).resolve()
                if target.is_file() and target.is_relative_to(root):
                    try:
                        target.unlink()
                    except OSError:
                        pass
        elif re.fullmatch(r"[A-Za-z0-9_-]{1,64}", rec_key):
            for f in UPLOAD_DIR.glob(f"{rec_key}.*"):
                if f.is_file() and f.resolve().is_relative_to(root):
                    try:
                        f.unlink()
                    except OSError:
                        pass
    return True
