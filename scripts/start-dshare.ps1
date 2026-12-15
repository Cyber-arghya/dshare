param(
    [Parameter(Position = 0)]
    [ValidateSet("menu", "status", "start", "stop", "restart", "rebuild", "logs", "heal", "help")]
    [string]$Action = "menu",
    [switch]$Rebuild,
    [switch]$Watch
)

$ErrorActionPreference = "Continue"
$WslDistro = "Ubuntu-24.04"

if ($Watch) { $Action = "heal" }
if ($Rebuild) { $Action = "rebuild" }

function Invoke-WslDshare([string]$SubCmd) {
    wsl -d $WslDistro -u root -- /usr/local/bin/dshare $SubCmd
}

function Show-AutoStartFlag {
    $startupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "dshare-autostart.vbs"
    $task = Get-ScheduledTask -TaskName "DshareAutoStart" -ErrorAction SilentlyContinue
    if ($task -or (Test-Path $startupVbs)) {
        Write-Host "Auto-Start: ENABLED (PC Logon + Self-Heal Watchdog)" -ForegroundColor Green
    } else {
        Write-Host "Auto-Start: NOT INSTALLED" -ForegroundColor Yellow
    }
}

function Invoke-DailyBackup {
    $BackupScript = Join-Path $PSScriptRoot "backup-to-r2.ps1"
    if (Test-Path $BackupScript) {
        Start-Process -FilePath "powershell.exe" -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$BackupScript`"" -WindowStyle Hidden
    }
}

switch ($Action) {
    "menu" {
        Invoke-WslDshare "status"
        Show-AutoStartFlag
        Write-Host ""
        Write-Host "Actions:" -ForegroundColor Cyan
        Write-Host "  [1] Start     (Start Docker & Dshare + R2 backup check)"
        Write-Host "  [2] Stop      (Stop container - docker compose down)"
        Write-Host "  [3] Restart   (Restart container cleanly)"
        Write-Host "  [4] Rebuild   (Rebuild image & start container)"
        Write-Host "  [5] Logs      (Stream live container logs)"
        Write-Host "  [6] Heal      (Run 24/7 self-healing watchdog)"
        Write-Host "  [0] Exit"
        $choice = Read-Host "Select option [0-6]"
        switch ($choice) {
            "1" { Invoke-WslDshare "start"; Invoke-DailyBackup; Show-AutoStartFlag }
            "2" { Invoke-WslDshare "stop" }
            "3" { Invoke-WslDshare "restart" }
            "4" { Invoke-WslDshare "rebuild"; Invoke-DailyBackup }
            "5" { Invoke-WslDshare "logs" }
            "6" { Invoke-WslDshare "heal" }
            "0" { }
            ""  { }
            default { Write-Host "Invalid option: $choice" -ForegroundColor Red }
        }
    }
    "status" {
        Invoke-WslDshare "status"
        Show-AutoStartFlag
    }
    "start" {
        Write-Host "=== Starting Dshare Container ===" -ForegroundColor Cyan
        Invoke-WslDshare "start"
        Invoke-DailyBackup
        Show-AutoStartFlag
    }
    "rebuild" {
        Write-Host "=== Rebuilding Dshare Container ===" -ForegroundColor Cyan
        Invoke-WslDshare "rebuild"
        Invoke-DailyBackup
        Show-AutoStartFlag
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
        Write-Host "Usage: dshare [status|start|stop|restart|rebuild|logs|heal]" -ForegroundColor Cyan
    }
}
