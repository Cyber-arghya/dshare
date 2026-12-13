package handlers

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// ShareHandler manages public/password-protected expiring file share links.
type ShareHandler struct {
	Store db.Store
	Drive gdrive.DriveClient
}

type createShareRequest struct {
	FileID    string     `json:"file_id"`
	Password  string     `json:"password"`
	ExpiresAt *time.Time `json:"expires_at"`
}

// CreateShareLink generates a short token link for a user-owned file.
func (h *ShareHandler) CreateShareLink(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req createShareRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(req.FileID) == "" {
		writeError(w, http.StatusBadRequest, "file_id is required")
		return
	}

	rec, err := h.Store.GetFileByID(r.Context(), strings.TrimSpace(req.FileID), uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	if rec.IsFolder {
		writeError(w, http.StatusBadRequest, "folder sharing is not supported yet")
		return
	}

	var pwHash *string
	if req.Password != "" {
		hashed, err := security.HashPassword(req.Password)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		pwHash = &hashed
	}

	shortToken, err := security.GenerateRandomHex(12)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate share token")
		return
	}

	link, err := h.Store.CreateShareLink(r.Context(), db.ShareLink{
		FileID:       rec.ID,
		UserID:       uid,
		ShortToken:   shortToken,
		PasswordHash: pwHash,
		ExpiresAt:    req.ExpiresAt,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create share link")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"id":                 link.ID,
		"short_token":        link.ShortToken,
		"password_protected": link.PasswordHash != nil,
		"expires_at":         link.ExpiresAt,
	})
}

// ListMyShares returns all active share links created by the authenticated user.
func (h *ShareHandler) ListMyShares(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	items, err := h.Store.ListUserShareLinks(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list share links")
		return
	}
	if items == nil {
		items = []db.ShareLinkItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": items})
}

// RevokeMyShare deletes a share link owned by the authenticated user.
func (h *ShareHandler) RevokeMyShare(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	shareID := chi.URLParam(r, "id")
	err := h.Store.DeleteShareLink(r.Context(), shareID, uid)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "share link not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to revoke share link")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

// GetShareInfo returns public metadata for a share token without exposing internal IDs.
func (h *ShareHandler) GetShareInfo(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	item, err := h.Store.GetShareLinkByToken(r.Context(), token)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "share link not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load share link")
		return
	}
	if item.Link.ExpiresAt != nil && time.Now().UTC().After(*item.Link.ExpiresAt) {
		writeError(w, http.StatusGone, "share link has expired")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"file_name":          item.FileName,
		"mime_type":          item.MimeType,
		"size_bytes":         item.SizeBytes,
		"password_protected": item.Link.PasswordHash != nil,
		"expires_at":         item.Link.ExpiresAt,
	})
}

// DownloadShareLink validates expiry and optional password, then streams the file from Google Drive.
func (h *ShareHandler) DownloadShareLink(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	item, err := h.Store.GetShareLinkByToken(r.Context(), token)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "share link not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load share link")
		return
	}
	if item.Link.ExpiresAt != nil && time.Now().UTC().After(*item.Link.ExpiresAt) {
		writeError(w, http.StatusGone, "share link has expired")
		return
	}

	if item.Link.PasswordHash != nil {
		pw := r.Header.Get("X-Share-Password")
		if pw == "" {
			pw = r.URL.Query().Get("password")
		}
		ok, err := security.VerifyPassword(pw, *item.Link.PasswordHash)
		if err != nil || !ok {
			writeError(w, http.StatusUnauthorized, "invalid share password")
			return
		}
	}

	resp, err := h.Drive.OpenDownloadStream(r.Context(), item.DriveFileID, r.Header.Get("Range"))
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to open download stream")
		return
	}
	defer resp.Body.Close()

	streamDriveResponse(w, resp, item.FileName, item.MimeType)
}
