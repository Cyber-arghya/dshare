# Dshare — 5TB Private Cloud, Photo Vault & Multi-Gmail Migration Engine

Self-hosted multi-user private cloud powered by **Go**, **Next.js 15**, **PostgreSQL**, and **Google Drive API v3**. Designed to run on minimal hardware (any \$4 VPS, Raspberry Pi, or headless Ubuntu laptop) with zero-RAM-buffered direct resumable uploads.

For full architectural context, codebase map, engineering invariants, and user manual, see [`project.md`](project.md).

## Features
- **Zero-Trust Multi-User Isolation:** Each user gets an isolated root folder inside `PrivateCloud_Users` on Google Drive and strict row-level ownership checks in PostgreSQL.
- **Direct Chunked Resumable Uploads:** 4MB chunks upload directly from browser/mobile to Google Drive (`www.googleapis.com`), never passing through server RAM.
- **Global Background Transfers (`TransferDrawer`):** Uploads, Takeout ZIP imports, and server migrations continue running across tab switches with **Pause / Resume / Stop**, byte-level chunk resume, and automatic resume on network reconnect.
- **Mac-Style File Manager & Recycle Bin:** Folder breadcrumbs, mouse back/forward navigation, drag-and-drop upload to any folder, `Ctrl+C` / `Ctrl+V` paste upload, cut/copy/paste, rename, star, search, right-click context menu, and soft-delete Recycle Bin.
- **Google Photos-Style `Photos` Timeline:** Date-grouped media grid (`TODAY`, `YESTERDAY`, `Month Year` via `taken_at`), `All | Photos | Videos` filters, bulk delete, and **Share as Album**.
- **Dedicated `Albums` Tab & `My Shares`:** Create, rename, curate (`+ Add Photos / Videos`, multi-select `Remove from Album`), share, and revoke both **File Share Links** (`/s/<token>`) and **Album Share Links** (`/a/<token>`).
- **Rich Public Album Viewer (`/a/<token>`):**
  - Password & expiration protection, full-screen photo/video preview, multi-select & Select All.
  - **`Download`:** Resumable sequential download with live progress bar + **Pause / Resume / Stop**.
  - **`Save to Folder` (Desktop):** Pick one folder once via File System Access API (`Chrome/Edge`) and save silently with zero repeated popups.
  - **`Download .ZIP`:** Streaming `.zip` archive (`zip.Store`, zero temp disk/RAM).
  - **`Import to My Vault` & `Save to Gmail Drive`:** Logged-in Dshare users can server-to-server copy albums straight into their own Vault or connected Gmail Drive.
- **Multi-Gmail Migration & Google Takeout Importer:**
  - **Takeout `.zip` Import:** Streams ZIP64 archives directly in browser, reads `.json` `photoTakenTime` into `taken_at` without uploading `.json` clutter, and deduplicates via SHA-256 hash check.
  - **Safe Drive Link, Secondary Gmail OAuth & Export:** Browse secondary Gmail Drives, download to PC, import to **5TB Vault**, **Direct Gmail -> Gmail Transfer**, **Export My Vault to Gmail**, or **Request My Data** (urgent request to 5TB Vault Owner for a direct Drive download link) with **Pause / Resume / Stop / Delete** job controls.
