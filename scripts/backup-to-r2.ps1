param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$TempDir = Join-Path $env:TEMP "dshare-r2-backup"
$BucketName = "dshare-backups"
$RemoteName = "dshare-r2"
$MaxDumpBytes = 500MB
$RetentionDays = 7

New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

# 1. Free-tier guard: skip if already backed up today unless -Force is passed
$TodayTag = Get-Date -Format "yyyy-MM-dd"
$StampFile = Join-Path $TempDir "last_backup_date.txt"
if (-not $Force -and (Test-Path $StampFile)) {
    $LastDate = (Get-Content $StampFile -Raw).Trim()
    if ($LastDate -eq $TodayTag) {
        Write-Host "[Dshare Backup] Already backed up today ($TodayTag). Skipping to save R2 operations."
        exit 0
    }
}

# 2. Ensure rclone is installed and configured
$RcloneCmd = Get-Command rclone -ErrorAction SilentlyContinue
if (-not $RcloneCmd) {
    Write-Host "[Dshare Backup] rclone not found. Install via: winget install Rclone.Rclone" -ForegroundColor Yellow
    exit 1
}

$Remotes = & rclone listremotes 2>$null
if ($Remotes -notcontains "${RemoteName}:") {
    Write-Host "[Dshare Backup] rclone remote '${RemoteName}:' not configured yet." -ForegroundColor Yellow
    exit 1
}

# 3. Ensure WSL2 PostgreSQL is running and dump database
Write-Host "[Dshare Backup] Dumping PostgreSQL database 'dshare'..."
$SqlPath = Join-Path $TempDir "dshare-$TodayTag.sql"
wsl -d Ubuntu-24.04 -u root -- service postgresql start | Out-Null
wsl -d Ubuntu-24.04 -u postgres -- pg_dump dshare | Out-File -FilePath $SqlPath -Encoding utf8

$DbZipPath = Join-Path $TempDir "dshare-db-$TodayTag.zip"
if (Test-Path $DbZipPath) { Remove-Item $DbZipPath -Force }
Compress-Archive -Path $SqlPath -DestinationPath $DbZipPath -CompressionLevel Optimal
Remove-Item $SqlPath -Force

$DbSize = (Get-Item $DbZipPath).Length
if ($DbSize -gt $MaxDumpBytes) {
    Write-Host "[Dshare Backup] ABORTED: DB backup ($DbSize bytes) exceeds 500MB free-tier safety cap!" -ForegroundColor Red
    exit 1
}

# 4. Bundle local secrets (.env, .env.local, .cloudflared)
$SecretsStaging = Join-Path $TempDir "secrets"
if (Test-Path $SecretsStaging) { Remove-Item $SecretsStaging -Recurse -Force }
New-Item -ItemType Directory -Force -Path $SecretsStaging | Out-Null

$BackendEnv = Join-Path $RepoRoot "backend\.env"
$WebEnv = Join-Path $RepoRoot "web\.env.local"
$CloudflaredDir = Join-Path $env:USERPROFILE ".cloudflared"

if (Test-Path $BackendEnv) { Copy-Item $BackendEnv (Join-Path $SecretsStaging "backend.env") }
if (Test-Path $WebEnv) { Copy-Item $WebEnv (Join-Path $SecretsStaging "web.env.local") }
if (Test-Path $CloudflaredDir) {
    Copy-Item $CloudflaredDir (Join-Path $SecretsStaging "cloudflared") -Recurse -Force
}

$SecretsZipPath = Join-Path $TempDir "dshare-secrets-latest.zip"
if (Test-Path $SecretsZipPath) { Remove-Item $SecretsZipPath -Force }
Compress-Archive -Path (Join-Path $SecretsStaging "*") -DestinationPath $SecretsZipPath -CompressionLevel Optimal
Remove-Item $SecretsStaging -Recurse -Force

# 5. Upload to Cloudflare R2 (2 small files = ~4 Class A ops/day << 1M free/month)
Write-Host "[Dshare Backup] Uploading to Cloudflare R2 ($RemoteName`:$BucketName)..."
& rclone copyto $DbZipPath "${RemoteName}:${BucketName}/db/dshare-db-$TodayTag.zip" --no-traverse --s3-no-check-bucket
if ($LASTEXITCODE -ne 0) { throw "rclone failed uploading DB backup" }
& rclone copyto $SecretsZipPath "${RemoteName}:${BucketName}/secrets/dshare-secrets-latest.zip" --no-traverse --s3-no-check-bucket
if ($LASTEXITCODE -ne 0) { throw "rclone failed uploading secrets backup" }

# 6. Prune DB backups older than 7 days to stay well under 10GB free storage
& rclone delete "${RemoteName}:${BucketName}/db" --min-age "${RetentionDays}d" --s3-no-check-bucket 2>$null

# Clean temp archives
Remove-Item $DbZipPath -Force -ErrorAction SilentlyContinue
Remove-Item $SecretsZipPath -Force -ErrorAction SilentlyContinue
Set-Content -Path $StampFile -Value $TodayTag

Write-Host "[Dshare Backup] Completed safely under R2 Free Tier ($TodayTag)." -ForegroundColor Green
