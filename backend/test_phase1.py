"""Phase 1 unit & API verification suite (offline, mocked external services)."""

import io
import json
import sys
import types
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import main
import storage
from services import extractor


def _make_webp_bytes(size=(24, 24)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=(20, 40, 60)).save(buf, format="WEBP")
    return buf.getvalue()


# ---------------------------------------------------------------------------
# 1. Website & Phone regex + validate_phone
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "text,expected",
    [
        ("info@acme.com", None),
        ("Contact: support@sharktech.net | Sales: hi@foo.pk", None),
        ("sales@acme.com\nwww.acme.com", "www.acme.com"),
        ("Visit https://expo.example.co.uk/contact for details", "https://expo.example.co.uk/contact"),
        ("Web: acme.ae", "acme.ae"),
        ("acme.de", "acme.de"),
        ("Email me at a.b@sub.domain.org.", None),
    ],
)
def test_website_regex_excludes_emails(text, expected):
    assert extractor.extract_website(text) == expected


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("Tel: +92 300 1234567", "+92 300 1234567"),
        ("Mob: 0300-1234567", "0300-1234567"),
        ("Cell: 0321-7654321", "0321-7654321"),
        ("Ph: 021-35831234", "021-35831234"),
        ("+92 300 1234567 (WhatsApp)", "+92 300 1234567"),
        ("0092 300 1234567", "0092 300 1234567"),
        ("021-35831234/35831235", "021-35831234/35831235"),
        ("021-35831234/35", "021-35831234/35"),
        ("UAN: 111-222-333", "111-222-333"),
        ("021-111-222-333", "021-111-222-333"),
        ("021-35831234 Ext. 402", "021-35831234 Ext. 402"),
        ("12345", None),
        ("not-a-phone", None),
    ],
)
def test_validate_phone_formats_and_labels(raw, expected):
    assert extractor.validate_phone(raw) == expected


@pytest.mark.parametrize(
    "raw_text,expected",
    [
        ("Tel: +92 300 1234567", "+92 300 1234567"),
        ("Mob: 0092 300 1234567", "0092 300 1234567"),
        ("UAN: 111-222-333", "111-222-333"),
        ("Office: 021-35831234/35831235", "021-35831234/35831235"),
        ("Mobile: 0300-1234567 (WhatsApp)", "0300-1234567"),
    ],
)
def test_extract_phone_regex(raw_text, expected):
    assert extractor.extract_phone(raw_text) == expected


# ---------------------------------------------------------------------------
# 2. Native Python extraction (USE_N8N=false) + Gemini + Anti-Hallucination
# ---------------------------------------------------------------------------

