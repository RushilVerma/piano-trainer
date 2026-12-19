# Piano Trainer: one-time setup. Installs a private copy of Python and everything the app needs
# into this folder (nothing is installed system-wide). Needs an internet connection, about 3-5 GB of
# disk space and 10-20 minutes. Safe to run again: finished steps are skipped.
#
#   -CpuOnly   install the CPU version of PyTorch even if an NVIDIA graphics card is found
#   -ShowPlan  only say what would be installed
param([switch]$CpuOnly, [switch]$ShowPlan)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # makes Invoke-WebRequest much faster
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyDir = Join-Path $root "python"
$app = Join-Path $root "app"
$python = Join-Path $pyDir "python.exe"
$PY_VERSION = "3.12.7"
$TORCH = "2.6.0"

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Green }

# An NVIDIA card makes transcription several times faster: use the CUDA build of PyTorch for it.
$hasNvidia = (-not $CpuOnly) -and [bool](Get-Command nvidia-smi -ErrorAction SilentlyContinue)
$torchIndex = if ($hasNvidia) { "https://download.pytorch.org/whl/cu126" } else { "https://download.pytorch.org/whl/cpu" }
$torchKind = if ($hasNvidia) { "GPU (NVIDIA CUDA)" } else { "CPU only" }

if ($ShowPlan) {
    Write-Host "Python $PY_VERSION (private copy in $pyDir)"
    Write-Host "PyTorch $TORCH, $torchKind, from $torchIndex"
    Write-Host "Packages from app\backend\requirements.txt, then the transcription models"
    exit 0
}

Step "1/5  Python $PY_VERSION"
if (Test-Path $python) {
    Write-Host "already there"
} else {
    $zip = Join-Path $env:TEMP "python-$PY_VERSION-embed.zip"
    Invoke-WebRequest "https://www.python.org/ftp/python/$PY_VERSION/python-$PY_VERSION-embed-amd64.zip" -OutFile $zip
    Expand-Archive $zip $pyDir -Force
    Remove-Item $zip
    # The embedded Python ignores site-packages and the current folder unless its ._pth file says so.
    $pth = Get-ChildItem $pyDir -Filter "python*._pth" | Select-Object -First 1
    $lines = (Get-Content $pth.FullName) -replace "^#\s*import site", "import site"
    if ($lines -notcontains "..\app") { $lines += "..\app" }
    Set-Content $pth.FullName $lines
}

Step "2/5  pip"
$hasPip = $false
try { & $python -m pip --version 2>$null | Out-Null; $hasPip = ($LASTEXITCODE -eq 0) } catch { }
if ($hasPip) {
    Write-Host "already there"
} else {
    $getPip = Join-Path $env:TEMP "get-pip.py"
    Invoke-WebRequest "https://bootstrap.pypa.io/get-pip.py" -OutFile $getPip
    & $python $getPip --no-warn-script-location
    if ($LASTEXITCODE -ne 0) { throw "Could not install pip." }
}

Step "3/5  PyTorch ($torchKind): about 200 MB, or 2.5 GB for the GPU version"
& $python -m pip install "torch==$TORCH" "torchaudio==$TORCH" --index-url $torchIndex --no-warn-script-location
if ($LASTEXITCODE -ne 0) { throw "Could not install PyTorch." }

Step "4/5  The app's packages"
& $python -m pip install -r (Join-Path $app "backend\requirements.txt") --no-warn-script-location
if ($LASTEXITCODE -ne 0) { throw "Could not install the app's packages." }

Step "5/5  Transcription models (about 250 MB)"
Push-Location $app
try { & $python -m backend.prefetch_models } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "Could not download the models." }

Set-Content (Join-Path $root ".setup-done") "$(Get-Date -Format s) PyTorch: $torchKind"
Write-Host ""
Write-Host "Setup finished." -ForegroundColor Green
