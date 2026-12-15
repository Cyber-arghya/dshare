package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/gdrive"
	"github.com/dshare/private-cloud/internal/security"
)

type mockStore struct {
	users       map[string]*db.User
	files       map[string]*db.FileRecord
	shares      map[string]*db.ShareLinkWithFile
	folderDrive map[string]string
	settings    map[string]string
}

func newMockStore() *mockStore {
	return &mockStore{
		users:       make(map[string]*db.User),
		files:       make(map[string]*db.FileRecord),
		shares:      make(map[string]*db.ShareLinkWithFile),
		folderDrive: make(map[string]string),
		settings:    make(map[string]string),
	}
}

func (m *mockStore) GetSetting(ctx context.Context, key string) (string, error) {
	v, ok := m.settings[key]
	if !ok {
		return "", db.ErrNotFound
	}
	return v, nil
}
func (m *mockStore) SetSetting(ctx context.Context, key, value string) error {
	m.settings[key] = value
	return nil
}
func (m *mockStore) ListInvites(ctx context.Context, createdByFilter *string) ([]db.InviteRecord, error) {
	return nil, nil
}
func (m *mockStore) DeleteInvite(ctx context.Context, code string, modIDFilter *string) error {
	return nil
}
func (m *mockStore) ListUsers(ctx context.Context) ([]db.User, error) {
	var out []db.User
	for _, u := range m.users {
		out = append(out, *u)
	}
	return out, nil
}
func (m *mockStore) UpdateUserQuota(ctx context.Context, userID string, quotaBytes int64) error {
	u, ok := m.users[userID]
	if !ok {
		return db.ErrNotFound
	}
	u.StorageQuotaBytes = quotaBytes
	return nil
}
func (m *mockStore) SetUserActive(ctx context.Context, userID string, isActive bool) error {
	u, ok := m.users[userID]
	if !ok {
		return db.ErrNotFound
	}
	u.IsActive = isActive
	return nil
}
func (m *mockStore) DeleteUser(ctx context.Context, userID string) (string, error) {
	u, ok := m.users[userID]
	if !ok {
		return "", db.ErrNotFound
	}
	delete(m.users, userID)
	return u.DriveRootFolderID, nil
}
func (m *mockStore) GetSystemStats(ctx context.Context) (*db.SystemStats, error) {
	return &db.SystemStats{TotalUsers: int64(len(m.users))}, nil
}