def test_native_extraction_with_mocked_gemini_and_real_scores(monkeypatch):
    monkeypatch.setenv("USE_N8N", "false")
    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-test-key")

    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content.decode())
        captured["timeout"] = request.extensions.get("timeout")
        captured["header_key"] = request.headers.get("x-goog-api-key")
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {"content": {"parts": [{"text": '{"company_name": "Comtech Associates"}'}]}}
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    ocr_lines = [
        "Comtech Associates",
        "info@comtech.pk",
        "Tel: 0092 300 1234567",
        "www.comtech.pk",
    ]
    ocr_scores = [0.97, 0.91, 0.85, 0.93]
    raw_text = "\n".join(ocr_lines)

    with httpx.Client(transport=transport) as client:
        res = extractor.extract_fields_native(
            image_id="img-1",
            raw_text=raw_text,
            source_type="card",
            ocr_lines=ocr_lines,
            ocr_scores=ocr_scores,
            client=client,
        )

    assert captured["header_key"] == "dummy-test-key"
    assert captured["body"]["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 0}
    assert res["company_name"] == "Comtech Associates"
    assert res["email"] == "info@comtech.pk"
    assert res["phone"] == "0092 300 1234567"
    assert res["website"] == "www.comtech.pk"
    assert res["confidence"]["company_name"] == 0.97
    assert res["confidence"]["email"] == 0.91
    assert res["confidence"]["phone"] == 0.85
    assert res["confidence"]["website"] == 0.93
    assert res["confidence"]["ocr_min"] == 0.85
    assert res["confidence"]["ocr_mean"] == 0.915


def test_anti_hallucination_rejects_domain_derived_company_name():
    raw_text = "support@sharktech.net\nTel: +92 300 1234567"
    clean, conf, blanked = extractor.sanitize_extraction(
        company_name="Sharktech",
        email="support@sharktech.net",
        phone="Tel: +92 300 1234567",
        website=None,
        confidence={"company_name": 0.92, "email": 0.98, "phone": 0.95, "website": 0.0},
        raw_text=raw_text,
    )
    assert clean["company_name"] is None
    assert conf["company_name"] == 0.0
    assert blanked["company_name"] == 1
    assert clean["phone"] == "+92 300 1234567"


def test_gemini_returns_null_and_retries_once(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-test-key")
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        if attempts["count"] == 1:
            return httpx.Response(503, json={"error": "overloaded"})
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": '{"company_name": null}'}]}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        assert extractor.extract_company_name_gemini("info@acme.com", client=client) is None
    assert attempts["count"] == 2


# ---------------------------------------------------------------------------
# 3. API Auth Guard, /health, /uploads gating, Fail-Closed DB, UnboundLocalError
# ---------------------------------------------------------------------------

def test_api_auth_guard_and_public_health(monkeypatch):
    client = TestClient(main.app)

    # /health stays public even when API_AUTH_KEY is set
    monkeypatch.setenv("API_AUTH_KEY", "secret-token-123")
    monkeypatch.setenv("APP_ENV", "production")
    assert client.get("/health").status_code == 200

    # Missing key -> 401
    assert client.get("/records").status_code == 401
    # Wrong key -> 401
    assert client.get("/records", headers={"X-API-Key": "wrong"}).status_code == 401

    with patch.object(storage, "list_records", return_value=[]):
        assert client.get("/records", headers={"X-API-Key": "secret-token-123"}).status_code == 200
        assert client.get(
            "/records", headers={"Authorization": "Bearer secret-token-123"}
        ).status_code == 200

    # Production without API_AUTH_KEY fails closed with 503
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    assert client.get("/records").status_code == 503


def test_uploads_not_mounted_in_supabase_mode():
    route_paths = [getattr(r, "path", "") for r in main.app.routes]
    if not storage.is_local_mode():
        assert "/uploads" not in route_paths


def test_storage_fails_closed_when_supabase_client_none():
    with patch.object(storage, "STORAGE_BACKEND", "supabase"), \
         patch.object(storage, "SUPABASE_URL", "https://example.supabase.co"), \
         patch.object(storage, "SUPABASE_SERVICE_KEY", "dummy-key"), \
         patch.object(storage, "get_supabase_client", return_value=None):
        with pytest.raises(RuntimeError):
            storage.get_record("abc")


def test_extract_returns_503_when_db_fails_closed(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    with patch.object(storage, "get_record", side_effect=RuntimeError("db down")):
        res = client.post("/extract", json={"image_id": "test-503"})
    assert res.status_code == 503


def test_early_409_in_flight_image_id(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    with main._in_flight_lock:
        main._in_flight_ids.add("busy-id")
    try:
        res = client.post("/extract", json={"image_id": "busy-id"})
        assert res.status_code == 409
    finally:
        with main._in_flight_lock:
            main._in_flight_ids.discard("busy-id")


def test_early_409_in_flight_content_hash(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    raw_bytes = b"same-image-payload"
    digest = extractor.compute_file_hash(raw_bytes)
    with main._in_flight_lock:
        main._in_flight_hashes.add(digest)
    try:
        with patch.object(storage, "get_record", return_value=None), \
             patch.object(storage, "retrieve_image_bytes", return_value=(raw_bytes, "x.jpg")):
            res = client.post("/extract", json={"image_id": "dup-hash-id"})
        assert res.status_code == 409
    finally:
        with main._in_flight_lock:
            main._in_flight_hashes.discard(digest)


def test_get_records_handles_bucket_init_failure_without_unbound_local(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    mock_client = MagicMock()
    mock_client.storage.from_.side_effect = RuntimeError("bucket init error")

    sample_rows = [
        {
            "id": "r1",
            "image_id": "r1",
            "company_name": "Acme",
            "email": None,
            "phone": None,
            "website": None,
            "confidence": {},
            "source_type": "card",
            "reviewed": False,
            "raw_image_url": "expo-images/r1.jpg",
        }
    ]
    with patch.object(storage, "list_records", return_value=sample_rows), \
         patch.object(storage, "use_supabase", return_value=True), \
         patch.object(storage, "get_supabase_client", return_value=mock_client):
        res = client.get("/records")
    assert res.status_code == 200
    assert res.json()[0]["storage_url"] is None


# ---------------------------------------------------------------------------
# 4. .webp upload, no persistent local cache in Supabase mode, CSV safety
# ---------------------------------------------------------------------------

def test_webp_validation_and_supabase_no_local_cache(tmp_path):
    assert storage.validate_file("banner.webp", "image/webp", 1024) == ".webp"

    mock_client = MagicMock()
    mock_bucket = MagicMock()
    mock_client.storage.from_.return_value = mock_bucket
    mock_bucket.upload.return_value = {}
    mock_bucket.create_signed_url.return_value = {"signedURL": "https://signed.example/test.webp"}

    with patch.object(storage, "UPLOAD_DIR", tmp_path), \
         patch.object(storage, "STORAGE_BACKEND", "supabase"), \
         patch.object(storage, "SUPABASE_URL", "https://example.supabase.co"), \
         patch.object(storage, "SUPABASE_SERVICE_KEY", "dummy-key"), \
         patch.object(storage, "get_supabase_client", return_value=mock_client):
        raw_path, signed = storage.upload_image_file(_make_webp_bytes(), "u1.webp", "image/webp")

    assert raw_path == "expo-images/u1.webp"
    assert signed == "https://signed.example/test.webp"
    assert list(tmp_path.iterdir()) == []  # No permanent local copy in Supabase mode


def test_csv_formula_injection_neutralized(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    rows = [
        {
            "id": "1",
            "image_id": "1",
            "company_name": "=CMD|' /C calc'!A0",
            "email": "a@b.com",
            "phone": "+92 300 1234567",
            "website": "b.com",
            "source_type": "card",
            "confidence": {},
            "raw_image_url": "expo-images/1.jpg",
        }
    ]
    with patch.object(storage, "list_records", return_value=rows):
        res = client.get("/export")
    assert res.status_code == 200
    assert "'=CMD|' /C calc'!A0" in res.text
    assert "'+92 300 1234567" in res.text


def test_in_memory_webp_decode_and_resize_cap():
    webp_bytes = _make_webp_bytes(size=(30, 20))
    fake_cv2 = types.SimpleNamespace(
        IMREAD_COLOR=1,
        COLOR_RGB2BGR=4,
        INTER_AREA=3,
        imdecode=lambda arr, flag: None,  # force Pillow fallback path
        cvtColor=lambda arr, code: arr,
        resize=lambda img, size, interpolation=None: ("resized", size),
    )

    class _FakeArray:
        def __init__(self, shape):
            self.shape = shape

    fake_np = types.SimpleNamespace(
        uint8=object,
        ndarray=object,
        frombuffer=lambda b, dtype: b,
        array=lambda img: _FakeArray((img.height, img.width, 3)),
    )

    with patch.dict(sys.modules, {"cv2": fake_cv2, "numpy": fake_np}):
        decoded = main.decode_image_bytes(webp_bytes)
        assert decoded.shape == (20, 30, 3)

        import importlib
        import preprocess

        importlib.reload(preprocess)
        big = _FakeArray((2000, 4000, 3))
        capped, scale = preprocess.cap_max_dimension(big, max_dim=1600)
        assert abs(scale - 0.4) < 1e-9
        assert capped == ("resized", (1600, 800))


def test_retrieve_rejects_path_traversal_image_id():
    with pytest.raises(ValueError):
        storage.retrieve_image_bytes("../../etc/passwd")
    with pytest.raises(ValueError):
        storage.retrieve_image_bytes("*")


def test_rapidocr_runner_parses_tuples_and_empty():
    fake_ocr = lambda arr: (
        [
            ([[0, 0], [10, 0], [10, 10], [0, 10]], "Acme Corp", 0.96),
            ([[0, 20], [10, 20], [10, 30], [0, 30]], "   ", 0.40),
            ([[0, 40], [10, 40], [10, 50], [0, 50]], "info@acme.com", "0.88"),
        ],
        [0.1, 0.05, 0.2],
    )
    texts, scores = main._run_ocr_on_array(fake_ocr, object())
    assert texts == ["Acme Corp", "info@acme.com"]
    assert scores == [0.96, 0.88]

    empty_ocr = lambda arr: (None, None)
    assert main._run_ocr_on_array(empty_ocr, object()) == ([], [])


def test_patch_record_revalidates_contact_fields(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    # Invalid email/website/phone -> 422
    assert client.patch("/records/r1", json={"email": "not-an-email"}).status_code == 422
    assert client.patch("/records/r1", json={"website": "user@acme.com"}).status_code == 422
    assert client.patch("/records/r1", json={"phone": "123"}).status_code == 422

    # Valid edits normalize phone & accept null clearing
    captured = {}

    def fake_update(rec_id, updates):
        captured["updates"] = updates
        return {"id": rec_id, **updates}

    with patch.object(storage, "get_record", return_value={"id": "r1", "confidence": {}}), \
         patch.object(storage, "update_record", side_effect=fake_update):
        res = client.patch(
            "/records/r1",
            json={
                "phone": "Tel: +92 300 1234567",
                "email": "info@acme.pk",
                "website": "https://acme.pk",
            },
        )
        assert res.status_code == 200
        assert captured["updates"]["phone"] == "+92 300 1234567"

        res_clear = client.patch("/records/r1", json={"email": None, "phone": None})
        assert res_clear.status_code == 200
        assert captured["updates"] == {"email": None, "phone": None}


def test_vision_fallback_trigger_and_inline_call(monkeypatch):
    # Triggers on missing field OR ocr_mean < 0.85
    assert extractor.should_trigger_vision(
        {"company_name": "Acme", "email": "a@b.com", "phone": "0300-1234567", "website": "b.com"},
        0.95,
    ) is False
    assert extractor.should_trigger_vision(
        {"company_name": "Acme", "email": "a@b.com", "phone": "0300-1234567", "website": "b.com"},
        0.80,
    ) is True
    assert extractor.should_trigger_vision(
        {"company_name": None, "email": "a@b.com", "phone": "0300-1234567", "website": "b.com"},
        0.99,
    ) is True

    monkeypatch.setenv("GEMINI_API_KEY", "dummy-key")
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode())
        seen["parts"] = body["contents"][0]["parts"]
        seen["thinking"] = body["generationConfig"]["thinkingConfig"]
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": '{"company_name":"Vision Corp","email":"v@vision.pk","phone":"0300-1234567","website":"https://vision.pk"}'
                                }
                            ]
                        }
                    }
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = extractor.extract_fields_vision_gemini(b"fakejpeg", client=client)
    assert res == {
        "company_name": "Vision Corp",
        "email": "v@vision.pk",
        "phone": "0300-1234567",
        "website": "https://vision.pk",
    }
    assert seen["thinking"] == {"thinkingBudget": 0}
    assert "inlineData" in seen["parts"][1]


def test_google_search_enrichment_tags_fields(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "dummy-key")
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode())
        seen["tools"] = body.get("tools")
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"text": 'Found: {"website": "https://acmetech.pk", "phone": "021-35831234"}'}
                            ]
                        }
                    }
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        out = extractor.enrich_missing_with_google_search(
            "Acme Tech Pvt Ltd", need_website=True, need_phone=False, client=client
        )
    assert seen["tools"] == [{"google_search": {}}]
    assert out == {"website": "https://acmetech.pk"}


