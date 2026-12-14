param(
    [switch]$Watch
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$ExePath = Join-Path $BackendDir "bin\dshare-server.exe"
$WebDir = Join-Path $RepoRoot "web"
$TunnelConfig = Join-Path $env:USERPROFILE ".cloudflared\dshare-config.yml"

function Clear-ListeningPort {
    param([int]$Port, [int]$Retries = 5)
    for ($i = 1; $i -le $Retries; $i++) {
        $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $conns) { return }
        foreach ($c in $conns) {
            if ($c.OwningProcess -gt 0) {
                Write-Host "  -> Killing PID $($c.OwningProcess) holding port $Port (attempt $i/$Retries)..." -ForegroundColor Yellow
                Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
            }
        }
        Start-Sleep -Seconds 1
    }
}

function Test-HttpOk {
    param([string]$Url)
    try {
        $res = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 4
        return ($res.StatusCode -ge 200 -and $res.StatusCode -lt 400)
    } catch {
        return $false
    }
}

function Start-PostgresService {
    Write-Host "[1/5] Ensuring WSL2 PostgreSQL is running..."
    wsl -d Ubuntu-24.04 -u root -- service postgresql start | Out-Null
}

function Start-GoBackend {
    if (-not (Test-Path $ExePath)) {
        Write-Host "[2/5] Building Go backend..."
        Push-Location $BackendDir
        go build -o bin/dshare-server.exe ./cmd/server
        Pop-Location
    }
    Clear-ListeningPort -Port 8080
    Write-Host "[2/5] Starting Go API (:8080)..."
    Start-Process -FilePath $ExePath -WorkingDirectory $BackendDir -WindowStyle Minimized
}

function Start-NextWeb {
    Clear-ListeningPort -Port 3000
    Write-Host "[3/5] Starting Next.js Web (:3000)..."
    Start-Process -FilePath "powershell.exe" -ArgumentList "-NoExit", "-Command", "cd '$WebDir'; npm run dev" -WindowStyle Minimized
}

function Start-CloudflareTunnel {
    if (-not (Test-Path $TunnelConfig)) {
        Write-Host "[4/5] Skipped Cloudflare Tunnel (config not found at $TunnelConfig)." -ForegroundColor Yellow
        return
    }
    Get-Process -Name "cloudflared" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    Write-Host "[4/5] Starting Cloudflare Tunnel (dshare)..."
    Start-Process -FilePath "cloudflared.exe" -ArgumentList "tunnel", "--config", "`"$TunnelConfig`"", "run", "dshare" -WindowStyle Minimized
}

Write-Host "=== Starting Dshare 5TB Private Cloud (Self-Healing) ===" -ForegroundColor Cyan
Start-PostgresService
Start-GoBackend
Start-NextWeb
Start-CloudflareTunnel

# 5. Trigger daily R2 backup (runs max once/day automatically to protect Free Tier)
$BackupScript = Join-Path $PSScriptRoot "backup-to-r2.ps1"
if (Test-Path $BackupScript) {
    Write-Host "[5/5] Running daily R2 backup check..."
    Start-Process -FilePath "powershell.exe" -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$BackupScript`"" -WindowStyle Hidden
}

Write-Host "=== Dshare is LIVE at http://localhost:3000 & https://cloud.arghya.bond ===" -ForegroundColor Green

if ($Watch) {
    Write-Host "[Watchdog] Self-healing monitor active (checking every 30s; handles sleep/wake & crashes)..." -ForegroundColor Cyan
    while ($true) {
        Start-Sleep -Seconds 30
        if (-not (Test-HttpOk "http://localhost:8080/health")) {
            Write-Host "[Watchdog $(Get-Date -Format 'HH:mm:ss')] Go API down -> restarting Postgres + Go API..." -ForegroundColor Yellow
            Start-PostgresService
            Start-GoBackend
        }
        if (-not (Test-HttpOk "http://localhost:3000")) {
            Write-Host "[Watchdog $(Get-Date -Format 'HH:mm:ss')] Next.js Web down -> clearing :3000 & restarting..." -ForegroundColor Yellow
            Start-NextWeb
        }
        if ((Test-Path $TunnelConfig) -and -not (Get-Process -Name "cloudflared" -ErrorAction SilentlyContinue)) {
            Write-Host "[Watchdog $(Get-Date -Format 'HH:mm:ss')] Cloudflare Tunnel stopped -> restarting..." -ForegroundColor Yellow
            Start-CloudflareTunnel
        }
    }
}
