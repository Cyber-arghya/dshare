package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/dshare/private-cloud/internal/backup"
	"github.com/dshare/private-cloud/internal/config"
	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/handlers"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("config error: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	store, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	defer store.Close()

	driveClient := gdrive.NewGoogleDriveManager(cfg.GoogleClientID, cfg.GoogleClientSecret, cfg.GoogleRefreshToken)
	if !driveClient.IsConfigured() {
		cid, err1 := store.GetSetting(ctx, "google_client_id")
		csec, err2 := store.GetSetting(ctx, "google_client_secret")
		rtok, err3 := store.GetSetting(ctx, "google_refresh_token")
		if err1 == nil && err2 == nil && err3 == nil {
			driveClient.Configure(cid, csec, rtok)
		}
	}
	if cfg.MasterDriveFolderID != "" {
		_ = store.SetSetting(ctx, "master_drive_folder_id", cfg.MasterDriveFolderID)
	}

	drivePool := gdrive.NewMasterDrivePool(driveClient)
	masterFolderID := cfg.MasterDriveFolderID
	if masterFolderID == "" {
		masterFolderID, _ = store.GetSetting(ctx, "master_drive_folder_id")
	}
	cid := cfg.GoogleClientID
	csec := cfg.GoogleClientSecret
	rtok := cfg.GoogleRefreshToken
	if cid == "" {
		cid, _ = store.GetSetting(ctx, "google_client_id")
		csec, _ = store.GetSetting(ctx, "google_client_secret")
		rtok, _ = store.GetSetting(ctx, "google_refresh_token")
	}
	if rtok != "" {
		_ = store.EnsurePrimaryMasterDrive(ctx, cid, csec, rtok, masterFolderID, cfg.AdminGoogleEmail)
	}
	if drives, err := store.ListMasterDrivesWithSecrets(ctx); err == nil {
		for _, d := range drives {
			mgr := gdrive.NewGoogleDriveManager(d.ClientID, d.ClientSecret, d.RefreshToken)
			drivePool.Register(d.ID, d.RootFolderID, d.IsWriteTarget, d.IsReadOnly, mgr)
		}
	}

	setupHandler := &handlers.SetupHandler{
		Store:     store,
		Drive:     driveClient,
		Pool:      drivePool,
		JWTSecret: cfg.JWTSecret,
		JWTExpiry: time.Duration(cfg.JWTExpirationHours) * time.Hour,
	}
	r2Cfg := backup.R2Config{
		AccountID:       cfg.R2AccountID,
		AccessKeyID:     cfg.R2AccessKeyID,
		SecretAccessKey: cfg.R2SecretAccessKey,
		Bucket:          cfg.R2Bucket,
	}
	eventHub := handlers.NewEventHub()
	adminHandler := &handlers.AdminHandler{
		Store:               store,
		Drive:               driveClient,
		Pool:                drivePool,
		Hub:                 eventHub,
		DatabaseURL:         cfg.DatabaseURL,
		R2:                  r2Cfg,
		DefaultClientID:     cid,
		DefaultClientSecret: csec,
	}
	billingHandler := &handlers.BillingHandler{
		Store: store,
		Drive: driveClient,
		Hub:   eventHub,
	}

	authHandler := &handlers.AuthHandler{
		Store:               store,
		Drive:               driveClient,
		Pool:                drivePool,
		MasterDriveFolderID: cfg.MasterDriveFolderID,
		JWTSecret:           cfg.JWTSecret,
		JWTExpiry:           time.Duration(cfg.JWTExpirationHours) * time.Hour,
		BootstrapSecret:     cfg.AdminBootstrapSecret,
		Hub:                 eventHub,
	}
	fileHandler := &handlers.FileHandler{
		Store:     store,
		Drive:     driveClient,
		Pool:      drivePool,
		JWTSecret: cfg.JWTSecret,
	}
	shareHandler := &handlers.ShareHandler{
		Store: store,
		Drive: driveClient,
		Pool:  drivePool,
	}
	migrateHandler := handlers.NewMigrateHandler(
		store,
		driveClient,
		cfg.GoogleClientID,
		cfg.GoogleClientSecret,
		cfg.AdminGoogleEmail,
	)

	r := chi.NewRouter()
	r.Use(chimw.RealIP)
	r.Use(chimw.Logger)
	r.Use(chimw.Recoverer)
	r.Use(handlers.CORSMiddleware(cfg.AllowedOrigins))

	r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	// Serve Termux helper scripts directly so private GitHub repos don't 404
	r.Get("/scripts/{name}", func(w http.ResponseWriter, r *http.Request) {
		name := chi.URLParam(r, "name")
		allowed := map[string]bool{
			"termux-setup.sh":           true,
			"termux-bkash-forwarder.sh": true,
			"termux-ssh-info.sh":        true,
		}
		if !allowed[name] {
			http.NotFound(w, r)
			return
		}
		for _, dir := range []string{"scripts", filepath.Join("..", "scripts")} {
			if data, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
				w.Header().Set("Content-Type", "text/plain; charset=utf-8")
				w.Header().Set("Cache-Control", "no-store")
				_, _ = w.Write(data)
				return
			}
		}
		http.NotFound(w, r)
	})

	// Public setup, auth & share endpoints
	r.Get("/setup/status", setupHandler.GetStatus)
	r.Post("/setup/google-auth-url", setupHandler.GoogleAuthURL)
	r.Post("/setup/complete", setupHandler.CompleteSetup)

	r.Post("/auth/bootstrap-admin", authHandler.BootstrapAdmin)
	r.Group(func(r chi.Router) {
		r.Use(handlers.RateLimitByIP(15, time.Minute))
		r.Post("/auth/register", authHandler.Register)
		r.Post("/auth/login", authHandler.Login)
		r.Post("/auth/reset-password", authHandler.ResetPassword)
		r.Post("/auth/forgot-password", authHandler.ForgotPasswordRequest)
	})
	r.Get("/s/{token}", shareHandler.GetShareInfo)
	r.Get("/s/{token}/download", shareHandler.DownloadShareLink)
	r.Get("/a/{token}", shareHandler.GetAlbumInfo)
	r.Get("/a/{token}/zip", shareHandler.DownloadAlbumZip)
	r.Get("/a/{token}/file/{file_id}", shareHandler.DownloadAlbumFile)
	r.Get("/a/{token}/thumb/{file_id}", shareHandler.ThumbnailAlbumFile)
	r.Get("/files/{id}/stream", fileHandler.StreamMedia)
	r.Get("/files/{id}/thumbnail", fileHandler.GetThumbnail)
	r.Get("/migrate/google/callback", migrateHandler.GoogleCallback)
	r.Post("/webhooks/bkash-sms", billingHandler.IngestBkashSMSWebhook)

	// Authenticated routes
	r.Group(func(r chi.Router) {
		r.Use(handlers.RequireAuth(cfg.JWTSecret, store))

		r.Get("/auth/me", authHandler.Me)
		r.Post("/auth/change-password", authHandler.ChangePassword)
		r.Get("/billing/config", billingHandler.GetUserBilling)
		r.Post("/billing/submit", billingHandler.SubmitBkashPayment)
		r.Post("/billing/pay-wallet", billingHandler.PayWithWallet)
		r.Post("/billing/subscribe", billingHandler.SubscribeWithWallet)
		r.Post("/billing/coupon/preview", billingHandler.PreviewCoupon)
		r.Post("/billing/transfer", billingHandler.TransferWalletBalance)
		r.Get("/billing/transfers", billingHandler.ListUserTransfers)
		r.Get("/events/stream", billingHandler.StreamEvents)
		r.Get("/notifications", adminHandler.ListNotifications)
		r.Post("/notifications/read-all", adminHandler.MarkAllNotificationsRead)
		r.Post("/notifications/{id}/read", adminHandler.MarkNotificationRead)

		r.Get("/files", fileHandler.ListFiles)
		r.Get("/files/photos", fileHandler.ListPhotos)
		r.Get("/files/search", fileHandler.SearchFiles)
		r.Get("/files/starred", fileHandler.ListStarred)
		r.Post("/files/{id}/media-token", fileHandler.IssueMediaToken)
		r.Get("/files/trash", fileHandler.ListTrash)
		r.Delete("/files/trash", fileHandler.EmptyTrash)
		r.Post("/files/folders", fileHandler.CreateFolder)
		r.Get("/files/check-hash/{hash}", fileHandler.CheckHash)
		r.Post("/files/upload-init", fileHandler.UploadInit)
		r.Post("/files/upload-complete", fileHandler.UploadComplete)
		r.Get("/files/{id}/download", fileHandler.DownloadFile)
		r.Patch("/files/{id}/move", fileHandler.MoveFile)
		r.Post("/files/{id}/copy", fileHandler.CopyFile)
		r.Patch("/files/{id}/rename", fileHandler.RenameFile)
		r.Patch("/files/{id}/star", fileHandler.ToggleStar)
		r.Post("/files/{id}/restore", fileHandler.RestoreFile)
		r.Delete("/files/{id}", fileHandler.DeleteFile)

		r.Get("/share", shareHandler.ListMyShares)
		r.Post("/share", shareHandler.CreateShareLink)
		r.Get("/share/albums", shareHandler.ListMyAlbums)
		r.Post("/share/album", shareHandler.CreateAlbumShare)
		r.Patch("/share/album/{id}", shareHandler.UpdateAlbum)
		r.Delete("/share/album/{id}", shareHandler.RevokeAlbum)
		r.Post("/a/{token}/import", shareHandler.ImportAlbumToVault)
		r.Post("/a/{token}/import-gmail", migrateHandler.ImportAlbumToGmail)
		r.Delete("/share/{id}", shareHandler.RevokeMyShare)

		r.Get("/migrate/google/connect", migrateHandler.ConnectGoogle)
		r.Get("/migrate/google/quota/{session_id}", migrateHandler.GetLinkedGmailQuota)
		r.Get("/migrate/accounts", migrateHandler.ListAccounts)
		r.Delete("/migrate/accounts/{id}", migrateHandler.DeleteAccount)
		r.Get("/migrate/source-tree", migrateHandler.SourceTree)
		r.Get("/migrate/download", migrateHandler.DownloadSourceFile)
		r.Post("/migrate/start", migrateHandler.StartMigration)
		r.Post("/migrate/export-to-gmail", migrateHandler.StartExportToGmail)
		r.Get("/account/export-request", adminHandler.GetMyExportStatus)
		r.Post("/account/export-request", adminHandler.RequestMyData)
		r.Post("/migrate/pause/{job_id}", migrateHandler.PauseMigration)
		r.Post("/migrate/resume/{job_id}", migrateHandler.ResumeMigration)
		r.Post("/migrate/cancel/{job_id}", migrateHandler.CancelMigration)
		r.Delete("/migrate/jobs/{job_id}", migrateHandler.DeleteJob)
		r.Post("/migrate/import-link", migrateHandler.ImportByLink)
		r.Get("/migrate/jobs", migrateHandler.ListJobs)
		r.Get("/migrate/status/{job_id}", migrateHandler.StreamStatus)

		// Admin & Moderator routes (Moderator can allocate quotas & manage invites)
		r.Group(func(r chi.Router) {
			r.Use(handlers.RequireAdminOrMod)
			r.Get("/admin/stats", adminHandler.GetStats)
			r.Get("/admin/users", adminHandler.ListUsers)
			r.Patch("/admin/users/{id}", adminHandler.UpdateUser)
			r.Get("/admin/invites", adminHandler.ListInvites)
			r.Post("/admin/invites", authHandler.CreateInvite)
			r.Delete("/admin/invites/{code}", adminHandler.RevokeInvite)
		})

		// Admin-only routes (delete users, billing, & issue password reset links)
		r.Group(func(r chi.Router) {
			r.Use(handlers.RequireAdmin)
			r.Delete("/admin/users/{id}", adminHandler.DeleteUser)
			r.Post("/admin/users/{id}/reset-link", adminHandler.CreateResetLink)
			r.Post("/admin/users/{id}/mark-paid", adminHandler.MarkUserPaid)
			r.Get("/admin/users/{id}/payments", billingHandler.ListUserPaymentsAdmin)
			r.Get("/admin/payments/pending", billingHandler.ListPendingPaymentsAdmin)
			r.Post("/admin/payments/{id}/approve", billingHandler.ApprovePaymentAdmin)
			r.Post("/admin/payments/{id}/reject", billingHandler.RejectPaymentAdmin)
			r.Get("/admin/payments/{id}/proof", billingHandler.GetPaymentProofAdmin)
			r.Get("/admin/finance/summary", billingHandler.GetAdminFinanceSummary)
			r.Get("/admin/coupons", billingHandler.ListCouponsAdmin)
			r.Post("/admin/coupons", billingHandler.CreateCouponAdmin)
			r.Patch("/admin/coupons/{id}/toggle", billingHandler.ToggleCouponAdmin)
			r.Delete("/admin/coupons/{id}", billingHandler.DeleteCouponAdmin)
			r.Get("/admin/billing-settings", billingHandler.GetAdminBillingSettings)
			r.Put("/admin/billing-settings", billingHandler.UpdateAdminBillingSettings)
			r.Get("/admin/master-drives", adminHandler.ListMasterDrives)
			r.Post("/admin/master-drives/auth-url", adminHandler.MasterDriveAuthURL)
			r.Post("/admin/master-drives", adminHandler.CreateMasterDrive)
			r.Patch("/admin/master-drives/{id}", adminHandler.UpdateMasterDrive)
			r.Delete("/admin/master-drives/{id}", adminHandler.DeleteMasterDrive)
			r.Get("/admin/oauth-apps", adminHandler.ListOAuthApps)
			r.Post("/admin/oauth-apps", adminHandler.CreateOAuthApp)
			r.Post("/admin/oauth-apps/{id}/activate", adminHandler.ActivateOAuthApp)
			r.Patch("/admin/oauth-apps/{id}", adminHandler.UpdateOAuthApp)
			r.Get("/admin/export-requests", adminHandler.ListDataExportRequests)
			r.Post("/admin/export-requests/{id}/fulfill", adminHandler.FulfillDataExportRequest)
			r.Post("/admin/export-requests/{id}/revoke", adminHandler.RevokeDataExportRequest)
			r.Post("/admin/export-requests/{id}/reject", adminHandler.RejectDataExportRequest)
			r.Delete("/admin/export-requests/{id}", adminHandler.DeleteDataExportRequest)
			r.Get("/admin/backup/status", adminHandler.GetBackupStatus)
			r.Post("/admin/backup/r2", adminHandler.TriggerR2Backup)
			r.Get("/admin/backup/download", adminHandler.DownloadBackup)
		})
	})

	// Background billing expiry, 7-day export link auto-revoke & portable daily Cloudflare R2 backup ticker
	runMaintenance := func() {
		bgCtx := context.Background()
		_ = store.ProcessBillingGraceAndSuspensions(bgCtx)
		if expiredExports, eErr := store.ListExpiredDataExportRequests(bgCtx, 7*24*time.Hour); eErr == nil {
			for _, ex := range expiredExports {
				if ex.PermissionID != nil && *ex.PermissionID != "" && driveClient.IsConfigured() {
					_ = driveClient.RevokePermission(bgCtx, ex.FolderID, *ex.PermissionID)
				}
				_, _ = store.RevokeDataExportRequest(bgCtx, ex.ID)
			}
		}
		if r2Cfg.IsConfigured() {
			if n, bErr := backup.RunDailyBackupIfDue(bgCtx, r2Cfg, cfg.DatabaseURL, store, false); bErr != nil {
				log.Printf("daily R2 backup check failed: %v", bErr)
			} else if n > 0 {
				log.Printf("daily R2 backup uploaded (%d bytes)", n)
			}
		}
	}
	go func() {
		runMaintenance()
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			runMaintenance()
		}
	}()

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           r,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("5TB Private Cloud Go API listening on :%s (%s)", cfg.Port, cfg.Environment)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
	log.Println("server stopped cleanly")
}
