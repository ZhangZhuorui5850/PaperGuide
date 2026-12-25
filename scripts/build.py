"""Package only extension files. Never install or touch a Zotero profile."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import hashlib
import json
import re
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
src = root / "src"
manifest = json.loads((src / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", version):
    raise ValueError("Invalid version")
ET.parse(src / "window.xhtml")
names = (
    "bootstrap.js",
    "window.xhtml",
    "manifest.json",
    "lib/anchors.js",
    "lib/math.js",
    "lib/prompts.js",
    "lib/parse.js",
    "lib/render.js",
    "lib/tasks.js",
    *manifest["icons"].values(),
)
missing = [name for name in names if not (src / name).is_file()]
if missing:
    raise FileNotFoundError(f"Missing extension source files: {', '.join(missing)}")
out = root / "dist" / f"PaperGuide-{version}-dev.xpi"
out.parent.mkdir(exist_ok=True)
with ZipFile(out, "w") as z:
    for name in names:
        z.writestr(ZipInfo(name), (src / name).read_bytes(), ZIP_DEFLATED)
with ZipFile(out) as z:
    if z.namelist() != list(names) or any(z.read(n) != (src / n).read_bytes() for n in names):
        raise RuntimeError("XPI verification failed")
print(out, hashlib.sha256(out.read_bytes()).hexdigest())
