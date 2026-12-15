param(
    [switch]$Rebuild,
    [switch]$Watch
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$WslRepoRoot = ($RepoRoot -replace '\\', '/' -replace '^([A-Za-z]):', { "/mnt/$($args[0].Groups[1].Value.ToLower())" })

Write-Host "=== Starting Dshare 5TB Private Cloud (Single Docker Container) ===" -ForegroundColor Cyan

# 1. Ensure Docker Engine is running inside WSL2 and bring up the single `dshare` container
$composeCmd = if ($Rebuild) { "docker compose up -d --build" } else { "docker compose up -d" }
wsl -d Ubuntu-24.04 -u root -- sh -c "service docker start >/dev/null 2>&1; cd '$WslRepoRoot' && $composeCmd"

# 2. Trigger daily R2 backup (runs max once/day automatically to protect Free Tier)
$BackupScript = Join-Path $PSScriptRoot "backup-to-r2.ps1"
if (Test-Path $BackupScript) {
    Write-Host "[Backup] Running daily R2 backup check..."
    Start-Process -FilePath "powershell.exe" -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$BackupScript`"" -WindowStyle Hidden
}

Write-Host "=== Dshare is LIVE in 1 container at http://localhost:3000 & https://cloud.arghya.bond ===" -ForegroundColor Green

if ($Watch) {
    Write-Host "[Watchdog] Holding WSL2 Docker alive & monitoring dshare container..." -ForegroundColor Cyan
    wsl -d Ubuntu-24.04 -u root -- sh -c "service docker start >/dev/null 2>&1; cd '$WslRepoRoot' && docker compose up -d && exec tail -f /dev/null"
}