func (m *mockStore) CreateInvite(ctx context.Context, code string, quotaBytes int64, label *string, expiresAt *time.Time, createdBy *string) error {
	return nil
}
func (m *mockStore) CreateInviteWithOptions(ctx context.Context, inv db.InviteRecord) error {
	return nil
}
func (m *mockStore) CreateInviteFromModPool(ctx context.Context, modID, code string, quotaBytes int64, label *string, expiresAt *time.Time) error {
	return nil
}
func (m *mockStore) UpdateModPoolLimit(ctx context.Context, userID string, limitBytes int64) error {
	return nil
}
func (m *mockStore) UpdateUserDetails(ctx context.Context, userID string, contactPhone, socialLink, notes *string, nextPaymentAt *time.Time, billingStatus *string) error {
	return nil
}
func (m *mockStore) MarkUserPaid(ctx context.Context, userID string, days int) error {
	return nil
}
func (m *mockStore) CreditUserOffline(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error {
	return nil
}
func (m *mockStore) ProcessBillingGraceAndSuspensions(ctx context.Context) error {
	return nil
}
func (m *mockStore) GetTotalCommittedModRemaining(ctx context.Context) (int64, error) {
	return 0, nil
}
func (m *mockStore) NotifyAdmins(ctx context.Context, typ, title, message, actionType, actionRefID string) error {
	return nil
}
func (m *mockStore) NotifyUser(ctx context.Context, userID, typ, title, message, actionType, actionRefID string) error {
	return nil
}
func (m *mockStore) ListNotifications(ctx context.Context, userID string) ([]db.NotificationRecord, error) {
	return nil, nil
}
func (m *mockStore) MarkNotificationRead(ctx context.Context, id, userID string) error {
	return nil
}
func (m *mockStore) MarkAllNotificationsRead(ctx context.Context, userID string) error {
	return nil
}
func (m *mockStore) RecordManualPayment(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error {
	return nil
}
func (m *mockStore) SubmitBkashPayment(ctx context.Context, userID string, days, planAmountBDT, sentAmountBDT int, trxID, senderPhone, paymentTime, proofDriveFileID string) (*db.PaymentRecord, bool, error) {
	return &db.PaymentRecord{ID: "p-1", Status: "pending"}, false, nil
}
func (m *mockStore) IngestBkashSMS(ctx context.Context, trxID string, amountBDT int, senderPhone, smsTime, rawSMS string) (string, error) {
	return "", nil
}
func (m *mockStore) ListUserPayments(ctx context.Context, userID string) ([]db.PaymentRecord, error) {
	return nil, nil
}
func (m *mockStore) ListPendingPayments(ctx context.Context) ([]db.PendingPaymentRecord, error) {
	return nil, nil
}
func (m *mockStore) GetPaymentByID(ctx context.Context, paymentID string) (*db.PaymentRecord, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) ApprovePayment(ctx context.Context, paymentID, adminEmail string) (string, error) {
	return "", nil
}
func (m *mockStore) RejectPayment(ctx context.Context, paymentID string) error {
	return nil
}
func (m *mockStore) PayWithWallet(ctx context.Context, userID string, days, amountBDT int) (*db.PaymentRecord, error) {
	return &db.PaymentRecord{ID: "p-w1", Method: "wallet", Status: "verified"}, nil
}
func (m *mockStore) SubscribeWithWallet(ctx context.Context, userID string, days, baseAmountBDT int, couponCode string) (*db.PaymentRecord, error) {
	return &db.PaymentRecord{ID: "p-s1", Method: "wallet", PaymentType: "subscription", Status: "verified"}, nil
}
func (m *mockStore) PreviewCoupon(ctx context.Context, code string, baseAmountBDT int) (*db.CouponRecord, int, int, error) {
	return nil, 0, baseAmountBDT, nil
}
func (m *mockStore) CreateCoupon(ctx context.Context, code, discountType string, discountValue, maxUses int, expiresAt *time.Time) (*db.CouponRecord, error) {
	return &db.CouponRecord{ID: "c-1", Code: code}, nil
}
func (m *mockStore) ListCoupons(ctx context.Context) ([]db.CouponRecord, error) {
	return nil, nil
}
func (m *mockStore) ToggleCoupon(ctx context.Context, id string) error {
	return nil
}
func (m *mockStore) DeleteCoupon(ctx context.Context, id string) error {
	return nil
}
func (m *mockStore) GetAdminFinanceSummary(ctx context.Context, statusFilter string) (*db.FinanceSummary, error) {
	return &db.FinanceSummary{}, nil
}
func (m *mockStore) TransferWalletBalance(ctx context.Context, senderID, targetUIDOrEmail string, amountBDT int, note string) (*db.WalletTransferRecord, error) {
	return &db.WalletTransferRecord{ID: "tr-1", AmountBDT: amountBDT}, nil
}
func (m *mockStore) ListUserTransfers(ctx context.Context, userID string) ([]db.WalletTransferRecord, error) {
	return nil, nil
}
func (m *mockStore) SetUserOAuthMigrate(ctx context.Context, userID string, allowed bool) error {
	return nil
}
func (m *mockStore) SetUserMaxLinkedGmails(ctx context.Context, userID string, maxGmails int) error {
	return nil
}
func (m *mockStore) UpdateUserRole(ctx context.Context, userID, role string) error {
	return nil
}
func (m *mockStore) SetResetToken(ctx context.Context, userID, tokenHash string, expiresAt time.Time) error {
	return nil
}
func (m *mockStore) ResetPasswordByToken(ctx context.Context, tokenHash, newPasswordHash string) error {
	return nil
}
func (m *mockStore) UpdateUserPassword(ctx context.Context, userID, newPasswordHash string) error {
	return nil
}
func (m *mockStore) RegisterWithInvite(ctx context.Context, email, passwordHash, inviteCode, driveRootFolderID string) (*db.User, error) {
	return nil, db.ErrInvalidInvite
}
func (m *mockStore) CountUsers(ctx context.Context) (int64, error) {
	return int64(len(m.users)), nil
}
func (m *mockStore) CreateAdminUser(ctx context.Context, email, passwordHash, driveRootFolderID string, quotaBytes int64) (*db.User, error) {
	return nil, nil
}
func (m *mockStore) GetUserByEmail(ctx context.Context, email string) (*db.User, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) GetUserByID(ctx context.Context, userID string) (*db.User, error) {
	u, ok := m.users[userID]
	if !ok {
		return nil, db.ErrNotFound
	}
	return u, nil
}
func (m *mockStore) ListFiles(ctx context.Context, userID string, parentFolderID *string) ([]db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) ListPhotos(ctx context.Context, userID string) ([]db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) GetFileByID(ctx context.Context, fileID, userID string) (*db.FileRecord, error) {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID {
		return nil, db.ErrNotFound
	}
	return f, nil
}
func (m *mockStore) GetFolderDriveID(ctx context.Context, folderID, userID string) (string, error) {
	key := userID + ":" + folderID
	id, ok := m.folderDrive[key]
	if !ok {
		return "", db.ErrNotFound
	}
	return id, nil
}
func (m *mockStore) FindFileByHash(ctx context.Context, userID, fileHash string) (*db.FileRecord, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) CreateFolderRecord(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string) (*db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) InsertFileAndIncrementUsage(ctx context.Context, rec db.FileRecord) (*db.FileRecord, error) {
	rec.ID = "file-new"
	m.files[rec.ID] = &rec
	m.users[rec.UserID].StorageUsedBytes += rec.SizeBytes
	return &rec, nil
}
func (m *mockStore) SearchFiles(ctx context.Context, userID, query string) ([]db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) ListStarredFiles(ctx context.Context, userID string) ([]db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) ListTrashedFiles(ctx context.Context, userID string) ([]db.FileRecord, error) {
	return nil, nil
}
func (m *mockStore) TrashFile(ctx context.Context, fileID, userID string) error {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID {
		return db.ErrNotFound
	}
	now := time.Now().UTC()
	f.TrashedAt = &now
	return nil
}
func (m *mockStore) RestoreFile(ctx context.Context, fileID, userID string) error {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID || f.TrashedAt == nil {
		return db.ErrNotFound
	}
	f.TrashedAt = nil
	return nil
}
func (m *mockStore) EmptyTrash(ctx context.Context, userID string) ([]string, error) {
	return nil, nil
}
func (m *mockStore) MoveFile(ctx context.Context, fileID, userID string, newParentID *string) error {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID {
		return db.ErrNotFound
	}
	f.ParentFolderID = newParentID
	return nil
}
func (m *mockStore) RenameFile(ctx context.Context, fileID, userID, newName string) error {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID {
		return db.ErrNotFound
	}
	f.Name = newName
	return nil
}
func (m *mockStore) SetFileStarred(ctx context.Context, fileID, userID string, starred bool) error {
	f, ok := m.files[fileID]
	if !ok || f.UserID != userID {
		return db.ErrNotFound
	}
	f.IsStarred = starred
	return nil
}
func (m *mockStore) DeleteFileAndDecrementUsage(ctx context.Context, fileID, userID string) (string, error) {
	return "", db.ErrNotFound
}
func (m *mockStore) CreateShareLink(ctx context.Context, link db.ShareLink) (*db.ShareLink, error) {
	link.ID = "share-1"
	f := m.files[link.FileID]
	m.shares[link.ShortToken] = &db.ShareLinkWithFile{
		Link:        link,
		FileName:    f.Name,
		MimeType:    f.MimeType,
		SizeBytes:   f.SizeBytes,
		DriveFileID: f.DriveFileID,
	}
	return &link, nil
}
func (m *mockStore) GetShareLinkByToken(ctx context.Context, token string) (*db.ShareLinkWithFile, error) {
	s, ok := m.shares[token]
	if !ok {
		return nil, db.ErrNotFound
	}
	return s, nil
}
func (m *mockStore) ListUserShareLinks(ctx context.Context, userID string) ([]db.ShareLinkItem, error) {
	var out []db.ShareLinkItem
	for _, s := range m.shares {
		if s.Link.UserID == userID {
			out = append(out, db.ShareLinkItem{
				ID:                s.Link.ID,
				FileID:            s.Link.FileID,
				FileName:          s.FileName,
				SizeBytes:         s.SizeBytes,
				ShortToken:        s.Link.ShortToken,
				PasswordProtected: s.Link.PasswordHash != nil,
				ExpiresAt:         s.Link.ExpiresAt,
				CreatedAt:         s.Link.CreatedAt,
			})
		}
	}
	return out, nil
}
func (m *mockStore) DeleteShareLink(ctx context.Context, shareID, userID string) error {
	for tok, s := range m.shares {
		if s.Link.ID == shareID && s.Link.UserID == userID {
			delete(m.shares, tok)
			return nil
		}
	}
	return db.ErrNotFound
}
func (m *mockStore) CreateSharedAlbum(ctx context.Context, album db.SharedAlbum) (*db.SharedAlbum, error) {
	album.ID = "alb-1"
	return &album, nil
}
func (m *mockStore) GetSharedAlbumByToken(ctx context.Context, token string) (*db.SharedAlbumWithFiles, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) ListUserSharedAlbums(ctx context.Context, userID string) ([]db.SharedAlbumItem, error) {
	return nil, nil
}
func (m *mockStore) UpdateSharedAlbum(ctx context.Context, albumID, userID, title string, fileIDs []string) error {
	return nil
}
func (m *mockStore) DeleteSharedAlbum(ctx context.Context, albumID, userID string) error {
	return nil
}
func (m *mockStore) CreateMigrationJob(ctx context.Context, userID, sourceEmail string) (*db.MigrationJob, error) {
	return &db.MigrationJob{ID: "job-1", UserID: userID, SourceEmail: sourceEmail, Status: "pending"}, nil
}
func (m *mockStore) GetMigrationJob(ctx context.Context, jobID, userID string) (*db.MigrationJob, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) ListMigrationJobs(ctx context.Context, userID string) ([]db.MigrationJob, error) {
	return nil, nil
}
func (m *mockStore) UpdateMigrationJobTotals(ctx context.Context, jobID, status string, totalFiles int, totalBytes int64) error {
	return nil
}
func (m *mockStore) IncrementMigrationProgress(ctx context.Context, jobID string, copiedBytes int64) error {
	return nil
}
func (m *mockStore) FinishMigrationJob(ctx context.Context, jobID, status string, lastCursor, errMsg *string) error {
	return nil
}
func (m *mockStore) DeleteMigrationJob(ctx context.Context, jobID, userID string) error {
	return nil
}
func (m *mockStore) SaveLinkedGmail(ctx context.Context, userID, email, refreshToken string) (*db.LinkedGmail, error) {
	return &db.LinkedGmail{ID: "lg-1", UserID: userID, Email: email}, nil
}
func (m *mockStore) SaveLinkedGmailWithApp(ctx context.Context, userID, email, refreshToken string, oauthAppID *string) (*db.LinkedGmail, error) {
	return &db.LinkedGmail{ID: "lg-1", UserID: userID, Email: email, OAuthAppID: oauthAppID}, nil
}
func (m *mockStore) ListLinkedGmails(ctx context.Context, userID string) ([]db.LinkedGmail, error) {
	return nil, nil
}
func (m *mockStore) GetLinkedGmail(ctx context.Context, id, userID string) (*db.LinkedGmail, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) DeleteLinkedGmail(ctx context.Context, id, userID string) error {
	return nil
}
func (m *mockStore) ListOAuthApps(ctx context.Context) ([]db.OAuthAppRecord, error) { return nil, nil }
func (m *mockStore) GetActiveOAuthApp(ctx context.Context) (*db.OAuthAppRecord, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) GetOAuthAppByID(ctx context.Context, id string) (*db.OAuthAppRecord, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) CreateOAuthApp(ctx context.Context, name, clientID, clientSecret string, capLimit, priorOffset int, activate bool) (*db.OAuthAppRecord, error) {
	return &db.OAuthAppRecord{ID: "oa-1", Name: name, ClientID: clientID, CapLimit: capLimit}, nil
}
func (m *mockStore) ActivateOAuthApp(ctx context.Context, id string) error { return nil }
func (m *mockStore) UpdateOAuthApp(ctx context.Context, id string, capLimit, priorOffset int) error {
	return nil
}
func (m *mockStore) RecordOAuthConsentedEmail(ctx context.Context, appID, email string) error { return nil }
func (m *mockStore) CreateDataExportRequest(ctx context.Context, userID string) (*db.DataExportRequestRecord, error) {
	return &db.DataExportRequestRecord{ID: "ex-1", UserID: userID, Status: "pending"}, nil
}
func (m *mockStore) ListDataExportRequests(ctx context.Context) ([]db.DataExportRequestRecord, error) {
	return nil, nil
}
func (m *mockStore) GetUserLatestDataExportRequest(ctx context.Context, userID string) (*db.DataExportRequestRecord, error) {
	return nil, db.ErrNotFound
}
func (m *mockStore) FulfillDataExportRequest(ctx context.Context, id, driveURL, permissionID string) (*db.DataExportRequestRecord, error) {
	return &db.DataExportRequestRecord{ID: id, Status: "ready", DriveURL: &driveURL}, nil
}
func (m *mockStore) RevokeDataExportRequest(ctx context.Context, id string) (*db.DataExportRequestRecord, error) {
	return &db.DataExportRequestRecord{ID: id, Status: "revoked"}, nil
}
func (m *mockStore) RejectDataExportRequest(ctx context.Context, id string) (*db.DataExportRequestRecord, error) {
	return &db.DataExportRequestRecord{ID: id, Status: "revoked"}, nil
}
func (m *mockStore) DeleteDataExportRequest(ctx context.Context, id string) error { return nil }
func (m *mockStore) ListExpiredDataExportRequests(ctx context.Context, olderThan time.Duration) ([]db.DataExportRequestRecord, error) {
	return nil, nil
}
func (m *mockStore) EnsurePrimaryMasterDrive(ctx context.Context, clientID, clientSecret, refreshToken, rootFolderID, email string) error {
	return nil
}
func (m *mockStore) ListMasterDrives(ctx context.Context) ([]db.MasterDrive, error) {
	return nil, nil
}
func (m *mockStore) ListMasterDrivesWithSecrets(ctx context.Context) ([]db.MasterDrive, error) {
	return nil, nil
}
func (m *mockStore) CreateMasterDrive(ctx context.Context, d db.MasterDrive, setWriteTarget bool) (*db.MasterDrive, error) {
	d.ID = 2
	d.IsWriteTarget = setWriteTarget
	return &d, nil
}
func (m *mockStore) UpdateMasterDrive(ctx context.Context, id int, label *string, isWriteTarget *bool, isReadOnly *bool) error {
	return nil
}
func (m *mockStore) DeleteMasterDrive(ctx context.Context, id int) error { return nil }
func (m *mockStore) GetUserDriveRoot(ctx context.Context, userID string, masterDriveID int) (string, error) {
	return "", db.ErrNotFound
}
func (m *mockStore) SaveUserDriveRoot(ctx context.Context, userID string, masterDriveID int, folderID string) error {
	return nil
}
func (m *mockStore) CreateFolderRecordOnDrive(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string, masterDriveID int) (*db.FileRecord, error) {
	return m.CreateFolderRecord(ctx, userID, parentFolderID, driveFileID, name)
}

type mockDrive struct {
	lastOrigin string
	meta       *gdrive.DriveFileMetadata
	deleted    []string
}

func (m *mockDrive) IsConfigured() bool                                    { return true }
func (m *mockDrive) Configure(clientID, clientSecret, refreshToken string) {}
func (m *mockDrive) ExchangeAuthCode(ctx context.Context, clientID, clientSecret, code, redirectURI string) (string, error) {
	return "mock-refresh", nil
}
func (m *mockDrive) FindOrCreateRootFolder(ctx context.Context, name string) (string, error) {
	return "mock-root", nil
}

func (m *mockDrive) CreateFolder(ctx context.Context, name, parentID string) (string, error) {
	return "drive-folder-1", nil
}
func (m *mockDrive) InitResumableUpload(ctx context.Context, name, mimeType string, sizeBytes int64, parentID, origin string) (string, error) {
	m.lastOrigin = origin
	return "https://www.googleapis.com/upload/drive/v3/files?upload_id=abc", nil
}
func (m *mockDrive) GetFileMetadata(ctx context.Context, driveFileID string) (*gdrive.DriveFileMetadata, error) {
	return m.meta, nil
}
func (m *mockDrive) MoveFile(ctx context.Context, driveFileID, oldParentID, newParentID string) error {
	return nil
}
func (m *mockDrive) RenameFile(ctx context.Context, driveFileID, newName string) error {
	return nil
}
func (m *mockDrive) CopyFile(ctx context.Context, driveFileID, newName, targetParentID string) (string, error) {
	return "copied-drive-id", nil
}
func (m *mockDrive) GetAccessToken(ctx context.Context) (string, error) {
	return "mock-token", nil
}
func (m *mockDrive) DeleteFile(ctx context.Context, driveFileID string) error {
	m.deleted = append(m.deleted, driveFileID)
	return nil
}
func (m *mockDrive) OpenDownloadStream(ctx context.Context, driveFileID, rangeHeader string) (*http.Response, error) {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"text/plain"}},
		Body:       io.NopCloser(strings.NewReader("hello private cloud")),
	}, nil
}
func (m *mockDrive) GetDriveQuota(ctx context.Context) (*gdrive.DriveQuota, error) {
	return &gdrive.DriveQuota{Limit: 5000000000000, Usage: 1000000}, nil
}
func (m *mockDrive) OpenThumbnailStream(ctx context.Context, driveFileID string) (*http.Response, error) {
	return nil, nil
}
func (m *mockDrive) ShareFolderAnyoneReadOnly(ctx context.Context, folderID string) (string, string, error) {
	return "https://drive.google.com/drive/folders/" + folderID, "perm-1", nil
}
func (m *mockDrive) RevokePermission(ctx context.Context, fileID, permissionID string) error {
	return nil
}

