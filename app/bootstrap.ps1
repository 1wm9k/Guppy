$ErrorActionPreference='Stop'
if (-not [Environment]::Is64BitOperatingSystem) {throw 'Windows x64 required'}
# A source archive has no bundled npm browser assets. Check the actual
# files before the Node.js bootstrap, not just package directory existence.
$frontendFiles=@(
 'node_modules/lucide/dist/umd/lucide.min.js',
 'node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2',
 'node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2'
)
$missing=@()
foreach ($relative in $frontendFiles) {
 try {
  $asset=Get-Item -LiteralPath (Join-Path $PSScriptRoot $relative) -ErrorAction Stop
  if ($asset.PSIsContainer) {throw 'Not a file'}
  $stream=[IO.File]::OpenRead($asset.FullName)
  try {if ($stream.Length -eq 0) {throw 'Empty file'}} finally {$stream.Dispose()}
 } catch {$missing+=("app/"+$relative)}
}
if ($missing.Count -gt 0) {
 Write-Host 'Guppy: required frontend assets are missing, empty or unreadable:'
 foreach ($relative in $missing) {Write-Host ("  "+$relative)}
 Write-Host 'Use the complete Guppy-x64.zip release, or install Node.js 24.9.0 with npm for a source checkout.'
 Write-Host "From the extracted project's app directory run: npm ci"
 Write-Host 'Then run: npm start'
 Write-Host 'No frontend dependencies are downloaded automatically. Offline: npm ci --offline requires the locked packages in the npm cache.'
 throw 'Guppy frontend asset check failed'
}
if (Test-Path runtime/node.exe) {
 if ((& .\runtime\node.exe -v) -eq 'v24.9.0') {exit 0}
}
$node=(Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot dependencies.json) | ConvertFrom-Json).win32.node
New-Item -ItemType Directory -Force runtime | Out-Null
Write-Host 'Downloading Node.js 24.9.0'
curl.exe -fL --retry 3 $node.url -o runtime/node.part
if ($LASTEXITCODE -or ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes((Resolve-Path runtime/node.part).Path)))).Replace("-","") -ne $node.sha256) {throw 'Node.js download or SHA-256 failed'}
tar.exe -xf runtime/node.part -C runtime --strip-components 1 $node.files[0] node-v24.9.0-win-x64/LICENSE
if ($LASTEXITCODE) {throw 'Node extraction failed'}
Remove-Item -LiteralPath runtime/node.part
