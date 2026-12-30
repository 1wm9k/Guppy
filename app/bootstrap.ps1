$ErrorActionPreference='Stop'
if (-not [Environment]::Is64BitOperatingSystem) {throw 'Windows x64 required'}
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