def test_delete_records_auth_and_reset(monkeypatch, tmp_path):
    monkeypatch.setenv("API_AUTH_KEY", "reset-secret")
    monkeypatch.setenv("APP_ENV", "production")
    client = TestClient(main.app)

    # Unauthenticated DELETE must fail with 401
    assert client.delete("/records").status_code == 401

    # Local reset removes records and files cleanly
    rec_file = tmp_path / "records.json"
    up_dir = tmp_path / "uploads"
    up_dir.mkdir()
    rec_file.write_text(json.dumps({"r1": {"id": "r1"}, "r2": {"id": "r2"}}), encoding="utf-8")
    (up_dir / "r1.jpg").write_bytes(b"img")

    with patch.object(storage, "STORAGE_BACKEND", "local"), \
         patch.object(storage, "RECORDS_FILE", rec_file), \
         patch.object(storage, "UPLOAD_DIR", up_dir):
        res = client.delete("/records", headers={"X-API-Key": "reset-secret"})
    assert res.status_code == 200
    assert res.json() == {"deleted": 2}
    assert json.loads(rec_file.read_text(encoding="utf-8")) == {}
    assert list(up_dir.iterdir()) == []


@pytest.mark.parametrize(
    "ocr_lines,email,website,expected",
    [
        (["info@sybrid.com"], "info@sybrid.com", "www.sybrid.com", "Sybrid"),
        (["sales@comtech.net.pk"], "sales@comtech.net.pk", None, "Comtech"),
        (["hello@h3techs.com"], "hello@h3techs.com", "h3techs.com", "H3Techs"),
        (["Comtech Associates (Pvt) Ltd", "info@comtech.net.pk"], "info@comtech.net.pk", None, "Comtech Associates (Pvt) Ltd"),
        (["john@gmail.com"], "john@gmail.com", None, None),
    ],
)
def test_deterministic_company_name_fallback_no_api_key(monkeypatch, ocr_lines, email, website, expected):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert extractor.get_active_llm_provider() == "none"
    assert extractor.infer_company_name_fallback(ocr_lines, email, website) == expected


