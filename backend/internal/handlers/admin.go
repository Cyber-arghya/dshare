package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/backup"
	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// AdminHandler provides multi-user management, quota control, and system stats.
type AdminHandler struct {
	Store               db.Store
	Drive               gdrive.DriveClient
	Pool                *gdrive.MasterDrivePool
	Hub                 *EventHub
	DatabaseURL         string
	R2                  backup.R2Config
	DefaultClientID     string
	DefaultClientSecret string
}

type updateUserRequest struct {
	StorageQuotaBytes *int64     `json:"storage_quota_bytes"`
	IsActive          *bool      `json:"is_active"`
	Role              *string    `json:"role"`
	CanOAuthMigrate   *bool      `json:"can_oauth_migrate"`
	MaxLinkedGmails   *int       `json:"max_linked_gmails"`
	ModPoolLimitBytes *int64     `json:"mod_pool_limit_bytes"`
	ContactPhone      *string    `json:"contact_phone"`
	SocialLink        *string    `json:"social_link"`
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
	var dq *gdrive.DriveQuota
	if h.Pool != nil {
		dq, _ = h.Pool.CombinedQuota(ctx)
	}
	if dq == nil && h.Drive != nil && h.Drive.IsConfigured() {
		dq, _ = h.Drive.GetDriveQuota(ctx)
	}
	if dq == nil || dq.Limit <= 0 {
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
	var dq *gdrive.DriveQuota
	if h.Pool != nil {
		dq, _ = h.Pool.CombinedQuota(r.Context())
	}
	if dq == nil && h.Drive != nil && h.Drive.IsConfigured() {
		dq, _ = h.Drive.GetDriveQuota(r.Context())
	}
	if dq != nil {
		stats.DriveLimitBytes = dq.Limit
		stats.DriveUsedBytes = dq.Usage
		if dq.Limit > dq.Usage {
			stats.DriveFreeBytes = dq.Limit - dq.Usage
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

	if req.MaxLinkedGmails != nil && targetUser.Role != "admin" {
		if *req.MaxLinkedGmails < 0 {
			writeError(w, http.StatusBadRequest, "max_linked_gmails cannot be negative")
			return
		}
		if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 {
			currentUnlinked := targetUser.MaxLinkedGmails - targetUser.LinkedGmailsCount
			if currentUnlinked < 0 {
				currentUnlinked = 0
			}
			requestedUnlinked := *req.MaxLinkedGmails - targetUser.LinkedGmailsCount
			if requestedUnlinked < 0 {
				requestedUnlinked = 0
			}
			maxAllowed := targetUser.LinkedGmailsCount + stats.GmailPoolRemaining + currentUnlinked
			if requestedUnlinked > stats.GmailPoolRemaining+currentUnlinked {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("Cannot allocate %d Gmail slots: only %d slots available in active OAuth project (%d/%d used). Add a new OAuth Project in Coupons & bKash.", *req.MaxLinkedGmails, maxAllowed, stats.GmailPoolUsed, stats.GmailPoolCap))
				return
			}
		}
		if err := h.Store.SetUserMaxLinkedGmails(r.Context(), targetID, *req.MaxLinkedGmails); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update gmail slot limit")
			return
		}
	} else if req.CanOAuthMigrate != nil && targetUser.Role != "admin" {
		if *req.CanOAuthMigrate && targetUser.MaxLinkedGmails == 0 {
			if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 {
				if stats.GmailPoolRemaining < 1 {
					writeError(w, http.StatusBadRequest, fmt.Sprintf("Cannot enable Gmail OAuth: 0 slots available in active OAuth project (%d/%d used). Add & activate a new OAuth Project in Admin -> Coupons & bKash.", stats.GmailPoolUsed, stats.GmailPoolCap))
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

	if req.ContactPhone != nil || req.SocialLink != nil || req.Notes != nil || req.NextPaymentAt != nil || req.BillingStatus != nil {
		if req.BillingStatus != nil && *req.BillingStatus != "free" && *req.BillingStatus != "active" {
			writeError(w, http.StatusBadRequest, "billing_status can only be set to free or active; overdue/suspension is auto-calculated")
			return
		}
		if req.SocialLink != nil {
			trimmed := strings.TrimSpace(*req.SocialLink)
			if trimmed != "" && !strings.HasPrefix(trimmed, "http://") && !strings.HasPrefix(trimmed, "https://") {
				trimmed = "https://" + trimmed
			}
			req.SocialLink = &trimmed
		}
		if err := h.Store.UpdateUserDetails(r.Context(), targetID, req.ContactPhone, req.SocialLink, req.Notes, req.NextPaymentAt, req.BillingStatus); err != nil {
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

// MarkUserPaid extends access days and/or credits wallet balance for offline payments.
func (h *AdminHandler) MarkUserPaid(w http.ResponseWriter, r *http.Request) {
	targetID := chi.URLParam(r, "id")
	var req markPaidRequest
	_ = decodeJSON(r, &req)
	days := req.Days
	if days < 0 {
		days = 0
	}
	amt := req.AmountBDT
	if amt < 0 {
		amt = 0
	}
	if days == 0 && amt == 0 {
		writeError(w, http.StatusBadRequest, "provide days > 0 or amount_bdt > 0")
		return
	}
	if err := h.Store.CreditUserOffline(r.Context(), targetID, days, amt, strings.TrimSpace(req.TrxID)); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "user not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to apply offline credit")
		return
	}
	var msgParts []string
	if days > 0 {
		msgParts = append(msgParts, fmt.Sprintf("+%d access days", days))
	}
	if amt > 0 {
		msgParts = append(msgParts, fmt.Sprintf("৳%d BDT credited", amt))
	}
	_ = h.Store.NotifyUser(r.Context(), targetID, "offline_credit", "Account Credited by Admin", strings.Join(msgParts, " & ")+" applied to your account.", "open_billing", targetID)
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

// ListOAuthApps returns all configured Google OAuth migration projects and their 100-user cap usage.
func (h *AdminHandler) ListOAuthApps(w http.ResponseWriter, r *http.Request) {
	apps, err := h.Store.ListOAuthApps(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list oauth apps")
		return
	}
	if apps == nil {
		apps = []db.OAuthAppRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"oauth_apps": apps})
}

type createOAuthAppRequest struct {
	Name            string `json:"name"`
	ClientID        string `json:"client_id"`
	ClientSecret    string `json:"client_secret"`
	CapLimit        int    `json:"cap_limit"`
	PriorUsedOffset int    `json:"prior_used_offset"`
	Activate        bool   `json:"activate"`
}

// CreateOAuthApp registers a new Google Cloud OAuth project for zero-downtime 100-user cap rotation.
func (h *AdminHandler) CreateOAuthApp(w http.ResponseWriter, r *http.Request) {
	var req createOAuthAppRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	cid := strings.TrimSpace(req.ClientID)
	csec := strings.TrimSpace(req.ClientSecret)
	if name == "" || cid == "" || csec == "" {
		writeError(w, http.StatusBadRequest, "name, client_id, and client_secret are required")
		return
	}
	capLimit := req.CapLimit
	if capLimit <= 0 {
		capLimit = 100
	}
	prior := req.PriorUsedOffset
	if prior < 0 {
		prior = 0
	}
	app, err := h.Store.CreateOAuthApp(r.Context(), name, cid, csec, capLimit, prior, req.Activate)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create oauth app")
		return
	}
	h.Hub.Broadcast("stats_updated")
	writeJSON(w, http.StatusCreated, map[string]any{"oauth_app": app})
}

// ActivateOAuthApp switches the active Google OAuth project for new Gmail connections.
func (h *AdminHandler) ActivateOAuthApp(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.Store.ActivateOAuthApp(r.Context(), id); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "oauth app not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to activate oauth app")
		return
	}
	h.Hub.Broadcast("stats_updated")
	writeJSON(w, http.StatusOK, map[string]string{"status": "activated"})
}

type updateOAuthAppRequest struct {
	CapLimit        int `json:"cap_limit"`
	PriorUsedOffset int `json:"prior_used_offset"`
}

// UpdateOAuthApp updates cap_limit and prior_used_offset (e.g. syncing Google Console's lifetime counter).
func (h *AdminHandler) UpdateOAuthApp(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req updateOAuthAppRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	capLimit := req.CapLimit
	if capLimit <= 0 {
		capLimit = 100
	}
	prior := req.PriorUsedOffset
	if prior < 0 {
		prior = 0
	}
	if err := h.Store.UpdateOAuthApp(r.Context(), id, capLimit, prior); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update oauth app")
		return
	}
	h.Hub.Broadcast("stats_updated")
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

// RequestMyData allows any user to request a full Google Drive export link from the 5TB Vault Owner.
func (h *AdminHandler) RequestMyData(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if latest, lErr := h.Store.GetUserLatestDataExportRequest(r.Context(), uid); lErr == nil && latest != nil && latest.Status == "pending" {
		writeJSON(w, http.StatusOK, map[string]any{"request": latest})
		return
	}
	reqRec, err := h.Store.CreateDataExportRequest(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create export request")
		return
	}
	_ = h.Store.NotifyAdmins(r.Context(), "data_export", "Urgent: Data Export Request", fmt.Sprintf("%s (%s) requested a full vault download link.", user.Email, user.UIDCode), "view_exports", reqRec.ID)
	h.Hub.Broadcast("export_requested")
	writeJSON(w, http.StatusCreated, map[string]any{"request": reqRec})
}

// GetMyExportStatus returns the current user's latest "Request My Data" status and link if ready.
func (h *AdminHandler) GetMyExportStatus(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	reqRec, err := h.Store.GetUserLatestDataExportRequest(r.Context(), uid)
	if errors.Is(err, db.ErrNotFound) {
		writeJSON(w, http.StatusOK, map[string]any{"request": nil})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load export status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"request": reqRec})
}

// ListDataExportRequests returns all user data export requests for Admin.
func (h *AdminHandler) ListDataExportRequests(w http.ResponseWriter, r *http.Request) {
	list, err := h.Store.ListDataExportRequests(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list export requests")
		return
	}
	if list == nil {
		list = []db.DataExportRequestRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": list})
}

type fulfillExportRequest struct {
	DriveURL string `json:"drive_url"`
}

// FulfillDataExportRequest shares the user's isolated Master Drive folder (or attaches a custom URL) and notifies the user.
func (h *AdminHandler) FulfillDataExportRequest(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req fulfillExportRequest
	_ = decodeJSON(r, &req)

	list, err := h.Store.ListDataExportRequests(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load export requests")
		return
	}
	var target *db.DataExportRequestRecord
	for i := range list {
		if list[i].ID == id {
			target = &list[i]
			break
		}
	}
	if target == nil {
		writeError(w, http.StatusNotFound, "export request not found")
		return
	}

	driveURL := strings.TrimSpace(req.DriveURL)
	permID := ""
	if driveURL == "" {
		if h.Drive == nil || !h.Drive.IsConfigured() {
			writeError(w, http.StatusPreconditionFailed, "Master Google Drive is not configured")
			return
		}
		uURL, pID, sErr := h.Drive.ShareFolderAnyoneReadOnly(r.Context(), target.FolderID)
		if sErr != nil {
			writeError(w, http.StatusBadGateway, "failed to share user Drive folder: "+sErr.Error())
			return
		}
		driveURL = uURL
		permID = pID
	}

	updated, err := h.Store.FulfillDataExportRequest(r.Context(), id, driveURL, permID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save export link")
		return
	}
	_ = h.Store.NotifyUser(r.Context(), target.UserID, "data_export_ready", "Your Data Export is Ready", "Admin shared your Google Drive export link. Open Import / Export to download.", "open_import", id)
	h.Hub.Broadcast("export_updated")
	writeJSON(w, http.StatusOK, map[string]any{"request": updated})
}

// RejectDataExportRequest marks a pending export request as rejected.
func (h *AdminHandler) RejectDataExportRequest(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	updated, err := h.Store.RejectDataExportRequest(r.Context(), id)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "export request not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to reject export request")
		return
	}
	h.Hub.Broadcast("export_updated")
	writeJSON(w, http.StatusOK, map[string]any{"request": updated})
}

// DeleteDataExportRequest removes an export request entry from history.
func (h *AdminHandler) DeleteDataExportRequest(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.Store.DeleteDataExportRequest(r.Context(), id); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "export request not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete export request")
		return
	}
	h.Hub.Broadcast("export_updated")
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// RevokeDataExportRequest revokes the shared Google Drive permission and clears the export link.
func (h *AdminHandler) RevokeDataExportRequest(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	list, err := h.Store.ListDataExportRequests(r.Context())
	if err == nil {
		for _, item := range list {
			if item.ID == id && item.PermissionID != nil && *item.PermissionID != "" && h.Drive != nil && h.Drive.IsConfigured() {
				_ = h.Drive.RevokePermission(r.Context(), item.FolderID, *item.PermissionID)
				break
			}
		}
	}
	updated, err := h.Store.RevokeDataExportRequest(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke export link")
		return
	}
	h.Hub.Broadcast("export_updated")
	writeJSON(w, http.StatusOK, map[string]any{"request": updated})
}

