$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "=== Starting Dshare 5TB Private Cloud ===" -ForegroundColor Cyan

# 1. Start PostgreSQL in WSL2
Write-Host "[1/5] Starting WSL2 PostgreSQL..."
wsl -d Ubuntu-24.04 -u root -- service postgresql start | Out-Null

# 2. Build Go binary if missing and start Go API (:8080)
$BackendDir = Join-Path $RepoRoot "backend"
$ExePath = Join-Path $BackendDir "bin\dshare-server.exe"
if (-not (Test-Path $ExePath)) {
    Write-Host "[2/5] Building Go backend..."
    Push-Location $BackendDir
    go build -o bin/dshare-server.exe ./cmd/server
    Pop-Location
}
Write-Host "[2/5] Starting Go API (:8080)..."
Start-Process -FilePath $ExePath -WorkingDirectory $BackendDir -WindowStyle Minimized

# 3. Start Next.js Frontend (:3000)
$WebDir = Join-Path $RepoRoot "web"
Write-Host "[3/5] Starting Next.js Web (:3000)..."
Start-Process -FilePath "powershell.exe" -ArgumentList "-NoExit", "-Command", "cd '$WebDir'; npm run dev" -WindowStyle Minimized

# 4. Start Cloudflare Tunnel
$TunnelConfig = Join-Path $env:USERPROFILE ".cloudflared\dshare-config.yml"
if (Test-Path $TunnelConfig) {
    Write-Host "[4/5] Starting Cloudflare Tunnel (dshare)..."
    Start-Process -FilePath "cloudflared.exe" -ArgumentList "tunnel", "--config", "`"$TunnelConfig`"", "run", "dshare" -WindowStyle Minimized
} else {
    Write-Host "[4/5] Skipped Cloudflare Tunnel (config not found at $TunnelConfig)." -ForegroundColor Yellow
}

# 5. Trigger daily R2 backup (runs max once/day automatically to protect Free Tier)
$BackupScript = Join-Path $PSScriptRoot "backup-to-r2.ps1"
if (Test-Path $BackupScript) {
    Write-Host "[5/5] Running daily R2 backup check..."
    Start-Process -FilePath "powershell.exe" -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$BackupScript`"" -WindowStyle Hidden
}

Write-Host "=== Dshare is LIVE at http://localhost:3000 & https://cloud.arghya.bond ===" -ForegroundColor Green
