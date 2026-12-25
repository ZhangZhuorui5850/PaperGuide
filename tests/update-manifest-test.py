"""Unit tests for Zotero native auto-update manifest generation and verification."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import update_manifest as um  # noqa: E402


def make_test_xpi(
    path: Path,
    *,
    version: str = "0.3.6",
    addon_id: str = "paperguide@local.zotero",
    update_url: str = "https://zhangzhuorui5850.github.io/PaperGuide/updates.json",
    strict_min: str = "10.0",
    strict_max: str = "10.*",
    extra_bytes: bytes = b"console.log('ok');\n",
) -> str:
    manifest = {
        "manifest_version": 2,
        "name": "PaperGuide",
        "version": version,
        "applications": {
            "zotero": {
                "id": addon_id,
                "update_url": update_url,
                "strict_min_version": strict_min,
                "strict_max_version": strict_max,
            }
        },
    }
    with ZipFile(path, "w", ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))
        zf.writestr("bootstrap.js", extra_bytes)
    return hashlib.sha256(path.read_bytes()).hexdigest()


class UpdateManifestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_generate_and_verify_fresh_manifest(self):
        xpi = self.dir / "PaperGuide-0.3.6.xpi"
        digest = make_test_xpi(xpi, version="0.3.6")
        site = self.dir / "site"

        doc = um.build_updates_document(xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6")
        updates_path = um.write_pages_site(site, doc, "ZhangZhuorui5850/PaperGuide")

        self.assertTrue((site / ".nojekyll").is_file())
        self.assertTrue((site / "index.html").is_file())

        entry = um.verify_updates_document(updates_path, xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6")
        self.assertEqual(entry["version"], "0.3.6")
        self.assertEqual(entry["update_hash"], f"sha256:{digest}")
        self.assertEqual(
            entry["update_link"],
            "https://github.com/ZhangZhuorui5850/PaperGuide/releases/download/v0.3.6/PaperGuide-0.3.6.xpi",
        )
        self.assertEqual(
            entry["update_info_url"],
            "https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.6",
        )
        self.assertEqual(
            entry["applications"]["zotero"],
            {"strict_min_version": "10.0", "strict_max_version": "10.*"},
        )

    def test_merge_existing_preserves_older_and_sorts_semver(self):
        xpi_old = self.dir / "PaperGuide-0.3.6.xpi"
        hash_old = make_test_xpi(xpi_old, version="0.3.6", extra_bytes=b"old")
        existing = self.dir / "existing.json"
        doc_old = um.build_updates_document(xpi_old, "ZhangZhuorui5850/PaperGuide", "v0.3.6")
        existing.write_text(json.dumps(doc_old), encoding="utf-8")

        xpi_new = self.dir / "PaperGuide-0.3.10.xpi"
        hash_new = make_test_xpi(xpi_new, version="0.3.10", extra_bytes=b"new")
        doc_merged = um.build_updates_document(
            xpi_new,
            "ZhangZhuorui5850/PaperGuide",
            "v0.3.10",
            existing_path=existing,
        )
        updates = doc_merged["addons"]["paperguide@local.zotero"]["updates"]
        self.assertEqual([u["version"] for u in updates], ["0.3.6", "0.3.10"])
        self.assertEqual(updates[0]["update_hash"], f"sha256:{hash_old}")
        self.assertEqual(updates[1]["update_hash"], f"sha256:{hash_new}")

        # Re-running same version replaces in place without duplicates
        xpi_new_v2 = self.dir / "PaperGuide-0.3.10-rebuilt.xpi"
        hash_rebuilt = make_test_xpi(xpi_new_v2, version="0.3.10", extra_bytes=b"new-rebuilt")
        merged_file = self.dir / "merged.json"
        merged_file.write_text(json.dumps(doc_merged), encoding="utf-8")
        doc_replaced = um.build_updates_document(
            xpi_new_v2,
            "ZhangZhuorui5850/PaperGuide",
            "v0.3.10",
            existing_path=merged_file,
        )
        updates2 = doc_replaced["addons"]["paperguide@local.zotero"]["updates"]
        self.assertEqual([u["version"] for u in updates2], ["0.3.6", "0.3.10"])
        self.assertEqual(updates2[1]["update_hash"], f"sha256:{hash_rebuilt}")

    def test_rejects_tag_version_mismatch(self):
        xpi = self.dir / "PaperGuide-0.3.6.xpi"
        make_test_xpi(xpi, version="0.3.6")
        with self.assertRaisesRegex(ValueError, "Tag/version mismatch"):
            um.build_updates_document(xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.7")

    def test_rejects_placeholder_or_non_https_urls(self):
        xpi_invalid = self.dir / "invalid.xpi"
        make_test_xpi(xpi_invalid, update_url="https://paperguide.invalid/updates.json")
        with self.assertRaisesRegex(ValueError, "placeholder .invalid"):
            um.read_xpi_metadata(xpi_invalid)

        xpi_ok = self.dir / "ok.xpi"
        make_test_xpi(xpi_ok)
        with self.assertRaisesRegex(ValueError, "must use https"):
            um.build_updates_document(
                xpi_ok,
                "ZhangZhuorui5850/PaperGuide",
                "v0.3.6",
                update_link="http://127.0.0.1:8000/PaperGuide-0.3.6.xpi",
            )
        # Localhost http allowed only with explicit allow_http=True for isolated testing
        doc = um.build_updates_document(
            xpi_ok,
            "ZhangZhuorui5850/PaperGuide",
            "v0.3.6",
            update_link="http://127.0.0.1:8000/PaperGuide-0.3.6.xpi",
            update_info_url="http://127.0.0.1:8000/release",
            allow_http=True,
        )
        self.assertEqual(
            doc["addons"]["paperguide@local.zotero"]["updates"][0]["update_link"],
            "http://127.0.0.1:8000/PaperGuide-0.3.6.xpi",
        )
        # Non-localhost http always rejected even with allow_http=True
        with self.assertRaisesRegex(ValueError, "only use http on localhost"):
            um.build_updates_document(
                xpi_ok,
                "ZhangZhuorui5850/PaperGuide",
                "v0.3.6",
                update_link="http://example.com/PaperGuide-0.3.6.xpi",
                allow_http=True,
            )

    def test_rejects_wrong_addon_id(self):
        xpi = self.dir / "wrong-id.xpi"
        make_test_xpi(xpi, addon_id="other@example.org")
        with self.assertRaisesRegex(ValueError, "Unexpected addon ID"):
            um.read_xpi_metadata(xpi)

    def test_rejects_corrupted_existing_manifest(self):
        xpi = self.dir / "PaperGuide-0.3.6.xpi"
        make_test_xpi(xpi, version="0.3.6")
        bad = self.dir / "bad.json"
        bad.write_text("{not valid json", encoding="utf-8")
        with self.assertRaises(json.JSONDecodeError):
            um.build_updates_document(xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6", existing_path=bad)

        bad_schema = self.dir / "bad-schema.json"
        bad_schema.write_text(json.dumps({"addons": {}}), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "missing addon entry"):
            um.build_updates_document(xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6", existing_path=bad_schema)

    def test_verify_detects_tampered_hash_or_link(self):
        xpi = self.dir / "PaperGuide-0.3.6.xpi"
        make_test_xpi(xpi, version="0.3.6")
        doc = um.build_updates_document(xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6")
        manifest_file = self.dir / "updates.json"
        doc["addons"]["paperguide@local.zotero"]["updates"][0]["update_hash"] = "sha256:" + ("0" * 64)
        manifest_file.write_text(json.dumps(doc), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "does not match verified XPI"):
            um.verify_updates_document(manifest_file, xpi, "ZhangZhuorui5850/PaperGuide", "v0.3.6")

    def test_cli_end_to_end_and_src_manifest_consistency(self):
        xpi = self.dir / "PaperGuide-0.3.6.xpi"
        make_test_xpi(xpi, version="0.3.6")
        site = self.dir / "pages"
        script = str(ROOT / "scripts" / "update_manifest.py")

        res_chk = subprocess.run(
            [sys.executable, script, "check-xpi", "--xpi", str(xpi), "--tag", "v0.3.6"],
            capture_output=True,
            text=True,
            check=True,
        )
        meta = json.loads(res_chk.stdout)
        self.assertEqual(meta["version"], "0.3.6")

        subprocess.run(
            [
                sys.executable,
                script,
                "generate",
                "--xpi",
                str(xpi),
                "--repo",
                "ZhangZhuorui5850/PaperGuide",
                "--tag",
                "v0.3.6",
                "--site-dir",
                str(site),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        subprocess.run(
            [
                sys.executable,
                script,
                "verify",
                "--manifest",
                str(site / "updates.json"),
                "--xpi",
                str(xpi),
                "--repo",
                "ZhangZhuorui5850/PaperGuide",
                "--tag",
                "v0.3.6",
            ],
            capture_output=True,
            text=True,
            check=True,
        )

        # Verify current src/manifest.json has valid live update_url and expected ID
        src_manifest = json.loads((ROOT / "src" / "manifest.json").read_text(encoding="utf-8"))
        zotero = src_manifest["applications"]["zotero"]
        self.assertEqual(zotero["id"], "paperguide@local.zotero")
        um.validate_url(zotero["update_url"], "src/manifest.json update_url")
        self.assertTrue(zotero["update_url"].endswith("/updates.json"))


if __name__ == "__main__":
    unittest.main()
