package gdrive

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DriveFileMetadata represents verified metadata returned by Google Drive API v3.
type DriveFileMetadata struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	MimeType string   `json:"mimeType"`
	Size     int64    `json:"size,string"`
	Parents  []string `json:"parents"`
}

// DriveQuota holds Master Google Drive storage quota metrics.
type DriveQuota struct {
	Limit int64 `json:"limit"`
	Usage int64 `json:"usage"`
}

// DriveClient defines the Google Drive operations required by the backend.
type DriveClient interface {
	IsConfigured() bool
	Configure(clientID, clientSecret, refreshToken string)
	ExchangeAuthCode(ctx context.Context, clientID, clientSecret, code, redirectURI string) (string, error)
	GetDriveQuota(ctx context.Context) (*DriveQuota, error)
	FindOrCreateRootFolder(ctx context.Context, name string) (string, error)
	CreateFolder(ctx context.Context, name, parentID string) (string, error)
	InitResumableUpload(ctx context.Context, name, mimeType string, sizeBytes int64, parentID, origin string) (string, error)
	GetFileMetadata(ctx context.Context, driveFileID string) (*DriveFileMetadata, error)
	MoveFile(ctx context.Context, driveFileID, oldParentID, newParentID string) error
	RenameFile(ctx context.Context, driveFileID, newName string) error
	CopyFile(ctx context.Context, driveFileID, newName, targetParentID string) (string, error)
	GetAccessToken(ctx context.Context) (string, error)
	DeleteFile(ctx context.Context, driveFileID string) error
	OpenDownloadStream(ctx context.Context, driveFileID, rangeHeader string) (*http.Response, error)
	OpenThumbnailStream(ctx context.Context, driveFileID string) (*http.Response, error)
	ShareFolderAnyoneReadOnly(ctx context.Context, folderID string) (string, string, error)
	RevokePermission(ctx context.Context, fileID, permissionID string) error
}

// GoogleDriveManager manages OAuth2 access tokens and calls Google Drive API v3.
type GoogleDriveManager struct {
	clientID     string
	clientSecret string
	refreshToken string
	httpClient   *http.Client

	mu          sync.RWMutex
	accessToken string
	expiresAt   time.Time
}

// NewGoogleDriveManager constructs a new Drive manager using personal OAuth2 credentials.
func NewGoogleDriveManager(clientID, clientSecret, refreshToken string) *GoogleDriveManager {
	return &GoogleDriveManager{
		clientID:     clientID,
		clientSecret: clientSecret,
		refreshToken: refreshToken,
		httpClient:   &http.Client{Timeout: 30 * time.Second},
	}
}

// IsConfigured reports whether OAuth2 credentials are present.
func (g *GoogleDriveManager) IsConfigured() bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.clientID != "" && g.clientSecret != "" && g.refreshToken != ""
}

// Configure updates OAuth2 credentials at runtime and clears any cached token.
func (g *GoogleDriveManager) Configure(clientID, clientSecret, refreshToken string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.clientID = strings.TrimSpace(clientID)
	g.clientSecret = strings.TrimSpace(clientSecret)
	g.refreshToken = strings.TrimSpace(refreshToken)
	g.accessToken = ""
	g.expiresAt = time.Time{}
}

// ExchangeAuthCode exchanges a one-time OAuth2 authorization code for a refresh token.
func (g *GoogleDriveManager) ExchangeAuthCode(ctx context.Context, clientID, clientSecret, code, redirectURI string) (string, error) {
	form := url.Values{}
	form.Set("code", strings.TrimSpace(code))
	form.Set("client_id", strings.TrimSpace(clientID))
	form.Set("client_secret", strings.TrimSpace(clientSecret))
	form.Set("redirect_uri", strings.TrimSpace(redirectURI))
	form.Set("grant_type", "authorization_code")

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("exchange code request: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("google token exchange error (%d): %s", res.StatusCode, string(body))
	}

	var payload struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return "", err
	}
	if payload.RefreshToken == "" {
		return "", fmt.Errorf("no refresh_token returned by google (ensure prompt=consent & access_type=offline)")
	}
	return payload.RefreshToken, nil
}

// FindOrCreateRootFolder finds an existing top-level folder by name or creates it.
func (g *GoogleDriveManager) FindOrCreateRootFolder(ctx context.Context, name string) (string, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return "", err
	}

	q := fmt.Sprintf("name='%s' and mimeType='application/vnd.google-apps.folder' and trashed=false", strings.ReplaceAll(name, "'", "\\'"))
	endpoint := "https://www.googleapis.com/drive/v3/files?q=" + url.QueryEscape(q) + "&fields=files(id,name)"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusOK {
		var list struct {
			Files []struct {
				ID string `json:"id"`
			} `json:"files"`
		}
		if err := json.NewDecoder(res.Body).Decode(&list); err == nil && len(list.Files) > 0 {
			return list.Files[0].ID, nil
		}
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"name":     name,
		"mimeType": "application/vnd.google-apps.folder",
	})
	if err != nil {
		return "", err
	}
	createReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/drive/v3/files", bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	createReq.Header.Set("Authorization", "Bearer "+token)
	createReq.Header.Set("Content-Type", "application/json")

	createRes, err := g.httpClient.Do(createReq)
	if err != nil {
		return "", err
	}
	defer createRes.Body.Close()

	if createRes.StatusCode != http.StatusOK && createRes.StatusCode != http.StatusCreated {
		errBody, _ := io.ReadAll(io.LimitReader(createRes.Body, 2048))
		return "", fmt.Errorf("create root folder failed (%d): %s", createRes.StatusCode, string(errBody))
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(createRes.Body).Decode(&created); err != nil {
		return "", err
	}
	return created.ID, nil
}