def test_website_typo_autofix_from_email_domain():
    fixed = extractor.reconcile_website_with_email(
        "farrukhs@sharktech.net",
        "www.shartect.net",
        email_conf=0.97,
        website_conf=0.96,
    )
    assert fixed == "www.sharktech.net"
    # Generic email domain must never overwrite a website
    assert extractor.reconcile_website_with_email("a@gmail.com", "www.gmaill.com", 0.9, 0.9) == "www.gmaill.com"


def test_groq_provider_payload_and_response(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "auto")
    monkeypatch.setenv("GROQ_API_KEY", "dummy-groq-key")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert extractor.get_active_llm_provider() == "groq"

    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["body"] = json.loads(request.content.decode())
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"company_name": "Sharktech Solutions"}'}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        name = extractor.extract_company_name_llm("Sharktech Solutions\ninfo@sharktech.net", client=client)

    assert captured["url"] == "https://api.groq.com/openai/v1/chat/completions"
    assert captured["auth"] == "Bearer dummy-groq-key"
    assert captured["body"]["model"] == "openai/gpt-oss-20b"
    assert captured["body"]["response_format"] == {"type": "json_object"}
    assert name == "Sharktech Solutions"


def test_email_to_website_fallback(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert extractor.infer_website_from_email("maarij@flowhcm.com") == "flowhcm.com"
    assert extractor.infer_website_from_email("john@gmail.com") is None

    res = extractor.extract_fields_native(
        image_id="w1",
        raw_text="maarij@flowhcm.com",
        source_type="card",
        ocr_lines=["maarij@flowhcm.com"],
        ocr_scores=[0.96],
    )
    assert res["website"] == "flowhcm.com"
    assert res["confidence"]["website"] == 0.65
    assert res["company_name"] == "Flowhcm"


def test_rotation_retry_picks_best_orientation():
    def fake_rotate(img, angle):
        return f"img_{angle}"

    def fake_ocr(img):
        if img == "img_0":
            return ([([[0, 0], [1, 0], [1, 1], [0, 1]], "blur", 0.50)], None)
        if img == "img_90":
            return ([([[0, 0], [1, 0], [1, 1], [0, 1]], "side", 0.60)], None)
        # 270° yields email + phone -> must win
        return (
            [
                ([[0, 0], [1, 0], [1, 1], [0, 1]], "maarij@flowhcm.com", 0.96),
                ([[0, 2], [1, 2], [1, 3], [0, 3]], "0300-1234567", 0.95),
            ],
            None,
        )

    best_img, texts, scores, angle = main._run_ocr_with_rotation_retry(
        fake_ocr, "img_0", fake_rotate
    )
    assert angle == 270
    assert best_img == "img_270"
    assert texts == ["maarij@flowhcm.com", "0300-1234567"]
    assert scores == [0.96, 0.95]


@pytest.mark.parametrize(
    "raw_text,expected",
    [
        ("Emailinfo@innovadorsolutions.com", "info@innovadorsolutions.com"),
        ("Mail:sales@acme.com", "sales@acme.com"),
        ("E-mail: support@acme.pk", "support@acme.pk"),
        ("emailinnovador@innovadorsolutions.com", "innovador@innovadorsolutions.com"),
        ("contacts@acme.com", "contacts@acme.com"),
        ("mailto@acme.com", "mailto@acme.com"),
    ],
)
def test_strip_glued_email_labels(raw_text, expected):
    assert extractor.extract_email(raw_text) == expected


def test_content_level_duplicate_detection():
    existing = [
        {
            "id": "rec-1",
            "image_id": "rec-1",
            "company_name": "Innovador Solutions",
            "email": "info@innovadorsolutions.com",
            "website": "https://www.innovadorsolutions.com",
        }
    ]
    # Match by normalized email (case-insensitive)
    assert extractor.find_duplicate_record(
        {"email": "INFO@INNOVADORSOLUTIONS.COM", "company_name": "Other", "website": None},
        existing,
        exclude_id="rec-2",
    ) == "rec-1"
    # Match by normalized company_name + website host (different email/no email)
    assert extractor.find_duplicate_record(
        {"email": "sales@innovadorsolutions.com", "company_name": "innovador  solutions", "website": "innovadorsolutions.com"},
        existing,
        exclude_id="rec-2",
    ) == "rec-1"
    # Self record excluded
    assert extractor.find_duplicate_record(
        {"email": "info@innovadorsolutions.com", "company_name": "Innovador Solutions", "website": "innovadorsolutions.com"},
        existing,
        exclude_id="rec-1",
    ) is None
    # Unrelated company returns None
    assert extractor.find_duplicate_record(
        {"email": "hi@other.pk", "company_name": "Other Co", "website": "other.pk"},
        existing,
        exclude_id="rec-2",
    ) is None


def test_company_typo_autofix_from_domain():
    assert (
        extractor.reconcile_company_with_domain(
            "Onnovador SOLUTIONS",
            "info@innovadorsolutions.com",
            "www.innovadorsolutions.com",
        )
        == "Innovador SOLUTIONS"
    )
    # Generic domain must never alter company_name
    assert (
        extractor.reconcile_company_with_domain("Acme Corp", "a@gmail.com", None)
        == "Acme Corp"
    )


def test_fallback_runs_after_llm_returns_null(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", "dummy-groq-key")

    def handler(request: httpx.Request) -> httpx.Response:
        # Confirm contact context is forwarded to LLM prompt
        body = json.loads(request.content.decode())
        assert "maarij@flowhcm.com" in body["messages"][1]["content"]
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"company_name": null}'}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = extractor.extract_fields_native(
            image_id="fb1",
            raw_text="Maarij Khan\nmaarij@flowhcm.com",
            source_type="card",
            ocr_lines=["Maarij Khan", "maarij@flowhcm.com"],
            ocr_scores=[0.95, 0.96],
            client=client,
        )
    assert res["company_name"] == "Flowhcm"
    assert res["confidence"]["company_name"] == 0.65
    assert res["website"] == "flowhcm.com"