- **Multi-Master Drive Pool (Expandable Beyond 5TB):** Connect multiple Master Google Drive accounts (`15 GB`, `2 TB`, `5 TB`, etc. — auto-detected) via 1-click Google OAuth reuse in **Admin -> Coupons & bKash -> Multi-Master Drive Pool**, switch the active write target anytime without breaking existing files, and see combined pool capacity.
- **Multi-User Admin/Moderator Console & Setup Wizard:** First-run browser Setup Wizard (auto-creates `PrivateCloud_Users`), **Smart Pre-Configured Invites** (Role, Valid Days / Lifetime Free, Gmail OAuth Slots, Storage Quota), role-based **Admin / Moderator** pools with real-time **Max GB** validation, **100-Slot Gmail OAuth Pool** with zero-downtime Project Rotation, **Offline Payment / Add Access Days**, Data Export Request **Fulfill / Reject / Revoke / Delete**, global dark-mode **Confirm/Cancel** pop-ups on critical actions, Admin Notification Bell, self-service **Change Password**, and Login **Forgot Password?** reset requests.
- **Flutter Android App (`mobile/`, `v1.0.10`):** Photos-first mobile home tab (`[Photos, Vault, Albums, Wallet]`), folder backup (Pause/Resume/Network recovery), **Full-Screen Gallery** (swipe, pinch-zoom, double-tap zoom), **Full Albums** (`+ New Album` photo picker, in-app album viewer, add/remove photos, rename, share, delete), **Copy to Folder**, Smart Share (`1` = file link, `2+` = album), Recycle Bin, **Wallet & UID Transfers**, header **Next Pay / Lifetime Free** badge, and in-app GitHub Release auto-updates.
- **Instant Expiry Auto-Suspend, Wallet, UID Transfers, Discount Coupons & Termux:API Auto-Verifier:** Unpaid accounts auto-suspend immediately on expiry (`suspended_unpaid` users can still access **Billing** to reactivate or **Request My Data** to retrieve their files). Features a mobile-first **Subscription | Add Balance | Transfer | History** hub, unique short **UID** (`DS-1001`, ...), instant **User-to-User Wallet Transfers**, clickable header **Wallet Pill**, **Discount Coupons** (`%` or fixed BDT), 3-way bKash verification (`TrxID` + `Sender Phone` + `Sent Amount`) via Android **Termux:API** (`scripts/termux-setup.sh`), screenshot proof uploads stored in Master Drive (`_Dshare_Payment_Proofs`), and an Admin **Finance & Monitoring** tab.

## Who Can Use Dshare & What You Need

### Option A: Join an Existing Dshare Vault (End User)
- **Requirements:** Only an **Invite Code** from the vault admin (no server, no Google Cloud setup, no Gmail required).
- **How to start:** Open the vault URL -> click **Use Invite Code** -> enter email, password, and invite code.

