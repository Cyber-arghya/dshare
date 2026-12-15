package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

type migrateAuthState struct {
	UserID      string
	RedirectURI string
	OAuthAppID  string
	ExpiresAt   time.Time
}

type sourceDriveSession struct {
	UserID       string
	Email        string
	AccessToken  string
	RefreshToken string
	OAuthAppID   string
	ExpiresAt    time.Time
}

type sourceDriveItem struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size,string"`
}

type pausedJobParams struct {
	Req                   startMigrationRequest
	UserID                string
	TargetDBParent        *string
	TargetDriveParent     string
	SourceFolderID        string
	IsDirectGmailTransfer bool
}

// MigrateHandler orchestrates server-to-server Multi-Gmail Google Drive transfers.
type MigrateHandler struct {
	Store            db.Store
	Drive            gdrive.DriveClient
	ClientID         string
	ClientSecret     string
	AdminGoogleEmail string

	mu           sync.RWMutex
	states       map[string]migrateAuthState
	sessions     map[string]sourceDriveSession
	cancels      map[string]context.CancelFunc
	pausedParams map[string]pausedJobParams
	client       *http.Client
}

// NewMigrateHandler initializes a MigrateHandler with in-memory ephemeral OAuth state maps.
func NewMigrateHandler(store db.Store, drive gdrive.DriveClient, clientID, clientSecret, adminEmail string) *MigrateHandler {
	return &MigrateHandler{
		Store:            store,
		Drive:            drive,
		ClientID:         clientID,
		ClientSecret:     clientSecret,
		AdminGoogleEmail: adminEmail,
		states:           make(map[string]migrateAuthState),
		sessions:         make(map[string]sourceDriveSession),
		cancels:          make(map[string]context.CancelFunc),
		pausedParams:     make(map[string]pausedJobParams),
		client:           &http.Client{Timeout: 30 * time.Second},
	}
}

func (h *MigrateHandler) resolveOAuthCredsForApp(ctx context.Context, appID string) (string, string, string, error) {
	if appID != "" {
		if app, err := h.Store.GetOAuthAppByID(ctx, appID); err == nil && app != nil {
			return app.ClientID, app.ClientSecret, app.ID, nil
		}
	}
	if app, err := h.Store.GetActiveOAuthApp(ctx); err == nil && app != nil {
		return app.ClientID, app.ClientSecret, app.ID, nil
	}
	cid := h.ClientID
	csec := h.ClientSecret
	if cid == "" {
		cid, _ = h.Store.GetSetting(ctx, "google_client_id")
	}
	if csec == "" {
		csec, _ = h.Store.GetSetting(ctx, "google_client_secret")
	}
	if cid == "" || csec == "" {
		return "", "", "", fmt.Errorf("google oauth client credentials are not configured")
	}
	return cid, csec, "", nil
}

func (h *MigrateHandler) resolveOAuthCreds(ctx context.Context) (string, string, error) {
	cid, csec, _, err := h.resolveOAuthCredsForApp(ctx, "")
	return cid, csec, err
}

// ConnectGoogle generates an OAuth2 consent URL for connecting a secondary Gmail account.
func (h *MigrateHandler) ConnectGoogle(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil || (!user.CanOAuthMigrate && user.Role != "admin") {
		writeError(w, http.StatusForbidden, "Gmail OAuth migration is restricted. Ask your admin to enable it for your account.")
		return
	}
	if user.Role != "admin" {
		linked, _ := h.Store.ListLinkedGmails(r.Context(), uid)
		limit := user.MaxLinkedGmails
		if limit <= 0 {
			limit = 1
		}
		if len(linked) >= limit {
			writeError(w, http.StatusForbidden, fmt.Sprintf("Gmail limit reached (%d/%d linked). Ask your admin to increase your Gmail slots.", len(linked), limit))
			return
		}
	}
	if stats, sErr := h.Store.GetSystemStats(r.Context()); sErr == nil && stats.GmailPoolCap > 0 && stats.GmailPoolUsed >= stats.GmailPoolCap {
		writeError(w, http.StatusForbidden, "Global 100-user Google OAuth limit reached.")
		return
	}
	cid, _, appID, err := h.resolveOAuthCredsForApp(r.Context(), "")
	if err != nil {
		writeError(w, http.StatusPreconditionFailed, err.Error())
		return
	}

	redirectURI := strings.TrimSpace(r.URL.Query().Get("redirect_uri"))
	if redirectURI == "" {
		redirectURI = "http://localhost:8080/migrate/google/callback"
	}

	state, err := security.GenerateRandomHex(16)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate oauth state")
		return
	}

	h.mu.Lock()
	h.states[state] = migrateAuthState{
		UserID:      uid,
		RedirectURI: redirectURI,
		OAuthAppID:  appID,
		ExpiresAt:   time.Now().Add(10 * time.Minute),
	}
	h.mu.Unlock()

	params := url.Values{}
	params.Set("client_id", cid)
	params.Set("redirect_uri", redirectURI)
	params.Set("response_type", "code")
	params.Set("scope", "https://www.googleapis.com/auth/drive")
	params.Set("access_type", "offline")
	params.Set("prompt", "consent")
	params.Set("state", state)

	writeJSON(w, http.StatusOK, map[string]string{
		"auth_url": "https://accounts.google.com/o/oauth2/v2/auth?" + params.Encode(),
	})
}

