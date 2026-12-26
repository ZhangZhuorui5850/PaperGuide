"""Prepare a separate local test profile without launching Zotero."""
from pathlib import Path
import json
import shutil
import sys
import tempfile
import zipfile

base = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2 or not Path(sys.argv[1]).is_file():
    raise SystemExit('Supply a local copy of the 22-page Raissi PDF')
local = base / '.local'
local.mkdir(mode=0o700, exist_ok=True)
t = Path(tempfile.mkdtemp(prefix='trial-', dir=local))
p = t / 'profile'
data = t / 'data'
data.mkdir()
(p / 'extensions').mkdir(parents=True)
prefs = {
    'extensions.autoDisableScopes': 0,
    'extensions.logging.enabled': True,
    'extensions.zotero.dataDir': str(data),
    'extensions.zotero.useDataDir': True,
    'extensions.zotero.firstRun': False,
    'extensions.zotero.firstRun2': False,
    'extensions.zotero.sync.autoSync': False,
    'extensions.zotero.automaticScraperUpdates': False,
    'extensions.zotero.reportTranslationFailure': False,
    'extensions.zotero.httpServer.enabled': False,
    'extensions.zoteroMacWordIntegration.skipInstallation': True,
    'extensions.zoteroOpenOfficeIntegration.skipInstallation': True,
    'extensions.zotero.purge.tags': False,
}
(p / 'user.js').write_text(
    ''.join('user_pref(' + json.dumps(k) + ', ' + json.dumps(v) + ');\n' for k, v in prefs.items()),
    encoding='utf-8',
)
shutil.copyfile(sys.argv[1], t / 'sample.pdf')

src = base / 'src'
static_files = (
    'manifest.json',
    'window.xhtml',
    'lib/anchors.js',
    'lib/math.js',
    'lib/prompts.js',
    'lib/parse.js',
    'lib/render.js',
    'lib/tasks.js',
    'lib/pdf-preview.js',
    *json.loads((src / "manifest.json").read_text(encoding="utf-8"))["icons"].values(),
)
with zipfile.ZipFile(p / 'extensions/paperguide@local.zotero.xpi', 'w', zipfile.ZIP_DEFLATED) as z:
    for rel in static_files:
        f = src / rel
        if not f.is_file():
            raise FileNotFoundError(f'Missing extension source file: {rel}')
        z.write(f, rel)
    bootstrap_text = (src / 'bootstrap.js').read_text(encoding='utf-8')
    if '/*TEST*/' not in bootstrap_text:
        raise RuntimeError('Missing /*TEST*/ marker in src/bootstrap.js')
    s = bootstrap_text.replace('/*TEST*/', 'trial().catch(e=>report("ERR "+e+" "+e.stack))', 1)
    z.writestr(
        'bootstrap.js',
        s + '\nconst testDir=' + json.dumps(str(t)) + ';\n' + (base / 'tests/trial.js').read_text(encoding='utf-8'),
    )

print(p)
