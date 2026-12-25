"""Run an isolated Zotero 10 native auto-update verification without touching the daily profile."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import hashlib
import json
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
DIST_VERSION = json.loads((ROOT / "src/manifest.json").read_text())["version"]
sys.path.insert(0, str(ROOT / "scripts"))
import update_manifest as um  # noqa: E402

ZOTERO_BIN = Path("/Applications/Zotero.app/Contents/MacOS/zotero")


def build_variant_xpi(
    out_path: Path,
    *,
    version: str,
    update_url: str,
    strict_min: str = "10.0",
    strict_max: str = "10.*",
) -> str:
    src = ROOT / "src"
    manifest = json.loads((src / "manifest.json").read_text(encoding="utf-8"))
    manifest["version"] = version
    manifest["applications"]["zotero"]["update_url"] = update_url
    manifest["applications"]["zotero"]["strict_min_version"] = strict_min
    manifest["applications"]["zotero"]["strict_max_version"] = strict_max

    files = (
        "bootstrap.js",
        "window.xhtml",
        "lib/anchors.js",
        "lib/math.js",
        "lib/prompts.js",
        "lib/parse.js",
        "lib/render.js",
        "lib/tasks.js",
        *manifest["icons"].values(),
    )
    with ZipFile(out_path, "w") as zf:
        zf.writestr(ZipInfo("manifest.json"), (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), ZIP_DEFLATED)
        for rel in files:
            zf.writestr(ZipInfo(rel), (src / rel).read_bytes(), ZIP_DEFLATED)
    return hashlib.sha256(out_path.read_bytes()).hexdigest()


def build_harness_xpi(out_path: Path, *, server_url: str, status_file: Path, phase_file: Path, profile_dir: Path) -> None:
    manifest = {
        "manifest_version": 2,
        "name": "PaperGuide Update Test Harness",
        "version": "1.0.0",
        "description": "Isolated test harness for PaperGuide auto-update verification",
        "author": "PaperGuide Test",
        "applications": {
            "zotero": {
                "id": "pg-update-harness@local.test",
                "update_url": "https://paperguide.invalid/harness.json",
                "strict_min_version": "10.0",
                "strict_max_version": "10.*",
            }
        },
    }
    bootstrap_js = f"""
const SERVER_URL = {json.dumps(server_url)};
const STATUS_FILE = {json.dumps(str(status_file))};
const PHASE_FILE = {json.dumps(str(phase_file))};
const PROFILE_DIR = {json.dumps(str(profile_dir))};
const TARGET_ID = "paperguide@local.zotero";

const {{ AddonManager }} = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");

async function logLine(line) {{
  let prev = "";
  try {{
    if (await IOUtils.exists(STATUS_FILE)) {{
      prev = await IOUtils.readUTF8(STATUS_FILE);
    }}
  }} catch (e) {{}}
  await IOUtils.writeUTF8(STATUS_FILE, prev + line + "\\n");
}}

async function setScenario(name) {{
  let resp = await Zotero.HTTP.request("GET", `${{SERVER_URL}}/control?scenario=${{encodeURIComponent(name)}}`);
  if (!resp || resp.status !== 200) throw new Error(`control failed: ${{resp && resp.status}}`);
}}

function findUpdates(addon) {{
  return new Promise((resolve) => {{
    let result = {{ event: null, install: null, status: null }};
    addon.findUpdates({{
      onUpdateAvailable(aAddon, aInstall) {{
        result.event = "available";
        result.install = aInstall;
      }},
      onNoUpdateAvailable() {{
        result.event = "none";
      }},
      onUpdateFinished(aAddon, aStatus) {{
        result.status = aStatus;
        resolve(result);
      }},
    }}, AddonManager.UPDATE_WHEN_USER_REQUESTED);
  }});
}}

