# Dshare — 5TB Private Cloud, Photo Vault & Multi-Gmail Migration Engine

> **Purpose of this file:** Complete architectural context, implemented workflows, key engineering decisions, codebase map, and user manual so you can switch chats or onboard anytime with zero lost context.

---

## 1. Project Goal
Build a fast, secure, self-hosted **5TB Private Cloud** backed by a single master Google Drive account, allowing invited users (family/friends/team) to:
- Store, organize, preview, star, trash/restore, and share files with **strict per-user quota and isolation** (no user can ever see another user's files).
- Use a dedicated **Google Photos-style `Photos` timeline** (date-grouped by `taken_at`) and a dedicated **`Albums`** manager with shareable links.
- Migrate data from secondary Gmail accounts, Google Drive links, or **Google Photos Takeout `.zip`** archives.
- Later connect a **Flutter Mobile App** for automatic background photo/video backup.

---

## 2. Tech Stack & Live Infrastructure
| Layer | Technology | Details |
| :--- | :--- | :--- |
| **Runtime Container** | **Single Multi-Stage Docker Container (`dshare`)** | Runs PostgreSQL 16 + Go API (`:4321` host / `:8080` container) + Next.js (`:4320` host / `:3000` container) + optional `cloudflared` under `USER dshare` |
| **Backend API** | **Go (Golang)** + `chi/v5` + `pgx/v5` | Built into `/app/dshare-server`, listens on `:8080` |
| **Database** | **PostgreSQL 16** (persisted in `dshare_pgdata` volume) | DB `dshare` on `127.0.0.1:5432`, schema in [`db/schema.sql`](file:///c:/Users/worka/Desktop/Dshare/db/schema.sql) |
| **Frontend Web** | **Next.js 15** (App Router, TypeScript, Tailwind CSS) | Standalone `node server.js`, listens on `:3000` |
| **Storage Engine** | **Google Drive API v3** | Single 5TB Master Drive (`PrivateCloud_Users` root folder) |
| **Public Tunnel** | **Cloudflare Tunnel** (`cloudflared` inside container) | `cloud.arghya.bond` -> `:3000`, `dshare-api.arghya.bond` -> `:8080` |
| **Boot & Backup** | **Windows `DshareAutoStart`** + **Cloudflare R2** | [`scripts/start-dshare.ps1`](file:///c:/Users/worka/Desktop/Dshare/scripts/start-dshare.ps1) + [`scripts/backup-to-r2.ps1`](file:///c:/Users/worka/Desktop/Dshare/scripts/backup-to-r2.ps1) |
| **Repo** | GitHub (`Cyber-arghya/dshare`, branch `main`) | Clean working tree maintained after every task |

---

## 3. Core Architecture & How Each Workflow Works

### A. Authentication, Setup & Multi-User Isolation
- **First-Run Setup (`SetupWizard`):** `GET /setup/status` checks if an admin exists and if Google Drive OAuth credentials are configured. Admin enters Client ID, Client Secret, authorizes Google Drive (pasting the OAuth redirect URL/code), and the backend automatically provisions the `PrivateCloud_Users` root folder.
- **Invite-Only Registration:** Admins generate one-time invite tokens (`POST /admin/invites`) with custom storage quotas. Used invite tokens are deleted/marked consumed cleanly.
- **JWT + Per-User Isolation:** All `/files`, `/share`, `/migrate` routes validate JWT via `RequireAuth` and scope every SQL query by `user_id`. Passwords use Argon2id/bcrypt (`internal/security`).
- **Admin Console (`AdminConsole.tsx`):** View system storage stats, manage users (update quota, role, disable/delete), and manage/revoke invites.

### B. Direct Browser-to-Drive Resumable Upload (`uploader.ts` + `TransferContext.tsx`)
1. Browser computes a 1MB sample SHA-256 hash (`computeSampleHash`) and calls `POST /files/upload-init` with metadata & `parent_folder_id`.
2. Go backend checks user quota, asks Google Drive for a resumable session `upload_url` (with `Origin` header), and returns `upload_url` to the browser.
3. Browser uploads **4MB chunks directly to Google Drive** (`PUT upload_url` with `Content-Range`) — **zero file bytes pass through the Go server's RAM/disk**.
4. On completion, browser calls `POST /files/upload-complete` to record metadata, `is_photo`, `taken_at`, and atomically increment `storage_used_bytes`.
5. **Global Background Transfers & Byte-Level Resume:**
   - `TransferProvider` (`TransferContext.tsx`) + floating bottom-right `TransferDrawer` keep uploads, Takeout ZIP imports, and server migrations running across all tab switches (`My Vault`, `Photos`, `Albums`, `Import`, etc.).
   - Supports **Pause / Resume / Stop / Delete**, plus automatic **`paused_network`** detection and auto-resume via `Content-Range: bytes */<total>` when `window` fires `"online"`.

### C. File Manager (`FileManager.tsx`, `StarredPanel.tsx`, `BinPanel.tsx`, `PreviewDialog.tsx`)
- Mac-style folder breadcrumb navigation with browser Back/Forward (`popstate`) support.
- Drag-and-drop upload onto canvas or directly into any folder card, plus `Ctrl+C` / `Ctrl+V` clipboard file upload and Cut/Copy/Paste (auto-suffix `-copy`, `-copy-1`).
- Right-click context menu & 3-dot menu (Rename, Download, Share, Star/Unstar, Copy/Cut, Move to Bin).
- **Recycle Bin (`BinPanel.tsx`):** Soft delete (`trashed_at`), Restore, or Empty Trash / Permanent Delete (deletes from Drive + decrements quota).
- **Large Media Preview (`PreviewDialog.tsx`):** Authenticated image thumbnails, full-res preview, and range-streamed video player (`POST /files/{id}/media-token`).

### D. Photos Timeline & Dedicated Albums (`PhotosPanel.tsx`, `AlbumsPanel.tsx`)
- **`Photos` Tab:** Loads `GET /files/photos` (`is_photo = true`, includes images & videos), grouped into a Google Photos-style date timeline (`TODAY`, `YESTERDAY`, `Month Year` using `COALESCE(taken_at, created_at)`). Supports `All | Photos | Videos` filters, bulk select, bulk Move to Bin, and **Share as Album**.
- **`Albums` Tab (`AlbumsPanel.tsx`):**
  - Dedicated album grid with cover thumbnails, item count, total size, and lock badge.
  - **Create Album** modal, **Rename**, **Copy Share Link** (`/a/<token>`), **Open**, and **Delete Album** (safe: only deletes the album collection, never deletes photos from Vault/Drive).
  - **Inside Album View:** **`+ Add Photos / Videos`** picker modal, multi-select checkboxes + **`Select All`**, and navbar **`Remove from Album (N)`** button (no dangerous hover `X` buttons).

### E. Public Sharing & Viewer Experience (`/s/[token]`, `/a/[token]`, `MySharesPanel.tsx`)
- **`My Shares` Tab (`MySharesPanel.tsx`):** Unified management for both **Shared Album Links** (`GET /share/albums`, `DELETE /share/album/{id}`) and **File Share Links** (`GET /share`, `DELETE /share/{id}`).
- **Single-File Share (`/s/[token]`):** Optional password & expiration, preview/stream/download.
- **Public Album Viewer (`/a/[token]`):**
  - **Multi-select + Select All** checkboxes.
  - **`Download` (Desktop & Mobile):** Sequential download into browser `Downloads` folder with **no 10-file limit/warning**, live progress bar, **Pause**, **Resume** (from exact index), and **Stop**.
  - **`Save to Folder` (Desktop):** Always visible; uses `window.showDirectoryPicker()` (`Chrome/Edge`) to pick 1 folder and write all files silently with zero repeated popups (shows a helpful hint if `Brave/Firefox` disables File System Access API).
  - **`Download .ZIP`:** Streaming ZIP (`GET /a/{token}/zip?ids=...`) using Go `archive/zip` (`zip.Store`, zero extra CPU/disk).
  - **`Import to My Vault` (Logged-in Dshare users):** `POST /a/{token}/import` server-to-server copies the album/selected files into the user's own Vault + `Photos` library.
  - **`Save to Gmail Drive` (Logged-in Dshare users with linked Gmail):** `POST /a/{token}/import-gmail` server-to-server copies the album directly into the selected connected Gmail's Google Drive.

### F. Multi-Gmail Migration & Google Takeout Importer (`MigrationPanel.tsx`, `migrate.go`, `takeoutZip.ts`)
1. **Google Photos Takeout `.zip` Import (`takeoutZip.ts` + `TransferContext.tsx`):**
   - Browser reads **only the ZIP Central Directory** (supports ZIP64 >4GB files) and streams media one-by-one without loading the whole archive into RAM.
   - Reads matching `.json` / `.supplemental-metadata.json` sidecar inside the ZIP for `photoTakenTime.timestamp` (`taken_at`) and **skips uploading `.json` clutter**.
   - Checks `GET /files/check-hash/{sha256}` before uploading so resumed or re-imported ZIPs skip already-uploaded photos in milliseconds.
2. **Safe Drive Link Import (No OAuth Warning):** Paste a shared Google Drive folder/file link (`POST /migrate/import-link`) for server-to-server copy into Vault.
3. **Connected Secondary Gmail (`linked_gmails`):**
   - Connect multiple Gmails via OAuth (`GET /migrate/google/connect`), persisted in PostgreSQL (`linked_gmails` refresh tokens, isolated per Dshare `user_id`).
   - Browse source Drive tree, multi-select with total size, download directly to PC, import to **My Dshare Vault (5TB)**, or **Direct Gmail -> Gmail Transfer**.
   - **Takeout `.json` Date Extraction on Drive/Link Imports:** When `Use .json for photo dates (don't upload .json)` is enabled, `migrate.go` indexes `.json` sidecars per folder, reads `photoTakenTime` (~1KB) into `TakenAt`, and skips copying `.json` files into Vault.
   - **Pause / Resume / Stop / Delete History:** `POST /migrate/pause/{id}`, `POST /migrate/resume/{id}`, `POST /migrate/cancel/{id}`, `DELETE /migrate/jobs/{id}` with live SSE streaming (`GET /migrate/status/{id}`).

---

## 4. Key Engineering Decisions & Invariants (Do Not Break)
1. **Zero Server Bandwidth for User Uploads:** Always keep direct browser-to-Drive 4MB chunked resumable uploads (`uploadFileDirect`).
2. **Never Clutter Vault with `.json` Sidecars — Always Extract `photoTakenTime`:** Both Takeout ZIP and Drive/Link imports extract `photoTakenTime` into `files.taken_at` and omit `.json` files from storage.
3. **Never Run `npm run build` While `next dev` Is Left Running Without Restarting `next dev`:** `next build` overwrites `web/.next` and causes `Internal Server Error` in `next dev` until `next dev` is restarted.
4. **Browser Constraints (Realities):**
   - Brave disables `window.showDirectoryPicker` by default (`brave://flags/#file-system-access-api`), whereas Chrome/Edge enable it.
   - If a browser's *"Ask where to save each file"* is ON, `<a download>` prompts per file; `Save to Folder` or `.ZIP` avoids this.
   - Local Takeout `.zip` / file uploads require the browser tab to remain open (tab switching inside Dshare works seamlessly via `TransferContext`).
5. **Database & Clean Working Tree:** Every schema change must be reflected in [`db/schema.sql`](file:///c:/Users/worka/Desktop/Dshare/db/schema.sql) and applied to PostgreSQL. Keep git working tree clean after tasks.

---

## 5. Complete Codebase Map
- **Database:** [`db/schema.sql`](file:///c:/Users/worka/Desktop/Dshare/db/schema.sql) (`users` with `uid_code` `DS-XXXX` & `max_linked_gmails`, `invites` with pre-configured role/plan/days/gmail slots, `system_settings`, `files`, `shared_links`, `shared_albums`, `linked_gmails`, `migration_jobs`, `notifications`, `payments`, `bkash_sms_inbox`, `coupons`, `wallet_transfers`, `oauth_apps`, `oauth_consented_emails`, `data_export_requests`)
- **Backend (`backend/`):**
  - [`cmd/server/main.go`](file:///c:/Users/worka/Desktop/Dshare/backend/cmd/server/main.go) — Chi router, CORS, IP rate limiting (`15 req/min` on auth), public & `RequireAuth` / `RequireAdmin` / `RequireAdminOrMod` routes, `/scripts/{name}` Termux script hosting, hourly billing suspension, 7-day export link auto-revoke, and portable daily R2 backup worker
  - [`internal/backup/r2.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/backup/r2.go) — OS-independent `pg_dump` + gzip + AWS S3v4 Cloudflare R2 uploader (24h free-tier guard) & direct `.sql.gz` download
  - [`internal/config/config.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/config/config.go) — Env configuration
  - [`internal/db/db.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/db/db.go) — `Store` interface & `PgStore` PostgreSQL implementation (including 3-way bKash matching, overpayment wallet credit, and atomic `PayWithWallet`)
  - [`internal/gdrive/gdrive.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/gdrive/gdrive.go) & [`internal/gdrive/pool.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/gdrive/pool.go) — Google Drive API v3 client & `MasterDrivePool` multi-master router (per-file `master_drive_id`, active write target switching, and combined Drive quota)
  - [`internal/handlers/auth.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/auth.go), [`setup.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/setup.go), [`admin.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/admin.go), [`billing.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/billing.go), [`middleware.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/middleware.go)
  - [`internal/handlers/files.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/files.go) — List, Photos, Starred, Trash, Upload Init/Complete, CheckHash, Move/Copy/Rename, Stream/Thumb
  - [`internal/handlers/share.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/share.go) — File shares, Album CRUD, Streaming ZIP (`/a/{token}/zip`), Vault Import (`/a/{token}/import`)
  - [`internal/handlers/migrate.go`](file:///c:/Users/worka/Desktop/Dshare/backend/internal/handlers/migrate.go) — Multi-Gmail OAuth, Drive Link import, Direct Gmail-to-Gmail, Pause/Resume/Cancel/Delete jobs, Sidecar JSON timestamp extraction, `/a/{token}/import-gmail`
- **Termux Scripts (`scripts/`):**
  - [`scripts/termux-setup.sh`](file:///c:/Users/worka/Desktop/Dshare/scripts/termux-setup.sh), [`scripts/termux-bkash-forwarder.sh`](file:///c:/Users/worka/Desktop/Dshare/scripts/termux-bkash-forwarder.sh), [`scripts/termux-ssh-info.sh`](file:///c:/Users/worka/Desktop/Dshare/scripts/termux-ssh-info.sh)
- **Frontend (`web/src/`):**
  - [`app/page.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/app/page.tsx) — Auth shell (with Forgot Password request), quota header, Change Password modal, suspended reactivate portal, tab router (`vault`, `photos`, `albums`, `starred`, `import`, `shares`, `bin`, `payments`, `admin`)
  - [`app/s/[token]/page.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/app/s/[token]/page.tsx) & [`app/a/[token]/page.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/app/a/[token]/page.tsx) — Public file & album viewers
  - [`components/TransferContext.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/TransferContext.tsx) & [`components/TransferDrawer.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/TransferDrawer.tsx) — Global background upload/ZIP/migration queue + floating progress drawer
  - [`components/BillingModal.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/BillingModal.tsx), [`BillingPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/BillingPanel.tsx), [`AdminFinancePanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminFinancePanel.tsx), [`AdminCouponsPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminCouponsPanel.tsx), [`NotificationBell.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/NotificationBell.tsx) — Mobile-first Subscription/Add Balance/Transfer/History hub (with `DS-XXXX` UID copy & user-to-user BDT transfers), Discount Coupons, Admin Finance & Most Paid Leaderboard, Admin notification bell
  - [`components/FileManager.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/FileManager.tsx), [`PhotosPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/PhotosPanel.tsx), [`AlbumsPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AlbumsPanel.tsx), [`MySharesPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/MySharesPanel.tsx), [`MigrationPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/MigrationPanel.tsx), [`BinPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/BinPanel.tsx), [`StarredPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/StarredPanel.tsx), [`AdminConsole.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminConsole.tsx), [`AdminMasterDrivesPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminMasterDrivesPanel.tsx), [`AdminOAuthAppsPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminOAuthAppsPanel.tsx), [`AdminExportRequestsPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminExportRequestsPanel.tsx), [`AdminBackupPanel.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/AdminBackupPanel.tsx), [`ConfirmDialog.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/ConfirmDialog.tsx), [`RequestMyDataCard.tsx`](file:///c:/Users/worka/Desktop/Dshare/web/src/components/RequestMyDataCard.tsx)
  - [`lib/api.ts`](file:///c:/Users/worka/Desktop/Dshare/web/src/lib/api.ts), [`lib/uploader.ts`](file:///c:/Users/worka/Desktop/Dshare/web/src/lib/uploader.ts), [`lib/takeoutZip.ts`](file:///c:/Users/worka/Desktop/Dshare/web/src/lib/takeoutZip.ts)
- **Mobile App (`mobile/lib/`, v1.0.10+11):**
  - [`main.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/main.dart), [`services/api_client.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/services/api_client.dart), [`services/folder_backup_service.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/services/folder_backup_service.dart), [`services/update_service.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/services/update_service.dart)
  - [`screens/auth_screen.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/auth_screen.dart), [`screens/home_shell.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/home_shell.dart), [`screens/vault_tab.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/vault_tab.dart), [`screens/photos_tab.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/photos_tab.dart), [`screens/albums_tab.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/albums_tab.dart), [`screens/full_screen_gallery.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/full_screen_gallery.dart), [`screens/wallet_tab.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/screens/wallet_tab.dart), [`widgets/file_actions.dart`](file:///c:/Users/worka/Desktop/Dshare/mobile/lib/widgets/file_actions.dart)
  - Published via GitHub Releases ([`v1.0.10`](https://github.com/Cyber-arghya/dshare/releases/tag/v1.0.10)) and [`.github/workflows/build-apk.yml`](file:///c:/Users/worka/Desktop/Dshare/.github/workflows/build-apk.yml).

---

## 6. User Manual

### For Admins
1. Open `cloud.arghya.bond` (or `http://localhost:4320`). On first run, complete **Dshare First-Time Setup** with Admin Email/Password/Quota, Google Client ID/Secret, and **Authorize Google Drive** (paste the redirect URL/code; `PrivateCloud_Users` is auto-created on your Master Drive).
2. Go to the **Admin** tab to fulfill **Data Export Requests**, generate **Smart Pre-Configured Invite Links** (with Role, Valid Days / Lifetime Free, Gmail Slots, and Storage Quota), assign **Moderator** pools, manage per-user **Gmail OAuth Slots** (Admin is unlimited `∞`; non-admin defaults to `1`), add **Offline Payment / Access Days**, or manage users (quotas, billing, reset PW links — all protected by Confirm/Cancel pop-ups).
3. **bKash & Termux:API Auto-Verifier (Fresh Phone Minimum-Click Setup):**
   - Install **Termux** + **Termux:API** from F-Droid, allow **SMS** permission for **Termux:API**, and set **Battery -> Unrestricted** for both apps.
   - Configure Personal bKash Number & Dynamic Plans in **Admin -> Coupons & bKash**, copy `X-Webhook-Secret`, and run **1 line** in Termux:
     `pkg update -y && pkg install -y curl && curl -fsSL https://dshare-api.arghya.bond/scripts/termux-setup.sh | bash -s -- "<WEBHOOK_SECRET>"`
   - Automatically installs dependencies, tests SMS access, starts the forwarder (`~/termux-bkash-forwarder.sh`), and registers auto-start in `~/.bashrc`.
4. Review offline/pending submissions in **Pending bKash Approvals** (**View Proof** from Master Drive `_Dshare_Payment_Proofs`, **Approve & Release**, or **Reject**), and manage **Data Export Requests** (**Share Drive Link**, **Reject**, **Revoke**, or **Delete** history with confirmation).
5. **Rotating Google OAuth Projects When 100-User Cap Is Full (Zero Downtime):**
   - In [Google Cloud Console](https://console.cloud.google.com/), create a **New Project** (e.g. `Dshare Project 2`) -> enable **Google Drive API**.
   - **Google Auth Platform -> Audience:** Set User Type to **External** and click **Publish App** (In Production). Under **Data Access**, add scope `https://www.googleapis.com/auth/drive`.
   - **Clients -> Create Client -> Web application:** Add Authorized Redirect URI `https://dshare-api.arghya.bond/migrate/google/callback` and copy **Client ID** + **Client Secret**.
   - In Dshare **Admin -> Coupons & bKash -> Google OAuth Migration Projects**, enter Project Name, Cap (`100`), Offset (`0`), Client ID, Client Secret, check **Activate now**, and click **+ Add** (no `.env` edit or Docker restart needed; existing Gmails keep working on Project 1 while new connections use Project 2).
6. **Multi-Master Drive Pool (Expand Storage Without Breaking Existing Files):**
   - Go to **Admin -> Coupons & bKash -> Multi-Master Drive Pool** -> click **+ Connect Master Drive**.
   - Reuse the existing OAuth Client ID/Secret -> click **1. Authorize New Gmail** -> approve with the new Gmail. Even if `localhost:8080` shows *"This site can't be reached"*, copy the full URL from the browser's address bar (it holds the one-time `code=...`) and paste it into step 2; Dshare exchanges it for a permanent `refresh_token`, auto-creates `PrivateCloud_Users`, and auto-detects the drive's capacity (`15 GB`, `2 TB`, `5 TB`, etc.).
   - Existing files continue streaming from their original drive (`files.master_drive_id`), while new uploads & new users route to the **Active Write Target**.

### For Vault Users
1. **Subscription, Instant Expiry, UID & Wallet (`Payments`):** Accounts follow their invited plan (**Lifetime Free** or **Valid Days**); when validity ends, unpaid accounts immediately auto-suspend (`suspended_unpaid`), restricting access to **Billing** (to renew) and **Request My Data** (to request a full Drive download link). Every user gets a unique **UID** (`DS-1001`, etc.) for instant **User-to-User Wallet Transfers**.
2. **Account Security:** Use **Password** in the header to change your password (`POST /auth/change-password`) or **Forgot password?** on the Sign-In page to notify Admin for a 1-time reset link.
3. **Upload & Organize (`My Vault`):** Drag & drop files onto any folder or canvas, or paste images/files (`Ctrl+V`). Right-click or use `⋮` to Rename, Star, Share, Copy/Cut/Paste, or Move to Bin. Switch tabs freely — uploads continue in the bottom-right **Transfers** drawer with Pause/Resume/Stop.
2. **Photos (`Photos`):** Browse all photos & videos in a date-wise timeline. Select multiple items to **Move to Bin** or **Share as Album**.
3. **Albums (`Albums`):** Click **Create Album** or open an existing album. Use **`+ Add Photos / Videos`** to add items, checkboxes + **`Remove from Album`** to curate safely, rename via the pencil icon, or copy the share link.
4. **Import (`Import`):**
   - **Google Photos Takeout ZIP:** Download `takeout-*.zip` from `takeout.google.com`, click **Select ZIP**. Photos/videos upload directly into `Photos` with original dates preserved (switch tabs anytime; Pause/Resume/auto-resume supported).
   - **Drive Link:** Paste any shared Drive folder/file link for zero-warning server-to-server import.
   - **Secondary Gmail:** Click `+ Add Gmail` to connect another Google account, browse its Drive, and import to **My Dshare Vault** or **Direct Gmail -> Gmail**.
   - **Export My Vault to Gmail / Request My Data:** Export Vault files directly into a connected Gmail Drive (`Dshare_Export_*`) with free-space check, or click **Request My Data** to send an urgent request to the 5TB Vault Owner for a direct Google Drive folder download link.
5. **Manage Links (`My Shares`):** View, copy, open, or revoke both **Shared Album Links** and **File Share Links**.

### For Public Album Viewers (`/a/<token>`)
- Unlock with password if protected, then click any photo/video to preview full-screen.
- Use checkboxes / **Select All** to choose specific items or download the whole album:
  - **`Download`:** Downloads files sequentially to your `Downloads` folder with Pause / Resume / Stop progress bar.
  - **`Save to Folder` (Desktop Chrome/Edge):** Pick one folder once; all files save silently inside it.
  - **`Download .ZIP`:** Fast single `.zip` download.
  - **`Import to My Vault` / `Save to Gmail Drive` (Logged-in Dshare users):** Server-side copy straight into your Vault or connected Google Drive.

---

## 7. Minimum-Click Deployment & Runtime Checklist
The entire production stack runs in **1 single Docker container (`dshare`)** defined by [`Dockerfile`](file:///c:/Users/worka/Desktop/Dshare/Dockerfile), [`scripts/docker-entrypoint.sh`](file:///c:/Users/worka/Desktop/Dshare/scripts/docker-entrypoint.sh), and [`docker-compose.yml`](file:///c:/Users/worka/Desktop/Dshare/docker-compose.yml):
1. **Fresh PC / Ubuntu / VPS:** `git clone https://github.com/Cyber-arghya/dshare.git && cd dshare && docker compose up -d --build`
2. **Owner Restore (from Cloudflare R2 backup):** Start the container, restore SQL (`docker exec -i dshare psql -h 127.0.0.1 -U dshare -d dshare < dshare_backup.sql`), and `docker compose restart dshare`.
3. **Windows Auto-Start:** `DshareAutoStart` scheduled task runs [`scripts/start-dshare.ps1`](file:///c:/Users/worka/Desktop/Dshare/scripts/start-dshare.ps1) `-Watch` at logon to keep WSL2 Docker + `dshare` running 24/7.

---

## 8. Mobile Client (`v1.0.10`) & Future Roadmap
- **Flutter Mobile App (`mobile/`):** Native Android client connecting to `https://dshare-api.arghya.bond`:
  - **Photos-First Home Experience:** Opens on **Photos** as Home tab (`[Photos, Vault, Albums, Wallet]`) with folder auto-backup (Pause / Resume / Cancel / Network recovery), **FullScreenGallery** (swipe, pinch-to-zoom, double-tap zoom, share, save to phone gallery), and header **Clear Image Cache**.
  - **Vault, Copy & Smart Share:** Folder navigation, Recycle Bin (`Bin` restore/delete), DRY color-coded 3-dot menu (`FileActionsHelper`) with **Copy to Folder** (`POST /files/{id}/copy`), and Smart Share (`1` selected = `/s/<token>` file link; `2+` selected = `/a/<token>` album).
  - **Full Albums (`AlbumsTab` + `AlbumDetailScreen`):** Cover thumbnails, `+ New Album` photo-picker flow (with optional password), in-app album viewer, **Add Photos**, **Remove from Album**, **Rename**, **Copy Share Link**, and **Delete Album**.
  - **Wallet, Header Next Pay & Auto-Update:** `DS-XXXX` UID transfers, bKash top-up, `Request My Data`, `AppBar` **Next Pay / Lifetime Free** badge, and in-app GitHub Release update prompt (`v1.0.10`).
- **Next:** Automatic background WorkManager camera-roll sync & offline upload queue.
