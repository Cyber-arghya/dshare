package handlers

import (
	"errors"
	"io"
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

type createAlbumShareRequest struct {
	Title     string     `json:"title"`
	FileIDs   []string   `json:"file_ids"`
	Password  string     `json:"password"`
	ExpiresAt *time.Time `json:"expires_at"`
}

// CreateAlbumShare generates a shareable album link for multiple user-owned files.
func (h *ShareHandler) CreateAlbumShare(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req createAlbumShareRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if len(req.FileIDs) == 0 {
		writeError(w, http.StatusBadRequest, "at least one file_id is required")
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "Shared Album"
	}

	verifiedIDs := make([]string, 0, len(req.FileIDs))
	for _, fid := range req.FileIDs {
		rec, err := h.Store.GetFileByID(r.Context(), strings.TrimSpace(fid), uid)
		if err != nil || rec.IsFolder {
			writeError(w, http.StatusNotFound, "one or more selected files were not found")
			return
		}
		verifiedIDs = append(verifiedIDs, rec.ID)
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
		writeError(w, http.StatusInternalServerError, "failed to generate album token")
		return
	}

	album, err := h.Store.CreateSharedAlbum(r.Context(), db.SharedAlbum{
		UserID:       uid,
		Title:        title,
		ShortToken:   shortToken,
		PasswordHash: pwHash,
		ExpiresAt:    req.ExpiresAt,
		FileIDs:      verifiedIDs,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create shared album")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"id":                 album.ID,
		"short_token":        album.ShortToken,
		"title":              album.Title,
		"password_protected": album.PasswordHash != nil,
		"expires_at":         album.ExpiresAt,
	})
}

func (h *ShareHandler) verifyAlbumAccess(r *http.Request, token string) (*db.SharedAlbumWithFiles, int, string) {
	item, err := h.Store.GetSharedAlbumByToken(r.Context(), token)
	if errors.Is(err, db.ErrNotFound) {
		return nil, http.StatusNotFound, "shared album not found"
	}
	if err != nil {
		return nil, http.StatusInternalServerError, "failed to load shared album"
	}
	if item.Album.ExpiresAt != nil && time.Now().UTC().After(*item.Album.ExpiresAt) {
		return nil, http.StatusGone, "shared album has expired"
	}
	if item.Album.PasswordHash != nil {
		pw := r.Header.Get("X-Share-Password")
		if pw == "" {
			pw = r.URL.Query().Get("password")
		}
		ok, err := security.VerifyPassword(pw, *item.Album.PasswordHash)
		if err != nil || !ok {
			return nil, http.StatusUnauthorized, "invalid album password"
		}
	}
	return item, http.StatusOK, ""
}

// GetAlbumInfo returns album metadata and file list (requires password header/query if protected).
func (h *ShareHandler) GetAlbumInfo(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	item, err := h.Store.GetSharedAlbumByToken(r.Context(), token)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "shared album not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load shared album")
		return
	}
	if item.Album.ExpiresAt != nil && time.Now().UTC().After(*item.Album.ExpiresAt) {
		writeError(w, http.StatusGone, "shared album has expired")
		return
	}

	if item.Album.PasswordHash != nil {
		pw := r.Header.Get("X-Share-Password")
		if pw == "" {
			pw = r.URL.Query().Get("password")
		}
		ok, err := security.VerifyPassword(pw, *item.Album.PasswordHash)
		if err != nil || !ok {
			writeJSON(w, http.StatusOK, map[string]any{
				"title":              item.Album.Title,
				"password_protected": true,
				"locked":             true,
				"expires_at":         item.Album.ExpiresAt,
				"files":              []any{},
			})
			return
		}
	}

	type publicAlbumFile struct {
		ID        string     `json:"id"`
		Name      string     `json:"name"`
		MimeType  string     `json:"mime_type"`
		SizeBytes int64      `json:"size_bytes"`
		TakenAt   *time.Time `json:"taken_at,omitempty"`
	}
	out := make([]publicAlbumFile, 0, len(item.Files))
	for _, f := range item.Files {
		t := f.TakenAt
		if t == nil {
			c := f.CreatedAt
			t = &c
		}
		out = append(out, publicAlbumFile{
			ID:        f.ID,
			Name:      f.Name,
			MimeType:  f.MimeType,
			SizeBytes: f.SizeBytes,
			TakenAt:   t,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"title":              item.Album.Title,
		"password_protected": item.Album.PasswordHash != nil,
		"locked":             false,
		"expires_at":         item.Album.ExpiresAt,
		"files":              out,
	})
}

// DownloadAlbumFile streams a specific file inside a shared album.
func (h *ShareHandler) DownloadAlbumFile(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	fileID := chi.URLParam(r, "file_id")
	album, statusCode, errMsg := h.verifyAlbumAccess(r, token)
	if statusCode != http.StatusOK {
		writeError(w, statusCode, errMsg)
		return
	}

	for _, f := range album.Files {
		if f.ID == fileID {
			resp, err := h.Drive.OpenDownloadStream(r.Context(), f.DriveFileID, r.Header.Get("Range"))
			if err != nil {
				writeError(w, http.StatusBadGateway, "failed to stream file")
				return
			}
			defer resp.Body.Close()
			streamDriveResponse(w, resp, f.Name, f.MimeType)
			return
		}
	}
	writeError(w, http.StatusNotFound, "file not found in album")
}

// ThumbnailAlbumFile proxies a thumbnail for a file inside a shared album.
func (h *ShareHandler) ThumbnailAlbumFile(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	fileID := chi.URLParam(r, "file_id")
	album, statusCode, errMsg := h.verifyAlbumAccess(r, token)
	if statusCode != http.StatusOK {
		writeError(w, statusCode, errMsg)
		return
	}

	for _, f := range album.Files {
		if f.ID == fileID {
			resp, err := h.Drive.OpenThumbnailStream(r.Context(), f.DriveFileID)
			if err != nil || resp.StatusCode != http.StatusOK {
				if resp != nil {
					resp.Body.Close()
				}
				writeError(w, http.StatusNotFound, "thumbnail unavailable")
				return
			}
			defer resp.Body.Close()
			if ct := resp.Header.Get("Content-Type"); ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			w.Header().Set("Cache-Control", "public, max-age=300")
			w.WriteHeader(http.StatusOK)
			_, _ = io.Copy(w, resp.Body)
			return
		}
	}
	writeError(w, http.StatusNotFound, "file not found in album")
}
