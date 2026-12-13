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

// DriveClient defines the Google Drive operations required by the backend.
type DriveClient interface {
	CreateFolder(ctx context.Context, name, parentID string) (string, error)
	InitResumableUpload(ctx context.Context, name, mimeType string, sizeBytes int64, parentID, origin string) (string, error)
	GetFileMetadata(ctx context.Context, driveFileID string) (*DriveFileMetadata, error)
	DeleteFile(ctx context.Context, driveFileID string) error
	OpenDownloadStream(ctx context.Context, driveFileID, rangeHeader string) (*http.Response, error)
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