func withAuthUser(r *http.Request, userID string) *http.Request {
	ctx := context.WithValue(r.Context(), ctxUserIDKey, userID)
	ctx = context.WithValue(ctx, ctxRoleKey, "user")
	return r.WithContext(ctx)
}

func TestUploadInitQuotaAndIDORAndOrigin(t *testing.T) {
	store := newMockStore()
	store.users["u1"] = &db.User{
		ID:                "u1",
		DriveRootFolderID: "drive-root-u1",
		StorageQuotaBytes: 1000,
		StorageUsedBytes:  900,
	}
	drive := &mockDrive{}
	h := &FileHandler{Store: store, Drive: drive}

	// 1. Quota exceeded
	req := httptest.NewRequest(http.MethodPost, "/files/upload-init", bytes.NewBufferString(`{"name":"big.bin","mime_type":"application/octet-stream","size_bytes":200}`))
	req = withAuthUser(req, "u1")
	w := httptest.NewRecorder()
	h.UploadInit(w, req)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for quota exceeded, got %d", w.Code)
	}

	// 2. IDOR: parent folder belonging to another user must be rejected
	store.folderDrive["u2:folder-u2"] = "drive-folder-u2"
	req = httptest.NewRequest(http.MethodPost, "/files/upload-init", bytes.NewBufferString(`{"name":"a.txt","mime_type":"text/plain","size_bytes":50,"parent_folder_id":"folder-u2"}`))
	req = withAuthUser(req, "u1")
	w = httptest.NewRecorder()
	h.UploadInit(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for foreign parent_folder_id, got %d", w.Code)
	}

	// 3. Valid request forwards Origin header
	req = httptest.NewRequest(http.MethodPost, "/files/upload-init", bytes.NewBufferString(`{"name":"a.txt","mime_type":"text/plain","size_bytes":50}`))
	req.Header.Set("Origin", "https://cloud.example.com")
	req = withAuthUser(req, "u1")
	w = httptest.NewRecorder()
	h.UploadInit(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if drive.lastOrigin != "https://cloud.example.com" {
		t.Fatalf("expected Origin forwarded to Google Drive, got %q", drive.lastOrigin)
	}
}

