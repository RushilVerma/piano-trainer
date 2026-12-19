# Starts Piano Trainer: runs the one-time setup if needed, starts the program that listens for songs,
# and opens the page. Close this window to quit.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyDir = Join-Path $root "python"
$app = Join-Path $root "app"
$python = Join-Path $pyDir "python.exe"
$marker = Join-Path $root ".setup-done"
$versionFile = Join-Path $app "VERSION"
$version = "dev"
if (Test-Path $versionFile) { $version = (Get-Content $versionFile -TotalCount 1).Trim() }
$host.UI.RawUI.WindowTitle = "Piano Trainer v$version (close this window to quit)"

if (-not (Test-Path $marker)) {
    Write-Host "First start: installing what Piano Trainer needs. This takes 10-20 minutes, once." -ForegroundColor Yellow
    & (Join-Path $root "setup.ps1")
}

$env:PATH = "$pyDir;$(Join-Path $pyDir 'Scripts');$env:PATH"

function Test-PianoTrainer($port) {
    try {
        $r = Invoke-RestMethod "http://127.0.0.1:$port/health" -TimeoutSec 2
        return ($r.app -eq "piano-trainer")
    } catch { return $false }
}

function Open-Page($url) {
    if ($env:PIANO_NO_BROWSER) { Write-Host "Page: $url"; return }  # for testing
    # An app-style window (no tabs) if Edge is there: it is on every Windows 10/11.
    $edge = Get-Command msedge.exe -ErrorAction SilentlyContinue
    if (-not $edge) {
        $edgePath = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
        if (Test-Path $edgePath) { $edge = Get-Item $edgePath }
    }
    if ($edge) {
        $exe = if ($edge.Source) { $edge.Source } else { $edge.FullName }
        Start-Process $exe "--app=$url"
    } else {
        Start-Process $url
    }
}

# Already running (a second double-click)? Just open the page.
if (Test-PianoTrainer 8000) { Open-Page "http://127.0.0.1:8000"; exit 0 }

# First free port from 8000 up.
$port = 8000
while ($true) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    try { $listener.Start(); $listener.Stop(); break } catch { $port++ }
    if ($port -gt 8020) { throw "No free port found between 8000 and 8020." }
}

# YouTube changes often and yt-dlp must follow: update it at most once a day (a failure is not a problem).
$stamp = Join-Path $root ".ytdlp-updated"
if (-not (Test-Path $stamp) -or ((Get-Date) - (Get-Item $stamp).LastWriteTime).TotalHours -gt 24) {
    Write-Host "Checking for a newer yt-dlp (YouTube downloader)..."
    try {
        & $python -m pip install -U "yt-dlp[default]" --quiet --disable-pip-version-check --no-warn-script-location
        Set-Content $stamp (Get-Date -Format s)
    } catch { Write-Host "Could not update yt-dlp (no internet?). Carrying on." }
}

Write-Host "Starting Piano Trainer v$version on port $port ..."
$server = Start-Process $python -ArgumentList "-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", $port `
    -WorkingDirectory $app -NoNewWindow -PassThru

try {
    for ($i = 0; $i -lt 120; $i++) {
        if ($server.HasExited) { throw "The program stopped while starting (see the messages above)." }
        if (Test-PianoTrainer $port) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not (Test-PianoTrainer $port)) { throw "Piano Trainer did not start within a minute." }
    Write-Host "Piano Trainer is running at http://127.0.0.1:$port : close this window to quit." -ForegroundColor Green
    Open-Page "http://127.0.0.1:$port"
    $server.WaitForExit()
} finally {
    if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
