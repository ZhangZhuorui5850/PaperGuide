"""Generate and verify Zotero 10 native auto-update manifests (updates.json)."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import urlparse
from zipfile import ZipFile
import argparse
import hashlib
import json
import re
import sys

EXPECTED_ADDON_ID = "paperguide@local.zotero"
VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+){2,3}$")
HASH_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def parse_version_tuple(version: str) -> tuple[int, ...]:
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        raise ValueError(f"Invalid version format: {version!r}")
    return tuple(int(part) for part in version.split("."))


def validate_url(url: str, label: str, *, allow_http: bool = False) -> str:
    if not isinstance(url, str) or not url.strip():
        raise ValueError(f"{label} must be a non-empty URL string")
    parsed = urlparse(url)
    allowed_schemes = ("https", "http") if allow_http else ("https",)
    if parsed.scheme not in allowed_schemes or not parsed.netloc:
        raise ValueError(f"{label} must use {'/'.join(allowed_schemes)}: {url!r}")
    host = (parsed.hostname or "").lower()
    if host == "paperguide.invalid" or host.endswith(".invalid"):
        raise ValueError(f"{label} must not use a placeholder .invalid domain: {url!r}")
    if parsed.scheme == "http" and host not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError(f"{label} may only use http on localhost for isolated testing: {url!r}")
    return url


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def read_xpi_metadata(xpi_path: Path, *, allow_http: bool = False) -> dict:
    if not xpi_path.is_file():
        raise FileNotFoundError(f"XPI not found: {xpi_path}")
    with ZipFile(xpi_path, "r") as zf:
        if "manifest.json" not in zf.namelist():
            raise ValueError(f"XPI missing manifest.json: {xpi_path}")
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))

    version = manifest.get("version")
    parse_version_tuple(version)

    zotero = (manifest.get("applications") or {}).get("zotero")
    if not isinstance(zotero, dict):
        raise ValueError("manifest.json missing applications.zotero object")

    addon_id = zotero.get("id")
    if addon_id != EXPECTED_ADDON_ID:
        raise ValueError(f"Unexpected addon ID {addon_id!r}, expected {EXPECTED_ADDON_ID!r}")

    update_url = validate_url(zotero.get("update_url", ""), "manifest update_url", allow_http=allow_http)

    strict_min = zotero.get("strict_min_version")
    strict_max = zotero.get("strict_max_version")
    if not isinstance(strict_min, str) or not strict_min.strip():
        raise ValueError("manifest.json missing applications.zotero.strict_min_version")
    if not isinstance(strict_max, str) or not strict_max.strip():
        raise ValueError("manifest.json missing applications.zotero.strict_max_version")

    return {
        "id": addon_id,
        "version": version,
        "update_url": update_url,
        "strict_min_version": strict_min,
        "strict_max_version": strict_max,
        "sha256": sha256_file(xpi_path),
    }


def validate_entry(entry: dict, *, allow_http: bool = False) -> dict:
    if not isinstance(entry, dict):
        raise ValueError("Update entry must be a JSON object")
    version = entry.get("version")
    parse_version_tuple(version)

    update_link = validate_url(entry.get("update_link", ""), "update_link", allow_http=allow_http)
    update_info_url = validate_url(entry.get("update_info_url", ""), "update_info_url", allow_http=allow_http)

    update_hash = entry.get("update_hash")
    if not isinstance(update_hash, str) or not HASH_RE.fullmatch(update_hash):
        raise ValueError(f"Invalid update_hash: {update_hash!r}")

    apps = entry.get("applications")
    zotero = apps.get("zotero") if isinstance(apps, dict) else None
    if not isinstance(zotero, dict):
        raise ValueError(f"Update entry {version} missing applications.zotero")
    strict_min = zotero.get("strict_min_version")
    strict_max = zotero.get("strict_max_version")
    if not isinstance(strict_min, str) or not strict_min.strip():
        raise ValueError(f"Update entry {version} missing strict_min_version")
    if not isinstance(strict_max, str) or not strict_max.strip():
        raise ValueError(f"Update entry {version} missing strict_max_version")

    return {
        "version": version,
        "update_link": update_link,
        "update_hash": update_hash,
        "update_info_url": update_info_url,
        "applications": {
            "zotero": {
                "strict_min_version": strict_min,
                "strict_max_version": strict_max,
            }
        },
    }


def validate_manifest_document(doc: dict, addon_id: str = EXPECTED_ADDON_ID, *, allow_http: bool = False) -> list[dict]:
    if not isinstance(doc, dict):
        raise ValueError("updates.json root must be a JSON object")
    addons = doc.get("addons")
    if not isinstance(addons, dict):
        raise ValueError("updates.json missing 'addons' object")
    addon = addons.get(addon_id)
    if not isinstance(addon, dict):
        raise ValueError(f"updates.json missing addon entry for {addon_id!r}")
    updates = addon.get("updates")
    if not isinstance(updates, list) or not updates:
        raise ValueError(f"updates.json 'updates' for {addon_id!r} must be a non-empty list")

    validated = []
    seen_versions: set[str] = set()
    for item in updates:
        clean = validate_entry(item, allow_http=allow_http)
        if clean["version"] in seen_versions:
            raise ValueError(f"Duplicate version in updates.json: {clean['version']}")
        seen_versions.add(clean["version"])
        validated.append(clean)
    return validated


def build_entry_from_xpi(
    xpi_path: Path,
    repo: str,
    tag: str,
    *,
    update_link: str | None = None,
    update_info_url: str | None = None,
    allow_http: bool = False,
) -> tuple[dict, dict]:
    if not REPO_RE.fullmatch(repo):
        raise ValueError(f"Invalid GitHub repository slug: {repo!r}")
    meta = read_xpi_metadata(xpi_path, allow_http=allow_http)
    expected_tag = f"v{meta['version']}"
    if tag != expected_tag:
        raise ValueError(f"Tag/version mismatch: tag={tag!r}, XPI manifest version={meta['version']!r} (expected {expected_tag!r})")

    resolved_link = update_link or f"https://github.com/{repo}/releases/download/{tag}/PaperGuide-{meta['version']}.xpi"
    resolved_info = update_info_url or f"https://github.com/{repo}/releases/tag/{tag}"

    entry = validate_entry(
        {
            "version": meta["version"],
            "update_link": resolved_link,
            "update_hash": f"sha256:{meta['sha256']}",
            "update_info_url": resolved_info,
            "applications": {
                "zotero": {
                    "strict_min_version": meta["strict_min_version"],
                    "strict_max_version": meta["strict_max_version"],
                }
            },
        },
        allow_http=allow_http,
    )
    return meta, entry


def build_updates_document(
    xpi_path: Path,
    repo: str,
    tag: str,
    *,
    existing_path: Path | None = None,
    update_link: str | None = None,
    update_info_url: str | None = None,
    allow_http: bool = False,
) -> dict:
    meta, new_entry = build_entry_from_xpi(
        xpi_path,
        repo,
        tag,
        update_link=update_link,
        update_info_url=update_info_url,
        allow_http=allow_http,
    )
    addon_id = meta["id"]
    entries_by_version: dict[str, dict] = {}

    if existing_path is not None:
        if not existing_path.is_file():
            raise FileNotFoundError(f"Existing manifest not found: {existing_path}")
        existing_doc = json.loads(existing_path.read_text(encoding="utf-8"))
        for old_entry in validate_manifest_document(existing_doc, addon_id, allow_http=allow_http):
            entries_by_version[old_entry["version"]] = old_entry

    entries_by_version[new_entry["version"]] = new_entry
    sorted_entries = sorted(entries_by_version.values(), key=lambda e: parse_version_tuple(e["version"]))

    doc = {
        "addons": {
            addon_id: {
                "updates": sorted_entries,
            }
        }
    }
    validate_manifest_document(doc, addon_id, allow_http=allow_http)
    return doc


def verify_updates_document(
    manifest_path: Path,
    xpi_path: Path,
    repo: str,
    tag: str,
    *,
    update_link: str | None = None,
    update_info_url: str | None = None,
    allow_http: bool = False,
) -> dict:
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Update manifest not found: {manifest_path}")
    meta, expected_entry = build_entry_from_xpi(
        xpi_path,
        repo,
        tag,
        update_link=update_link,
        update_info_url=update_info_url,
        allow_http=allow_http,
    )
    doc = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = validate_manifest_document(doc, meta["id"], allow_http=allow_http)
    matches = [e for e in entries if e["version"] == expected_entry["version"]]
    if len(matches) != 1:
        raise ValueError(f"Expected exactly 1 entry for version {expected_entry['version']}, found {len(matches)}")
    actual = matches[0]
    if actual != expected_entry:
        raise ValueError(
            "Update manifest entry does not match verified XPI:\n"
            f"  expected: {json.dumps(expected_entry, ensure_ascii=False)}\n"
            f"  actual:   {json.dumps(actual, ensure_ascii=False)}"
        )
    return actual


def write_pages_site(site_dir: Path, doc: dict, repo: str) -> Path:
    site_dir.mkdir(parents=True, exist_ok=True)
    updates_path = site_dir / "updates.json"
    updates_path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (site_dir / ".nojekyll").write_text("", encoding="utf-8")
    latest = doc["addons"][EXPECTED_ADDON_ID]["updates"][-1]
    index_html = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>PaperGuide Updates</title>
</head>
<body>
  <h1>PaperGuide Zotero Update Endpoint</h1>
  <p>Latest release: <code>{latest['version']}</code></p>
  <ul>
    <li><a href="./updates.json">updates.json</a></li>
    <li><a href="https://github.com/{repo}/releases">GitHub Releases</a></li>
    <li><a href="https://github.com/{repo}">GitHub Repository</a></li>
  </ul>
</body>
</html>
"""
    (site_dir / "index.html").write_text(index_html, encoding="utf-8")
    return updates_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate or verify PaperGuide updates.json")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_gen = sub.add_parser("generate", help="Generate updates.json from a verified XPI")
    p_gen.add_argument("--xpi", type=Path, required=True)
    p_gen.add_argument("--repo", required=True)
    p_gen.add_argument("--tag", required=True)
    p_gen.add_argument("--existing", type=Path, default=None)
    p_gen.add_argument("--out", type=Path, default=None)
    p_gen.add_argument("--site-dir", type=Path, default=None)
    p_gen.add_argument("--update-link", default=None)
    p_gen.add_argument("--update-info-url", default=None)
    p_gen.add_argument("--allow-http", action="store_true")

    p_ver = sub.add_parser("verify", help="Verify updates.json against a verified XPI")
    p_ver.add_argument("--manifest", type=Path, required=True)
    p_ver.add_argument("--xpi", type=Path, required=True)
    p_ver.add_argument("--repo", required=True)
    p_ver.add_argument("--tag", required=True)
    p_ver.add_argument("--update-link", default=None)
    p_ver.add_argument("--update-info-url", default=None)
    p_ver.add_argument("--allow-http", action="store_true")

    p_chk = sub.add_parser("check-xpi", help="Verify XPI manifest metadata and tag match")
    p_chk.add_argument("--xpi", type=Path, required=True)
    p_chk.add_argument("--tag", required=True)
    p_chk.add_argument("--allow-http", action="store_true")

    args = parser.parse_args(argv)

    if args.cmd == "check-xpi":
        meta = read_xpi_metadata(args.xpi, allow_http=args.allow_http)
        expected_tag = f"v{meta['version']}"
        if args.tag != expected_tag:
            raise ValueError(f"Tag/version mismatch: tag={args.tag!r}, XPI manifest version={meta['version']!r}")
        print(json.dumps(meta, ensure_ascii=False))
        return 0

    if args.cmd == "generate":
        if args.out is None and args.site_dir is None:
            raise ValueError("Provide at least one of --out or --site-dir")
        doc = build_updates_document(
            args.xpi,
            args.repo,
            args.tag,
            existing_path=args.existing,
            update_link=args.update_link,
            update_info_url=args.update_info_url,
            allow_http=args.allow_http,
        )
        rendered = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(rendered, encoding="utf-8")
        if args.site_dir is not None:
            write_pages_site(args.site_dir, doc, args.repo)
        print(rendered, end="")
        return 0

    if args.cmd == "verify":
        entry = verify_updates_document(
            args.manifest,
            args.xpi,
            args.repo,
            args.tag,
            update_link=args.update_link,
            update_info_url=args.update_info_url,
            allow_http=args.allow_http,
        )
        print(f"Verified updates.json entry: version={entry['version']} hash={entry['update_hash']}")
        return 0

    return 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