// GetAccessToken returns a valid OAuth2 access token for the master 5TB account.
func (g *GoogleDriveManager) GetAccessToken(ctx context.Context) (string, error) {
	return g.getAccessToken(ctx)
}

func (g *GoogleDriveManager) getAccessToken(ctx context.Context) (string, error) {
	g.mu.RLock()
	if g.accessToken != "" && time.Now().Before(g.expiresAt.Add(-5*time.Minute)) {
		tok := g.accessToken
		g.mu.RUnlock()
		return tok, nil
	}
	g.mu.RUnlock()

	g.mu.Lock()
	defer g.mu.Unlock()

	// Double-check after acquiring write lock.
	if g.accessToken != "" && time.Now().Before(g.expiresAt.Add(-5*time.Minute)) {
		return g.accessToken, nil
	}

	if g.clientID == "" || g.clientSecret == "" || g.refreshToken == "" {
		return "", fmt.Errorf("google oauth credentials are not configured")
	}

	form := url.Values{}
	form.Set("client_id", g.clientID)
	form.Set("client_secret", g.clientSecret)
	form.Set("refresh_token", g.refreshToken)
	form.Set("grant_type", "refresh_token")

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("refresh token request: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("google oauth error (%d): %s", res.StatusCode, string(body))
	}

	var payload struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return "", fmt.Errorf("decode token response: %w", err)
	}

	g.accessToken = payload.AccessToken
	if payload.ExpiresIn <= 0 {
		payload.ExpiresIn = 3600
	}
	g.expiresAt = time.Now().Add(time.Duration(payload.ExpiresIn) * time.Second)
	return g.accessToken, nil
}

// CreateFolder creates a folder in Google Drive under parentID and returns its Drive ID.
func (g *GoogleDriveManager) CreateFolder(ctx context.Context, name, parentID string) (string, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return "", err
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"name":     name,
		"mimeType": "application/vnd.google-apps.folder",
		"parents":  []string{parentID},
	})
	if err != nil {
		return "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/drive/v3/files", bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("create folder failed (%d): %s", res.StatusCode, string(errBody))
	}

	var created struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		return "", err
	}
	return created.ID, nil
}

// InitResumableUpload requests a signed resumable upload session URI from Google Drive.
// Forwarding the client's Origin header ensures Google includes CORS headers on the PUT target.
func (g *GoogleDriveManager) InitResumableUpload(ctx context.Context, name, mimeType string, sizeBytes int64, parentID, origin string) (string, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return "", err
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"name":    name,
		"parents": []string{parentID},
	})
	if err != nil {
		return "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json; charset=UTF-8")
	req.Header.Set("X-Upload-Content-Type", mimeType)
	if sizeBytes > 0 {
		req.Header.Set("X-Upload-Content-Length", strconv.FormatInt(sizeBytes, 10))
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("init upload failed (%d): %s", res.StatusCode, string(errBody))
	}

	location := res.Header.Get("Location")
	if location == "" {
		return "", fmt.Errorf("missing Location header in resumable upload response")
	}
	return location, nil
}

// GetFileMetadata retrieves authoritative file size and parent folders from Google Drive.
func (g *GoogleDriveManager) GetFileMetadata(ctx context.Context, driveFileID string) (*DriveFileMetadata, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return nil, err
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?fields=id,name,mimeType,size,parents", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return nil, fmt.Errorf("get metadata failed (%d): %s", res.StatusCode, string(errBody))
	}

	var meta DriveFileMetadata
	if err := json.NewDecoder(res.Body).Decode(&meta); err != nil {
		return nil, err
	}
	return &meta, nil
}

// MoveFile updates a file's parent folder in Google Drive.
func (g *GoogleDriveManager) MoveFile(ctx context.Context, driveFileID, oldParentID, newParentID string) error {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return err
	}

	params := url.Values{}
	if newParentID != "" {
		params.Set("addParents", newParentID)
	}
	if oldParentID != "" {
		params.Set("removeParents", oldParentID)
	}
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?%s", url.PathEscape(driveFileID), params.Encode())
	req, err := http.NewRequestWithContext(ctx, http.MethodPatch, endpoint, bytes.NewReader([]byte("{}")))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("move file failed (%d): %s", res.StatusCode, string(errBody))
	}
	return nil
}

