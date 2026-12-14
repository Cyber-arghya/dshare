package handlers

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

// FileHandler manages isolated user files, folders, uploads, and downloads.
type FileHandler struct {
	Store     db.Store
	Drive     gdrive.DriveClient
	JWTSecret string
}

type createFolderRequest struct {
	Name           string  `json:"name"`
	ParentFolderID *string `json:"parent_folder_id"`
}

type moveFileRequest struct {
	ParentFolderID *string `json:"parent_folder_id"`
}

type renameFileRequest struct {
	Name string `json:"name"`
}

type starFileRequest struct {
	Starred bool `json:"starred"`
}

type uploadInitRequest struct {
	Name           string  `json:"name"`
	MimeType       string  `json:"mime_type"`
	SizeBytes      int64   `json:"size_bytes"`
	FileHash       string  `json:"file_hash"`
	ParentFolderID *string `json:"parent_folder_id"`
}

type uploadCompleteRequest struct {
	DriveFileID    string     `json:"drive_file_id"`
	Name           string     `json:"name"`
	MimeType       string     `json:"mime_type"`
	FileHash       string     `json:"file_hash"`
	ParentFolderID *string    `json:"parent_folder_id"`
	IsPhoto        bool       `json:"is_photo"`
	TakenAt        *time.Time `json:"taken_at"`
}

func (h *FileHandler) resolveParentDriveFolder(r *http.Request, user *db.User, parentFolderID *string) (string, error) {
	if parentFolderID == nil || strings.TrimSpace(*parentFolderID) == "" {
		return user.DriveRootFolderID, nil
	}
	return h.Store.GetFolderDriveID(r.Context(), strings.TrimSpace(*parentFolderID), user.ID)
}

// ListFiles returns files and folders inside the requested parent folder (or root).
func (h *FileHandler) ListFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var parentID *string
	if raw := strings.TrimSpace(r.URL.Query().Get("parent_folder_id")); raw != "" {
		// Verify folder ownership before listing.
		if _, err := h.Store.GetFolderDriveID(r.Context(), raw, uid); err != nil {
			writeError(w, http.StatusNotFound, "folder not found")
			return
		}
		parentID = &raw
	}

	items, err := h.Store.ListFiles(r.Context(), uid, parentID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list files")
		return
	}
	if items == nil {
		items = []db.FileRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

// CreateFolder creates a folder in Google Drive and records it in PostgreSQL.
func (h *FileHandler) CreateFolder(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req createFolderRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeError(w, http.StatusBadRequest, "folder name is required")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	parentDriveID, err := h.resolveParentDriveFolder(r, user, req.ParentFolderID)
	if err != nil {
		writeError(w, http.StatusNotFound, "parent folder not found")
		return
	}

	driveFolderID, err := h.Drive.CreateFolder(r.Context(), name, parentDriveID)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to create folder in drive")
		return
	}

	rec, err := h.Store.CreateFolderRecord(r.Context(), uid, req.ParentFolderID, driveFolderID, name)
	if err != nil {
		_ = h.Drive.DeleteFile(r.Context(), driveFolderID)
		writeError(w, http.StatusInternalServerError, "failed to save folder metadata")
		return
	}

	writeJSON(w, http.StatusCreated, rec)
}

// CheckHash checks if a file with the given SHA-256 hash already exists for the user.
func (h *FileHandler) CheckHash(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileHash := strings.TrimSpace(chi.URLParam(r, "hash"))
	if fileHash == "" {
		writeError(w, http.StatusBadRequest, "hash is required")
		return
	}

	rec, err := h.Store.FindFileByHash(r.Context(), uid, fileHash)
	if errors.Is(err, db.ErrNotFound) {
		writeJSON(w, http.StatusOK, map[string]any{"exists": false})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check hash")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"exists": true, "file_id": rec.ID})
}

// UploadInit checks quota + folder ownership and returns a direct Google Drive resumable upload URL.
func (h *FileHandler) UploadInit(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req uploadInitRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(req.Name) == "" || req.SizeBytes <= 0 {
		writeError(w, http.StatusBadRequest, "valid name and positive size_bytes are required")
		return
	}
	mimeType := strings.TrimSpace(req.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if user.StorageUsedBytes+req.SizeBytes > user.StorageQuotaBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "storage quota exceeded")
		return
	}

	parentDriveID, err := h.resolveParentDriveFolder(r, user, req.ParentFolderID)
	if err != nil {
		writeError(w, http.StatusNotFound, "parent folder not found")
		return
	}

	uploadURL, err := h.Drive.InitResumableUpload(
		r.Context(),
		strings.TrimSpace(req.Name),
		mimeType,
		req.SizeBytes,
		parentDriveID,
		r.Header.Get("Origin"),
	)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to initiate resumable upload")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"upload_url": uploadURL})
}

