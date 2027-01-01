from pathlib import Path
import zipfile
import json
import hashlib
import os
import sys

root = Path(__file__).resolve().parent.parent
dest = root / "dist/Guppy-x64.zip"
files = ["START.bat", "start.sh", "README.md"]
# Older private/source checkouts did not include a root license. Include the
# exact owner-provided license whenever present; do not silently package an
# empty, linked or non-regular substitute.
license_path = root / "LICENSE"
if license_path.exists() or license_path.is_symlink():
    if license_path.is_symlink() or not license_path.is_file() or license_path.stat().st_size == 0:
        sys.exit("Guppy: invalid root LICENSE file.")
    files.append("LICENSE")
files.extend(p.relative_to(root).as_posix() for p in sorted((root / "app/tts").rglob("*"))
             if p.is_file() and p.suffix in {".json", ".mjs"})
files.extend("app/" + name for name in (
    "bootstrap.ps1", "frontend-assets.mjs", "update-core.mjs", "updater.mjs", "install.mjs", "runtime-integrity.mjs", "dependencies.json", "server.mjs", "media-http.mjs", "media-library.mjs", "jobs-overview.mjs", "diagnostics.mjs", "deletion.mjs", "database.mjs", "migrations.mjs", "queue.mjs", "dialogue-mix.mjs",
    "models.mjs", "model-discovery.mjs", "model-profiles.mjs", "asr.mjs", "subtitles.mjs", "quick-transcript.mjs", "quick-transcript-worker.mjs", "asr-source.mjs", "file-task-lifecycle.mjs", "tools.mjs", "isolation.mjs", "similarity.mjs", "conversion.mjs", "conversion-target.mjs", "conversion-output.mjs", "conversion-lineage.mjs", "voice-conversion-audio.mjs", "long-wav.mjs", "long-audio-stage.mjs", "long-analysis.mjs", "separation.mjs", "separation-audio.mjs", "separation-lineage.mjs", "separation-output.mjs", "restoration.mjs", "restoration-audio.mjs", "restoration-lineage.mjs", "restoration-output.mjs", "alignment.mjs", "alignment-audio.mjs", "alignment-lineage.mjs", "performance.mjs", "download.mjs", "packages.mjs", "espeak.mjs", "catalog.json",
    "catalog.mjs", "previews.mjs", "previews.json", "package.json",
    "package-lock.json", "node_modules/lucide/dist/umd/lucide.min.js",
    "node_modules/lucide/LICENSE", "node_modules/@fontsource-variable/manrope/LICENSE",
))
files.extend(
    f"app/node_modules/@fontsource-variable/manrope/files/manrope-{lang}-wght-normal.woff2"
    for lang in ("latin", "cyrillic")
)
files.extend(
    "public/" + p.name for p in sorted((root / "public").iterdir())
    if p.is_file() and p.suffix in {".js", ".css", ".html", ".svg", ".png"}
)

files.extend("previews/" + key for key in json.loads((root / "app/previews.json").read_text()))

# Fail before creating or truncating an existing release if npm's assets
# are absent, empty, unreadable or the checkout is incomplete.
missing_frontend = [
    name for name in files
    if name.startswith("app/node_modules/")
    and (not (root / name).is_file()
         or not os.access(root / name, os.R_OK)
         or (root / name).stat().st_size == 0)
]
if missing_frontend:
    sys.exit(
        "Guppy: required frontend assets are missing, empty or unreadable:\n"
        + "\n".join("  " + name for name in missing_frontend)
        + "\nFrom the extracted project's app directory run: npm ci"
        + "\nThen retry packing. No dependencies were downloaded or release overwritten."
    )
missing_source = [name for name in files
                  if not (root / name).is_file() or not os.access(root / name, os.R_OK)]
if missing_source:
    sys.exit("Guppy: incomplete source checkout:\n" + "\n".join(missing_source))
dest.parent.mkdir(exist_ok=True)
manifest = {"format": 1, "version": json.loads((root / "app/package.json").read_text())["version"], "files": {}}
with zipfile.ZipFile(dest, "w") as archive:
    for name in files:
        info = zipfile.ZipInfo("Guppy/" + name)
        info.create_system = 3
        info.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
        content = (root / name).read_bytes()
        if name == "README.md":
            content = content.replace(
                b"(public/demo.gif)",
                b"(https://raw.githubusercontent.com/1wm9k/Guppy/v1.4.3/public/demo.gif)",
            )
        if name.endswith(".sh"):
            content = content.replace(b"\r\n", b"\n")
        manifest["files"][name] = {"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
        archive.writestr(info, content, zipfile.ZIP_DEFLATED)
    info = zipfile.ZipInfo("Guppy/.guppy-release.json")
    info.create_system = 3
    info.external_attr = 0o100644 << 16
    archive.writestr(info, json.dumps(manifest, separators=(",", ":")).encode("utf-8"), zipfile.ZIP_DEFLATED)

with zipfile.ZipFile(dest) as archive:
    assert archive.testzip() is None
print(dest, dest.stat().st_size)