// RenameFile updates a file or folder's name in Google Drive.
func (g *GoogleDriveManager) RenameFile(ctx context.Context, driveFileID, newName string) error {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return err
	}

	bodyBytes, err := json.Marshal(map[string]string{"name": newName})
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPatch, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("rename file failed (%d): %s", res.StatusCode, string(errBody))
	}
	return nil
}

// CopyFile duplicates a file on Google Drive into targetParentID with newName and returns the new Drive file ID.
func (g *GoogleDriveManager) CopyFile(ctx context.Context, driveFileID, newName, targetParentID string) (string, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return "", err
	}

	bodyBytes, err := json.Marshal(map[string]any{
		"name":    newName,
		"parents": []string{targetParentID},
	})
	if err != nil {
		return "", err
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/copy", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("copy file failed (%d): %s", res.StatusCode, string(errBody))
	}

	var copied struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&copied); err != nil {
		return "", err
	}
	return copied.ID, nil
}

// DeleteFile permanently deletes a file or folder from Google Drive.
func (g *GoogleDriveManager) DeleteFile(ctx context.Context, driveFileID string) error {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return err
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusNoContent && res.StatusCode != http.StatusOK && res.StatusCode != http.StatusNotFound {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("delete file failed (%d): %s", res.StatusCode, string(errBody))
	}
	return nil
}

// OpenDownloadStream opens a streaming response from Google Drive without buffering in RAM.
// The caller is responsible for closing resp.Body.
func (g *GoogleDriveManager) OpenDownloadStream(ctx context.Context, driveFileID, rangeHeader string) (*http.Response, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return nil, err
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?alt=media", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}

	// Dedicated client without global timeout so large video/file streams don't get cut off.
	streamClient := &http.Client{}
	return streamClient.Do(req)
}

// OpenThumbnailStream fetches a file's thumbnail image from Google Drive if available.
func (g *GoogleDriveManager) OpenThumbnailStream(ctx context.Context, driveFileID string) (*http.Response, error) {
	token, err := g.getAccessToken(ctx)
	if err != nil {
		return nil, err
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?fields=thumbnailLink", url.PathEscape(driveFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("thumbnail lookup failed (%d)", res.StatusCode)
	}

	var meta struct {
		ThumbnailLink string `json:"thumbnailLink"`
	}
	if err := json.NewDecoder(res.Body).Decode(&meta); err != nil {
		return nil, err
	}
	if meta.ThumbnailLink == "" {
		return nil, fmt.Errorf("no thumbnail available")
	}

	thumbReq, err := http.NewRequestWithContext(ctx, http.MethodGet, meta.ThumbnailLink, nil)
	if err != nil {
		return nil, err
	}
	thumbReq.Header.Set("Authorization", "Bearer "+token)
	return g.httpClient.Do(thumbReq)
}

func (g *GoogleDriveManager) GetDriveQuota(ctx context.Context) (*DriveQuota, error) {
	token, err := g.GetAccessToken(ctx)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/about?fields=storageQuota", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("drive quota lookup failed (%d)", res.StatusCode)
	}

	var parsed struct {
		StorageQuota struct {
			Limit int64 `json:"limit,string"`
			Usage int64 `json:"usage,string"`
		} `json:"storageQuota"`
	}
	if err := json.NewDecoder(res.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	return &DriveQuota{
		Limit: parsed.StorageQuota.Limit,
		Usage: parsed.StorageQuota.Usage,
	}, nil
}

// ShareFolderAnyoneReadOnly grants anyone-with-link reader permission and returns the Drive folder URL and permission ID.
func (g *GoogleDriveManager) ShareFolderAnyoneReadOnly(ctx context.Context, folderID string) (string, string, error) {
	token, err := g.GetAccessToken(ctx)
	if err != nil {
		return "", "", err
	}
	bodyBytes, _ := json.Marshal(map[string]string{
		"type": "anyone",
		"role": "reader",
	})
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/permissions?fields=id", url.PathEscape(folderID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")

	res, err := g.httpClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return "", "", fmt.Errorf("drive share permission failed (%d): %s", res.StatusCode, string(b))
	}
	var perm struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&perm); err != nil {
		return "", "", err
	}
	return "https://drive.google.com/drive/folders/" + folderID + "?usp=sharing", perm.ID, nil
}

// RevokePermission deletes a Drive permission on a file or folder.
func (g *GoogleDriveManager) RevokePermission(ctx context.Context, fileID, permissionID string) error {
	if permissionID == "" {
		return nil
	}
	token, err := g.GetAccessToken(ctx)
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/permissions/%s", url.PathEscape(fileID), url.PathEscape(permissionID))
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)

	res, err := g.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusNoContent && res.StatusCode != http.StatusOK && res.StatusCode != http.StatusNotFound {
		return fmt.Errorf("drive revoke permission failed (%d)", res.StatusCode)
	}
	return nil
}
