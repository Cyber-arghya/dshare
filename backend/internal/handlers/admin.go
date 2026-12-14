package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// AdminHandler provides multi-user management, quota control, and system stats.
type AdminHandler struct {
	Store db.Store
	Drive gdrive.DriveClient
}

type updateUserRequest struct {
	StorageQuotaBytes *int64  `json:"storage_quota_bytes"`
	IsActive          *bool   `json:"is_active"`
	Role              *string `json:"role"`
	CanOAuthMigrate   *bool   `json:"can_oauth_migrate"`
}

// GetStats returns aggregate user, file, share, and real Master Google Drive storage metrics.
func (h *AdminHandler) GetStats(w http.ResponseWriter, r *http.Request) {
	stats, err := h.Store.GetSystemStats(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load system stats")
		return
	}
	if h.Drive != nil && h.Drive.IsConfigured() {
		if dq, err := h.Drive.GetDriveQuota(r.Context()); err == nil && dq != nil {
			stats.DriveLimitBytes = dq.Limit
			stats.DriveUsedBytes = dq.Usage
			if dq.Limit > dq.Usage {
				stats.DriveFreeBytes = dq.Limit - dq.Usage
			}
		}
	}
	writeJSON(w, http.StatusOK, stats)
}

// ListUsers returns all registered users ordered by creation date.
func (h *AdminHandler) ListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := h.Store.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list users")
		return
	}
	if users == nil {
		users = []db.User{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

// UpdateUser updates a user's storage quota, active status, or role (moderators may only adjust quota for standard users).
func (h *AdminHandler) UpdateUser(w http.ResponseWriter, r *http.Request) {
	callerID, _ := UserIDFromContext(r.Context())
	callerRole := RoleFromContext(r.Context())
	targetID := chi.URLParam(r, "id")

	var req updateUserRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	targetUser, err := h.Store.GetUserByID(r.Context(), targetID)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}

	if callerRole == "moderator" {
		if req.IsActive != nil || req.Role != nil || req.CanOAuthMigrate != nil {
			writeError(w, http.StatusForbidden, "moderators can only allocate user storage quotas")
			return
		}
		if targetUser.Role != "user" {
			writeError(w, http.StatusForbidden, "moderators cannot modify admin or moderator accounts")
			return
		}
	}

	if req.CanOAuthMigrate != nil {
		if err := h.Store.SetUserOAuthMigrate(r.Context(), targetID, *req.CanOAuthMigrate); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update gmail oauth permission")
			return
		}
	}

	if req.Role != nil {
		role := *req.Role
		if role != "admin" && role != "moderator" && role != "user" {
			writeError(w, http.StatusBadRequest, "role must be admin, moderator, or user")
			return
		}
		if targetID == callerID && role != "admin" {
			writeError(w, http.StatusBadRequest, "cannot demote your own admin account")
			return
		}
		if err := h.Store.UpdateUserRole(r.Context(), targetID, role); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update user role")
			return
		}
	}

	if req.IsActive != nil {
		if targetID == callerID && !*req.IsActive {
			writeError(w, http.StatusBadRequest, "cannot suspend your own admin account")
			return
		}
		if err := h.Store.SetUserActive(r.Context(), targetID, *req.IsActive); err != nil {
			if errors.Is(err, db.ErrNotFound) {
				writeError(w, http.StatusNotFound, "user not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to update user status")
			return
		}
	}

	if req.StorageQuotaBytes != nil {
		if *req.StorageQuotaBytes <= 0 {
			writeError(w, http.StatusBadRequest, "storage_quota_bytes must be positive")
			return
		}
		if err := h.Store.UpdateUserQuota(r.Context(), targetID, *req.StorageQuotaBytes); err != nil {
			if errors.Is(err, db.ErrNotFound) {
				writeError(w, http.StatusNotFound, "user not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "failed to update user quota")
			return
		}
	}

	updated, err := h.Store.GetUserByID(r.Context(), targetID)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// CreateResetLink mints a 24-hour one-time password reset token for a user.
func (h *AdminHandler) CreateResetLink(w http.ResponseWriter, r *http.Request) {
	targetID := chi.URLParam(r, "id")
	if _, err := h.Store.GetUserByID(r.Context(), targetID); err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	rawToken, err := security.GenerateRandomHex(16)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate reset token")
		return
	}
	sum := sha256.Sum256([]byte(rawToken))
	tokenHash := hex.EncodeToString(sum[:])
	expiresAt := time.Now().UTC().Add(24 * time.Hour)

	if err := h.Store.SetResetToken(r.Context(), targetID, tokenHash, expiresAt); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save reset token")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":      rawToken,
		"expires_at": expiresAt,
	})
}

// DeleteUser removes a user and deletes their isolated Google Drive folder.
func (h *AdminHandler) DeleteUser(w http.ResponseWriter, r *http.Request) {
	adminID, _ := UserIDFromContext(r.Context())
	targetID := chi.URLParam(r, "id")
	if targetID == adminID {
		writeError(w, http.StatusBadRequest, "cannot delete your own admin account")
		return
	}

	driveFolderID, err := h.Store.DeleteUser(r.Context(), targetID)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete user")
		return
	}

	if driveFolderID != "" {
		_ = h.Drive.DeleteFile(r.Context(), driveFolderID)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ListInvites returns all invite codes and their usage status.
func (h *AdminHandler) ListInvites(w http.ResponseWriter, r *http.Request) {
	invites, err := h.Store.ListInvites(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list invites")
		return
	}
	if invites == nil {
		invites = []db.InviteRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

// RevokeInvite deletes an unused invite code.
func (h *AdminHandler) RevokeInvite(w http.ResponseWriter, r *http.Request) {
	code := chi.URLParam(r, "code")
	err := h.Store.DeleteInvite(r.Context(), code)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "unused invite not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke invite")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}
