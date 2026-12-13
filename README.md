# Dshare — 5TB Private Cloud & Encrypted File Sharing

Self-hosted multi-user private cloud powered by **Go**, **Next.js**, **PostgreSQL**, and **Google Drive API v3**. Designed to run on minimal hardware (any \$4 VPS, Raspberry Pi, or headless Ubuntu laptop) with zero-RAM-buffered direct resumable uploads.

## Features
- **Zero-Trust Multi-User Isolation:** Each user gets an isolated root folder inside `PrivateCloud_Users` on Google Drive and strict row-level ownership checks in PostgreSQL.
- **Direct Chunked Resumable Uploads:** 4MB chunks upload directly from browser/mobile to Google Drive (`www.googleapis.com`), never passing through server RAM.
- **Multi-User Admin Console:** System pool stats, per-user storage quota editing, user suspend/activate, user deletion, and invite code management.
- **First-Run Web Setup Wizard:** Configure your Admin account and connect Google Drive OAuth2 directly from the browser UI.
- **Encrypted & Expiring Share Links:** Generate short links with optional Argon2id passwords and expiration timestamps.

## Quick Self-Host Deployment (Docker + GHCR)

1. Copy the production environment template and set your secrets:
   ```bash
   cp .env.prod.example .env
   ```
   Edit `.env` and set `POSTGRES_PASSWORD`, `JWT_SECRET` (at least 32 characters), `ALLOWED_ORIGINS`, and `NEXT_PUBLIC_API_URL`.

2. Start PostgreSQL, Go API, and Next.js Web Portal:
   ```bash
   docker compose -f docker-compose.prod.yml up -d
   ```

3. Open `http://localhost:3000` (or your Cloudflare Tunnel domain) to complete the **First-Time Setup Wizard** in your browser.

## Local Development (Without Docker)
- **Database:** Run `db/schema.sql` in PostgreSQL 16+.
- **Backend:**
  ```bash
  cd backend
  cp .env.example .env
  go test ./...
  go run ./cmd/server
  ```
- **Web Portal:**
  ```bash
  cd web
  npm install
  npm run dev
  ```
