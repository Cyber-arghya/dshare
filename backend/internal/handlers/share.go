package handlers

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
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
	Pool  *gdrive.MasterDrivePool
}

func (h *ShareHandler) driveFor(masterDriveID int) gdrive.DriveClient {
	if h.Pool != nil {
		if c := h.Pool.DriveFor(masterDriveID); c != nil {
			return c
		}
	}
	return h.Drive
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

	resp, err := h.driveFor(item.MasterDriveID).OpenDownloadStream(r.Context(), item.DriveFileID, r.Header.Get("Range"))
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
			resp, err := h.driveFor(f.MasterDriveID).OpenDownloadStream(r.Context(), f.DriveFileID, r.Header.Get("Range"))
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
			resp, err := h.driveFor(f.MasterDriveID).OpenThumbnailStream(r.Context(), f.DriveFileID)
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

// ListMyAlbums returns all albums created by the authenticated user.
func (h *ShareHandler) ListMyAlbums(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	albums, err := h.Store.ListUserSharedAlbums(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list albums")
		return
	}
	if albums == nil {
		albums = []db.SharedAlbumItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"albums": albums})
}

type updateAlbumRequest struct {
	Title   string   `json:"title"`
	FileIDs []string `json:"file_ids"`
}

// UpdateAlbum renames an album or updates its included files.
func (h *ShareHandler) UpdateAlbum(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	albumID := chi.URLParam(r, "id")
	var req updateAlbumRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "Shared Album"
	}
	if req.FileIDs == nil {
		req.FileIDs = []string{}
	}
	if err := h.Store.UpdateSharedAlbum(r.Context(), albumID, uid, title, req.FileIDs); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "album not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update album")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

// RevokeAlbum deletes/revokes an album share link owned by the user.
func (h *ShareHandler) RevokeAlbum(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	albumID := chi.URLParam(r, "id")
	if err := h.Store.DeleteSharedAlbum(r.Context(), albumID, uid); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "album not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to revoke album")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

// DownloadAlbumZip streams the entire album (or selected ?ids=...) as a ZIP archive.
func (h *ShareHandler) DownloadAlbumZip(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	album, statusCode, errMsg := h.verifyAlbumAccess(r, token)
	if statusCode != http.StatusOK {
		writeError(w, statusCode, errMsg)
		return
	}

	rawIDs := strings.TrimSpace(r.URL.Query().Get("ids"))
	selected := make(map[string]struct{})
	if rawIDs != "" {
		for _, part := range strings.Split(rawIDs, ",") {
			if id := strings.TrimSpace(part); id != "" {
				selected[id] = struct{}{}
			}
		}
	}

	var filesToZip []db.FileRecord
	for _, f := range album.Files {
		if len(selected) > 0 {
			if _, ok := selected[f.ID]; !ok {
				continue
			}
		}
		filesToZip = append(filesToZip, f)
	}
	if len(filesToZip) == 0 {
		writeError(w, http.StatusNotFound, "no matching files to download")
		return
	}

	safeName := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		if r == ' ' {
			return '-'
		}
		return -1
	}, album.Album.Title)
	if safeName == "" {
		safeName = "dshare-album"
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.zip"`, safeName))
	w.WriteHeader(http.StatusOK)

	zw := zip.NewWriter(w)
	defer zw.Close()

	usedNames := make(map[string]int)
	for _, f := range filesToZip {
		resp, err := h.driveFor(f.MasterDriveID).OpenDownloadStream(r.Context(), f.DriveFileID, "")
		if err != nil {
			continue
		}
		name := filepath.Base(f.Name)
		if count, exists := usedNames[name]; exists {
			ext := filepath.Ext(name)
			stem := strings.TrimSuffix(name, ext)
			name = fmt.Sprintf("%s-%d%s", stem, count+1, ext)
			usedNames[filepath.Base(f.Name)] = count + 1
		} else {
			usedNames[name] = 1
		}

		header := &zip.FileHeader{
			Name:   name,
			Method: zip.Store, // Zero extra CPU for already-compressed photos/videos
		}
		header.Modified = f.CreatedAt
		entryWriter, err := zw.CreateHeader(header)
		if err == nil {
			_, _ = io.Copy(entryWriter, resp.Body)
		}
		resp.Body.Close()
	}
}

type importAlbumRequest struct {
	Password string   `json:"password"`
	FileIDs  []string `json:"file_ids"`
}

// ImportAlbumToVault copies a shared album's photos/videos directly into the authenticated user's Dshare Vault.
func (h *ShareHandler) ImportAlbumToVault(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	token := chi.URLParam(r, "token")

	var req importAlbumRequest
	_ = decodeJSON(r, &req)
	if req.Password != "" && r.Header.Get("X-Share-Password") == "" {
		r.Header.Set("X-Share-Password", req.Password)
	}

	album, statusCode, errMsg := h.verifyAlbumAccess(r, token)
	if statusCode != http.StatusOK {
		writeError(w, statusCode, errMsg)
		return
	}

	selected := make(map[string]struct{}, len(req.FileIDs))
	for _, id := range req.FileIDs {
		if id != "" {
			selected[id] = struct{}{}
		}
	}

	var toCopy []db.FileRecord
	var totalBytes int64
	for _, f := range album.Files {
		if len(selected) > 0 {
			if _, ok := selected[f.ID]; !ok {
				continue
			}
		}
		toCopy = append(toCopy, f)
		totalBytes += f.SizeBytes
	}
	if len(toCopy) == 0 {
		writeError(w, http.StatusBadRequest, "no files selected to import")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if user.StorageUsedBytes+totalBytes > user.StorageQuotaBytes {
		writeError(w, http.StatusInsufficientStorage, "insufficient storage quota")
		return
	}

	folderName := strings.TrimSpace(album.Album.Title)
	if folderName == "" {
		folderName = "Imported Album"
	}
	newDriveFolderID, err := h.Drive.CreateFolder(r.Context(), folderName, user.DriveRootFolderID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to create destination folder")
		return
	}
	dbFolder, err := h.Store.CreateFolderRecord(r.Context(), uid, nil, newDriveFolderID, folderName)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save destination folder")
		return
	}

	importedCount := 0
	for _, f := range toCopy {
		newDriveID, err := h.Drive.CopyFile(r.Context(), f.DriveFileID, f.Name, newDriveFolderID)
		if err != nil {
			continue
		}
		isMedia := strings.HasPrefix(strings.ToLower(f.MimeType), "image/") ||
			strings.HasPrefix(strings.ToLower(f.MimeType), "video/")
		if _, err := h.Store.InsertFileAndIncrementUsage(r.Context(), db.FileRecord{
			UserID:         uid,
			ParentFolderID: &dbFolder.ID,
			DriveFileID:    newDriveID,
			Name:           f.Name,
			MimeType:       f.MimeType,
			SizeBytes:      f.SizeBytes,
			FileHash:       f.FileHash,
			IsPhoto:        isMedia,
			TakenAt:        f.TakenAt,
		}); err == nil {
			importedCount++
		}
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"status":         "imported",
		"folder_id":      dbFolder.ID,
		"folder_name":    folderName,
		"imported_count": importedCount,
	})
}