func TestUploadCompleteVerifiesDriveParentAndSize(t *testing.T) {
	store := newMockStore()
	store.users["u1"] = &db.User{
		ID:                "u1",
		DriveRootFolderID: "drive-root-u1",
		StorageQuotaBytes: 1000,
		StorageUsedBytes:  900,
	}
	drive := &mockDrive{
		meta: &gdrive.DriveFileMetadata{
			ID:      "g-1",
			Name:    "real.bin",
			Size:    500, // Exceeds remaining 100 bytes!
			Parents: []string{"drive-root-u1"},
		},
	}
	h := &FileHandler{Store: store, Drive: drive}

	req := httptest.NewRequest(http.MethodPost, "/files/upload-complete", bytes.NewBufferString(`{"drive_file_id":"g-1","name":"real.bin"}`))
	req = withAuthUser(req, "u1")
	w := httptest.NewRecorder()
	h.UploadComplete(w, req)

	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 when Drive reports actual size > remaining quota, got %d", w.Code)
	}
	if len(drive.deleted) != 1 || drive.deleted[0] != "g-1" {
		t.Fatalf("expected oversized orphan file to be deleted from Drive, got %v", drive.deleted)
	}
}

func TestShareLinkPasswordAndExpiry(t *testing.T) {
	store := newMockStore()
	pwHash, _ := security.HashPassword("secret123")
	future := time.Now().UTC().Add(time.Hour)
	store.shares["tok1"] = &db.ShareLinkWithFile{
		Link: db.ShareLink{
			ShortToken:   "tok1",
			PasswordHash: &pwHash,
			ExpiresAt:    &future,
		},
		FileName:    "doc.txt",
		MimeType:    "text/plain",
		SizeBytes:   19,
		DriveFileID: "g-doc",
	}

	h := &ShareHandler{Store: store, Drive: &mockDrive{}}
	r := chi.NewRouter()
	r.Get("/s/{token}/download", h.DownloadShareLink)

	// Wrong password -> 401
	req := httptest.NewRequest(http.MethodGet, "/s/tok1/download", nil)
	req.Header.Set("X-Share-Password", "wrong")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong share password, got %d", w.Code)
	}

	// Correct password -> 200 + streamed body
	req = httptest.NewRequest(http.MethodGet, "/s/tok1/download", nil)
	req.Header.Set("X-Share-Password", "secret123")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if w.Body.String() != "hello private cloud" {
		t.Fatalf("unexpected streamed body: %q", w.Body.String())
	}

	// Expired link -> 410 Gone
	past := time.Now().UTC().Add(-time.Minute)
	store.shares["tok1"].Link.ExpiresAt = &past
	req = httptest.NewRequest(http.MethodGet, "/s/tok1/download", nil)
	req.Header.Set("X-Share-Password", "secret123")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusGone {
		t.Fatalf("expected 410 Gone for expired link, got %d", w.Code)
	}
	_ = json.NewDecoder
}