function runInstall(install) {{
  return new Promise((resolve) => {{
    let outcome = {{ event: null, error: null }};
    install.addListener({{
      onDownloadFailed(inst) {{
        outcome.event = "download_failed";
        outcome.error = inst.error;
        resolve(outcome);
      }},
      onInstallFailed(inst) {{
        outcome.event = "install_failed";
        outcome.error = inst.error;
        resolve(outcome);
      }},
      onInstallEnded(inst, addon) {{
        outcome.event = "install_ended";
        outcome.version = addon ? addon.version : inst.version;
        resolve(outcome);
      }},
      onInstallCancelled(inst) {{
        outcome.event = "cancelled";
        outcome.error = inst.error;
        resolve(outcome);
      }},
    }});
    install.install();
  }});
}}

async function waitForPaperGuide(expectedVersion, timeoutMs = 15000) {{
  let deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {{
    let addon = await AddonManager.getAddonByID(TARGET_ID);
    if (addon && addon.version === expectedVersion && addon.isActive) {{
      return addon;
    }}
    await Zotero.Promise.delay(200);
  }}
  let addon = await AddonManager.getAddonByID(TARGET_ID);
  throw new Error(`PaperGuide did not reach active version ${{expectedVersion}}; got version=${{addon?.version}} isActive=${{addon?.isActive}} appDisabled=${{addon?.appDisabled}}`);
}}

async function readUserFiles() {{
  let base = PathUtils.join(PROFILE_DIR, "PaperGuide");
  let out = {{}};
  for (let name of ["settings.json", "history.json", "index.json"]) {{
    out[name] = await IOUtils.readUTF8(PathUtils.join(base, name));
  }}
  return out;
}}

