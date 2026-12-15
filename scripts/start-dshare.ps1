param(
    [Parameter(Position = 0)]
    [ValidateSet("status", "start", "stop", "restart", "rebuild", "logs", "heal", "help")]
    [string]$Action = "status",
    [switch]$Rebuild,
    [switch]$Watch
)

$ErrorActionPreference = "Continue"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$WslDistro = "Ubuntu-24.04"

if ($Watch) { $Action = "heal" }
if ($Rebuild) { $Action = "rebuild" }

function Invoke-WslDshare([string]$SubCmd) {
    wsl -d $WslDistro -u root -- /usr/local/bin/dshare $SubCmd
}

function Show-Status {
    Invoke-WslDshare "status"
    $startupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "dshare-autostart.vbs"
    $task = Get-ScheduledTask -TaskName "DshareAutoStart" -ErrorAction SilentlyContinue
    if ($task -or (Test-Path $startupVbs)) {
        Write-Host "Auto-Start: ENABLED (PC Logon + Self-Heal Watchdog)" -ForegroundColor Green
    } else {
        Write-Host "Auto-Start: NOT INSTALLED" -ForegroundColor Yellow
    }
}

function Start-Dshare([bool]$DoBuild = $false) {
    Write-Host "=== Starting Dshare Container ===" -ForegroundColor Cyan
    $cmd = if ($DoBuild) { "rebuild" } else { "start" }
    Invoke-WslDshare $cmd
    $BackupScript = Join-Path $PSScriptRoot "backup-to-r2.ps1"
    if (Test-Path $BackupScript) {
        Start-Process -FilePath "powershell.exe" -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$BackupScript`"" -WindowStyle Hidden
    }
    $startupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "dshare-autostart.vbs"
    $task = Get-ScheduledTask -TaskName "DshareAutoStart" -ErrorAction SilentlyContinue
    if ($task -or (Test-Path $startupVbs)) {
        Write-Host "Auto-Start: ENABLED (PC Logon + Self-Heal Watchdog)" -ForegroundColor Green
    }
}

switch ($Action) {
    "status" {
        Show-Status
    }
    "start" {
        Start-Dshare -DoBuild $false
    }
    "rebuild" {
        Start-Dshare -DoBuild $true
    }
    "stop" {
        Write-Host "=== Stopping Dshare Container ===" -ForegroundColor Yellow
        Invoke-WslDshare "stop"
    }
    "restart" {
        Write-Host "=== Restarting Dshare Container ===" -ForegroundColor Cyan
        Invoke-WslDshare "restart"
    }
    "logs" {
        Invoke-WslDshare "logs"
    }
    "heal" {
        Write-Host "[Self-Heal] Starting Dshare watchdog (checks every 30s)..." -ForegroundColor Cyan
        Invoke-WslDshare "heal"
    }
    "help" {
        Write-Host "Usage: dshare <command>" -ForegroundColor Cyan
        Write-Host "  status   - Show Docker, container, health, and auto-start info (default)"
        Write-Host "  start    - Start Docker & Dshare container"
        Write-Host "  stop     - Stop Dshare container"
        Write-Host "  restart  - Restart Dshare container"
        Write-Host "  rebuild  - Rebuild image & start container"
        Write-Host "  logs     - Stream live container logs"
        Write-Host "  heal     - Run 24/7 self-healing watchdog loop"
    }
}