func TestAdminUserManagementAndSelfProtection(t *testing.T) {
	store := newMockStore()
	store.users["admin-1"] = &db.User{ID: "admin-1", Email: "admin@test.local", Role: "admin", IsActive: true}
	store.users["user-1"] = &db.User{ID: "user-1", Email: "u1@test.local", Role: "user", IsActive: true, StorageQuotaBytes: 100}

	h := &AdminHandler{Store: store, Drive: &mockDrive{}}
	r := chi.NewRouter()
	r.Patch("/admin/users/{id}", h.UpdateUser)
	r.Delete("/admin/users/{id}", h.DeleteUser)

	// Admin cannot suspend themselves
	req := httptest.NewRequest(http.MethodPatch, "/admin/users/admin-1", bytes.NewBufferString(`{"is_active":false}`))
	req = withAuthUser(req, "admin-1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when suspending self, got %d", w.Code)
	}

	// Admin can update user quota and suspend user
	req = httptest.NewRequest(http.MethodPatch, "/admin/users/user-1", bytes.NewBufferString(`{"storage_quota_bytes":500,"is_active":false}`))
	req = withAuthUser(req, "admin-1")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 updating user, got %d: %s", w.Code, w.Body.String())
	}
	if store.users["user-1"].StorageQuotaBytes != 500 || store.users["user-1"].IsActive {
		t.Fatalf("expected user-1 updated, got %+v", store.users["user-1"])
	}
}