// UploadComplete verifies the uploaded file directly with Google Drive before committing metadata and quota.
func (h *FileHandler) UploadComplete(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req uploadCompleteRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if strings.TrimSpace(req.DriveFileID) == "" || strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "drive_file_id and name are required")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	expectedDriveParent, err := h.resolveParentDriveFolder(r, user, req.ParentFolderID)
	if err != nil {
		writeError(w, http.StatusNotFound, "parent folder not found")
		return
	}

	// Verify authoritative size and parent folder directly from Google Drive.
	meta, err := h.Drive.GetFileMetadata(r.Context(), strings.TrimSpace(req.DriveFileID))
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to verify uploaded file on drive")
		return
	}
	if !slices.Contains(meta.Parents, expectedDriveParent) {
		writeError(w, http.StatusForbidden, "uploaded file does not belong to target folder")
		return
	}
	if user.StorageUsedBytes+meta.Size > user.StorageQuotaBytes {
		_ = h.Drive.DeleteFile(r.Context(), meta.ID)
		writeError(w, http.StatusRequestEntityTooLarge, "storage quota exceeded")
		return
	}

	mimeType := strings.TrimSpace(req.MimeType)
	if mimeType == "" {
		mimeType = meta.MimeType
	}
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	var hashPtr *string
	if trimmed := strings.TrimSpace(req.FileHash); trimmed != "" {
		hashPtr = &trimmed
	}

	isPhoto := req.IsPhoto || strings.HasPrefix(strings.ToLower(mimeType), "image/") || strings.HasPrefix(strings.ToLower(mimeType), "video/")
	rec, err := h.Store.InsertFileAndIncrementUsage(r.Context(), db.FileRecord{
		UserID:         uid,
		ParentFolderID: req.ParentFolderID,
		DriveFileID:    meta.ID,
		Name:           strings.TrimSpace(req.Name),
		MimeType:       mimeType,
		SizeBytes:      meta.Size,
		FileHash:       hashPtr,
		IsPhoto:        isPhoto,
		TakenAt:        req.TakenAt,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to record file metadata")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{"status": "success", "file": rec})
}

// DownloadFile streams an owned file from Google Drive with HTTP Range support.
func (h *FileHandler) DownloadFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	if rec.IsFolder {
		writeError(w, http.StatusBadRequest, "cannot download a folder directly")
		return
	}

	resp, err := h.Drive.OpenDownloadStream(r.Context(), rec.DriveFileID, r.Header.Get("Range"))
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to open download stream")
		return
	}
	defer resp.Body.Close()

	streamDriveResponse(w, resp, rec.Name, rec.MimeType)
}

// MoveFile moves an owned file or folder into another owned folder (or root when parent_folder_id is null).
func (h *FileHandler) MoveFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	var req moveFileRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.ParentFolderID != nil && strings.TrimSpace(*req.ParentFolderID) == fileID {
		writeError(w, http.StatusBadRequest, "cannot move folder into itself")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}

	var normalizedParent *string
	if req.ParentFolderID != nil && strings.TrimSpace(*req.ParentFolderID) != "" {
		p := strings.TrimSpace(*req.ParentFolderID)
		normalizedParent = &p
	}

	newDriveParent, err := h.resolveParentDriveFolder(r, user, normalizedParent)
	if err != nil {
		writeError(w, http.StatusNotFound, "target folder not found")
		return
	}
	oldDriveParent, err := h.resolveParentDriveFolder(r, user, rec.ParentFolderID)
	if err != nil {
		oldDriveParent = user.DriveRootFolderID
	}

	if oldDriveParent != newDriveParent {
		if err := h.Drive.MoveFile(r.Context(), rec.DriveFileID, oldDriveParent, newDriveParent); err != nil {
			writeError(w, http.StatusBadGateway, "failed to move file in drive")
			return
		}
	}

	if err := h.Store.MoveFile(r.Context(), fileID, uid, normalizedParent); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update file parent")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "moved"})
}