// GoogleCallback exchanges the OAuth2 code and returns an HTML page that notifies the opener window.
func (h *MigrateHandler) GoogleCallback(w http.ResponseWriter, r *http.Request) {
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	if state == "" || code == "" {
		http.Error(w, "missing state or code", http.StatusBadRequest)
		return
	}

	h.mu.Lock()
	st, ok := h.states[state]
	delete(h.states, state)
	h.mu.Unlock()
	if !ok || time.Now().After(st.ExpiresAt) {
		http.Error(w, "invalid or expired oauth state", http.StatusBadRequest)
		return
	}

	cid, csec, appID, err := h.resolveOAuthCredsForApp(r.Context(), st.OAuthAppID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	form := url.Values{}
	form.Set("code", code)
	form.Set("client_id", cid)
	form.Set("client_secret", csec)
	form.Set("redirect_uri", st.RedirectURI)
	form.Set("grant_type", "authorization_code")

	tokenRes, err := h.client.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		http.Error(w, "failed to exchange token", http.StatusBadGateway)
		return
	}
	defer tokenRes.Body.Close()

	if tokenRes.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(tokenRes.Body, 2048))
		http.Error(w, "google token exchange failed: "+string(body), http.StatusBadGateway)
		return
	}

	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
	}
	if err := json.NewDecoder(tokenRes.Body).Decode(&tok); err != nil || tok.AccessToken == "" {
		http.Error(w, "invalid token payload", http.StatusBadGateway)
		return
	}

	email := h.fetchSourceEmail(r.Context(), tok.AccessToken)
	sessionID := ""
	if tok.RefreshToken != "" {
		canSave := true
		if u, uErr := h.Store.GetUserByID(r.Context(), st.UserID); uErr == nil && u.Role != "admin" {
			linked, _ := h.Store.ListLinkedGmails(r.Context(), st.UserID)
			alreadyLinked := false
			for _, lg := range linked {
				if strings.EqualFold(lg.Email, email) {
					alreadyLinked = true
					break
				}
			}
			limit := u.MaxLinkedGmails
			if limit <= 0 {
				limit = 1
			}
			if !alreadyLinked && len(linked) >= limit {
				canSave = false
			}
		}
		if canSave {
			var appPtr *string
			if appID != "" {
				appPtr = &appID
			}
			if saved, saveErr := h.Store.SaveLinkedGmailWithApp(r.Context(), st.UserID, email, tok.RefreshToken, appPtr); saveErr == nil {
				sessionID = saved.ID
			}
			if appID != "" {
				_ = h.Store.RecordOAuthConsentedEmail(r.Context(), appID, email)
			}
		}
	}
	if sessionID == "" {
		var genErr error
		sessionID, genErr = security.GenerateRandomHex(16)
		if genErr != nil {
			http.Error(w, "failed to create session", http.StatusInternalServerError)
			return
		}
	}

	exp := tok.ExpiresIn
	if exp <= 0 {
		exp = 3600
	}
	h.mu.Lock()
	h.sessions[sessionID] = sourceDriveSession{
		UserID:       st.UserID,
		Email:        email,
		AccessToken:  tok.AccessToken,
		RefreshToken: tok.RefreshToken,
		OAuthAppID:   appID,
		ExpiresAt:    time.Now().Add(time.Duration(exp) * time.Second),
	}
	h.mu.Unlock()

	safeEmail := html.EscapeString(email)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = fmt.Fprintf(w, `<!doctype html><html><body style="background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:24px;">
<h3>Connected %s</h3><p>You can close this window and return to Dshare.</p>
<script>
if (window.opener) {
  window.opener.postMessage({ type: "dshare-migrate-auth", session_id: %q, email: %q }, "*");
  window.close();
}
</script></body></html>`, safeEmail, sessionID, email)
}

func (h *MigrateHandler) fetchSourceEmail(ctx context.Context, accessToken string) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", nil)
	if err != nil {
		return "secondary-gmail"
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	res, err := h.client.Do(req)
	if err != nil {
		return "secondary-gmail"
	}
	defer res.Body.Close()

	var about struct {
		User struct {
			EmailAddress string `json:"emailAddress"`
		} `json:"user"`
	}
	if err := json.NewDecoder(res.Body).Decode(&about); err == nil && about.User.EmailAddress != "" {
		return about.User.EmailAddress
	}
	return "secondary-gmail"
}

func (h *MigrateHandler) refreshSourceToken(ctx context.Context, refreshToken, oauthAppID string) (string, int, error) {
	cid, csec, _, err := h.resolveOAuthCredsForApp(ctx, oauthAppID)
	if err != nil {
		return "", 0, err
	}
	form := url.Values{}
	form.Set("client_id", cid)
	form.Set("client_secret", csec)
	form.Set("refresh_token", refreshToken)
	form.Set("grant_type", "refresh_token")

	res, err := h.client.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		return "", 0, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("failed to refresh source token (%d)", res.StatusCode)
	}
	var payload struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil || payload.AccessToken == "" {
		return "", 0, fmt.Errorf("invalid refresh response")
	}
	if payload.ExpiresIn <= 0 {
		payload.ExpiresIn = 3600
	}
	return payload.AccessToken, payload.ExpiresIn, nil
}

func (h *MigrateHandler) getSession(sessionID, userID string) (sourceDriveSession, bool) {
	h.mu.RLock()
	sess, ok := h.sessions[sessionID]
	h.mu.RUnlock()

	if ok && sess.UserID == userID && time.Now().Before(sess.ExpiresAt.Add(-2*time.Minute)) {
		return sess, true
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	refreshTok := sess.RefreshToken
	email := sess.Email
	appID := sess.OAuthAppID
	if refreshTok == "" {
		saved, err := h.Store.GetLinkedGmail(ctx, sessionID, userID)
		if err != nil {
			return sourceDriveSession{}, false
		}
		refreshTok = saved.RefreshToken
		email = saved.Email
		if saved.OAuthAppID != nil {
			appID = *saved.OAuthAppID
		}
	}
	if refreshTok == "" {
		return sourceDriveSession{}, false
	}

	newAccess, exp, err := h.refreshSourceToken(ctx, refreshTok, appID)
	if err != nil {
		return sourceDriveSession{}, false
	}
	refreshed := sourceDriveSession{
		UserID:       userID,
		Email:        email,
		AccessToken:  newAccess,
		RefreshToken: refreshTok,
		OAuthAppID:   appID,
		ExpiresAt:    time.Now().Add(time.Duration(exp) * time.Second),
	}
	h.mu.Lock()
	h.sessions[sessionID] = refreshed
	h.mu.Unlock()
	return refreshed, true
}

// ListAccounts returns all persisted secondary Gmail connections for the current user.
func (h *MigrateHandler) ListAccounts(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	accounts, err := h.Store.ListLinkedGmails(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list connected gmails")
		return
	}
	if accounts == nil {
		accounts = []db.LinkedGmail{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"accounts": accounts})
}

// DeleteAccount removes a persisted secondary Gmail connection.
func (h *MigrateHandler) DeleteAccount(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	id := chi.URLParam(r, "id")
	if err := h.Store.DeleteLinkedGmail(r.Context(), id, uid); err != nil {
		writeError(w, http.StatusNotFound, "connected gmail not found")
		return
	}
	h.mu.Lock()
	delete(h.sessions, id)
	h.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"status": "disconnected"})
}

// DownloadSourceFile streams a file directly from the connected secondary Gmail to the user's PC.
func (h *MigrateHandler) DownloadSourceFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
	fileID := strings.TrimSpace(r.URL.Query().Get("file_id"))
	fileName := strings.TrimSpace(r.URL.Query().Get("name"))
	mimeType := strings.TrimSpace(r.URL.Query().Get("mime_type"))
	if fileID == "" {
		writeError(w, http.StatusBadRequest, "file_id is required")
		return
	}

	sess, ok := h.getSession(sessionID, uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "migration session expired or not found")
		return
	}

	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?alt=media", url.PathEscape(fileID))
	if strings.HasPrefix(mimeType, "application/vnd.google-apps.") {
		exportMime := "application/pdf"
		if mimeType == "application/vnd.google-apps.spreadsheet" {
			exportMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
			if fileName != "" && !strings.HasSuffix(fileName, ".xlsx") {
				fileName += ".xlsx"
			}
		} else if fileName != "" && !strings.HasSuffix(fileName, ".pdf") {
			fileName += ".pdf"
		}
		endpoint = fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/export?mimeType=%s", url.PathEscape(fileID), url.QueryEscape(exportMime))
	}

	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create download request")
		return
	}
	req.Header.Set("Authorization", "Bearer "+sess.AccessToken)
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}

	streamClient := &http.Client{}
	resp, err := streamClient.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to stream file from source drive")
		return
	}
	defer resp.Body.Close()

	if fileName == "" {
		fileName = "download"
	}
	streamDriveResponse(w, resp, fileName, "application/octet-stream")
}