func TestUserListAndRevokeOwnShareLink(t *testing.T) {
	store := newMockStore()
	store.shares["tok-u1"] = &db.ShareLinkWithFile{
		Link:     db.ShareLink{ID: "s-1", FileID: "f-1", UserID: "u1", ShortToken: "tok-u1"},
		FileName: "notes.pdf",
	}

	h := &ShareHandler{Store: store, Drive: &mockDrive{}}
	r := chi.NewRouter()
	r.Get("/share", h.ListMyShares)
	r.Delete("/share/{id}", h.RevokeMyShare)

	// User u1 lists their share links
	req := httptest.NewRequest(http.MethodGet, "/share", nil)
	req = withAuthUser(req, "u1")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "tok-u1") {
		t.Fatalf("expected u1 share link in list, got %d: %s", w.Code, w.Body.String())
	}

	// User u2 cannot revoke u1's share link (IDOR protection)
	req = httptest.NewRequest(http.MethodDelete, "/share/s-1", nil)
	req = withAuthUser(req, "u2")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when u2 tries to revoke u1 share, got %d", w.Code)
	}

	// User u1 revokes their own share link
	req = httptest.NewRequest(http.MethodDelete, "/share/s-1", nil)
	req = withAuthUser(req, "u1")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 when u1 revokes own share, got %d", w.Code)
	}
}