async function runHarness() {{
  try {{
    await Zotero.initializationPromise;
    let waitWinDeadline = Date.now() + 15000;
    while (!Zotero.getMainWindow() && Date.now() < waitWinDeadline) {{
      await Zotero.Promise.delay(100);
    }}
    await Zotero.Promise.delay(400);
    let phase = (await IOUtils.readUTF8(PHASE_FILE)).trim();
    await logLine(`PHASE_START ${{phase}} app=${{Services.appinfo.version}}`);

    if (phase === "1") {{
      let beforeFiles = await readUserFiles();
      let addon = await waitForPaperGuide("0.3.6");
      await logLine(`INITIAL version=${{addon.version}} active=${{addon.isActive}} updateURL=${{addon.updateURL}}`);

      // Scenario 1: Discover and install valid 0.3.6.1 update
      await setScenario("valid_0361");
      let check1 = await findUpdates(addon);
      if (check1.event !== "available" || !check1.install || check1.install.version !== "0.3.6.1") {{
        throw new Error(`Scenario 1 expected 0.3.6.1 available, got ${{JSON.stringify({{event: check1.event, version: check1.install?.version, status: check1.status}})}}`);
      }}
      let releaseNotes = check1.install.releaseNotesURI ? check1.install.releaseNotesURI.spec : "";
      await logLine(`SCENARIO_1_FOUND version=${{check1.install.version}} notes=${{releaseNotes}}`);
      let inst1 = await runInstall(check1.install);
      if (inst1.event !== "install_ended") {{
        throw new Error(`Scenario 1 install failed: ${{JSON.stringify(inst1)}}`);
      }}
      addon = await waitForPaperGuide("0.3.6.1");
      let after1Files = await readUserFiles();
      for (let k of Object.keys(beforeFiles)) {{
        if (after1Files[k] !== beforeFiles[k]) {{
          throw new Error(`Scenario 1 mutated user file ${{k}}`);
        }}
      }}
      await logLine(`SCENARIO_1_OK version=${{addon.version}} active=${{addon.isActive}} filesPreserved=true`);

      // Scenario 2: Reject tampered SHA-256 hash
      await setScenario("bad_hash_0362");
      let check2 = await findUpdates(addon);
      if (check2.event !== "available" || !check2.install || check2.install.version !== "0.3.6.2") {{
        throw new Error(`Scenario 2 expected 0.3.6.2 candidate, got ${{JSON.stringify({{event: check2.event, version: check2.install?.version}})}}`);
      }}
      let inst2 = await runInstall(check2.install);
      if (inst2.event !== "download_failed" || inst2.error !== AddonManager.ERROR_INCORRECT_HASH) {{
        throw new Error(`Scenario 2 expected ERROR_INCORRECT_HASH (${{AddonManager.ERROR_INCORRECT_HASH}}), got ${{JSON.stringify(inst2)}}`);
      }}
      addon = await waitForPaperGuide("0.3.6.1");
      await logLine(`SCENARIO_2_OK rejectedError=${{inst2.error}} expected=${{AddonManager.ERROR_INCORRECT_HASH}} stayedVersion=${{addon.version}}`);

      // Scenario 3: Reject incompatible Zotero version (11.0 - 11.*)
      await setScenario("incompatible_040");
      let check3 = await findUpdates(addon);
      if (check3.event !== "none") {{
        throw new Error(`Scenario 3 expected no compatible update, got ${{JSON.stringify({{event: check3.event, version: check3.install?.version}})}}`);
      }}
      addon = await waitForPaperGuide("0.3.6.1");
      await logLine(`SCENARIO_3_OK incompatibleSkipped=true stayedVersion=${{addon.version}}`);

      // Scenario 4: Mixed manifest (0.3.6.2 for 10.* + 0.4.0 for 11.*) picks 0.3.6.2
      await setScenario("mixed_0362_and_040");
      let check4 = await findUpdates(addon);
      if (check4.event !== "available" || !check4.install || check4.install.version !== "0.3.6.2") {{
        throw new Error(`Scenario 4 expected 0.3.6.2 from mixed manifest, got ${{JSON.stringify({{event: check4.event, version: check4.install?.version}})}}`);
      }}
      let inst4 = await runInstall(check4.install);
      if (inst4.event !== "install_ended") {{
        throw new Error(`Scenario 4 install failed: ${{JSON.stringify(inst4)}}`);
      }}
      addon = await waitForPaperGuide("0.3.6.2");
      let after4Files = await readUserFiles();
      for (let k of Object.keys(beforeFiles)) {{
        if (after4Files[k] !== beforeFiles[k]) {{
          throw new Error(`Scenario 4 mutated user file ${{k}}`);
        }}
      }}
      await logLine(`SCENARIO_4_OK upgradedVersion=${{addon.version}} active=${{addon.isActive}} filesPreserved=true`);
      await logLine("PHASE_1_DONE");
    }} else if (phase === "2") {{
      let addon = await waitForPaperGuide("0.3.6.2");
      let win = Zotero.getMainWindow();
      let toolsPopup = win.document.getElementById("menu_ToolsPopup");
      if (!toolsPopup) throw new Error("menu_ToolsPopup not found");
      toolsPopup.dispatchEvent(new win.Event("popupshowing", {{ bubbles: true, cancelable: true }}));
      await Zotero.Promise.delay(150);
      let pgMenu = Array.from(toolsPopup.children || []).find(el =>
        el.localName === "menu" && (
          String(el.id || "").includes("pg-tools") ||
          String(el.getAttribute("label") || "").startsWith("PaperGuide")
        )
      );
      if (!pgMenu) throw new Error("PaperGuide tools menu missing after upgrade + restart");
      let files = await readUserFiles();
      let settingsOk = files["settings.json"].includes("PG003_SENTINEL_PRESERVED");
      if (!settingsOk) throw new Error("Phase 2 settings sentinel missing");
      await logLine(`PHASE_2_OK version=${{addon.version}} active=${{addon.isActive}} menuLabel=${{pgMenu.getAttribute("label")}} settingsOk=${{settingsOk}}`);
      await logLine("PHASE_2_DONE");
    }} else if (phase === "3") {{
      let addon = await waitForPaperGuide("{DIST_VERSION}");
      let expectedUrl = "https://zhangzhuorui5850.github.io/PaperGuide/updates.json";
      if (addon.updateURL !== expectedUrl) {{
        throw new Error(`Phase 3 unexpected updateURL: ${{addon.updateURL}}`);
      }}
      if (addon.appDisabled || !addon.isActive) {{
        throw new Error(`Phase 3 dist XPI not active under default checkUpdateSecurity: active=${{addon.isActive}} appDisabled=${{addon.appDisabled}}`);
      }}
      let win = Zotero.getMainWindow();
      let toolsPopup = win.document.getElementById("menu_ToolsPopup");
      toolsPopup.dispatchEvent(new win.Event("popupshowing", {{ bubbles: true, cancelable: true }}));
      await Zotero.Promise.delay(150);
      let pgMenu = Array.from(toolsPopup.children || []).find(el =>
        el.localName === "menu" && String(el.getAttribute("label") || "").startsWith("PaperGuide")
      );
      if (!pgMenu) throw new Error("Phase 3 dist XPI tools menu missing");
      await logLine(`PHASE_3_OK version=${{addon.version}} active=${{addon.isActive}} appDisabled=${{addon.appDisabled}} updateURL=${{addon.updateURL}} menuLabel=${{pgMenu.getAttribute("label")}}`);
      await logLine("PHASE_3_DONE");
    }}
  }} catch (err) {{
    await logLine(`ERR ${{err}} ${{err && err.stack ? err.stack : ""}}`);
  }} finally {{
    await Zotero.Promise.delay(300);
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  }}
}}

