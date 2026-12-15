package handlers

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// AuthHandler handles registration, login, password reset, and admin invite creation.
type AuthHandler struct {
	Store               db.Store
	Drive               gdrive.DriveClient
	Pool                *gdrive.MasterDrivePool
	MasterDriveFolderID string
	JWTSecret           string
	JWTExpiry           time.Duration
	BootstrapSecret     string
	Hub                 *EventHub
}

type bootstrapAdminRequest struct {
	Email      string `json:"email"`
	Password   string `json:"password"`
	QuotaBytes int64  `json:"quota_bytes"`
}

type createInviteRequest struct {
	QuotaBytes     int64   `json:"quota_bytes"`
	Label          *string `json:"label"`
	ExpiresInHours *int    `json:"expires_in_hours"`
	Role           string  `json:"role"`
	BillingStatus  string  `json:"billing_status"`
	AccessDays     int     `json:"access_days"`
	MaxGmails      int     `json:"max_gmails"`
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

	var label *string
	if req.Label != nil {
		trimmed := strings.TrimSpace(*req.Label)
		if trimmed != "" {
			label = &trimmed
		}
	}
	// Every invite link auto-expires in 30 minutes for security
	t := time.Now().UTC().Add(30 * time.Minute)
	expiresAt := &t

	callerID, _ := UserIDFromContext(r.Context())
	callerRole := RoleFromContext(r.Context())

	if callerRole == "moderator" {
		err = h.Store.CreateInviteFromModPool(r.Context(), callerID, code, req.QuotaBytes, label, expiresAt)
		if errors.Is(err, db.ErrQuotaExceeded) {
			writeError(w, http.StatusForbidden, "moderator invite pool limit exceeded")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to persist moderator invite")
			return
		}
	} else {
		role := strings.TrimSpace(req.Role)
		if role != "moderator" {
			role = "user"
		}
		billing := strings.TrimSpace(req.BillingStatus)
		if billing != "free" {
			billing = "active"
		}
		days := req.AccessDays
		if billing == "free" {
			days = 0
		} else if days <= 0 {
			days = 30
		}
		maxGmails := req.MaxGmails
		if maxGmails < 0 {
			maxGmails = 0
		}
		if maxGmails > 0 {
			if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 {
				if maxGmails > stats.GmailPoolRemaining {
					writeError(w, http.StatusBadRequest, "assigned Gmail slots exceed available 100-user OAuth pool")
					return
				}
			}
		}
		if err := h.Store.CreateInviteWithOptions(r.Context(), db.InviteRecord{
			Code:                  code,
			Label:                 label,
			AssignedQuotaBytes:    req.QuotaBytes,
			AssignedRole:          role,
			AssignedBillingStatus: billing,
			AssignedAccessDays:    days,
			AssignedMaxGmails:     maxGmails,
			ExpiresAt:             expiresAt,
			CreatedBy:             &callerID,
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to persist invite")
			return
		}
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"code":        code,
		"label":       label,
		"quota_bytes": req.QuotaBytes,
		"expires_at":  expiresAt,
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

	writeID, writeMasterRoot, writeClient := 1, "", h.Drive
	if h.Pool != nil {
		writeID, writeMasterRoot, writeClient = h.Pool.WriteDrive()
		if writeClient == nil {
			writeClient = h.Drive
		}
	}
	masterID := writeMasterRoot
	if masterID == "" {
		var err error
		masterID, err = h.resolveMasterFolderID(r.Context())
		if err != nil || masterID == "" {
			writeError(w, http.StatusPreconditionFailed, "google drive master folder is not configured")
			return
		}
	}

	// Provision isolated folder in Google Drive before committing DB transaction.
	folderID, err := writeClient.CreateFolder(r.Context(), "User_"+email, masterID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to provision storage folder")
		return
	}

	user, err := h.Store.RegisterWithInvite(r.Context(), email, hash, strings.TrimSpace(req.InviteCode), folderID)
	if err != nil {
		_ = writeClient.DeleteFile(r.Context(), folderID)
		switch {
		case errors.Is(err, db.ErrInvalidInvite):
			writeError(w, http.StatusForbidden, "invalid, expired, or already used invite code")
		case errors.Is(err, db.ErrEmailExists):
			writeError(w, http.StatusConflict, "email already registered")
		case errors.Is(err, db.ErrQuotaExceeded):
			writeError(w, http.StatusForbidden, "moderator invite storage pool is full")
		default:
			writeError(w, http.StatusInternalServerError, "registration failed")
		}
		return
	}
	_ = h.Store.SaveUserDriveRoot(r.Context(), user.ID, writeID, folderID)
	_ = h.Store.NotifyAdmins(r.Context(), "user_joined", "New User Joined", user.Email+" registered via invite.", "view_user", user.ID)
	h.Hub.Broadcast("user_joined")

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
	if !user.IsActive && user.BillingStatus != "suspended_unpaid" {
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
	if !user.IsActive && user.BillingStatus != "suspended_unpaid" {
		writeError(w, http.StatusForbidden, "account is suspended")
		return
	}
	writeJSON(w, http.StatusOK, user)
}

type resetPasswordRequest struct {
	Token       string `json:"token"`
	NewPassword string `json:"new_password"`
}

// ResetPassword validates an admin-issued reset token and sets a new Argon2id password.
func (h *AuthHandler) ResetPassword(w http.ResponseWriter, r *http.Request) {
	var req resetPasswordRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	token := strings.TrimSpace(req.Token)
	if token == "" {
		writeError(w, http.StatusBadRequest, "reset token is required")
		return
	}
	hash, err := security.HashPassword(req.NewPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	sum := sha256.Sum256([]byte(token))
	tokenHash := hex.EncodeToString(sum[:])

	if err := h.Store.ResetPasswordByToken(r.Context(), tokenHash, hash); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusBadRequest, "invalid or expired reset link")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to reset password")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "password_reset"})
}

type changePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

// ChangePassword lets an authenticated user change their own password.
func (h *AuthHandler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	uid, ok := UserIDFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var req changePasswordRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.CurrentPassword == "" {
		writeError(w, http.StatusBadRequest, "current password is required")
		return
	}
	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	verified, err := security.VerifyPassword(req.CurrentPassword, user.PasswordHash)
	if err != nil || !verified {
		writeError(w, http.StatusUnauthorized, "current password is incorrect")
		return
	}
	newHash, err := security.HashPassword(req.NewPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := h.Store.UpdateUserPassword(r.Context(), uid, newHash); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update password")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "password_changed"})
}

type forgotPasswordRequest struct {
	Email string `json:"email"`
}

// ForgotPasswordRequest notifies Admins when a user forgets their password so an Admin can send a 1-time reset link.
func (h *AuthHandler) ForgotPasswordRequest(w http.ResponseWriter, r *http.Request) {
	var req forgotPasswordRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || !strings.Contains(email, "@") {
		writeError(w, http.StatusBadRequest, "valid email is required")
		return
	}
	if user, err := h.Store.GetUserByEmail(r.Context(), email); err == nil && user != nil {
		_ = h.Store.NotifyAdmins(
			r.Context(),
			"password_reset_request",
			"Password Reset Request",
			email+" requested a 1-time password reset link.",
			"reset_pw",
			user.ID,
		)
	}
	// Always return success to prevent email enumeration
	writeJSON(w, http.StatusOK, map[string]string{
		"message": "If that account exists, a password reset request has been sent to the Admin.",
	})
}
