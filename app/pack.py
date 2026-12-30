from pathlib import Path
import zipfile
import json

root = Path(__file__).resolve().parent.parent
dest = root / "dist/Guppy-x64.zip"
dest.parent.mkdir(exist_ok=True)
files = ["START.bat", "start.sh", "README.md"]
files.extend(p.relative_to(root).as_posix() for p in sorted((root / "app/tts").rglob("*"))
             if p.is_file() and p.suffix in {".json", ".mjs"})
files.extend("app/" + name for name in (
    "bootstrap.ps1", "install.mjs", "dependencies.json", "server.mjs", "database.mjs", "migrations.mjs", "queue.mjs",
    "models.mjs", "performance.mjs", "download.mjs", "catalog.json",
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
        archive.writestr(info, content, zipfile.ZIP_DEFLATED)

with zipfile.ZipFile(dest) as archive:
    assert archive.testzip() is None
print(dest, dest.stat().st_size)