// RenameFile renames an owned file or folder in both Google Drive and PostgreSQL.
func (h *FileHandler) RenameFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	var req renameFileRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	newName := strings.TrimSpace(req.Name)
	if newName == "" {
		writeError(w, http.StatusBadRequest, "name is required")
		return
	}

	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}

	if err := h.Drive.RenameFile(r.Context(), rec.DriveFileID, newName); err != nil {
		writeError(w, http.StatusBadGateway, "failed to rename file in drive")
		return
	}
	if err := h.Store.RenameFile(r.Context(), fileID, uid, newName); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update file name")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "renamed", "name": newName})
}

// ToggleStar marks or unmarks an owned file or folder as starred.
func (h *FileHandler) ToggleStar(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	var req starFileRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := h.Store.SetFileStarred(r.Context(), fileID, uid, req.Starred); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "file not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update star status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "updated", "is_starred": req.Starred})
}

// CopyFile duplicates an owned file into a target folder with automatic name-copy / name-copy-N deduplication.
func (h *FileHandler) CopyFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	var req moveFileRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	if rec.IsFolder {
		writeError(w, http.StatusBadRequest, "folder copying is not supported; use cut/move instead")
		return
	}
	if user.StorageUsedBytes+rec.SizeBytes > user.StorageQuotaBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "storage quota exceeded")
		return
	}

	var normalizedParent *string
	if req.ParentFolderID != nil && strings.TrimSpace(*req.ParentFolderID) != "" {
		p := strings.TrimSpace(*req.ParentFolderID)
		normalizedParent = &p
	}
	targetDriveParent, err := h.resolveParentDriveFolder(r, user, normalizedParent)
	if err != nil {
		writeError(w, http.StatusNotFound, "target folder not found")
		return
	}

	existing, err := h.Store.ListFiles(r.Context(), uid, normalizedParent)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to inspect target folder")
		return
	}
	uniqueName := makeCopyName(rec.Name, existing)

	newDriveID, err := h.Drive.CopyFile(r.Context(), rec.DriveFileID, uniqueName, targetDriveParent)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to copy file in drive")
		return
	}

	copied, err := h.Store.InsertFileAndIncrementUsage(r.Context(), db.FileRecord{
		UserID:         uid,
		ParentFolderID: normalizedParent,
		DriveFileID:    newDriveID,
		Name:           uniqueName,
		MimeType:       rec.MimeType,
		SizeBytes:      rec.SizeBytes,
		FileHash:       rec.FileHash,
		IsPhoto:        rec.IsPhoto,
	})
	if err != nil {
		_ = h.Drive.DeleteFile(r.Context(), newDriveID)
		writeError(w, http.StatusInternalServerError, "failed to record copied file")
		return
	}
	writeJSON(w, http.StatusCreated, copied)
}

func makeCopyName(original string, existing []db.FileRecord) string {
	taken := make(map[string]struct{}, len(existing))
	for _, f := range existing {
		taken[f.Name] = struct{}{}
	}
	if _, exists := taken[original]; !exists {
		return original
	}

	ext := filepath.Ext(original)
	base := strings.TrimSuffix(original, ext)
	candidate := base + "-copy" + ext
	if _, exists := taken[candidate]; !exists {
		return candidate
	}
	for i := 1; ; i++ {
		candidate = fmt.Sprintf("%s-copy-%d%s", base, i, ext)
		if _, exists := taken[candidate]; !exists {
			return candidate
		}
	}
}