func TestMakeCopyName(t *testing.T) {
	existing := []db.FileRecord{
		{Name: "report.pdf"},
		{Name: "report-copy.pdf"},
		{Name: "report-copy-1.pdf"},
	}
	got := makeCopyName("report.pdf", existing)
	if got != "report-copy-2.pdf" {
		t.Fatalf("expected report-copy-2.pdf, got %q", got)
	}
}

func TestExtractDriveID(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://drive.google.com/drive/folders/1vb1WKaqBw_WxBCxDqNQUSq_ioDQXM5pB?usp=sharing", "1vb1WKaqBw_WxBCxDqNQUSq_ioDQXM5pB"},
		{"https://drive.google.com/file/d/1tL07ZFwYAwPsuqN7FeTwGyhAF93u0vck/view?usp=drive_link", "1tL07ZFwYAwPsuqN7FeTwGyhAF93u0vck"},
		{"https://drive.google.com/open?id=1A2B3C4D5E6F7G8H9I", "1A2B3C4D5E6F7G8H9I"},
	}
	for _, tc := range cases {
		if got := extractDriveID(tc.in); got != tc.want {
			t.Fatalf("extractDriveID(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRateLimitByIP(t *testing.T) {
	mw := RateLimitByIP(3, time.Minute)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "/auth/login", nil)
		req.RemoteAddr = "203.0.113.10:12345"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d: expected 200, got %d", i+1, rec.Code)
		}
	}

	req4 := httptest.NewRequest(http.MethodPost, "/auth/login", nil)
	req4.RemoteAddr = "203.0.113.10:12345"
	rec4 := httptest.NewRecorder()
	handler.ServeHTTP(rec4, req4)
	if rec4.Code != http.StatusTooManyRequests {
		t.Fatalf("attempt 4: expected 429, got %d", rec4.Code)
	}
}
