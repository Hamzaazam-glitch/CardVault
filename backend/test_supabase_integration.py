import io
import json
import unittest
from unittest.mock import patch, MagicMock
from fastapi.testclient import TestClient

import main
import storage


class TestSupabaseIntegration(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_storage_unconfigured(self):
        with patch.object(storage, "SUPABASE_URL", ""), patch.object(storage, "SUPABASE_SERVICE_KEY", ""):
            self.assertFalse(storage.is_supabase_configured())
            self.assertFalse(storage.use_supabase())

    def test_storage_backend_switch_local(self):
        with patch.object(storage, "SUPABASE_URL", "https://test.supabase.co"), \
             patch.object(storage, "SUPABASE_SERVICE_KEY", "test-key"), \
             patch.object(storage, "STORAGE_BACKEND", "local"):
            self.assertTrue(storage.is_supabase_configured())
            self.assertFalse(storage.use_supabase())  # Disabled via STORAGE_BACKEND=local

    def test_file_validation(self):
        # Valid
        self.assertEqual(storage.validate_file("card.jpg", "image/jpeg", 1024), ".jpg")
        self.assertEqual(storage.validate_file("photo.PNG", "image/png", 1024), ".png")

        # Invalid extension
        with self.assertRaises(ValueError):
            storage.validate_file("doc.txt", "text/plain", 1024)

        # Exceeds 10MB
        with self.assertRaises(ValueError):
            storage.validate_file("card.jpg", "image/jpeg", 11 * 1024 * 1024)

    def test_upload_endpoint_validation(self):
        # Test invalid file extension rejection
        fake_txt = io.BytesIO(b"Hello text file")
        response = self.client.post(
            "/upload",
            files={"file": ("test.txt", fake_txt, "text/plain")}
        )
        self.assertEqual(response.status_code, 400)

    def test_storage_mock_supabase_operations(self):
        mock_client = MagicMock()
        mock_bucket = MagicMock()
        mock_table = MagicMock()

        mock_client.storage.from_.return_value = mock_bucket
        mock_client.table.return_value = mock_table

        # Mock bucket upload and signed url
        mock_bucket.upload.return_value = {"Key": "expo-images/sample.jpg"}
        mock_bucket.create_signed_url.return_value = {"signedURL": "https://test.supabase.co/signed/sample.jpg"}

        # Mock table operations
        sample_row = {
            "id": "123e4567-e89b-12d3-a456-426614174000",
            "company_name": "Test Corp",
            "email": "test@example.com",
            "phone": "+1234567890",
            "website": "example.com",
            "source_type": "card",
            "raw_image_url": "expo-images/sample.jpg",
            "confidence": {"company_name": 0.95},
            "reviewed": False
        }
        mock_table.upsert.return_value.execute.return_value = MagicMock(data=[sample_row])
        mock_table.update.return_value.eq.return_value.execute.return_value = MagicMock(data=[{**sample_row, "reviewed": True}])

        with patch.object(storage, "SUPABASE_URL", "https://test.supabase.co"), \
             patch.object(storage, "SUPABASE_SERVICE_KEY", "test-key"), \
             patch.object(storage, "STORAGE_BACKEND", "supabase"), \
             patch.object(storage, "get_supabase_client", return_value=mock_client):

            self.assertTrue(storage.use_supabase())

            # Test upload
            raw_path, signed_url = storage.upload_image_file(b"testbytes", "sample.jpg", "image/jpeg")
            self.assertEqual(raw_path, "expo-images/sample.jpg")
            self.assertEqual(signed_url, "https://test.supabase.co/signed/sample.jpg")

            # Test insert
            inserted = storage.insert_record(sample_row)
            self.assertEqual(inserted["id"], sample_row["id"])
            self.assertEqual(inserted["company_name"], "Test Corp")

            # Test update
            updated = storage.update_record(sample_row["id"], {"company_name": "Updated Corp"})
            self.assertTrue(updated["reviewed"])

    def test_export_endpoint(self):
        with patch.object(storage, "STORAGE_BACKEND", "local"):
            response = self.client.get("/export")
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/csv", response.headers.get("content-type", ""))
        self.assertIn("id,image_id,company_name,email,phone,website,source_type", response.text)


if __name__ == "__main__":
    unittest.main()
