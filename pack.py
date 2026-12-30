from pathlib import Path
import zipfile
import json
version = json.loads(Path('package.json').read_text(encoding='utf-8'))['version']
dest=Path("dist/Guppy-x64.zip")
dest.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(dest,'w',8) as z:
  files=['START.bat','bootstrap.ps1','start.sh','install.mjs','dependencies.json','README.md','server.mjs','models.mjs','performance.mjs','download.mjs','catalog.json','catalog.mjs','previews.mjs','previews.json','package.json','package-lock.json','node_modules/lucide/dist/umd/lucide.min.js','node_modules/lucide/LICENSE','node_modules/@fontsource-variable/manrope/LICENSE']
  files.extend('node_modules/@fontsource-variable/manrope/files/manrope-'+lang+'-wght-normal.woff2' for lang in ['latin','cyrillic'])
  files.extend(str(p) for p in Path('public').glob('*') if p.is_file() and p.suffix != '.mp3')
  for name in files:
   info=zipfile.ZipInfo('Guppy/'+Path(name).as_posix())
   info.create_system=3
   info.external_attr=(0o100755 if name.endswith('.sh') else 0o100644)<<16
   content=Path(name).read_bytes()
   if name == 'README.md':
       content = content.replace(b'(demo.gif)', f'(https://raw.githubusercontent.com/1wm9k/Guppy/v{version}/demo.gif)'.encode())
   if name.endswith('.sh'): content=content.replace(b'\r\n',b'\n')
   z.writestr(info,content,8)
with zipfile.ZipFile(dest) as z:
 assert z.testzip() is None
print(dest,dest.stat().st_size)