// GetBackupStatus returns Cloudflare R2 backup configuration status and last backup metadata.
func (h *AdminHandler) GetBackupStatus(w http.ResponseWriter, r *http.Request) {
	lastAt, _ := h.Store.GetSetting(r.Context(), "last_r2_backup_at")
	lastDate, _ := h.Store.GetSetting(r.Context(), "last_r2_backup_date")
	lastBytes, _ := h.Store.GetSetting(r.Context(), "last_r2_backup_bytes")
	lastErr, _ := h.Store.GetSetting(r.Context(), "last_r2_backup_error")
	writeJSON(w, http.StatusOK, map[string]any{
		"r2_configured":     h.R2.IsConfigured(),
		"r2_bucket":         h.R2.Bucket,
		"last_backup_at":    lastAt,
		"last_backup_date":  lastDate,
		"last_backup_bytes": lastBytes,
		"last_backup_error": lastErr,
	})
}

// TriggerR2Backup manually triggers an immediate pg_dump -> gzip -> Cloudflare R2 upload.
func (h *AdminHandler) TriggerR2Backup(w http.ResponseWriter, r *http.Request) {
	sizeBytes, err := backup.RunDailyBackupIfDue(r.Context(), h.R2, h.DatabaseURL, h.Store, true)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":     "uploaded",
		"size_bytes": sizeBytes,
	})
}