function startup() {{
  runHarness();
}}
function shutdown() {{}}
function install() {{}}
function uninstall() {{}}
"""
    with ZipFile(out_path, "w") as zf:
        zf.writestr(ZipInfo("manifest.json"), json.dumps(manifest, indent=2).encode("utf-8"), ZIP_DEFLATED)
        zf.writestr(ZipInfo("bootstrap.js"), bootstrap_js.encode("utf-8"), ZIP_DEFLATED)


def main() -> int:
    if not ZOTERO_BIN.is_file():
        raise SystemExit(f"Zotero binary not found at {ZOTERO_BIN}")

    local = ROOT / ".local"
    local.mkdir(mode=0o700, exist_ok=True)
    trial_dir = Path(tempfile.mkdtemp(prefix="update-trial-", dir=local))
    profile = trial_dir / "profile"
    data = trial_dir / "data"
    pkg_dir = trial_dir / "packages"
    (profile / "extensions").mkdir(parents=True)
    (profile / "PaperGuide").mkdir(parents=True)
    data.mkdir(parents=True)
    pkg_dir.mkdir(parents=True)

    state = {"scenario": "valid_0361", "manifests": {}, "files": {}, "requests": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            state["requests"].append(self.path)
            if self.path.startswith("/control?scenario="):
                name = self.path.split("=", 1)[1]
                if name not in state["manifests"]:
                    self.send_response(404)
                    self.end_headers()
                    return
                state["scenario"] = name
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")
                return
            if self.path.split("?", 1)[0] == "/updates.json":
                payload = json.dumps(state["manifests"][state["scenario"]], indent=2).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            fname = self.path.lstrip("/").split("?", 1)[0]
            if fname in state["files"]:
                raw = state["files"][fname].read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/x-xpinstall")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send_response(404)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    update_url = f"{base_url}/updates.json"

    # Build pure PaperGuide test packages (no trial.js injected)
    xpi_036 = pkg_dir / "PaperGuide-0.3.6.xpi"
    xpi_0361 = pkg_dir / "PaperGuide-0.3.6.1.xpi"
    xpi_0362 = pkg_dir / "PaperGuide-0.3.6.2.xpi"
    xpi_040 = pkg_dir / "PaperGuide-0.4.0.xpi"
    build_variant_xpi(xpi_036, version="0.3.6", update_url=update_url)
    build_variant_xpi(xpi_0361, version="0.3.6.1", update_url=update_url)
    build_variant_xpi(xpi_0362, version="0.3.6.2", update_url=update_url)
    build_variant_xpi(xpi_040, version="0.4.0", update_url=update_url, strict_min="11.0", strict_max="11.*")

    state["files"] = {
        "PaperGuide-0.3.6.1.xpi": xpi_0361,
        "PaperGuide-0.3.6.2.xpi": xpi_0362,
        "PaperGuide-0.4.0.xpi": xpi_040,
    }

    # Generate all scenario manifests via scripts/update_manifest.py
    m_0361 = um.build_updates_document(
        xpi_0361,
        "ZhangZhuorui5850/PaperGuide",
        "v0.3.6.1",
        update_link=f"{base_url}/PaperGuide-0.3.6.1.xpi",
        update_info_url="https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.6.1",
        allow_http=True,
    )
    m_bad_hash = um.build_updates_document(
        xpi_0362,
        "ZhangZhuorui5850/PaperGuide",
        "v0.3.6.2",
        update_link=f"{base_url}/PaperGuide-0.3.6.2.xpi",
        update_info_url="https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.6.2",
        allow_http=True,
    )
    m_bad_hash["addons"]["paperguide@local.zotero"]["updates"][0]["update_hash"] = "sha256:" + ("0" * 64)

    m_incompat = um.build_updates_document(
        xpi_040,
        "ZhangZhuorui5850/PaperGuide",
        "v0.4.0",
        update_link=f"{base_url}/PaperGuide-0.4.0.xpi",
        update_info_url="https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.4.0",
        allow_http=True,
    )

    m_0362_path = pkg_dir / "m0362.json"
    m_0362 = um.build_updates_document(
        xpi_0362,
        "ZhangZhuorui5850/PaperGuide",
        "v0.3.6.2",
        update_link=f"{base_url}/PaperGuide-0.3.6.2.xpi",
        update_info_url="https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.6.2",
        allow_http=True,
    )
    m_0362_path.write_text(json.dumps(m_0362), encoding="utf-8")
    m_mixed = um.build_updates_document(
        xpi_040,
        "ZhangZhuorui5850/PaperGuide",
        "v0.4.0",
        existing_path=m_0362_path,
        update_link=f"{base_url}/PaperGuide-0.4.0.xpi",
        update_info_url="https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.4.0",
        allow_http=True,
    )

    state["manifests"] = {
        "valid_0361": m_0361,
        "bad_hash_0362": m_bad_hash,
        "incompatible_040": m_incompat,
        "mixed_0362_and_040": m_mixed,
    }

    # Install base 0.3.6 PaperGuide + separate harness extension
    (profile / "extensions" / "paperguide@local.zotero.xpi").write_bytes(xpi_036.read_bytes())
    status_file = trial_dir / "status.txt"
    phase_file = trial_dir / "phase.txt"
    build_harness_xpi(
        profile / "extensions" / "pg-update-harness@local.test.xpi",
        server_url=base_url,
        status_file=status_file,
        phase_file=phase_file,
        profile_dir=profile,
    )

    # Seed realistic pre-existing PaperGuide user files to verify preservation
    (profile / "PaperGuide" / "settings.json").write_text(
        json.dumps({"raw": "[设置]\n提示词版本=3\n# PG003_SENTINEL_PRESERVED\n服务=deepseek\n模型=deepseek-chat\n"}, ensure_ascii=False),
        encoding="utf-8",
    )
    (profile / "PaperGuide" / "history.json").write_text(
        json.dumps([{"id": "h1", "title": "PG003 Sentinel Paper", "status": "completed"}], ensure_ascii=False),
        encoding="utf-8",
    )
    (profile / "PaperGuide" / "index.json").write_text(
        json.dumps({"version": 2, "entries": {"sentinel": {"digest": "abc"}}}, ensure_ascii=False),
        encoding="utf-8",
    )

    prefs = {
        "extensions.autoDisableScopes": 0,
        "extensions.checkUpdateSecurity": False,
        "extensions.update.enabled": False,
        "extensions.update.autoUpdateDefault": False,
        "extensions.logging.enabled": True,
        "extensions.zotero.dataDir": str(data),
        "extensions.zotero.useDataDir": True,
        "extensions.zotero.firstRun": False,
        "extensions.zotero.firstRun2": False,
        "extensions.zotero.sync.autoSync": False,
        "extensions.zotero.automaticScraperUpdates": False,
        "extensions.zotero.reportTranslationFailure": False,
        "extensions.zotero.httpServer.enabled": False,
        "extensions.zoteroMacWordIntegration.skipInstallation": True,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.zotero.purge.tags": False,
    }
    (profile / "user.js").write_text(
        "".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items()),
        encoding="utf-8",
    )

    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        for phase in ("1", "2"):
            phase_file.write_text(phase, encoding="utf-8")
            proc = subprocess.run(
                [str(ZOTERO_BIN), "-no-remote", "-profile", str(profile)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=45,
            )
            print(f"--- Zotero Phase {phase} exited with {proc.returncode} ---")
            text = status_file.read_text(encoding="utf-8") if status_file.is_file() else ""
            if f"PHASE_{phase}_DONE" not in text:
                print(text)
                if proc.stderr:
                    print("STDERR:", proc.stderr[-2000:])
                raise RuntimeError(f"Phase {phase} did not complete cleanly")
    finally:
        server.shutdown()
        server.server_close()

    # Phase 3: Clean isolated profile with default checkUpdateSecurity=True using the real dist XPI
    dist_xpi = ROOT / "dist" / f"PaperGuide-{DIST_VERSION}-dev.xpi"
    if not dist_xpi.is_file():
        raise FileNotFoundError(f"Expected built dist XPI at {dist_xpi}; run make build first")
    p3_profile = trial_dir / "profile-dist"
    p3_data = trial_dir / "data-dist"
    (p3_profile / "extensions").mkdir(parents=True)
    p3_data.mkdir(parents=True)
    (p3_profile / "extensions" / "paperguide@local.zotero.xpi").write_bytes(dist_xpi.read_bytes())
    build_harness_xpi(
        p3_profile / "extensions" / "pg-update-harness@local.test.xpi",
        server_url=base_url,
        status_file=status_file,
        phase_file=phase_file,
        profile_dir=p3_profile,
    )
    p3_prefs = {
        "extensions.autoDisableScopes": 0,
        "extensions.checkUpdateSecurity": True,
        "extensions.update.enabled": False,
        "extensions.logging.enabled": True,
        "extensions.zotero.dataDir": str(p3_data),
        "extensions.zotero.useDataDir": True,
        "extensions.zotero.firstRun": False,
        "extensions.zotero.firstRun2": False,
        "extensions.zotero.sync.autoSync": False,
        "extensions.zotero.automaticScraperUpdates": False,
        "extensions.zotero.reportTranslationFailure": False,
        "extensions.zotero.httpServer.enabled": False,
        "extensions.zoteroMacWordIntegration.skipInstallation": True,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.zotero.purge.tags": False,
    }
    (p3_profile / "user.js").write_text(
        "".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in p3_prefs.items()),
        encoding="utf-8",
    )
    phase_file.write_text("3", encoding="utf-8")
    proc3 = subprocess.run(
        [str(ZOTERO_BIN), "-no-remote", "-profile", str(p3_profile)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=45,
    )
    print(f"--- Zotero Phase 3 (real dist XPI, checkUpdateSecurity=True) exited with {proc3.returncode} ---")
    text = status_file.read_text(encoding="utf-8") if status_file.is_file() else ""
    if "PHASE_3_DONE" not in text:
        print(text)
        raise RuntimeError("Phase 3 did not complete cleanly")

    print("=== Isolated Update Verification Status ===")
    print(status_file.read_text(encoding="utf-8").strip())
    print(f"Trial dir: {trial_dir}")
    print(f"HTTP requests observed: {state['requests']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