func (h *MigrateHandler) listSourceChildren(ctx context.Context, accessToken, folderID string) ([]sourceDriveItem, error) {
	var all []sourceDriveItem
	pageToken := ""
	q := fmt.Sprintf("'%s' in parents and trashed = false", strings.ReplaceAll(folderID, "'", "\\'"))

	for {
		params := url.Values{}
		params.Set("q", q)
		params.Set("pageSize", "100")
		params.Set("fields", "nextPageToken,files(id,name,mimeType,size)")
		if pageToken != "" {
			params.Set("pageToken", pageToken)
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/files?"+params.Encode(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+accessToken)

		res, err := h.client.Do(req)
		if err != nil {
			return nil, err
		}

		var page struct {
			NextPageToken string            `json:"nextPageToken"`
			Files         []sourceDriveItem `json:"files"`
		}
		decodeErr := json.NewDecoder(res.Body).Decode(&page)
		res.Body.Close()

		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("source drive list failed (%d)", res.StatusCode)
		}
		if decodeErr != nil {
			return nil, decodeErr
		}

		all = append(all, page.Files...)
		if page.NextPageToken == "" {
			break
		}
		pageToken = page.NextPageToken
	}
	return all, nil
}

// SourceTree lists folders and files inside the connected secondary Google Drive.
func (h *MigrateHandler) SourceTree(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
	folderID := strings.TrimSpace(r.URL.Query().Get("folder_id"))
	if folderID == "" {
		folderID = "root"
	}

	sess, ok := h.getSession(sessionID, uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "migration session expired or not found")
		return
	}

	items, err := h.listSourceChildren(r.Context(), sess.AccessToken, folderID)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	if items == nil {
		items = []sourceDriveItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"email": sess.Email, "items": items})
}

type startMigrationRequest struct {
	SessionID            string   `json:"session_id"`
	DestinationSessionID string   `json:"destination_session_id"`
	SourceFolderID       string   `json:"source_folder_id"`
	SelectedIDs          []string `json:"selected_ids"`
	TargetParentFolderID *string  `json:"target_parent_folder_id"`
	SkipTakeoutJSON      bool     `json:"skip_takeout_json"`
	MediaOnly            bool     `json:"media_only"`
}

func isTakeoutJSONItem(item sourceDriveItem) bool {
	lowerName := strings.ToLower(item.Name)
	lowerMime := strings.ToLower(item.MimeType)
	return strings.HasSuffix(lowerName, ".json") || lowerMime == "application/json"
}

func isMediaMime(mime string) bool {
	lower := strings.ToLower(mime)
	return strings.HasPrefix(lower, "image/") || strings.HasPrefix(lower, "video/")
}

func indexFolderSidecars(children []sourceDriveItem) map[string]string {
	idx := make(map[string]string)
	for _, item := range children {
		if isTakeoutJSONItem(item) {
			idx[strings.ToLower(item.Name)] = item.ID
		}
	}
	return idx
}

func findSidecarID(sidecars map[string]string, fileName string) string {
	lower := strings.ToLower(fileName)
	if id, ok := sidecars[lower+".json"]; ok {
		return id
	}
	if id, ok := sidecars[lower+".supplemental-metadata.json"]; ok {
		return id
	}
	return ""
}

