package handlers

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

type googleLoginState struct {
	InviteCode     string
	RedirectURI    string
	FrontendOrigin string
	ExpiresAt      time.Time
}

// AuthHandler handles registration, login, password reset, Google Sign-In, and admin invite creation.
type AuthHandler struct {
	Store               db.Store
	Drive               gdrive.DriveClient
	MasterDriveFolderID string
	GoogleClientID      string
	GoogleClientSecret  string
	JWTSecret           string
	JWTExpiry           time.Duration
	BootstrapSecret     string
	Hub                 *EventHub

	mu          sync.RWMutex
	loginStates map[string]googleLoginState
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
	var expiresAt *time.Time
	if req.ExpiresInHours != nil && *req.ExpiresInHours > 0 {
		t := time.Now().UTC().Add(time.Duration(*req.ExpiresInHours) * time.Hour)
		expiresAt = &t
	}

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
		if err := h.Store.CreateInvite(r.Context(), code, req.QuotaBytes, label, expiresAt, &callerID); err != nil {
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

func (h *AuthHandler) resolveGoogleCreds(ctx context.Context) (string, string, error) {
	cid := h.GoogleClientID
	csec := h.GoogleClientSecret
	if cid == "" {
		cid, _ = h.Store.GetSetting(ctx, "google_client_id")
	}
	if csec == "" {
		csec, _ = h.Store.GetSetting(ctx, "google_client_secret")
	}
	if cid == "" || csec == "" {
		return "", "", fmt.Errorf("google oauth credentials are not configured")
	}
	return cid, csec, nil
}

// GoogleLogin starts an openid+email+profile OAuth2 login flow (no Drive scope, no unverified warning).
func (h *AuthHandler) GoogleLogin(w http.ResponseWriter, r *http.Request) {
	cid, _, err := h.resolveGoogleCreds(r.Context())
	if err != nil {
		writeError(w, http.StatusPreconditionFailed, err.Error())
		return
	}

	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	redirectURI := strings.TrimSpace(r.URL.Query().Get("redirect_uri"))
	if redirectURI == "" {
		redirectURI = fmt.Sprintf("%s://%s/auth/google/callback", scheme, r.Host)
	}
	frontendOrigin := strings.TrimRight(strings.TrimSpace(r.URL.Query().Get("frontend_origin")), "/")
	if frontendOrigin == "" {
		frontendOrigin = "http://localhost:3000"
	}
	inviteCode := strings.TrimSpace(r.URL.Query().Get("invite"))

	state, err := security.GenerateRandomHex(16)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate login state")
		return
	}

	h.mu.Lock()
	if h.loginStates == nil {
		h.loginStates = make(map[string]googleLoginState)
	}
	h.loginStates[state] = googleLoginState{
		InviteCode:     inviteCode,
		RedirectURI:    redirectURI,
		FrontendOrigin: frontendOrigin,
		ExpiresAt:      time.Now().Add(10 * time.Minute),
	}
	h.mu.Unlock()

	params := url.Values{}
	params.Set("client_id", cid)
	params.Set("redirect_uri", redirectURI)
	params.Set("response_type", "code")
	params.Set("scope", "openid email profile")
	params.Set("prompt", "select_account")
	params.Set("state", state)

	writeJSON(w, http.StatusOK, map[string]string{
		"auth_url": "https://accounts.google.com/o/oauth2/v2/auth?" + params.Encode(),
	})
}

func renderLoginResultHTML(w http.ResponseWriter, status int, title, body string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `<!doctype html><html><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="max-width:440px;padding:24px;border:1px solid #1e293b;border-radius:16px;background:#020617"><h2>%s</h2><p style="color:#94a3b8;font-size:14px">%s</p></div></body></html>`,
		html.EscapeString(title), html.EscapeString(body))
}