// DownloadBackup streams a fresh gzipped PostgreSQL dump directly to the Admin's browser.
func (h *AdminHandler) DownloadBackup(w http.ResponseWriter, r *http.Request) {
	gzBytes, err := backup.DumpDatabaseGzip(r.Context(), h.DatabaseURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	filename := fmt.Sprintf("dshare-backup-%s.sql.gz", time.Now().UTC().Format("2006-01-02"))
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(gzBytes)
}

func (h *AdminHandler) resolveMasterOAuthCreds(ctx context.Context, reqClientID, reqClientSecret string) (string, string) {
	cid := strings.TrimSpace(reqClientID)
	csec := strings.TrimSpace(reqClientSecret)
	if cid == "" {
		cid = strings.TrimSpace(h.DefaultClientID)
	}
	if csec == "" {
		csec = strings.TrimSpace(h.DefaultClientSecret)
	}
	if cid == "" {
		cid, _ = h.Store.GetSetting(ctx, "google_client_id")
	}
	if csec == "" {
		csec, _ = h.Store.GetSetting(ctx, "google_client_secret")
	}
	return cid, csec
}

// ListMasterDrives returns all Master Drives in the pool with live Google Drive capacity metrics.
func (h *AdminHandler) ListMasterDrives(w http.ResponseWriter, r *http.Request) {
	drives, err := h.Store.ListMasterDrives(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list master drives")
		return
	}
	_, perDrive := h.Pool.CombinedQuota(r.Context())
	type masterDriveView struct {
		db.MasterDrive
		DriveLimitBytes int64 `json:"drive_limit_bytes"`
		DriveUsedBytes  int64 `json:"drive_used_bytes"`
	}
	out := make([]masterDriveView, 0, len(drives))
	for _, d := range drives {
		v := masterDriveView{MasterDrive: d}
		if dq, ok := perDrive[d.ID]; ok && dq != nil {
			v.DriveLimitBytes = dq.Limit
			v.DriveUsedBytes = dq.Usage
		}
		out = append(out, v)
	}
	cid, _ := h.resolveMasterOAuthCreds(r.Context(), "", "")
	writeJSON(w, http.StatusOK, map[string]any{
		"drives":            out,
		"has_default_oauth": cid != "",
	})
}

// MasterDriveAuthURL constructs an OAuth2 consent URL for connecting an additional Master Drive.
func (h *AdminHandler) MasterDriveAuthURL(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientID    string `json:"client_id"`
		RedirectURI string `json:"redirect_uri"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	cid, _ := h.resolveMasterOAuthCreds(r.Context(), req.ClientID, "")
	if cid == "" {
		writeError(w, http.StatusBadRequest, "google client_id is not configured")
		return
	}
	redirectURI := strings.TrimSpace(req.RedirectURI)
	if redirectURI == "" {
		redirectURI = "http://localhost:8080/migrate/google/callback"
	}
	params := url.Values{}
	params.Set("client_id", cid)
	params.Set("redirect_uri", redirectURI)
	params.Set("response_type", "code")
	params.Set("scope", "https://www.googleapis.com/auth/drive")
	params.Set("access_type", "offline")
	params.Set("prompt", "consent")
	writeJSON(w, http.StatusOK, map[string]string{
		"auth_url": "https://accounts.google.com/o/oauth2/v2/auth?" + params.Encode(),
	})
}

// CreateMasterDrive exchanges an OAuth code, auto-creates PrivateCloud_Users, checks capacity, and registers the Drive.
func (h *AdminHandler) CreateMasterDrive(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Label          string `json:"label"`
		Email          string `json:"email"`
		ClientID       string `json:"client_id"`
		ClientSecret   string `json:"client_secret"`
		AuthCode       string `json:"auth_code"`
		RedirectURI    string `json:"redirect_uri"`
		SetWriteTarget bool   `json:"set_write_target"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	cid, csec := h.resolveMasterOAuthCreds(r.Context(), req.ClientID, req.ClientSecret)
	code := strings.TrimSpace(req.AuthCode)
	if cid == "" || csec == "" || code == "" {
		writeError(w, http.StatusBadRequest, "oauth client credentials and auth_code are required")
		return
	}
	redirectURI := strings.TrimSpace(req.RedirectURI)
	if redirectURI == "" {
		redirectURI = "http://localhost:8080/migrate/google/callback"
	}
	probe := gdrive.NewGoogleDriveManager(cid, csec, "")
	refreshTok, err := probe.ExchangeAuthCode(r.Context(), cid, csec, code, redirectURI)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	probe.Configure(cid, csec, refreshTok)
	rootFolderID, err := probe.FindOrCreateRootFolder(r.Context(), "PrivateCloud_Users")
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to provision PrivateCloud_Users on new master drive: "+err.Error())
		return
	}
	dq, _ := probe.GetDriveQuota(r.Context())
	label := strings.TrimSpace(req.Label)
	if label == "" {
		label = "Secondary Master Drive"
	}
	created, err := h.Store.CreateMasterDrive(r.Context(), db.MasterDrive{
		Label:        label,
		Email:        strings.TrimSpace(req.Email),
		ClientID:     cid,
		ClientSecret: csec,
		RefreshToken: refreshTok,
		RootFolderID: rootFolderID,
	}, req.SetWriteTarget)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save master drive")
		return
	}
	if h.Pool != nil {
		h.Pool.Register(created.ID, created.RootFolderID, created.IsWriteTarget, created.IsReadOnly, probe)
	}
	var limitBytes, usedBytes int64
	if dq != nil {
		limitBytes = dq.Limit
		usedBytes = dq.Usage
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"drive":             created,
		"drive_limit_bytes": limitBytes,
		"drive_used_bytes":  usedBytes,
	})
}

// UpdateMasterDrive updates label, active write target, or read-only flag on a Master Drive.
func (h *AdminHandler) UpdateMasterDrive(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid master drive id")
		return
	}
	var req struct {
		Label         *string `json:"label"`
		IsWriteTarget *bool   `json:"is_write_target"`
		IsReadOnly    *bool   `json:"is_readonly"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := h.Store.UpdateMasterDrive(r.Context(), id, req.Label, req.IsWriteTarget, req.IsReadOnly); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "master drive not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update master drive")
		return
	}
	if h.Pool != nil {
		if req.IsWriteTarget != nil && *req.IsWriteTarget {
			h.Pool.SetWriteTarget(id)
		}
		if req.IsReadOnly != nil {
			h.Pool.SetReadOnly(id, *req.IsReadOnly)
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

// DeleteMasterDrive removes an empty secondary Master Drive from the pool.
func (h *AdminHandler) DeleteMasterDrive(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid master drive id")
		return
	}
	if err := h.Store.DeleteMasterDrive(r.Context(), id); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if h.Pool != nil {
		h.Pool.Remove(id)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