func (h *MigrateHandler) readDriveTakeoutTakenAt(ctx context.Context, accessToken, jsonFileID string) *time.Time {
	if jsonFileID == "" || accessToken == "" {
		return nil
	}
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?alt=media", url.PathEscape(jsonFileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	res, err := h.client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 64*1024))
	if err != nil {
		return nil
	}
	var parsed struct {
		PhotoTakenTime *struct {
			Timestamp string `json:"timestamp"`
		} `json:"photoTakenTime"`
		CreationTime *struct {
			Timestamp string `json:"timestamp"`
		} `json:"creationTime"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil
	}
	tsStr := ""
	if parsed.PhotoTakenTime != nil && parsed.PhotoTakenTime.Timestamp != "" {
		tsStr = parsed.PhotoTakenTime.Timestamp
	} else if parsed.CreationTime != nil && parsed.CreationTime.Timestamp != "" {
		tsStr = parsed.CreationTime.Timestamp
	}
	if tsStr == "" {
		return nil
	}
	sec, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil || sec <= 0 {
		return nil
	}
	t := time.Unix(sec, 0).UTC()
	return &t
}

func shouldSkipForOptions(item sourceDriveItem, skipJSON, mediaOnly bool) bool {
	lowerName := strings.ToLower(item.Name)
	lowerMime := strings.ToLower(item.MimeType)
	if skipJSON && isTakeoutJSONItem(item) {
		return true
	}
	if mediaOnly {
		if strings.HasPrefix(lowerMime, "image/") || strings.HasPrefix(lowerMime, "video/") {
			return false
		}
		for _, ext := range []string{".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".gif", ".raw", ".dng", ".mp4", ".mov", ".mkv", ".avi"} {
			if strings.HasSuffix(lowerName, ext) {
				return false
			}
		}
		return true
	}
	return false
}

// StartMigration queues a recursive server-to-server copy job.
func (h *MigrateHandler) StartMigration(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req startMigrationRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	sess, ok := h.getSession(strings.TrimSpace(req.SessionID), uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "migration session expired or not found")
		return
	}
	if h.AdminGoogleEmail == "" {
		writeError(w, http.StatusPreconditionFailed, "ADMIN_GOOGLE_EMAIL is not configured on backend")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	var targetDBParent *string
	targetDriveParent := user.DriveRootFolderID
	if req.TargetParentFolderID != nil && strings.TrimSpace(*req.TargetParentFolderID) != "" {
		p := strings.TrimSpace(*req.TargetParentFolderID)
		driveID, err := h.Store.GetFolderDriveID(r.Context(), p, uid)
		if err != nil {
			writeError(w, http.StatusNotFound, "target folder not found")
			return
		}
		targetDBParent = &p
		targetDriveParent = driveID
	}

	sourceFolderID := strings.TrimSpace(req.SourceFolderID)
	if sourceFolderID == "" {
		sourceFolderID = "root"
	}

	destSID := strings.TrimSpace(req.DestinationSessionID)
	if destSID != "" {
		if destSID == strings.TrimSpace(req.SessionID) {
			writeError(w, http.StatusBadRequest, "source and destination gmail cannot be the same")
			return
		}
		destSess, ok := h.getSession(destSID, uid)
		if !ok {
			writeError(w, http.StatusUnauthorized, "destination gmail session expired or not found")
			return
		}
		job, err := h.Store.CreateMigrationJob(r.Context(), uid, sess.Email+" -> "+destSess.Email)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create migration job")
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		h.mu.Lock()
		h.cancels[job.ID] = cancel
		h.pausedParams[job.ID] = pausedJobParams{
			Req:                   req,
			UserID:                uid,
			TargetDBParent:        targetDBParent,
			TargetDriveParent:     targetDriveParent,
			SourceFolderID:        sourceFolderID,
			IsDirectGmailTransfer: true,
		}
		h.mu.Unlock()

		go h.runDirectGmailToGmailTransfer(ctx, job.ID, sess, destSess, sourceFolderID, req.SelectedIDs, req.SkipTakeoutJSON, req.MediaOnly, 0)
		writeJSON(w, http.StatusAccepted, job)
		return
	}

	job, err := h.Store.CreateMigrationJob(r.Context(), uid, sess.Email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create migration job")
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	h.mu.Lock()
	h.cancels[job.ID] = cancel
	h.pausedParams[job.ID] = pausedJobParams{
		Req:                   req,
		UserID:                uid,
		TargetDBParent:        targetDBParent,
		TargetDriveParent:     targetDriveParent,
		SourceFolderID:        sourceFolderID,
		IsDirectGmailTransfer: false,
	}
	h.mu.Unlock()

	go h.runServerToServerMigration(ctx, job.ID, user, sess, sourceFolderID, req.SelectedIDs, targetDBParent, targetDriveParent, req.SkipTakeoutJSON, req.MediaOnly, 0)

	writeJSON(w, http.StatusAccepted, job)
}

// PauseMigration pauses an in-progress migration job so it can be resumed later.
func (h *MigrateHandler) PauseMigration(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobID := chi.URLParam(r, "job_id")
	if _, err := h.Store.GetMigrationJob(r.Context(), jobID, uid); err != nil {
		writeError(w, http.StatusNotFound, "migration job not found")
		return
	}

	h.mu.Lock()
	cancel, ok := h.cancels[jobID]
	h.mu.Unlock()
	if ok {
		cancel()
	}
	msg := "paused by user"
	_ = h.Store.FinishMigrationJob(r.Context(), jobID, "paused", nil, &msg)
	writeJSON(w, http.StatusOK, map[string]string{"status": "paused"})
}

// ResumeMigration resumes a paused migration job from where it stopped.
func (h *MigrateHandler) ResumeMigration(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobID := chi.URLParam(r, "job_id")
	job, err := h.Store.GetMigrationJob(r.Context(), jobID, uid)
	if err != nil {
		writeError(w, http.StatusNotFound, "migration job not found")
		return
	}
	if job.Status != "paused" && job.Status != "paused_rate_limit" {
		writeError(w, http.StatusBadRequest, "job is not paused")
		return
	}

	h.mu.RLock()
	params, ok := h.pausedParams[jobID]
	h.mu.RUnlock()
	if !ok || params.UserID != uid {
		writeError(w, http.StatusPreconditionFailed, "migration session parameters expired; please start a new import")
		return
	}

	sess, ok := h.getSession(strings.TrimSpace(params.Req.SessionID), uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "source gmail session expired; reconnect gmail and retry")
		return
	}

	_ = h.Store.FinishMigrationJob(r.Context(), jobID, "running", nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	h.mu.Lock()
	h.cancels[jobID] = cancel
	h.mu.Unlock()

	if params.IsDirectGmailTransfer {
		destSess, ok := h.getSession(strings.TrimSpace(params.Req.DestinationSessionID), uid)
		if !ok {
			cancel()
			writeError(w, http.StatusUnauthorized, "destination gmail session expired; reconnect gmail and retry")
			return
		}
		go h.runDirectGmailToGmailTransfer(ctx, job.ID, sess, destSess, params.SourceFolderID, params.Req.SelectedIDs, params.Req.SkipTakeoutJSON, params.Req.MediaOnly, job.CopiedFiles)
		writeJSON(w, http.StatusAccepted, map[string]string{"status": "running"})
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		cancel()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	go h.runServerToServerMigration(ctx, job.ID, user, sess, params.SourceFolderID, params.Req.SelectedIDs, params.TargetDBParent, params.TargetDriveParent, params.Req.SkipTakeoutJSON, params.Req.MediaOnly, job.CopiedFiles)
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "running"})
}

// DeleteJob deletes a migration job record from history (and cancels it if running).
func (h *MigrateHandler) DeleteJob(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobID := chi.URLParam(r, "job_id")

	h.mu.Lock()
	if cancel, ok := h.cancels[jobID]; ok {
		cancel()
	}
	delete(h.pausedParams, jobID)
	h.mu.Unlock()

	if err := h.Store.DeleteMigrationJob(r.Context(), jobID, uid); err != nil {
		writeError(w, http.StatusNotFound, "migration job not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// CancelMigration stops an in-progress migration job cleanly.
func (h *MigrateHandler) CancelMigration(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobID := chi.URLParam(r, "job_id")
	if _, err := h.Store.GetMigrationJob(r.Context(), jobID, uid); err != nil {
		writeError(w, http.StatusNotFound, "migration job not found")
		return
	}

	h.mu.Lock()
	cancel, ok := h.cancels[jobID]
	h.mu.Unlock()
	if ok {
		cancel()
	}
	msg := "stopped by user"
	_ = h.Store.FinishMigrationJob(r.Context(), jobID, "failed", nil, &msg)
	writeJSON(w, http.StatusOK, map[string]string{"status": "stopped"})
}

func (h *MigrateHandler) runServerToServerMigration(
	ctx context.Context,
	jobID string,
	user *db.User,
	sess sourceDriveSession,
	rootSourceFolderID string,
	selectedIDs []string,
	rootTargetDBParent *string,
	rootTargetDriveParent string,
	skipTakeoutJSON bool,
	mediaOnly bool,
	skipCount int,
) {
	defer func() {
		h.mu.Lock()
		delete(h.cancels, jobID)
		h.mu.Unlock()
	}()

	type folderNode struct {
		sourceFolderID    string
		targetDBParent    *string
		targetDriveParent string
	}
	type plannedFile struct {
		item              sourceDriveItem
		targetDBParent    *string
		targetDriveParent string
		sidecarFileID     string
	}

	selectedSet := make(map[string]struct{}, len(selectedIDs))
	for _, id := range selectedIDs {
		selectedSet[id] = struct{}{}
	}

	queue := []folderNode{{rootSourceFolderID, rootTargetDBParent, rootTargetDriveParent}}
	var filesToCopy []plannedFile
	var totalBytes int64
	isRootScan := true

	// 1. Recursive BFS traversal to discover files (including Google Docs/Sheets/Slides) and recreate subfolders.
	for len(queue) > 0 {
		if ctx.Err() != nil {
			return
		}
		cur := queue[0]
		queue = queue[1:]

		children, err := h.listSourceChildren(ctx, sess.AccessToken, cur.sourceFolderID)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			msg := err.Error()
			_ = h.Store.FinishMigrationJob(context.Background(), jobID, "failed", nil, &msg)
			return
		}

		sidecars := indexFolderSidecars(children)
		for _, item := range children {
			if isRootScan && len(selectedSet) > 0 {
				if _, ok := selectedSet[item.ID]; !ok {
					continue
				}
			}
			if item.MimeType == "application/vnd.google-apps.shortcut" {
				continue
			}
			if item.MimeType == "application/vnd.google-apps.folder" {
				newDriveFolderID, err := h.Drive.CreateFolder(ctx, item.Name, cur.targetDriveParent)
				if err != nil {
					continue
				}
				dbFolder, err := h.Store.CreateFolderRecord(ctx, user.ID, cur.targetDBParent, newDriveFolderID, item.Name)
				if err != nil {
					continue
				}
				queue = append(queue, folderNode{
					sourceFolderID:    item.ID,
					targetDBParent:    &dbFolder.ID,
					targetDriveParent: newDriveFolderID,
				})
			} else if !shouldSkipForOptions(item, skipTakeoutJSON, mediaOnly) {
				filesToCopy = append(filesToCopy, plannedFile{
					item:              item,
					targetDBParent:    cur.targetDBParent,
					targetDriveParent: cur.targetDriveParent,
					sidecarFileID:     findSidecarID(sidecars, item.Name),
				})
				totalBytes += item.Size
			}
		}
		isRootScan = false
	}

	if user.StorageUsedBytes+totalBytes > user.StorageQuotaBytes {
		msg := "insufficient storage quota for selected files"
		_ = h.Store.FinishMigrationJob(context.Background(), jobID, "failed", nil, &msg)
		return
	}

	_ = h.Store.UpdateMigrationJobTotals(context.Background(), jobID, "running", len(filesToCopy), totalBytes)

	// 2. Server-to-server copy loop.
	for idx, pf := range filesToCopy {
		if idx < skipCount {
			continue
		}
		if ctx.Err() != nil {
			return
		}
		permID, permErr := h.grantTempReader(ctx, sess.AccessToken, pf.item.ID)
		if permErr != nil {
			continue
		}

		newDriveID, copyErr := h.Drive.CopyFile(ctx, pf.item.ID, pf.item.Name, pf.targetDriveParent)
		_ = h.revokeTempReader(context.Background(), sess.AccessToken, pf.item.ID, permID)

		if copyErr != nil {
			if ctx.Err() != nil {
				return
			}
			if strings.Contains(copyErr.Error(), "userRateLimitExceeded") {
				cursor := pf.item.ID
				msg := "paused due to Google 750GB/day rate limit"
				_ = h.Store.FinishMigrationJob(context.Background(), jobID, "paused_rate_limit", &cursor, &msg)
				return
			}
			continue
		}

		isMedia := isMediaMime(pf.item.MimeType)
		var takenAt *time.Time
		if isMedia && pf.sidecarFileID != "" {
			takenAt = h.readDriveTakeoutTakenAt(ctx, sess.AccessToken, pf.sidecarFileID)
		}

		_, err := h.Store.InsertFileAndIncrementUsage(context.Background(), db.FileRecord{
			UserID:         user.ID,
			ParentFolderID: pf.targetDBParent,
			DriveFileID:    newDriveID,
			Name:           pf.item.Name,
			MimeType:       pf.item.MimeType,
			SizeBytes:      pf.item.Size,
			IsPhoto:        isMedia,
			TakenAt:        takenAt,
		})
		if err == nil {
			_ = h.Store.IncrementMigrationProgress(context.Background(), jobID, pf.item.Size)
		}
	}

	_ = h.Store.FinishMigrationJob(context.Background(), jobID, "completed", nil, nil)
}

func (h *MigrateHandler) grantTempReader(ctx context.Context, accessToken, fileID string) (string, error) {
	return h.grantTempReaderForEmail(ctx, accessToken, fileID, h.AdminGoogleEmail)
}

func (h *MigrateHandler) grantTempReaderForEmail(ctx context.Context, accessToken, fileID, targetEmail string) (string, error) {
	body, _ := json.Marshal(map[string]any{
		"role":         "reader",
		"type":         "user",
		"emailAddress": targetEmail,
	})
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/permissions?sendNotificationEmail=false", url.PathEscape(fileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")

	res, err := h.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return "", fmt.Errorf("permission grant failed (%d)", res.StatusCode)
	}
	var perm struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&perm); err != nil {
		return "", err
	}
	return perm.ID, nil
}

func (h *MigrateHandler) revokeTempReader(ctx context.Context, accessToken, fileID, permID string) error {
	if permID == "" {
		return nil
	}
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/permissions/%s", url.PathEscape(fileID), url.PathEscape(permID))
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	res, err := h.client.Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

func (h *MigrateHandler) createFolderWithToken(ctx context.Context, accessToken, name, parentID string) (string, error) {
	bodyBytes, _ := json.Marshal(map[string]any{
		"name":     name,
		"mimeType": "application/vnd.google-apps.folder",
		"parents":  []string{parentID},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/drive/v3/files", bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := h.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		return "", fmt.Errorf("create dest folder failed (%d)", res.StatusCode)
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		return "", err
	}
	return created.ID, nil
}

func (h *MigrateHandler) copyFileWithToken(ctx context.Context, accessToken, fileID, name, parentID string) (string, error) {
	bodyBytes, _ := json.Marshal(map[string]any{
		"name":    name,
		"parents": []string{parentID},
	})
	endpoint := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s/copy", url.PathEscape(fileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := h.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return "", fmt.Errorf("copy failed (%d): %s", res.StatusCode, string(errBody))
	}
	var copied struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&copied); err != nil {
		return "", err
	}
	return copied.ID, nil
}

// runDirectGmailToGmailTransfer copies files directly from one user Gmail to another without touching the 5TB vault.
func (h *MigrateHandler) runDirectGmailToGmailTransfer(
	ctx context.Context,
	jobID string,
	srcSess sourceDriveSession,
	destSess sourceDriveSession,
	rootSourceFolderID string,
	selectedIDs []string,
	skipTakeoutJSON bool,
	mediaOnly bool,
	skipCount int,
) {
	defer func() {
		h.mu.Lock()
		delete(h.cancels, jobID)
		h.mu.Unlock()
	}()

	type folderNode struct {
		sourceFolderID string
		destFolderID   string
	}
	type plannedFile struct {
		item         sourceDriveItem
		destFolderID string
	}

	selectedSet := make(map[string]struct{}, len(selectedIDs))
	for _, id := range selectedIDs {
		selectedSet[id] = struct{}{}
	}

	queue := []folderNode{{rootSourceFolderID, "root"}}
	var filesToCopy []plannedFile
	var totalBytes int64
	isRootScan := true

	for len(queue) > 0 {
		if ctx.Err() != nil {
			return
		}
		cur := queue[0]
		queue = queue[1:]

		children, err := h.listSourceChildren(ctx, srcSess.AccessToken, cur.sourceFolderID)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			msg := err.Error()
			_ = h.Store.FinishMigrationJob(context.Background(), jobID, "failed", nil, &msg)
			return
		}

		for _, item := range children {
			if isRootScan && len(selectedSet) > 0 {
				if _, ok := selectedSet[item.ID]; !ok {
					continue
				}
			}
			if item.MimeType == "application/vnd.google-apps.shortcut" {
				continue
			}
			if item.MimeType == "application/vnd.google-apps.folder" {
				newDestFolderID, err := h.createFolderWithToken(ctx, destSess.AccessToken, item.Name, cur.destFolderID)
				if err != nil {
					continue
				}
				queue = append(queue, folderNode{item.ID, newDestFolderID})
			} else if !shouldSkipForOptions(item, skipTakeoutJSON, mediaOnly) {
				filesToCopy = append(filesToCopy, plannedFile{item: item, destFolderID: cur.destFolderID})
				totalBytes += item.Size
			}
		}
		isRootScan = false
	}

	_ = h.Store.UpdateMigrationJobTotals(context.Background(), jobID, "running", len(filesToCopy), totalBytes)

	for idx, pf := range filesToCopy {
		if idx < skipCount {
			continue
		}
		if ctx.Err() != nil {
			return
		}
		permID, permErr := h.grantTempReaderForEmail(ctx, srcSess.AccessToken, pf.item.ID, destSess.Email)
		if permErr != nil {
			continue
		}

		_, copyErr := h.copyFileWithToken(ctx, destSess.AccessToken, pf.item.ID, pf.item.Name, pf.destFolderID)
		_ = h.revokeTempReader(context.Background(), srcSess.AccessToken, pf.item.ID, permID)

		if copyErr != nil {
			if ctx.Err() != nil {
				return
			}
			if strings.Contains(copyErr.Error(), "userRateLimitExceeded") {
				cursor := pf.item.ID
				msg := "paused due to Google 750GB/day rate limit"
				_ = h.Store.FinishMigrationJob(context.Background(), jobID, "paused_rate_limit", &cursor, &msg)
				return
			}
			continue
		}

		_ = h.Store.IncrementMigrationProgress(context.Background(), jobID, pf.item.Size)
	}

	_ = h.Store.FinishMigrationJob(context.Background(), jobID, "completed", nil, nil)
}

// ListJobs returns recent migration jobs for the authenticated user.
func (h *MigrateHandler) ListJobs(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobs, err := h.Store.ListMigrationJobs(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list migration jobs")
		return
	}
	if jobs == nil {
		jobs = []db.MigrationJob{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}

// StreamStatus streams live SSE progress for a migration job.
func (h *MigrateHandler) StreamStatus(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	jobID := chi.URLParam(r, "job_id")

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	for {
		job, err := h.Store.GetMigrationJob(r.Context(), jobID, uid)
		if err != nil {
			_, _ = fmt.Fprintf(w, "event: error\ndata: %s\n\n", strconv.Quote("job not found"))
			flusher.Flush()
			return
		}

		payload, _ := json.Marshal(job)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
		flusher.Flush()

		if job.Status == "completed" || job.Status == "failed" || job.Status == "paused" || job.Status == "paused_rate_limit" {
			return
		}

		select {
		case <-r.Context().Done():
			return
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

type importLinkRequest struct {
	URL                  string  `json:"url"`
	TargetParentFolderID *string `json:"target_parent_folder_id"`
	SkipTakeoutJSON      bool    `json:"skip_takeout_json"`
	MediaOnly            bool    `json:"media_only"`
}

var driveIDPattern = regexp.MustCompile(`(?:folders/|/d/|[?&]id=)([a-zA-Z0-9_-]{10,})`)

func extractDriveID(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if m := driveIDPattern.FindStringSubmatch(trimmed); len(m) > 1 {
		return m[1]
	}
	if !strings.Contains(trimmed, "/") && len(trimmed) >= 10 {
		return trimmed
	}
	return ""
}

// ImportByLink imports a shared Google Drive file or folder directly using the master account (zero OAuth warning).
func (h *MigrateHandler) ImportByLink(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req importLinkRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	driveID := extractDriveID(req.URL)
	if driveID == "" {
		writeError(w, http.StatusBadRequest, "invalid Google Drive file or folder URL")
		return
	}

	user, err := h.Store.GetUserByID(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}

	var targetDBParent *string
	targetDriveParent := user.DriveRootFolderID
	if req.TargetParentFolderID != nil && strings.TrimSpace(*req.TargetParentFolderID) != "" {
		p := strings.TrimSpace(*req.TargetParentFolderID)
		did, err := h.Store.GetFolderDriveID(r.Context(), p, uid)
		if err != nil {
			writeError(w, http.StatusNotFound, "target folder not found")
			return
		}
		targetDBParent = &p
		targetDriveParent = did
	}

	meta, err := h.Drive.GetFileMetadata(r.Context(), driveID)
	if err != nil {
		writeError(w, http.StatusForbidden, "cannot access Drive link; share it as Viewer with admin or Anyone with link")
		return
	}

	job, err := h.Store.CreateMigrationJob(r.Context(), uid, "link:"+meta.Name)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create migration job")
		return
	}

	go h.runMasterLinkImport(job.ID, user, meta, targetDBParent, targetDriveParent, req.SkipTakeoutJSON, req.MediaOnly)
	writeJSON(w, http.StatusAccepted, job)
}

func (h *MigrateHandler) runMasterLinkImport(
	jobID string,
	user *db.User,
	rootMeta *gdrive.DriveFileMetadata,
	rootTargetDBParent *string,
	rootTargetDriveParent string,
	skipTakeoutJSON bool,
	mediaOnly bool,
) {
	ctx := context.Background()
	masterToken, err := h.Drive.GetAccessToken(ctx)
	if err != nil {
		msg := err.Error()
		_ = h.Store.FinishMigrationJob(ctx, jobID, "failed", nil, &msg)
		return
	}

	type folderNode struct {
		sourceFolderID    string
		targetDBParent    *string
		targetDriveParent string
	}
	type plannedFile struct {
		item              sourceDriveItem
		targetDBParent    *string
		targetDriveParent string
		sidecarFileID     string
	}

	var filesToCopy []plannedFile
	var totalBytes int64

	if rootMeta.MimeType != "application/vnd.google-apps.folder" {
		if !strings.HasPrefix(rootMeta.MimeType, "application/vnd.google-apps.") {
			filesToCopy = append(filesToCopy, plannedFile{
				item: sourceDriveItem{
					ID:       rootMeta.ID,
					Name:     rootMeta.Name,
					MimeType: rootMeta.MimeType,
					Size:     rootMeta.Size,
				},
				targetDBParent:    rootTargetDBParent,
				targetDriveParent: rootTargetDriveParent,
			})
			totalBytes = rootMeta.Size
		}
	} else {
		newRootDriveID, err := h.Drive.CreateFolder(ctx, rootMeta.Name, rootTargetDriveParent)
		if err != nil {
			msg := err.Error()
			_ = h.Store.FinishMigrationJob(ctx, jobID, "failed", nil, &msg)
			return
		}
		dbRootFolder, err := h.Store.CreateFolderRecord(ctx, user.ID, rootTargetDBParent, newRootDriveID, rootMeta.Name)
		if err != nil {
			msg := err.Error()
			_ = h.Store.FinishMigrationJob(ctx, jobID, "failed", nil, &msg)
			return
		}

		queue := []folderNode{{rootMeta.ID, &dbRootFolder.ID, newRootDriveID}}
		for len(queue) > 0 {
			cur := queue[0]
			queue = queue[1:]

			children, err := h.listSourceChildren(ctx, masterToken, cur.sourceFolderID)
			if err != nil {
				msg := err.Error()
				_ = h.Store.FinishMigrationJob(ctx, jobID, "failed", nil, &msg)
				return
			}

			sidecars := indexFolderSidecars(children)
			for _, item := range children {
				if item.MimeType == "application/vnd.google-apps.folder" {
					subDriveID, err := h.Drive.CreateFolder(ctx, item.Name, cur.targetDriveParent)
					if err != nil {
						continue
					}
					subDB, err := h.Store.CreateFolderRecord(ctx, user.ID, cur.targetDBParent, subDriveID, item.Name)
					if err != nil {
						continue
					}
					queue = append(queue, folderNode{item.ID, &subDB.ID, subDriveID})
				} else if !strings.HasPrefix(item.MimeType, "application/vnd.google-apps.") && !shouldSkipForOptions(item, skipTakeoutJSON, mediaOnly) {
					filesToCopy = append(filesToCopy, plannedFile{
						item:              item,
						targetDBParent:    cur.targetDBParent,
						targetDriveParent: cur.targetDriveParent,
						sidecarFileID:     findSidecarID(sidecars, item.Name),
					})
					totalBytes += item.Size
				}
			}
		}
	}

	if user.StorageUsedBytes+totalBytes > user.StorageQuotaBytes {
		msg := "insufficient storage quota for selected files"
		_ = h.Store.FinishMigrationJob(ctx, jobID, "failed", nil, &msg)
		return
	}

	_ = h.Store.UpdateMigrationJobTotals(ctx, jobID, "running", len(filesToCopy), totalBytes)

	for _, pf := range filesToCopy {
		newDriveID, copyErr := h.Drive.CopyFile(ctx, pf.item.ID, pf.item.Name, pf.targetDriveParent)
		if copyErr != nil {
			if strings.Contains(copyErr.Error(), "userRateLimitExceeded") {
				cursor := pf.item.ID
				msg := "paused due to Google 750GB/day rate limit"
				_ = h.Store.FinishMigrationJob(ctx, jobID, "paused_rate_limit", &cursor, &msg)
				return
			}
			continue
		}
		isMedia := isMediaMime(pf.item.MimeType)
		var takenAt *time.Time
		if isMedia && pf.sidecarFileID != "" {
			takenAt = h.readDriveTakeoutTakenAt(ctx, masterToken, pf.sidecarFileID)
		}

		_, err := h.Store.InsertFileAndIncrementUsage(ctx, db.FileRecord{
			UserID:         user.ID,
			ParentFolderID: pf.targetDBParent,
			DriveFileID:    newDriveID,
			Name:           pf.item.Name,
			MimeType:       pf.item.MimeType,
			SizeBytes:      pf.item.Size,
			IsPhoto:        isMedia,
			TakenAt:        takenAt,
		})
		if err == nil {
			_ = h.Store.IncrementMigrationProgress(ctx, jobID, pf.item.Size)
		}
	}

	_ = h.Store.FinishMigrationJob(ctx, jobID, "completed", nil, nil)
}

type importAlbumToGmailRequest struct {
	AccountID string   `json:"account_id"`
	Password  string   `json:"password"`
	FileIDs   []string `json:"file_ids"`
}

// ImportAlbumToGmail copies a shared album directly into one of the user's connected Gmail Drives.
func (h *MigrateHandler) ImportAlbumToGmail(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	token := chi.URLParam(r, "token")

	var req importAlbumToGmailRequest
	if err := decodeJSON(r, &req); err != nil || strings.TrimSpace(req.AccountID) == "" {
		writeError(w, http.StatusBadRequest, "account_id is required")
		return
	}

	destSess, ok := h.getSession(strings.TrimSpace(req.AccountID), uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "connected gmail session expired; reconnect in Import tab")
		return
	}

	if req.Password != "" && r.Header.Get("X-Share-Password") == "" {
		r.Header.Set("X-Share-Password", req.Password)
	}
	sh := &ShareHandler{Store: h.Store, Drive: h.Drive}
	album, statusCode, errMsg := sh.verifyAlbumAccess(r, token)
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
	for _, f := range album.Files {
		if len(selected) > 0 {
			if _, exists := selected[f.ID]; !exists {
				continue
			}
		}
		toCopy = append(toCopy, f)
	}
	if len(toCopy) == 0 {
		writeError(w, http.StatusBadRequest, "no files selected to copy")
		return
	}

	adminToken, err := h.Drive.GetAccessToken(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to obtain vault drive token")
		return
	}

	folderName := strings.TrimSpace(album.Album.Title)
	if folderName == "" {
		folderName = "Shared Album"
	}
	destFolderID, err := h.createFolderWithToken(r.Context(), destSess.AccessToken, folderName, "root")
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to create folder in destination Gmail Drive")
		return
	}

	copied := 0
	for _, f := range toCopy {
		permID, permErr := h.grantTempReaderForEmail(r.Context(), adminToken, f.DriveFileID, destSess.Email)
		if permErr != nil {
			continue
		}
		_, copyErr := h.copyFileWithToken(r.Context(), destSess.AccessToken, f.DriveFileID, f.Name, destFolderID)
		_ = h.revokeTempReader(context.Background(), adminToken, f.DriveFileID, permID)
		if copyErr == nil {
			copied++
		}
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"status":         "copied",
		"email":          destSess.Email,
		"folder_name":    folderName,
		"imported_count": copied,
	})
}

// GetLinkedGmailQuota returns storage quota (limit, usage, free) for a connected Gmail account.
func (h *MigrateHandler) GetLinkedGmailQuota(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	sessionID := chi.URLParam(r, "session_id")
	sess, ok := h.getSession(sessionID, uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "gmail session expired or not found")
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, "https://www.googleapis.com/drive/v3/about?fields=storageQuota", nil)
	req.Header.Set("Authorization", "Bearer "+sess.AccessToken)
	res, err := h.client.Do(req)
	if err != nil || res.StatusCode != http.StatusOK {
		writeError(w, http.StatusBadGateway, "failed to fetch Gmail Drive quota")
		return
	}
	defer res.Body.Close()

	var parsed struct {
		StorageQuota struct {
			Limit int64 `json:"limit,string"`
			Usage int64 `json:"usage,string"`
		} `json:"storageQuota"`
	}
	if err := json.NewDecoder(res.Body).Decode(&parsed); err != nil {
		writeError(w, http.StatusBadGateway, "invalid quota response")
		return
	}
	free := parsed.StorageQuota.Limit - parsed.StorageQuota.Usage
	if free < 0 {
		free = 0
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"email":       sess.Email,
		"limit_bytes": parsed.StorageQuota.Limit,
		"used_bytes":  parsed.StorageQuota.Usage,
		"free_bytes":  free,
	})
}

type exportToGmailRequest struct {
	TargetSessionID string  `json:"target_session_id"`
	FolderID        *string `json:"folder_id"`
}

// StartExportToGmail streams files from the user's Dshare Vault into a "Dshare_Export" folder in their connected Gmail Drive.
func (h *MigrateHandler) StartExportToGmail(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req exportToGmailRequest
	if err := decodeJSON(r, &req); err != nil || strings.TrimSpace(req.TargetSessionID) == "" {
		writeError(w, http.StatusBadRequest, "target_session_id is required")
		return
	}
	sess, ok := h.getSession(strings.TrimSpace(req.TargetSessionID), uid)
	if !ok {
		writeError(w, http.StatusUnauthorized, "target Gmail session expired or not found")
		return
	}
	if h.Drive == nil || !h.Drive.IsConfigured() {
		writeError(w, http.StatusPreconditionFailed, "Master Google Drive is not configured")
		return
	}

	allFiles, err := h.Store.ListFiles(r.Context(), uid, req.FolderID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list vault files")
		return
	}
	var exportFiles []db.FileRecord
	var totalBytes int64
	for _, f := range allFiles {
		if !f.IsFolder {
			exportFiles = append(exportFiles, f)
			totalBytes += f.SizeBytes
		}
	}
	if len(exportFiles) == 0 {
		writeError(w, http.StatusBadRequest, "no files found in selected vault folder to export")
		return
	}

	job, err := h.Store.CreateMigrationJob(r.Context(), uid, "My Vault -> "+sess.Email)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create export job")
		return
	}
	_ = h.Store.UpdateMigrationJobTotals(r.Context(), job.ID, "running", len(exportFiles), totalBytes)

	jobCtx, cancel := context.WithCancel(context.Background())
	h.mu.Lock()
	h.cancels[job.ID] = cancel
	h.mu.Unlock()

	go func() {
		defer cancel()
		defer func() {
			h.mu.Lock()
			delete(h.cancels, job.ID)
			h.mu.Unlock()
		}()

		targetFolderID, fErr := h.createFolderInAccount(jobCtx, sess.AccessToken, "Dshare_Export_"+time.Now().Format("20060102_1504"), "")
		if fErr != nil {
			msg := "failed to create Dshare_Export folder in Gmail Drive: " + fErr.Error()
			_ = h.Store.FinishMigrationJob(context.Background(), job.ID, "failed", nil, &msg)
			return
		}

		for _, f := range exportFiles {
			if jobCtx.Err() != nil {
				return
			}
			dlRes, dlErr := h.Drive.OpenDownloadStream(jobCtx, f.DriveFileID, "")
			if dlErr != nil {
				continue
			}
			if dlRes.StatusCode >= 400 {
				dlRes.Body.Close()
				continue
			}
			upErr := h.uploadStreamToGmailDrive(jobCtx, sess.AccessToken, f.Name, f.MimeType, targetFolderID, f.SizeBytes, dlRes.Body)
			dlRes.Body.Close()
			if upErr != nil {
				if strings.Contains(upErr.Error(), "storageQuotaExceeded") || strings.Contains(upErr.Error(), "403") {
					msg := "Target Gmail Drive storage is full (15GB limit). Free up space or use another Gmail."
					_ = h.Store.FinishMigrationJob(context.Background(), job.ID, "failed", nil, &msg)
					return
				}
				continue
			}
			_ = h.Store.IncrementMigrationProgress(context.Background(), job.ID, f.SizeBytes)
		}
		_ = h.Store.FinishMigrationJob(context.Background(), job.ID, "completed", nil, nil)
	}()

	writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
}

func (h *MigrateHandler) createFolderInAccount(ctx context.Context, accessToken, name, parentID string) (string, error) {
	payload := map[string]any{
		"name":     name,
		"mimeType": "application/vnd.google-apps.folder",
	}
	if parentID != "" {
		payload["parents"] = []string{parentID}
	}
	b, _ := json.Marshal(payload)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/drive/v3/files", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := h.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return "", fmt.Errorf("status %d: %s", res.StatusCode, string(errBody))
	}
	var out struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil || out.ID == "" {
		return "", fmt.Errorf("invalid folder response")
	}
	return out.ID, nil
}

func (h *MigrateHandler) uploadStreamToGmailDrive(ctx context.Context, accessToken, name, mimeType, parentID string, sizeBytes int64, body io.Reader) error {
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	meta, _ := json.Marshal(map[string]any{
		"name":     name,
		"parents":  []string{parentID},
		"mimeType": mimeType,
	})
	initReq, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", bytes.NewReader(meta))
	initReq.Header.Set("Authorization", "Bearer "+accessToken)
	initReq.Header.Set("Content-Type", "application/json; charset=UTF-8")
	if sizeBytes > 0 {
		initReq.Header.Set("X-Upload-Content-Length", strconv.FormatInt(sizeBytes, 10))
	}
	initRes, err := h.client.Do(initReq)
	if err != nil {
		return err
	}
	initRes.Body.Close()
	uploadURL := initRes.Header.Get("Location")
	if initRes.StatusCode >= 400 || uploadURL == "" {
		return fmt.Errorf("init upload failed (%d)", initRes.StatusCode)
	}

	upReq, _ := http.NewRequestWithContext(ctx, http.MethodPut, uploadURL, body)
	upReq.Header.Set("Content-Type", mimeType)
	if sizeBytes > 0 {
		upReq.ContentLength = sizeBytes
	}
	upClient := &http.Client{Timeout: 0}
	upRes, err := upClient.Do(upReq)
	if err != nil {
		return err
	}
	defer upRes.Body.Close()
	if upRes.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(upRes.Body, 512))
		return fmt.Errorf("upload failed (%d): %s", upRes.StatusCode, string(errBody))
	}
	return nil
}