// DeleteFile moves a file to the Recycle Bin by default, or permanently deletes it when ?permanent=true.
func (h *FileHandler) DeleteFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	if r.URL.Query().Get("permanent") != "true" {
		err := h.Store.TrashFile(r.Context(), fileID, uid)
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "file not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to move file to bin")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "trashed"})
		return
	}

	driveFileID, err := h.Store.DeleteFileAndDecrementUsage(r.Context(), fileID, uid)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete file")
		return
	}

	if err := h.Drive.DeleteFile(r.Context(), driveFileID); err != nil {
		writeError(w, http.StatusBadGateway, "metadata removed, but drive deletion failed")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ListPhotos returns all non-trashed photos and videos for the Google Photos-style gallery.
func (h *FileHandler) ListPhotos(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	items, err := h.Store.ListPhotos(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list photos")
		return
	}
	if items == nil {
		items = []db.FileRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

// ListStarred returns all non-trashed starred files and folders across the user's vault.
func (h *FileHandler) ListStarred(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	items, err := h.Store.ListStarredFiles(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list starred items")
		return
	}
	if items == nil {
		items = []db.FileRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

// SearchFiles searches non-trashed files and folders across the user's entire vault.
func (h *FileHandler) SearchFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"files": []db.FileRecord{}})
		return
	}
	items, err := h.Store.SearchFiles(r.Context(), uid, q)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to search files")
		return
	}
	if items == nil {
		items = []db.FileRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

// IssueMediaToken issues a 15-minute file-scoped JWT for <video>, <img>, and <iframe> playback.
func (h *FileHandler) IssueMediaToken(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")
	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil || rec.IsFolder {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	tok, err := security.IssueMediaJWT(uid, fileID, h.JWTSecret, 15*time.Minute)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue media token")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": tok})
}

func (h *FileHandler) authenticateMediaRequest(r *http.Request, fileID string) (string, bool) {
	if authHeader := r.Header.Get("Authorization"); strings.HasPrefix(authHeader, "Bearer ") {
		claims, err := security.ParseJWT(strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer ")), h.JWTSecret)
		if err == nil && claims.Scope != "media" {
			return claims.UserID, true
		}
	}
	if qTok := strings.TrimSpace(r.URL.Query().Get("token")); qTok != "" {
		claims, err := security.ParseJWT(qTok, h.JWTSecret)
		if err == nil && claims.Scope == "media" && claims.FileID == fileID {
			return claims.UserID, true
		}
	}
	return "", false
}

// StreamMedia streams an owned file using either Bearer JWT or a file-scoped media token.
func (h *FileHandler) StreamMedia(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "id")
	uid, ok := h.authenticateMediaRequest(r, fileID)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil || rec.IsFolder {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	resp, err := h.Drive.OpenDownloadStream(r.Context(), rec.DriveFileID, r.Header.Get("Range"))
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to open media stream")
		return
	}
	defer resp.Body.Close()
	streamDriveResponse(w, resp, rec.Name, rec.MimeType)
}

// GetThumbnail proxies a file's thumbnail image from Google Drive if available.
func (h *FileHandler) GetThumbnail(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "id")
	uid, ok := h.authenticateMediaRequest(r, fileID)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	rec, err := h.Store.GetFileByID(r.Context(), fileID, uid)
	if err != nil || rec.IsFolder {
		writeError(w, http.StatusNotFound, "file not found")
		return
	}
	resp, err := h.Drive.OpenThumbnailStream(r.Context(), rec.DriveFileID)
	if err != nil {
		writeError(w, http.StatusNotFound, "thumbnail not available")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeError(w, http.StatusNotFound, "thumbnail not available")
		return
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, resp.Body)
}

// ListTrash returns all soft-deleted files and folders in the user's Recycle Bin.
func (h *FileHandler) ListTrash(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	items, err := h.Store.ListTrashedFiles(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list bin")
		return
	}
	if items == nil {
		items = []db.FileRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": items})
}

// RestoreFile restores a soft-deleted file or folder from the Recycle Bin.
func (h *FileHandler) RestoreFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	fileID := chi.URLParam(r, "id")

	err := h.Store.RestoreFile(r.Context(), fileID, uid)
	if errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusNotFound, "file not found in bin")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to restore file")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "restored"})
}

// EmptyTrash permanently deletes all items in the user's Recycle Bin.
func (h *FileHandler) EmptyTrash(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	driveIDs, err := h.Store.EmptyTrash(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to empty bin")
		return
	}
	for _, did := range driveIDs {
		_ = h.Drive.DeleteFile(r.Context(), did)
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "emptied", "deleted_count": len(driveIDs)})
}

func streamDriveResponse(w http.ResponseWriter, resp *http.Response, fileName, fallbackMime string) {
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		writeError(w, http.StatusBadGateway, fmt.Sprintf("upstream drive returned status %d", resp.StatusCode))
		return
	}

	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = fallbackMime
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename="%s"`, strings.ReplaceAll(fileName, `"`, "")))
	w.Header().Set("Accept-Ranges", "bytes")

	if cl := resp.Header.Get("Content-Length"); cl != "" {
		w.Header().Set("Content-Length", cl)
	}
	if cr := resp.Header.Get("Content-Range"); cr != "" {
		w.Header().Set("Content-Range", cr)
	}

	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}
