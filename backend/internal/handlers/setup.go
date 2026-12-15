package handlers

import (
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// SetupHandler enables zero-CLI first-run onboarding from the web UI.
type SetupHandler struct {
	Store     db.Store
	Drive     gdrive.DriveClient
	Pool      *gdrive.MasterDrivePool
	JWTSecret string
	JWTExpiry time.Duration
}

type googleAuthURLRequest struct {
	ClientID    string `json:"client_id"`
	RedirectURI string `json:"redirect_uri"`
}

type completeSetupRequest struct {
	AdminEmail    string `json:"admin_email"`
	AdminPassword string `json:"admin_password"`
	QuotaBytes    int64  `json:"quota_bytes"`
	ClientID      string `json:"client_id"`
	ClientSecret  string `json:"client_secret"`
	AuthCode      string `json:"auth_code"`
	RedirectURI   string `json:"redirect_uri"`
	RefreshToken  string `json:"refresh_token"`
}

// GetStatus reports whether initial setup is still required without leaking secrets.
func (h *SetupHandler) GetStatus(w http.ResponseWriter, r *http.Request) {
	count, err := h.Store.CountUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check setup status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"needs_setup":      count == 0,
		"drive_configured": h.Drive.IsConfigured(),
	})
}

// GoogleAuthURL constructs a Google OAuth consent URL during initial setup.
func (h *SetupHandler) GoogleAuthURL(w http.ResponseWriter, r *http.Request) {
	count, err := h.Store.CountUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check setup status")
		return
	}
	if count > 0 {
		writeError(w, http.StatusForbidden, "setup already completed")
		return
	}

	var req googleAuthURLRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	clientID := strings.TrimSpace(req.ClientID)
	redirectURI := strings.TrimSpace(req.RedirectURI)
	if clientID == "" || redirectURI == "" {
		writeError(w, http.StatusBadRequest, "client_id and redirect_uri are required")
		return
	}

	params := url.Values{}
	params.Set("client_id", clientID)
	params.Set("redirect_uri", redirectURI)
	params.Set("response_type", "code")
	params.Set("scope", "https://www.googleapis.com/auth/drive")
	params.Set("access_type", "offline")
	params.Set("prompt", "consent")

	writeJSON(w, http.StatusOK, map[string]string{
		"auth_url": "https://accounts.google.com/o/oauth2/v2/auth?" + params.Encode(),
	})
}

// CompleteSetup configures Google Drive (if not already configured) and creates the first admin user.
func (h *SetupHandler) CompleteSetup(w http.ResponseWriter, r *http.Request) {
	count, err := h.Store.CountUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check setup status")
		return
	}
	if count > 0 {
		writeError(w, http.StatusConflict, "setup already completed")
		return
	}

	var req completeSetupRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	email := strings.ToLower(strings.TrimSpace(req.AdminEmail))
	if email == "" || !strings.Contains(email, "@") {
		writeError(w, http.StatusBadRequest, "valid admin_email is required")
		return
	}
	hash, err := security.HashPassword(req.AdminPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	// Configure Drive if not already set from environment variables.
	if !h.Drive.IsConfigured() {
		clientID := strings.TrimSpace(req.ClientID)
		clientSecret := strings.TrimSpace(req.ClientSecret)
		refreshToken := strings.TrimSpace(req.RefreshToken)

		if refreshToken == "" {
			if clientID == "" || clientSecret == "" || strings.TrimSpace(req.AuthCode) == "" {
				writeError(w, http.StatusBadRequest, "google client_id, client_secret, and auth_code (or refresh_token) are required")
				return
			}
			redirectURI := strings.TrimSpace(req.RedirectURI)
			if redirectURI == "" {
				redirectURI = "http://localhost:8080/migrate/google/callback"
			}
			refreshToken, err = h.Drive.ExchangeAuthCode(r.Context(), clientID, clientSecret, req.AuthCode, redirectURI)
			if err != nil {
				writeError(w, http.StatusBadGateway, err.Error())
				return
			}
		}

		h.Drive.Configure(clientID, clientSecret, refreshToken)
		_ = h.Store.SetSetting(r.Context(), "google_client_id", clientID)
		_ = h.Store.SetSetting(r.Context(), "google_client_secret", clientSecret)
		_ = h.Store.SetSetting(r.Context(), "google_refresh_token", refreshToken)
	}

	masterFolderID, err := h.Store.GetSetting(r.Context(), "master_drive_folder_id")
	if err != nil || masterFolderID == "" {
		masterFolderID, err = h.Drive.FindOrCreateRootFolder(r.Context(), "PrivateCloud_Users")
		if err != nil {
			writeError(w, http.StatusBadGateway, "failed to provision PrivateCloud_Users folder on google drive")
			return
		}
		_ = h.Store.SetSetting(r.Context(), "master_drive_folder_id", masterFolderID)
	}

	adminFolderID, err := h.Drive.CreateFolder(r.Context(), "Admin_"+email, masterFolderID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to create admin folder on google drive")
		return
	}

	quota := req.QuotaBytes
	if quota <= 0 {
		quota = 5497558138880 // 5TB default
	}
	user, err := h.Store.CreateAdminUser(r.Context(), email, hash, adminFolderID, quota)
	if err != nil {
		_ = h.Drive.DeleteFile(r.Context(), adminFolderID)
		writeError(w, http.StatusInternalServerError, "failed to create admin user")
		return
	}
	cid, _ := h.Store.GetSetting(r.Context(), "google_client_id")
	csec, _ := h.Store.GetSetting(r.Context(), "google_client_secret")
	rtok, _ := h.Store.GetSetting(r.Context(), "google_refresh_token")
	_ = h.Store.EnsurePrimaryMasterDrive(r.Context(), cid, csec, rtok, masterFolderID, email)
	if h.Pool != nil {
		h.Pool.Register(1, masterFolderID, true, false, h.Drive)
	}

	token, err := security.IssueJWT(user.ID, user.Role, h.JWTSecret, h.JWTExpiry)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"token": token, "user": user})
}