### Option B: Self-Host Your Own Dshare (Admin / Owner)
Anyone with a **Gmail account** can run their own Dshare instance for **\$0** (zero server storage needed — your Google Drive holds all isolated user files):
1. **Google Account + Free Google Drive API OAuth Credentials:**
   - Go to [Google Cloud Console](https://console.cloud.google.com/) -> create a free project (no credit card / billing required) -> enable **Google Drive API**.
   - Configure **Google Auth Platform / OAuth Consent Screen** (**External**; add your Master Gmail under **Test users** or click **Publish App**) and add scope `https://www.googleapis.com/auth/drive`.
   - Create **OAuth 2.0 Client ID (Web application)** and add under **Authorized redirect URIs**:
     - Setup Wizard & local OAuth: `http://localhost:8080/migrate/google/callback`
     - Docker host API (for secondary Gmail migration): `http://localhost:4321/migrate/google/callback`
     - Public domain (if using Cloudflare Tunnel): `https://<your-api-domain>/migrate/google/callback`
2. **Runtime (Pick One):**
   - **Docker Desktop / VPS (Recommended):** Follow *Minimum-Click Self-Host Deployment* below.
   - **Local Windows / Linux:** Go 1.23+, Node.js 22+, PostgreSQL 16+ (or use [`scripts/start-dshare.ps1`](scripts/start-dshare.ps1) on Windows).
3. *(Optional)* **Public Sharing Domain:** Connect any domain to a free **Cloudflare Tunnel** (`cloudflared`) pointing to `http://127.0.0.1:3000` (Web) and `http://127.0.0.1:8080` (Go API) inside the container.
4. **First-Time Setup Wizard (`http://localhost:4320`):**
   - Enter **Admin Email**, **Password** (min 8 chars), and **Quota (TB)** (default `5`).
   - Enter **Google Client ID** & **Google Client Secret** -> click **Authorize Google Drive** -> approve with your Master Gmail. Even if `http://localhost:8080/migrate/google/callback` shows *"This site can't be reached"*, copy the full URL from that tab's address bar (it contains the one-time `code=...` parameter) and paste it into **Paste redirect URL or authorization code** (the frontend extracts `code=` and the backend exchanges it for a permanent `refresh_token`).
   - Click **Complete Setup & Launch** — Dshare **automatically creates** the `PrivateCloud_Users` folder on your Master Google Drive and signs you in as Admin. Then generate **Invite Codes** in the **Admin** tab for family/friends.

## Minimum-Click Self-Host Deployment (1 Container — Windows / Ubuntu / VPS)

Everything (**PostgreSQL 16 + Go API `:4321` + Next.js `:4320` + optional Cloudflare Tunnel**) runs inside **1 single Docker container** (`dshare`, `restart: unless-stopped`).

### For Any New User (Fresh Setup on Ubuntu / Linux VPS / Windows WSL2)
1. Clone and enter the repository:
   ```bash
   git clone https://github.com/Cyber-arghya/dshare.git && cd dshare
   ```
2. *(Optional)* Configure `.env` for a public domain / custom secrets:
   ```bash
   cp .env.prod.example .env
   ```
   Set `POSTGRES_PASSWORD`, `JWT_SECRET` (32+ chars), `ALLOWED_ORIGINS`, `NEXT_PUBLIC_API_URL`, `API_URL`, optional `CLOUDFLARE_TUNNEL_TOKEN`, and optional **Cloudflare R2** keys (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`) for automatic OS-independent daily DB backups. *(For local `http://localhost:4320`, you can skip editing `.env`.)*
3. Build and start the single container:
   ```bash
   docker compose up -d --build
   ```
4. Open `http://localhost:4320` (or your domain) to complete the **First-Time Setup Wizard** in your browser.

### For Owner (Restoring Existing Vault on a New PC or VPS)
1. Clone the repo (`git clone https://github.com/Cyber-arghya/dshare.git && cd dshare`), copy your `.env` (with `JWT_SECRET`, `CLOUDFLARE_TUNNEL_TOKEN` or `CLOUDFLARED_DIR`), and start the container:
   ```bash
   docker compose up -d --build
   ```
2. Restore your latest encrypted PostgreSQL backup downloaded from **Cloudflare R2**:
   ```bash
   docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" dshare psql -h 127.0.0.1 -U dshare -d dshare < dshare_backup.sql
   docker compose restart dshare
   ```
3. **Windows PC Boot Auto-Start:** Run [`scripts/start-dshare.ps1`](scripts/start-dshare.ps1) `-Watch` (auto-registered via Task Scheduler `DshareAutoStart`) to keep WSL2 Docker + `dshare` running 24/7 across reboots. *(On Ubuntu/VPS, Docker's `restart: unless-stopped` handles boot auto-start automatically.)*

## Local Development (Without Docker)
- **Database:** Run [`db/schema.sql`](db/schema.sql) in PostgreSQL 16+.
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
- **Flutter Mobile App (`mobile/`, `v1.0.10`):**
  - Connects to `https://dshare-api.arghya.bond` (configurable on the Sign In screen).
  - Download the latest APK directly from [**GitHub Releases (`v1.0.10`)**](https://github.com/Cyber-arghya/dshare/releases/tag/v1.0.10) (or GitHub **Actions -> Build Android APK**).
  - Or build locally with Flutter 3.24+:
    ```bash
    cd mobile && flutter create --platforms=android . && flutter pub get && flutter build apk --release
    ```

## Android Termux:API bKash Auto-Verifier (Fresh Phone Setup)

Set up your Android phone to automatically forward incoming bKash SMS messages to Dshare in minimum clicks:

1. **Install Apps (F-Droid — not Play Store):**
   - Install **Termux** and **Termux:API** from [F-Droid](https://f-droid.org/).
2. **Android Permissions (1-Time):**
   - **Settings -> Apps -> Termux:API -> Permissions -> SMS -> Allow**.
   - **Settings -> Apps -> Termux & Termux:API -> Battery -> Unrestricted** (prevents Android from killing background polling).
3. **Run 1-Line Auto Setup in Termux:**
   Copy your `X-Webhook-Secret` from **Admin -> Coupons & bKash** and run:
   ```bash
   pkg update -y && pkg install -y curl && curl -fsSL https://dshare-api.arghya.bond/scripts/termux-setup.sh | bash -s -- "YOUR_WEBHOOK_SECRET"
   ```
   This automatically installs `termux-api`, `jq`, `coreutils`, `procps`, tests SMS permission, configures `~/.dshare_bkash.env`, starts the background forwarder (`~/termux-bkash-forwarder.sh`), and adds auto-start to `~/.bashrc`.
4. **Verify Live Logs:**
   ```bash
   tail -f ~/dshare-sms.log
   ```