// GoogleCallback verifies Google userinfo email, signs in (or registers via invite), and redirects with JWT.
func (h *AuthHandler) GoogleCallback(w http.ResponseWriter, r *http.Request) {
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	if state == "" || code == "" {
		renderLoginResultHTML(w, http.StatusBadRequest, "Google Sign-In Cancelled", "Missing code or state parameter.")
		return
	}

	h.mu.Lock()
	st, ok := h.loginStates[state]
	delete(h.loginStates, state)
	h.mu.Unlock()

	if !ok || time.Now().After(st.ExpiresAt) {
		renderLoginResultHTML(w, http.StatusBadRequest, "Session Expired", "Login session expired. Please try signing in again.")
		return
	}

	cid, csec, err := h.resolveGoogleCreds(r.Context())
	if err != nil {
		renderLoginResultHTML(w, http.StatusPreconditionFailed, "Configuration Error", err.Error())
		return
	}

	form := url.Values{}
	form.Set("code", code)
	form.Set("client_id", cid)
	form.Set("client_secret", csec)
	form.Set("redirect_uri", st.RedirectURI)
	form.Set("grant_type", "authorization_code")

	httpClient := &http.Client{Timeout: 15 * time.Second}
	tokRes, err := httpClient.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		renderLoginResultHTML(w, http.StatusBadGateway, "OAuth Failed", "Could not reach Google OAuth server.")
		return
	}
	defer tokRes.Body.Close()

	var tokData struct {
		AccessToken string `json:"access_token"`
	}
	if tokRes.StatusCode != http.StatusOK || json.NewDecoder(tokRes.Body).Decode(&tokData) != nil || tokData.AccessToken == "" {
		renderLoginResultHTML(w, http.StatusBadRequest, "OAuth Token Error", "Failed to verify Google authorization code.")
		return
	}

	infoReq, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, "https://www.googleapis.com/oauth2/v2/userinfo", nil)
	infoReq.Header.Set("Authorization", "Bearer "+tokData.AccessToken)
	infoRes, err := httpClient.Do(infoReq)
	if err != nil {
		renderLoginResultHTML(w, http.StatusBadGateway, "Userinfo Error", "Failed to fetch Google profile.")
		return
	}
	defer infoRes.Body.Close()

	var profile struct {
		Email         string `json:"email"`
		VerifiedEmail bool   `json:"verified_email"`
	}
	if infoRes.StatusCode != http.StatusOK || json.NewDecoder(infoRes.Body).Decode(&profile) != nil || profile.Email == "" {
		renderLoginResultHTML(w, http.StatusBadRequest, "Email Unavailable", "Could not read verified email from Google.")
		return
	}
	email := strings.ToLower(strings.TrimSpace(profile.Email))

	user, err := h.Store.GetUserByEmail(r.Context(), email)
	if errors.Is(err, db.ErrNotFound) {
		if st.InviteCode == "" {
			renderLoginResultHTML(w, http.StatusForbidden, "Invite Required", "No Dshare account exists for "+email+". Ask your admin for an Invite Link first.")
			return
		}
		masterID, mErr := h.resolveMasterFolderID(r.Context())
		if mErr != nil || masterID == "" {
			renderLoginResultHTML(w, http.StatusPreconditionFailed, "Setup Incomplete", "Master Google Drive folder is not configured.")
			return
		}
		folderID, fErr := h.Drive.CreateFolder(r.Context(), "User_"+email, masterID)
		if fErr != nil {
			renderLoginResultHTML(w, http.StatusBadGateway, "Drive Error", "Failed to create isolated user folder.")
			return
		}
		randomSecret, _ := security.GenerateRandomHex(24)
		pwHash, _ := security.HashPassword(randomSecret)
		created, regErr := h.Store.RegisterWithInvite(r.Context(), email, pwHash, st.InviteCode, folderID)
		if regErr != nil {
			_ = h.Drive.DeleteFile(r.Context(), folderID)
			if errors.Is(regErr, db.ErrQuotaExceeded) {
				renderLoginResultHTML(w, http.StatusForbidden, "Pool Full", "Moderator invite storage pool is full. Contact your admin.")
				return
			}
			renderLoginResultHTML(w, http.StatusBadRequest, "Invalid Invite", "Invite code is invalid, used, or expired.")
			return
		}
		user = created
		_ = h.Store.NotifyAdmins(r.Context(), "user_joined", "New User Joined", user.Email+" joined via Google Sign-In.", "view_user", user.ID)
		h.Hub.Broadcast("user_joined")
	} else if err != nil {
		renderLoginResultHTML(w, http.StatusInternalServerError, "Database Error", "Failed to look up user account.")
		return
	}

	if !user.IsActive && user.BillingStatus != "suspended_unpaid" {
		renderLoginResultHTML(w, http.StatusForbidden, "Account Suspended", "Your Dshare account has been suspended by an administrator.")
		return
	}

	jwtToken, err := security.IssueJWT(user.ID, user.Role, h.JWTSecret, h.JWTExpiry)
	if err != nil {
		renderLoginResultHTML(w, http.StatusInternalServerError, "Token Error", "Failed to issue session token.")
		return
	}

	http.Redirect(w, r, st.FrontendOrigin+"/?auth_token="+url.QueryEscape(jwtToken), http.StatusFound)
}
