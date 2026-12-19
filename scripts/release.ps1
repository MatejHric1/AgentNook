# Zostaví podpísaný inštalátor a súbor latest.json, podľa ktorého sa AgentBar aktualizuje.
#
# Postup pri vydaní novej verzie:
#   1. zvýš "version" v src-tauri/tauri.conf.json (napr. 0.1.0 -> 0.2.0)
#   2. npm run release
#   3. na GitHube vytvor Release so značkou v<verzia> a nahraj doň oba súbory, ktoré skript vypíše
#
# Podpisový kľúč leží mimo projektu (~\.tauri\agentbar.key) a do gitu nepatrí.
# Kto ho má, vie vydať aktualizáciu – nikomu ho neposielaj a odlož si kópiu.

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$key = Join-Path $env:USERPROFILE ".tauri\agentbar.key"
if (-not (Test-Path $key)) { throw "Chýba podpisový kľúč $key" }

$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

Set-Location $root
npm run tauri build
if ($LASTEXITCODE -ne 0) { throw "Zostavenie zlyhalo." }

$version = (Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
$dir = "src-tauri\target\release\bundle\nsis"
$setup = "AgentBar_$($version)_x64-setup.exe"
$sig = Join-Path $dir "$setup.sig"
if (-not (Test-Path $sig)) { throw "Chýba podpis $sig" }

$latest = [ordered]@{
  version   = $version
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = @{
    "windows-x86_64" = [ordered]@{
      signature = (Get-Content $sig -Raw).Trim()
      url       = "https://github.com/MatejHric1/AgentBar/releases/download/v$version/$setup"
    }
  }
}
$json = $latest | ConvertTo-Json -Depth 5
# Bez BOM – inak by súbor AgentBar neprečítal.
[System.IO.File]::WriteAllText((Join-Path (Resolve-Path $dir) "latest.json"), $json, (New-Object System.Text.UTF8Encoding $false))

""
"Hotovo. Do GitHub Release so značkou v$version nahraj:"
"  $(Join-Path (Resolve-Path $dir) $setup)"
"  $(Join-Path (Resolve-Path $dir) 'latest.json')"