def test_extract_endpoint_runs_fallback_after_grounding_blank(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("USE_N8N", "false")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    client = TestClient(main.app)

    fake_ocr_result = (
        [
            ([[0, 0], [1, 0], [1, 1], [0, 1]], "maarij@flowhcm.com", 0.96),
        ],
        None,
    )
    fake_cv2 = types.SimpleNamespace(
        IMREAD_COLOR=1,
        imdecode=lambda arr, flag: types.SimpleNamespace(shape=(100, 100, 3)),
    )
    fake_np = types.SimpleNamespace(uint8=object, ndarray=object, frombuffer=lambda b, dtype: b)

    # Simulate sanitize_extraction returning null company_name to prove final safeguard catches it
    with patch.dict(sys.modules, {"cv2": fake_cv2, "numpy": fake_np}), \
         patch.object(storage, "get_record", return_value=None), \
         patch.object(storage, "retrieve_image_bytes", return_value=(b"img", "a.jpg")), \
         patch.object(storage, "list_records", return_value=[]), \
         patch.object(storage, "insert_record", side_effect=lambda r: r), \
         patch.object(main, "get_ocr", return_value=lambda arr: fake_ocr_result), \
         patch.object(
             main,
             "extract_fields_native",
             return_value={
                 "image_id": "fb-end",
                 "company_name": None,
                 "email": "maarij@flowhcm.com",
                 "phone": None,
                 "website": None,
                 "confidence": {"company_name": 0.0, "email": 0.96, "phone": 0.0, "website": 0.0, "ocr_mean": 0.96, "ocr_min": 0.96},
                 "source_type": "card",
             },
         ):
        res = client.post("/extract", json={"image_id": "fb-end", "source_type": "card"})
    assert res.status_code == 200
    assert res.json()["company_name"] == "Flowhcm"
    assert res.json()["confidence"]["company_name"] == 0.65


def test_glued_phone_and_email_and_typo():
    assert (
        extractor.extract_email("922133329044-2134533000info@businessts.com.pk")
        == "info@businessts.com.pk"
    )
    assert extractor.extract_phone("922133329044-2134533000info@businessts.com.pk") == "+92-21-33329044"
    # Email vs website 1-2 char typo reconciliation
    assert (
        extractor.reconcile_website_with_email(
            "info@businessits.com.pk",
            "www.businessts.com.pk",
            email_conf=0.96,
            website_conf=0.95,
        )
        == "www.businessits.com.pk"
    )


def test_ocr_at_misread_and_phone_dot_cleanup():
    assert extractor.extract_email("infoasavtechdigital.com") == "info@savtechdigital.com"
    assert extractor.extract_website("infoasavtechdigital.com") == "savtechdigital.com"
    assert extractor.validate_phone("+92312.2229188") == "+92-312-2229188"


def test_four_field_groq_primary_extraction(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", "dummy-groq-key")

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode())
        assert body["model"] == "openai/gpt-oss-20b"
        assert body["response_format"] == {"type": "json_object"}
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "company_name": "Savtech Digital",
                                    "email": "info@savtechdigital.com",
                                    "phone": "+92-312-2229188",
                                    "website": "savtechdigital.com",
                                }
                            )
                        }
                    }
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        res = extractor.extract_fields_native(
            image_id="g4",
            raw_text="Savtech Digital\ninfoasavtechdigital.com\n+92312.2229188",
            source_type="card",
            ocr_lines=["Savtech Digital", "infoasavtechdigital.com", "+92312.2229188"],
            ocr_scores=[0.96, 0.94, 0.95],
            client=client,
        )
    assert res["company_name"] == "Savtech Digital"
    assert res["email"] == "info@savtechdigital.com"
    assert res["phone"] == "+92-312-2229188"
    assert res["website"] == "savtechdigital.com"


