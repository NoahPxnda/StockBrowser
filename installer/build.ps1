# Builds a release of Stock Browser into dist\:
#   StockBrowser-Setup-<version>.exe   the installer for other people (Inno Setup 6 needed to build it)
#   StockBrowser-<version>.zip         what the panel downloads when it updates itself
#   latest.json                        the update feed the panel checks (version, zip address, sha256)
#
#   powershell -ExecutionPolicy Bypass -File installer\build.ps1 -Repo owner/name
#
# -Repo: the GitHub repository the release goes to. The panel then checks
#   https://github.com/<Repo>/releases/latest/download/latest.json
# and downloads the zip from that release. Upload all three files of dist\ to a release tagged v<version>.
# Without -Repo the panel built here never looks for updates.
param([string]$Repo = '', [string]$Notes = '')
$ErrorActionPreference = 'Stop'

# Windows PowerShell's "utf8" adds a byte-order mark; JSON files are written without one.
function Write-Json($obj, $file) { [IO.File]::WriteAllText($file, ($obj | ConvertTo-Json), (New-Object Text.UTF8Encoding $false)) }

$root = Split-Path $PSScriptRoot -Parent
$plugin = Join-Path $root 'plugin'
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'stage'
$version = (Get-Content (Join-Path $plugin 'package.json') -Raw | ConvertFrom-Json).version

# Copy of the panel without the files that aren't ours (Resolve's module) or not needed (dev tools).
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
Get-ChildItem $plugin -Recurse -File | Where-Object { $_.Name -ne 'WorkflowIntegration.node' -and $_.Name -ne 'mock-api.js' -and $_.Name -ne 'update.json' } | ForEach-Object {
    $dest = Join-Path $stage $_.FullName.Substring($plugin.Length + 1)
    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Copy-Item $_.FullName $dest
}

# The Update log: this version's notes must exist, and the pictures of all releases ship with the panel.
if (-not (Test-Path (Join-Path $plugin "updates\v$version.md"))) { throw "Write the release notes first: plugin\updates\v$version.md" }
Get-ChildItem (Join-Path $root 'docs\media') -Directory -Filter 'v*' | ForEach-Object {
    $dest = Join-Path $stage "updates\media\$($_.Name)"
    New-Item -ItemType Directory -Force $dest | Out-Null
    Copy-Item (Join-Path $_.FullName '*') $dest
}

$zipName = "StockBrowser-$version.zip"
if ($Repo) {
    $feed = "https://github.com/$Repo/releases/latest/download/latest.json"
    Write-Json @{ feed = $feed } (Join-Path $stage 'update.json')
}

# The update zip (same files as the installer).
$zip = Join-Path $dist $zipName
if (Test-Path $zip) { Remove-Item $zip -Force }
# Files only, with forward slashes: Compress-Archive adds folders as "name\", which panels up to 1.4.1 cannot unpack.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
    Get-ChildItem $stage -Recurse -File | ForEach-Object {
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $_.FullName.Substring($stage.Length + 1).Replace('\', '/'))
    }
} finally { $archive.Dispose() }
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if ($Repo) {
    Write-Json ([ordered]@{
        version = $version
        zip = "https://github.com/$Repo/releases/download/v$version/$zipName"
        sha256 = $sha
        notes = $Notes
    }) (Join-Path $dist 'latest.json')
}

# The installer. It asks for the room the panel takes, plus some to unpack.
$needMB = 10 + [math]::Ceiling((Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
$iscc = @(
    (Get-Command iscc.exe -ErrorAction SilentlyContinue).Source,
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 not found. Install it with: winget install JRSoftware.InnoSetup' }
& $iscc /Q "/DAppVersion=$version" "/DSourceDir=$stage" "/DOutputDir=$dist" "/DNeedMB=$needMB" (Join-Path $PSScriptRoot 'StockBrowser.iss') | Out-Host
if ($LASTEXITCODE) { throw "Inno Setup failed ($LASTEXITCODE)." }

Remove-Item $stage -Recurse -Force
Write-Host ''
Write-Host "Built Stock Browser $version in $dist"
Get-ChildItem $dist -File | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length / 1MB, 1)) MB)" }
if ($Repo) { Write-Host "Upload these to a GitHub release tagged v$version on $Repo (mark it as the latest release)." }
else { Write-Host 'No -Repo given: this build never checks for updates.' }
