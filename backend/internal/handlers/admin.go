package handlers

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
)

// AdminHandler provides multi-user management, quota control, and system stats.
type AdminHandler struct {
	Store db.Store
	Drive gdrive.DriveClient
}

type updateUserRequest struct {
	StorageQuotaBytes *int64 `json:"storage_quota_bytes"`
	IsActive          *bool  `json:"is_active"`
}

// GetStats returns aggregate user, file, share, and storage usage metrics.
func (h *AdminHandler) GetStats(w http.ResponseWriter, r *http.Request) {
	stats, err := h.Store.GetSystemStats(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load system stats")
		return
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

// UpdateUser updates a user's storage quota and/or active status.
func (h *AdminHandler) UpdateUser(w http.ResponseWriter, r *http.Request) {
	adminID, _ := UserIDFromContext(r.Context())
	targetID := chi.URLParam(r, "id")

	var req updateUserRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.IsActive != nil {
		if targetID == adminID && !*req.IsActive {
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
