# ChatPilot updater (Windows). Called by start-server.bat when the Update Center asks for an update.
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$statusFile = Join-Path $root 'data\update-status.json'
$repo = if ($env:UPDATE_REPO) { $env:UPDATE_REPO } else { 'yupthatpandadk/chatpilot' }
function Write-Status($ok, $tag, $msg) {
  @{ ok = $ok; tag = $tag; message = $msg; at = (Get-Date).ToString('s') } | ConvertTo-Json | Set-Content -Encoding UTF8 $statusFile
  Write-Host $msg
}
$tag = ''
try {
  $req = Join-Path $root 'data\update-request'
  if (Test-Path $req) { $tag = (Get-Content $req -Raw).Trim(); Remove-Item $req -Force }
  $url = if ($tag -match '^v\d+\.\d+\.\d+$') { "https://api.github.com/repos/$repo/releases/tags/$tag" } else { "https://api.github.com/repos/$repo/releases/latest" }
  $rel = Invoke-RestMethod -Uri $url -Headers @{ 'User-Agent' = 'ChatPilot-Updater' }
  $tag = $rel.tag_name
  $asset = $rel.assets | Where-Object { $_.name -eq 'ChatPilot-Server.zip' } | Select-Object -First 1
  if (-not $asset) { throw "The release $tag has no ChatPilot-Server.zip" }
  $tmp = Join-Path $env:TEMP ('chatpilot-' + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  $zip = Join-Path $tmp 'server.zip'
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath (Join-Path $tmp 'x')
  # Copy everything except your settings, your data and the running start script.
  $src = Join-Path $tmp 'x'
  Get-ChildItem $src -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length + 1)
    if ($rel -eq '.env' -or $rel -like 'data\*' -or $rel -eq 'scripts\windows\start-server.bat') { return }
    $dest = Join-Path $root $rel
    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Copy-Item $_.FullName $dest -Force
  }
  Remove-Item $tmp -Recurse -Force
  Write-Status $true $tag "Updated to $tag"
} catch {
  Write-Status $false $tag ("Update failed: " + $_.Exception.Message)
}