def test_ssrf_safe_official_website_enrichment():
    # Private/loopback IPs must be blocked by SSRF guard
    assert extractor._is_safe_public_url("http://127.0.0.1:8000/health") is False
    assert extractor._is_safe_public_url("http://169.254.169.254/latest/meta-data/") is False
    assert extractor._is_safe_public_url("http://localhost/admin") is False
    assert extractor._is_safe_public_url("file:///etc/passwd") is False

    html = (
        "<html><head><title>Savtech Digital | Home</title></head>"
        "<body><a href='mailto:hello@savtechdigital.com'>Email</a>"
        "<a href='tel:+92312.2229188'>Call</a></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html)

    with patch.object(extractor, "_is_safe_public_url", return_value=True), \
         httpx.Client(transport=httpx.MockTransport(handler)) as client:
        found = extractor.enrich_from_official_website(
            "savtechdigital.com",
            need_company=True,
            need_email=True,
            need_phone=True,
            client=client,
        )
    assert found == {
        "company_name": "Savtech Digital",
        "email": "hello@savtechdigital.com",
        "phone": "+92-312-2229188",
    }


def test_session_isolation_across_get_patch_and_delete(monkeypatch, tmp_path):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    client = TestClient(main.app)

    rec_file = tmp_path / "records.json"
    up_dir = tmp_path / "uploads"
    up_dir.mkdir()
    rec_file.write_text(
        json.dumps(
            {
                "rec-a": {
                    "id": "rec-a",
                    "image_id": "rec-a",
                    "company_name": "Alpha Co",
                    "email": "hi@alpha.com",
                    "confidence": {"_session_id": "session_aaaa_1234"},
                    "reviewed": False,
                },
                "rec-b": {
                    "id": "rec-b",
                    "image_id": "rec-b",
                    "company_name": "Beta Co",
                    "email": "hi@beta.com",
                    "confidence": {"_session_id": "session_bbbb_5678"},
                    "reviewed": False,
                },
            }
        ),
        encoding="utf-8",
    )

    with patch.object(storage, "STORAGE_BACKEND", "local"), \
         patch.object(storage, "RECORDS_FILE", rec_file), \
         patch.object(storage, "UPLOAD_DIR", up_dir):
        # Invalid X-Session-ID rejected
        assert client.get("/records", headers={"X-Session-ID": "bad!id"}).status_code == 400

        # Session A sees only Alpha Co
        ra = client.get("/records", headers={"X-Session-ID": "session_aaaa_1234"})
        assert ra.status_code == 200
        assert [r["id"] for r in ra.json()] == ["rec-a"]

        # Session A cannot PATCH or DELETE Session B's record
        assert (
            client.patch(
                "/records/rec-b",
                json={"company_name": "Hacked"},
                headers={"X-Session-ID": "session_aaaa_1234"},
            ).status_code
            == 404
        )
        assert (
            client.delete(
                "/records/rec-b",
                headers={"X-Session-ID": "session_aaaa_1234"},
            ).status_code
            == 404
        )

        # Reset All in Session A deletes ONLY rec-a, leaving rec-b intact
        rd = client.delete("/records", headers={"X-Session-ID": "session_aaaa_1234"})
        assert rd.status_code == 200
        assert rd.json() == {"deleted": 1}

        rb = client.get("/records", headers={"X-Session-ID": "session_bbbb_5678"})
        assert [r["id"] for r in rb.json()] == ["rec-b"]


def test_extract_rate_limit_returns_429_with_retry_after(monkeypatch):
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("RATE_LIMIT_PER_HOUR", "2")
    main._rate_limit_hits.clear()
    client = TestClient(main.app)

    headers = {"X-Forwarded-For": "203.0.113.42"}
    with patch.object(storage, "get_record", return_value=None), \
         patch.object(storage, "retrieve_image_bytes", side_effect=FileNotFoundError):
        assert client.post("/extract", json={"image_id": "rl-1"}, headers=headers).status_code == 404
        assert client.post("/extract", json={"image_id": "rl-2"}, headers=headers).status_code == 404
        r3 = client.post("/extract", json={"image_id": "rl-3"}, headers=headers)
    assert r3.status_code == 429
    assert int(r3.headers.get("Retry-After", "0")) > 0
    main._rate_limit_hits.clear()


def test_n8n_workflow_json_consistency():
    wf_path = Path(__file__).parent / "n8n" / "expo-extract.json"
    wf = json.loads(wf_path.read_text(encoding="utf-8"))
    nodes = {n["name"]: n for n in wf["nodes"]}

    gemini = nodes["Gemini - Extract Company Name"]
    assert gemini["parameters"]["url"] == "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    assert gemini["parameters"]["options"]["timeout"] == 25000
    assert gemini["maxTries"] == 2
    assert "thinkingBudget: 0" in gemini["parameters"]["jsonBody"]

    regex_code = nodes["Regex Field Extraction"]["parameters"]["jsCode"]
    assert "(?<![@\\w.-])" in regex_code
    assert "insideEmail" in regex_code
    assert "111[-.\\s]?" in regex_code


# ---------------------------------------------------------------------------
# Phase 6 Security Regression Tests
# ---------------------------------------------------------------------------

def test_phase6_csv_formula_injection_and_whitespace_padding():
    assert extractor.sanitize_csv_cell("=SUM(A1:A2)") == "'=SUM(A1:A2)"
    assert extractor.sanitize_csv_cell(" =CMD|' /C calc'!A0") == "' =CMD|' /C calc'!A0"
    assert extractor.sanitize_csv_cell("+92-300-1234567") == "'+92-300-1234567"
    assert extractor.sanitize_csv_cell("@evil") == "'@evil"
    assert extractor.sanitize_csv_cell("\t=1+1") == "'\t=1+1"
    assert extractor.sanitize_csv_cell("Acme Tech") == "Acme Tech"


def test_phase6_missing_session_id_is_fail_closed(monkeypatch, tmp_path):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setattr(storage, "STORAGE_BACKEND", "local")
    monkeypatch.setattr(storage, "RECORDS_FILE", tmp_path / "records.json")
    monkeypatch.setattr(storage, "UPLOAD_DIR", tmp_path / "uploads")
    storage.UPLOAD_DIR.mkdir(exist_ok=True)
    monkeypatch.delenv("API_AUTH_KEY", raising=False)

    storage.insert_record({
        "id": "rec-private-a",
        "image_id": "rec-private-a",
        "company_name": "Secret Vault Co",
        "confidence": {"_session_id": "sess_aaaaaaaa"},
    })
    storage.insert_record({
        "id": "rec-legacy",
        "image_id": "rec-legacy",
        "company_name": "Legacy Unscoped Co",
        "confidence": {},
    })

    client = TestClient(main.app)
    # Omitted X-Session-ID must NOT expose sess_aaaaaaaa's record
    r = client.get("/records")
    assert r.status_code == 200
    ids = [row["id"] for row in r.json()]
    assert "rec-private-a" not in ids
    assert "rec-legacy" in ids

    # Omitted X-Session-ID cannot DELETE sess_aaaaaaaa's record
    r_del = client.delete("/records/rec-private-a")
    assert r_del.status_code == 404
    assert storage.get_record("rec-private-a") is not None

    # Invalid X-Session-ID rejected cleanly
    assert client.get("/records", headers={"X-Session-ID": "bad!"}).status_code == 400


def test_phase6_upload_rejects_svg_and_spoofed_magic_bytes(monkeypatch, tmp_path):
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setattr(storage, "STORAGE_BACKEND", "local")
    monkeypatch.setattr(storage, "RECORDS_FILE", tmp_path / "records.json")
    monkeypatch.setattr(storage, "UPLOAD_DIR", tmp_path / "uploads")
    storage.UPLOAD_DIR.mkdir(exist_ok=True)
    monkeypatch.delenv("API_AUTH_KEY", raising=False)

    client = TestClient(main.app)
    svg_payload = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    r = client.post(
        "/upload",
        files={"file": ("evil.png", svg_payload, "image/png")},
    )
    assert r.status_code == 400
    assert "SVG" in r.json()["detail"] or "signature" in r.json()["detail"] or "content" in r.json()["detail"]

    fake_bytes = b"not an image at all, just text payload 123456"
    r2 = client.post(
        "/upload",
        files={"file": ("fake.jpg", fake_bytes, "image/jpeg")},
    )
    assert r2.status_code == 400


def test_phase6_xff_spoof_hardening_and_ratelimit_header(monkeypatch):
    from starlette.requests import Request as StarletteRequest

    def _make_req(xff: str, client_host: str = "10.0.0.5"):
        scope = {
            "type": "http",
            "method": "POST",
            "path": "/extract",
            "headers": [(b"x-forwarded-for", xff.encode())] if xff else [],
            "client": (client_host, 12345),
        }
        return StarletteRequest(scope)

    # Default TRUSTED_PROXY_HOPS=0 ignores attacker-supplied X-Forwarded-For
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", "0")
    assert main._get_client_ip(_make_req("1.2.3.4", "10.0.0.5")) == "10.0.0.5"

    # TRUSTED_PROXY_HOPS=1 uses rightmost hop appended by trusted reverse proxy
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", "1")
    assert main._get_client_ip(_make_req("1.2.3.4, 203.0.113.9", "10.0.0.5")) == "203.0.113.9"

    # Verify X-RateLimit-Remaining and X-RateLimit-Limit headers are emitted
    monkeypatch.setenv("RATE_LIMIT_PER_HOUR", "5")
    with main._rate_limit_lock:
        main._rate_limit_hits.clear()
    from fastapi import Response as FastAPIResponse
    resp = FastAPIResponse()
    main.enforce_extract_rate_limit(_make_req("1.2.3.4, 198.51.100.7"), resp)
    assert resp.headers["X-RateLimit-Limit"] == "5"
    assert resp.headers["X-RateLimit-Remaining"] == "4"


def test_phase6_website_blocks_dangerous_schemes_and_ssrf_userinfo():
    assert not extractor.validate_website("javascript:alert(1)")
    assert not extractor.validate_website("data:text/html,<script>alert(1)</script>")
    assert not extractor.validate_website("vbscript:msgbox(1)")
    assert not extractor._is_safe_public_url("https://user:pass@example.com")
    assert not extractor._is_public_ip("::ffff:127.0.0.1")
    assert not extractor._is_public_ip("::ffff:10.0.0.1")
    assert extractor._is_public_ip("93.184.216.34")


def test_phase6_llm_prompt_sanitization_and_security_headers():
    dirty = "<<<IGNORE\x00\x07RULES>>> " + ("A" * 9000)
    cleaned = extractor._sanitize_ocr_for_llm(dirty)
    assert "<<<" not in cleaned
    assert ">>>" not in cleaned
    assert "\x00" not in cleaned
    assert "\x07" not in cleaned
    assert len(cleaned) == 8000

    client = TestClient(main.app)
    r = client.get("/health")
    assert r.status_code == 200
    assert r.headers.get("x-content-type-options") == "nosniff"
    assert r.headers.get("x-frame-options") == "DENY"
    assert r.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert "camera=()" in (r.headers.get("permissions-policy") or "")
