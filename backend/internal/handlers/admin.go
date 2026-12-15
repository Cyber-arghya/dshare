package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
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
	Hub   *EventHub
}

type updateUserRequest struct {
	StorageQuotaBytes *int64     `json:"storage_quota_bytes"`
	IsActive          *bool      `json:"is_active"`
	Role              *string    `json:"role"`
	CanOAuthMigrate   *bool      `json:"can_oauth_migrate"`
	MaxLinkedGmails   *int       `json:"max_linked_gmails"`
	ModPoolLimitBytes *int64     `json:"mod_pool_limit_bytes"`
	ContactPhone      *string    `json:"contact_phone"`
	Notes             *string    `json:"notes"`
	NextPaymentAt     *time.Time `json:"next_payment_at"`
	BillingStatus     *string    `json:"billing_status"`
}

func (h *AdminHandler) computeAvailablePool(ctx context.Context, stats *db.SystemStats) int64 {
	if stats.DriveLimitBytes <= 0 {
		return 0
	}
	modRem, _ := h.Store.GetTotalCommittedModRemaining(ctx)
	avail := stats.DriveLimitBytes - stats.TotalQuotaBytes - modRem
	if avail < 0 {
		return 0
	}
	return avail
}

func (h *AdminHandler) maxAllowedPool(ctx context.Context) (int64, bool) {
	if h.Drive == nil || !h.Drive.IsConfigured() {
		return 0, false
	}
	dq, err := h.Drive.GetDriveQuota(ctx)
	if err != nil || dq == nil || dq.Limit <= 0 {
		return 0, false
	}
	stats, err := h.Store.GetSystemStats(ctx)
	if err != nil {
		return 0, false
	}
	stats.DriveLimitBytes = dq.Limit
	return h.computeAvailablePool(ctx, stats), true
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
	stats.AvailablePoolBytes = h.computeAvailablePool(r.Context(), stats)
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

	if callerRole == "moderator" {
		writeError(w, http.StatusForbidden, "moderators allocate storage via invites and cannot edit existing users")
		return
	}

	targetUser, err := h.Store.GetUserByID(r.Context(), targetID)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}

	if req.ModPoolLimitBytes != nil {
		if *req.ModPoolLimitBytes < 0 {
			writeError(w, http.StatusBadRequest, "mod_pool_limit_bytes cannot be negative")
			return
		}
		if avail, ok := h.maxAllowedPool(r.Context()); ok {
			maxPool := targetUser.ModPoolLimitBytes + avail
			if *req.ModPoolLimitBytes > maxPool {
				writeError(w, http.StatusBadRequest, "moderator pool exceeds available Master Drive pool")
				return
			}
		}
		if err := h.Store.UpdateModPoolLimit(r.Context(), targetID, *req.ModPoolLimitBytes); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update moderator pool limit")
			return
		}
	}

	if req.MaxLinkedGmails != nil {
		if *req.MaxLinkedGmails < 0 {
			writeError(w, http.StatusBadRequest, "max_linked_gmails cannot be negative")
			return
		}
		if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 {
			otherAllocated := stats.GmailPoolAllocated - targetUser.MaxLinkedGmails
			if otherAllocated < 0 {
				otherAllocated = 0
			}
			if otherAllocated+*req.MaxLinkedGmails > stats.GmailPoolCap {
				writeError(w, http.StatusBadRequest, "exceeds 100-user Google OAuth Gmail pool limit")
				return
			}
		}
		if err := h.Store.SetUserMaxLinkedGmails(r.Context(), targetID, *req.MaxLinkedGmails); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update gmail slot limit")
			return
		}
	} else if req.CanOAuthMigrate != nil {
		if *req.CanOAuthMigrate && targetUser.MaxLinkedGmails == 0 {
			if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 {
				if stats.GmailPoolAllocated+1 > stats.GmailPoolCap {
					writeError(w, http.StatusBadRequest, "100-user Google OAuth Gmail pool is full")
					return
				}
			}
		}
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
		// Auto-set default Moderator pool = Available Pool / 5 if not yet configured
		if role == "moderator" && targetUser.ModPoolLimitBytes == 0 && req.ModPoolLimitBytes == nil {
			defaultPool := int64(536870912000) // 500GB fallback if Drive stats unavailable
			if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && h.Drive != nil && h.Drive.IsConfigured() {
				if dq, dErr := h.Drive.GetDriveQuota(r.Context()); dErr == nil && dq != nil {
					stats.DriveLimitBytes = dq.Limit
					avail := h.computeAvailablePool(r.Context(), stats)
					if avail > 0 {
						defaultPool = avail / 5
					}
				}
			}
			_ = h.Store.UpdateModPoolLimit(r.Context(), targetID, defaultPool)
		}
	}

	if req.ContactPhone != nil || req.Notes != nil || req.NextPaymentAt != nil || req.BillingStatus != nil {
		if req.BillingStatus != nil && *req.BillingStatus != "free" && *req.BillingStatus != "active" {
			writeError(w, http.StatusBadRequest, "billing_status can only be set to free or active; overdue/suspension is auto-calculated")
			return
		}
		if err := h.Store.UpdateUserDetails(r.Context(), targetID, req.ContactPhone, req.Notes, req.NextPaymentAt, req.BillingStatus); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update user details")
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
		if avail, ok := h.maxAllowedPool(r.Context()); ok {
			maxQuota := targetUser.StorageQuotaBytes + avail
			if *req.StorageQuotaBytes > maxQuota {
				writeError(w, http.StatusBadRequest, "storage quota exceeds available Master Drive pool")
				return
			}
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
	h.Hub.Broadcast("user_updated")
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

// ListInvites returns active invite codes (moderators only see their own invites).
func (h *AdminHandler) ListInvites(w http.ResponseWriter, r *http.Request) {
	var filter *string
	if RoleFromContext(r.Context()) == "moderator" {
		uid, _ := UserIDFromContext(r.Context())
		filter = &uid
	}
	invites, err := h.Store.ListInvites(r.Context(), filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list invites")
		return
	}
	if invites == nil {
		invites = []db.InviteRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

// RevokeInvite deletes an unused invite code (and refunds moderator pool if applicable).
func (h *AdminHandler) RevokeInvite(w http.ResponseWriter, r *http.Request) {
	code := chi.URLParam(r, "code")
	var filter *string
	if RoleFromContext(r.Context()) == "moderator" {
		uid, _ := UserIDFromContext(r.Context())
		filter = &uid
	}
	err := h.Store.DeleteInvite(r.Context(), code, filter)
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

type markPaidRequest struct {
	Days      int    `json:"days"`
	AmountBDT int    `json:"amount_bdt"`
	TrxID     string `json:"trx_id"`
}

// MarkUserPaid extends a user's subscription by N days (default 30) and reactivates their account.
func (h *AdminHandler) MarkUserPaid(w http.ResponseWriter, r *http.Request) {
	targetID := chi.URLParam(r, "id")
	var req markPaidRequest
	_ = decodeJSON(r, &req)
	days := req.Days
	if days <= 0 {
		days = 30
	}
	if err := h.Store.MarkUserPaid(r.Context(), targetID, days); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to mark user paid")
		return
	}
	_ = h.Store.RecordManualPayment(r.Context(), targetID, days, req.AmountBDT, strings.TrimSpace(req.TrxID))
	h.Hub.Broadcast("payment_updated")
	updated, _ := h.Store.GetUserByID(r.Context(), targetID)
	writeJSON(w, http.StatusOK, updated)
}

// ListNotifications returns the authenticated user's notifications.
func (h *AdminHandler) ListNotifications(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	list, err := h.Store.ListNotifications(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load notifications")
		return
	}
	if list == nil {
		list = []db.NotificationRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notifications": list})
}

// MarkNotificationRead marks a single notification as read.
func (h *AdminHandler) MarkNotificationRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	id := chi.URLParam(r, "id")
	_ = h.Store.MarkNotificationRead(r.Context(), id, uid)
	writeJSON(w, http.StatusOK, map[string]string{"status": "read"})
}

// MarkAllNotificationsRead marks all notifications for the current user as read.
func (h *AdminHandler) MarkAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	_ = h.Store.MarkAllNotificationsRead(r.Context(), uid)
	writeJSON(w, http.StatusOK, map[string]string{"status": "all_read"})
}
