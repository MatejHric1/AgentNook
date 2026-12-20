# Builds the signed installer and the latest.json file that Agent Nook updates from.
#
# Steps for releasing a new version:
#   1. bump "version" in src-tauri/tauri.conf.json (e.g. 0.1.0 -> 0.2.0)
#   2. npm run release
#   3. on GitHub create a Release tagged v<version> and upload both files the script prints
#
# The signing key lives outside the project (~\.tauri\agentbar.key) and does not belong in git.
# Whoever has it can publish an update – do not send it to anyone and keep a backup copy.

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$key = Join-Path $env:USERPROFILE ".tauri\agentbar.key"
if (-not (Test-Path $key)) { throw "The signing key $key is missing" }

$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

Set-Location $root
npm run tauri build
if ($LASTEXITCODE -ne 0) { throw "The build failed." }

$version = (Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
$dir = "src-tauri\target\release\bundle\nsis"
$setup = "AgentNook_$($version)_x64-setup.exe"
$sig = Join-Path $dir "$setup.sig"
if (-not (Test-Path $sig)) { throw "The signature $sig is missing" }

$latest = [ordered]@{
  version   = $version
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = @{
    "windows-x86_64" = [ordered]@{
      signature = (Get-Content $sig -Raw).Trim()
      url       = "https://github.com/MatejHric1/AgentNook-/releases/download/v$version/$setup"
    }
  }
}
$json = $latest | ConvertTo-Json -Depth 5
# Without a BOM – otherwise Agent Nook could not read the file.
[System.IO.File]::WriteAllText((Join-Path (Resolve-Path $dir) "latest.json"), $json, (New-Object System.Text.UTF8Encoding $false))

""
"Done. Upload to the GitHub Release tagged v${version}:"
"  $(Join-Path (Resolve-Path $dir) $setup)"
"  $(Join-Path (Resolve-Path $dir) 'latest.json')"
