package handlers

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// AuthHandler handles registration, login, profile, and admin invite creation.
type AuthHandler struct {
	Store               db.Store
	Drive               gdrive.DriveClient
	MasterDriveFolderID string
	JWTSecret           string
	JWTExpiry           time.Duration
	BootstrapSecret     string
}

type bootstrapAdminRequest struct {
	Email      string `json:"email"`
	Password   string `json:"password"`
	QuotaBytes int64  `json:"quota_bytes"`
}

type createInviteRequest struct {
	QuotaBytes int64 `json:"quota_bytes"`
}

type registerRequest struct {
	Email      string `json:"email"`
	Password   string `json:"password"`
	InviteCode string `json:"invite_code"`
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (h *AuthHandler) resolveMasterFolderID(ctx context.Context) (string, error) {
	if h.MasterDriveFolderID != "" {
		return h.MasterDriveFolderID, nil
	}
	return h.Store.GetSetting(ctx, "master_drive_folder_id")
}

// BootstrapAdmin creates the initial admin user when no users exist in the database.
func (h *AuthHandler) BootstrapAdmin(w http.ResponseWriter, r *http.Request) {
	if h.BootstrapSecret == "" {
		writeError(w, http.StatusForbidden, "admin bootstrap is disabled")
		return
	}
	provided := r.Header.Get("X-Bootstrap-Secret")
	if subtle.ConstantTimeCompare([]byte(provided), []byte(h.BootstrapSecret)) != 1 {
		writeError(w, http.StatusForbidden, "invalid bootstrap secret")
		return
	}

	count, err := h.Store.CountUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check existing users")
		return
	}
	if count > 0 {
		writeError(w, http.StatusConflict, "admin already bootstrapped")
		return
	}

	var req bootstrapAdminRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || !strings.Contains(email, "@") {
		writeError(w, http.StatusBadRequest, "valid email is required")
		return
	}

	hash, err := security.HashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	quota := req.QuotaBytes
	if quota <= 0 {
		quota = 1099511627776 // 1TB default for admin
	}

	masterID, err := h.resolveMasterFolderID(r.Context())
	if err != nil || masterID == "" {
		writeError(w, http.StatusPreconditionFailed, "google drive master folder is not configured")
		return
	}

	folderID, err := h.Drive.CreateFolder(r.Context(), "Admin_"+email, masterID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to create drive root folder")
		return
	}

	user, err := h.Store.CreateAdminUser(r.Context(), email, hash, folderID, quota)
	if err != nil {
		_ = h.Drive.DeleteFile(r.Context(), folderID)
		writeError(w, http.StatusInternalServerError, "failed to create admin user")
		return
	}

	token, err := security.IssueJWT(user.ID, user.Role, h.JWTSecret, h.JWTExpiry)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{"token": token, "user": user})
}

// CreateInvite mints a single-use 32-character invite code with an assigned byte quota.
func (h *AuthHandler) CreateInvite(w http.ResponseWriter, r *http.Request) {
	var req createInviteRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.QuotaBytes <= 0 {
		req.QuotaBytes = 536870912000 // 500GB default
	}

	code, err := security.GenerateRandomHex(16)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate invite code")
		return
	}

	if err := h.Store.CreateInvite(r.Context(), code, req.QuotaBytes); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to persist invite")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"code":        code,
		"quota_bytes": req.QuotaBytes,
	})
}

// Register creates a new user account using a valid, unused invite code.
func (h *AuthHandler) Register(w http.ResponseWriter, r *http.Request) {
	var req registerRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || !strings.Contains(email, "@") {
		writeError(w, http.StatusBadRequest, "valid email is required")
		return
	}
	if strings.TrimSpace(req.InviteCode) == "" {
		writeError(w, http.StatusBadRequest, "invite_code is required")
		return
	}

	hash, err := security.HashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	masterID, err := h.resolveMasterFolderID(r.Context())
	if err != nil || masterID == "" {
		writeError(w, http.StatusPreconditionFailed, "google drive master folder is not configured")
		return
	}

	// Provision isolated folder in Google Drive before committing DB transaction.
	folderID, err := h.Drive.CreateFolder(r.Context(), "User_"+email, masterID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to provision storage folder")
		return
	}

	user, err := h.Store.RegisterWithInvite(r.Context(), email, hash, strings.TrimSpace(req.InviteCode), folderID)
	if err != nil {
		_ = h.Drive.DeleteFile(r.Context(), folderID)
		switch {
		case errors.Is(err, db.ErrInvalidInvite):
			writeError(w, http.StatusForbidden, "invalid or already used invite code")
		case errors.Is(err, db.ErrEmailExists):
			writeError(w, http.StatusConflict, "email already registered")
		default:
			writeError(w, http.StatusInternalServerError, "registration failed")
		}
		return
	}

	token, err := security.IssueJWT(user.ID, user.Role, h.JWTSecret, h.JWTExpiry)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{"token": token, "user": user})
}

// Login authenticates a user by email and password and issues a JWT.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	email := strings.ToLower(strings.TrimSpace(req.Email))
	user, err := h.Store.GetUserByEmail(r.Context(), email)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}

	ok, err := security.VerifyPassword(req.Password, user.PasswordHash)
	if err != nil || !ok {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	if !user.IsActive {
		writeError(w, http.StatusForbidden, "account is suspended")
		return
	}

	token, err := security.IssueJWT(user.ID, user.Role, h.JWTSecret, h.JWTExpiry)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue token")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": user})
}

// Me returns the authenticated user's profile and storage quota metrics.
func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	uid, ok := UserIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if !user.IsActive {
		writeError(w, http.StatusForbidden, "account is suspended")
		return
	}
	writeJSON(w, http.StatusOK, user)
}
