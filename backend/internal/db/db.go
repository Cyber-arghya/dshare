package db

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound     = errors.New("record not found")
	ErrInvalidInvite = errors.New("invite code is invalid or already used")
	ErrEmailExists   = errors.New("email already registered")
	ErrQuotaExceeded = errors.New("quota exceeded")
)

// User represents a tenant account in the private cloud.
type User struct {
	ID                string    `json:"id"`
	UIDCode           string    `json:"uid_code"`
	Email             string    `json:"email"`
	PasswordHash      string    `json:"-"`
	Role              string    `json:"role"`
	IsActive          bool      `json:"is_active"`
	CanOAuthMigrate   bool      `json:"can_oauth_migrate"`
	MaxLinkedGmails   int       `json:"max_linked_gmails"`
	LinkedGmailsCount int       `json:"linked_gmails_count"`
	DriveRootFolderID string    `json:"drive_root_folder_id"`
	StorageQuotaBytes int64     `json:"storage_quota_bytes"`
	StorageUsedBytes  int64     `json:"storage_used_bytes"`
	ModPoolLimitBytes int64      `json:"mod_pool_limit_bytes"`
	ModPoolUsedBytes  int64      `json:"mod_pool_used_bytes"`
	InvitedBy         *string    `json:"invited_by,omitempty"`
	InvitedByEmail    *string    `json:"invited_by_email,omitempty"`
	ContactPhone      *string    `json:"contact_phone,omitempty"`
	SocialLink        *string    `json:"social_link,omitempty"`
	Notes             *string    `json:"notes,omitempty"`
	NextPaymentAt     *time.Time `json:"next_payment_at,omitempty"`
	BillingStatus     string     `json:"billing_status"`
	WalletBalanceBDT  int        `json:"wallet_balance_bdt"`
	LifetimePaidBDT   int        `json:"lifetime_paid_bdt"`
	CreatedAt         time.Time  `json:"created_at"`
}

// NotificationRecord represents an in-app notification for a user or admin.
type NotificationRecord struct {
	ID          string    `json:"id"`
	UserID      string    `json:"user_id"`
	Type        string    `json:"type"`
	Title       string    `json:"title"`
	Message     string    `json:"message"`
	ActionType  *string   `json:"action_type,omitempty"`
	ActionRefID *string   `json:"action_ref_id,omitempty"`
	IsRead      bool      `json:"is_read"`
	CreatedAt   time.Time `json:"created_at"`
}

// PaymentRecord tracks a subscription payment (bKash auto-verified or manual).
type PaymentRecord struct {
	ID                string     `json:"id"`
	UserID            string     `json:"user_id"`
	DaysAdded         int        `json:"days_added"`
	AmountBDT         int        `json:"amount_bdt"`
	SentAmountBDT     int        `json:"sent_amount_bdt"`
	WalletCreditedBDT int        `json:"wallet_credited_bdt"`
	Method            string     `json:"method"`
	PaymentType       string     `json:"payment_type"`
	CouponCode        *string    `json:"coupon_code,omitempty"`
	DiscountBDT       int        `json:"discount_bdt"`
	TrxID            *string    `json:"trx_id,omitempty"`
	SenderPhone      *string    `json:"sender_phone,omitempty"`
	PaymentTime      *string    `json:"payment_time,omitempty"`
	ProofDriveFileID   *string    `json:"proof_drive_file_id,omitempty"`
	ProofMasterDriveID int        `json:"proof_master_drive_id"`
	ApprovedBy       *string    `json:"approved_by,omitempty"`
	Status           string     `json:"status"`
	VerifiedAt       *time.Time `json:"verified_at,omitempty"`
	CreatedAt        time.Time  `json:"created_at"`
}

// PendingPaymentRecord enriches a pending payment with user email & any arrived SMS details for Admin review.
type PendingPaymentRecord struct {
	PaymentRecord
	UserEmail    string  `json:"user_email"`
	SMSAmountBDT *int    `json:"sms_amount_bdt,omitempty"`
	SMSSender    *string `json:"sms_sender,omitempty"`
	SMSTime      *string `json:"sms_time,omitempty"`
}

// CouponRecord represents a discount coupon configurable by Admin.
type CouponRecord struct {
	ID            string     `json:"id"`
	Code          string     `json:"code"`
	DiscountType  string     `json:"discount_type"`
	DiscountValue int        `json:"discount_value"`
	MaxUses       int        `json:"max_uses"`
	UsedCount     int        `json:"used_count"`
	ExpiresAt     *time.Time `json:"expires_at,omitempty"`
	IsActive      bool       `json:"is_active"`
	CreatedAt     time.Time  `json:"created_at"`
}

// LeaderboardEntry ranks users by lifetime paid BDT.
type LeaderboardEntry struct {
	UserID           string     `json:"user_id"`
	Email            string     `json:"email"`
	LifetimePaidBDT  int        `json:"lifetime_paid_bdt"`
	PurchasedBDT     int        `json:"purchased_bdt"`
	PurchaseCount    int        `json:"purchase_count"`
	WalletBalanceBDT int        `json:"wallet_balance_bdt"`
	BillingStatus    string     `json:"billing_status"`
	NextPaymentAt    *time.Time `json:"next_payment_at,omitempty"`
}

// FinanceSummary provides Admin full revenue, wallet, status counts, leaderboard, and ledger.
type FinanceSummary struct {
	TotalLifetimeRevenueBDT int                    `json:"total_lifetime_revenue_bdt"`
	TotalPurchasedBDT       int                    `json:"total_purchased_bdt"`
	TotalPurchaseCount      int                    `json:"total_purchase_count"`
	TotalWalletBalanceBDT   int                    `json:"total_wallet_balance_bdt"`
	PendingCount            int                    `json:"pending_count"`
	ApprovedCount           int                    `json:"approved_count"`
	RejectedCount           int                    `json:"rejected_count"`
	Leaderboard             []LeaderboardEntry     `json:"leaderboard"`
	Ledger                  []PendingPaymentRecord `json:"ledger"`
}

// WalletTransferRecord represents a peer-to-peer wallet balance transfer between Dshare users.
type WalletTransferRecord struct {
	ID            string    `json:"id"`
	SenderID      string    `json:"sender_id"`
	SenderUID     string    `json:"sender_uid"`
	SenderEmail   string    `json:"sender_email"`
	ReceiverID    string    `json:"receiver_id"`
	ReceiverUID   string    `json:"receiver_uid"`
	ReceiverEmail string    `json:"receiver_email"`
	AmountBDT     int       `json:"amount_bdt"`
	Note          *string   `json:"note,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}

func normalizeBDPhone(p string) string {
	s := strings.NewReplacer(" ", "", "-", "", "+", "").Replace(strings.TrimSpace(p))
	if strings.HasPrefix(s, "8801") && len(s) == 13 {
		return s[2:]
	}
	return s
}

// InviteRecord represents an invite code and its usage metadata.
type InviteRecord struct {
	Code                  string     `json:"code"`
	Label                 *string    `json:"label,omitempty"`
	AssignedQuotaBytes    int64      `json:"assigned_quota_bytes"`
	AssignedRole          string     `json:"assigned_role"`
	AssignedBillingStatus string     `json:"assigned_billing_status"`
	AssignedAccessDays    int        `json:"assigned_access_days"`
	AssignedMaxGmails     int        `json:"assigned_max_gmails"`
	IsUsed                bool       `json:"is_used"`
	UsedBy                *string    `json:"used_by,omitempty"`
	UsedByEmail           *string    `json:"used_by_email,omitempty"`
	CreatedBy             *string    `json:"created_by,omitempty"`
	ExpiresAt             *time.Time `json:"expires_at,omitempty"`
	CreatedAt             time.Time  `json:"created_at"`
}

// SystemStats summarizes storage and tenant counts for the admin console.
type SystemStats struct {
	TotalUsers       int64 `json:"total_users"`
	ActiveUsers      int64 `json:"active_users"`
	TotalFiles       int64 `json:"total_files"`
	TotalUsedBytes   int64 `json:"total_used_bytes"`
	TotalQuotaBytes  int64 `json:"total_quota_bytes"`
	ActiveShareLinks int64 `json:"active_share_links"`
	DriveLimitBytes    int64 `json:"drive_limit_bytes"`
	DriveUsedBytes     int64 `json:"drive_used_bytes"`
	DriveFreeBytes     int64 `json:"drive_free_bytes"`
	AvailablePoolBytes int64 `json:"available_pool_bytes"`
	GmailPoolCap       int   `json:"gmail_pool_cap"`
	GmailPoolAllocated int   `json:"gmail_pool_allocated"`
	GmailPoolUsed      int   `json:"gmail_pool_used"`
	GmailPoolRemaining int   `json:"gmail_pool_remaining"`
}

// OAuthAppRecord represents a Google Cloud OAuth project for 100-user cap rotation.
type OAuthAppRecord struct {
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	ClientID        string    `json:"client_id"`
	ClientSecret    string    `json:"-"`
	CapLimit        int       `json:"cap_limit"`
	PriorUsedOffset int       `json:"prior_used_offset"`
	TrackedUsed     int       `json:"tracked_used"`
	TotalUsed       int       `json:"total_used"`
	IsActive        bool      `json:"is_active"`
	CreatedAt       time.Time `json:"created_at"`
}

// DataExportRequestRecord tracks a user's "Request My Data" full vault export request.
type DataExportRequestRecord struct {
	ID           string    `json:"id"`
	UserID       string    `json:"user_id"`
	UserEmail    string    `json:"user_email,omitempty"`
	UserUID      string    `json:"user_uid,omitempty"`
	FolderID     string    `json:"folder_id,omitempty"`
	Status       string    `json:"status"`
	DriveURL     *string   `json:"drive_url,omitempty"`
	PermissionID *string   `json:"permission_id,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// FileRecord represents a file or folder owned by a user.
type FileRecord struct {
	ID             string    `json:"id"`
	UserID         string    `json:"user_id"`
	ParentFolderID *string   `json:"parent_folder_id"`
	DriveFileID    string    `json:"drive_file_id"`
	Name           string    `json:"name"`
	MimeType       string    `json:"mime_type"`
	IsFolder       bool      `json:"is_folder"`
	SizeBytes      int64     `json:"size_bytes"`
	FileHash       *string   `json:"file_hash,omitempty"`
	IsPhoto        bool       `json:"is_photo"`
	IsStarred      bool       `json:"is_starred"`
	TakenAt        *time.Time `json:"taken_at,omitempty"`
	TrashedAt      *time.Time `json:"trashed_at,omitempty"`
	MasterDriveID  int        `json:"master_drive_id"`
	CreatedAt      time.Time  `json:"created_at"`
}

// MasterDrive represents a Master Google Drive account in the multi-master storage pool.
type MasterDrive struct {
	ID            int       `json:"id"`
	Label         string    `json:"label"`
	Email         string    `json:"email"`
	ClientID      string    `json:"-"`
	ClientSecret  string    `json:"-"`
	RefreshToken  string    `json:"-"`
	RootFolderID  string    `json:"root_folder_id"`
	IsWriteTarget bool      `json:"is_write_target"`
	IsReadOnly    bool      `json:"is_readonly"`
	FileCount     int64     `json:"file_count"`
	UsedDBBytes   int64     `json:"used_db_bytes"`
	CreatedAt     time.Time `json:"created_at"`
}

// ShareLink represents a shareable public link with optional password and expiry.
type ShareLink struct {
	ID           string     `json:"id"`
	FileID       string     `json:"file_id"`
	UserID       string     `json:"user_id"`
	ShortToken   string     `json:"short_token"`
	PasswordHash *string    `json:"-"`
	ExpiresAt    *time.Time `json:"expires_at,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
}

// ShareLinkWithFile joins a share link with its target file metadata.
type ShareLinkWithFile struct {
	Link          ShareLink
	FileName      string
	MimeType      string
	SizeBytes     int64
	DriveFileID   string
	MasterDriveID int
	IsFolder      bool
}

// ShareLinkItem represents an active share link owned by a user for management UI.
type ShareLinkItem struct {
	ID                string     `json:"id"`
	FileID            string     `json:"file_id"`
	FileName          string     `json:"file_name"`
	SizeBytes         int64      `json:"size_bytes"`
	ShortToken        string     `json:"short_token"`
	PasswordProtected bool       `json:"password_protected"`
	ExpiresAt         *time.Time `json:"expires_at,omitempty"`
	CreatedAt         time.Time  `json:"created_at"`
}

// SharedAlbum represents a shareable collection of photos/videos.
type SharedAlbum struct {
	ID           string     `json:"id"`
	UserID       string     `json:"user_id"`
	Title        string     `json:"title"`
	ShortToken   string     `json:"short_token"`
	PasswordHash *string    `json:"-"`
	ExpiresAt    *time.Time `json:"expires_at,omitempty"`
	FileIDs      []string   `json:"file_ids"`
	CreatedAt    time.Time  `json:"created_at"`
}

// SharedAlbumWithFiles pairs an album with its resolved non-trashed files.
type SharedAlbumWithFiles struct {
	Album SharedAlbum
	Files []FileRecord
}

// SharedAlbumItem summarizes an album for the owner's Albums & My Shares views.
type SharedAlbumItem struct {
	ID                string     `json:"id"`
	Title             string     `json:"title"`
	ShortToken        string     `json:"short_token"`
	PasswordProtected bool       `json:"password_protected"`
	ExpiresAt         *time.Time `json:"expires_at,omitempty"`
	FileIDs           []string   `json:"file_ids"`
	ItemCount         int        `json:"item_count"`
	TotalBytes        int64      `json:"total_bytes"`
	CoverFileID       *string    `json:"cover_file_id,omitempty"`
	CreatedAt         time.Time  `json:"created_at"`
}

// MigrationJob tracks a server-to-server Google Drive migration task.
type MigrationJob struct {
	ID           string    `json:"id"`
	UserID       string    `json:"user_id"`
	SourceEmail  string    `json:"source_email"`
	Status       string    `json:"status"`
	TotalFiles   int       `json:"total_files"`
	CopiedFiles  int       `json:"copied_files"`
	TotalBytes   int64     `json:"total_bytes"`
	CopiedBytes  int64     `json:"copied_bytes"`
	LastCursor   *string   `json:"last_cursor,omitempty"`
	ErrorMessage *string   `json:"error_message,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// LinkedGmail represents a persisted secondary Gmail OAuth connection.
type LinkedGmail struct {
	ID           string    `json:"id"`
	UserID       string    `json:"-"`
	Email        string    `json:"email"`
	RefreshToken string    `json:"-"`
	OAuthAppID   *string   `json:"oauth_app_id,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// Store defines the persistence operations required by HTTP handlers.
type Store interface {
	GetSetting(ctx context.Context, key string) (string, error)
	SetSetting(ctx context.Context, key, value string) error
	CreateInvite(ctx context.Context, code string, quotaBytes int64, label *string, expiresAt *time.Time, createdBy *string) error
	CreateInviteWithOptions(ctx context.Context, inv InviteRecord) error
	CreateInviteFromModPool(ctx context.Context, modID, code string, quotaBytes int64, label *string, expiresAt *time.Time) error
	ListInvites(ctx context.Context, createdByFilter *string) ([]InviteRecord, error)
	DeleteInvite(ctx context.Context, code string, modIDFilter *string) error
	UpdateModPoolLimit(ctx context.Context, userID string, limitBytes int64) error
	RegisterWithInvite(ctx context.Context, email, passwordHash, inviteCode, driveRootFolderID string) (*User, error)
	CountUsers(ctx context.Context) (int64, error)
	CreateAdminUser(ctx context.Context, email, passwordHash, driveRootFolderID string, quotaBytes int64) (*User, error)
	GetUserByEmail(ctx context.Context, email string) (*User, error)
	GetUserByID(ctx context.Context, userID string) (*User, error)
	ListUsers(ctx context.Context) ([]User, error)
	UpdateUserQuota(ctx context.Context, userID string, quotaBytes int64) error
	UpdateUserRole(ctx context.Context, userID, role string) error
	SetUserActive(ctx context.Context, userID string, isActive bool) error
	SetUserOAuthMigrate(ctx context.Context, userID string, allowed bool) error
	SetUserMaxLinkedGmails(ctx context.Context, userID string, maxGmails int) error
	SetResetToken(ctx context.Context, userID, tokenHash string, expiresAt time.Time) error
	ResetPasswordByToken(ctx context.Context, tokenHash, newPasswordHash string) error
	UpdateUserPassword(ctx context.Context, userID, newPasswordHash string) error
	UpdateUserDetails(ctx context.Context, userID string, contactPhone, socialLink, notes *string, nextPaymentAt *time.Time, billingStatus *string) error
	MarkUserPaid(ctx context.Context, userID string, days int) error
	CreditUserOffline(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error
	ProcessBillingGraceAndSuspensions(ctx context.Context) error
	GetTotalCommittedModRemaining(ctx context.Context) (int64, error)
	NotifyAdmins(ctx context.Context, typ, title, message, actionType, actionRefID string) error
	NotifyUser(ctx context.Context, userID, typ, title, message, actionType, actionRefID string) error
	ListNotifications(ctx context.Context, userID string) ([]NotificationRecord, error)
	MarkNotificationRead(ctx context.Context, id, userID string) error
	MarkAllNotificationsRead(ctx context.Context, userID string) error
	RecordManualPayment(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error
	SubmitBkashPayment(ctx context.Context, userID string, days, planAmountBDT, sentAmountBDT int, trxID, senderPhone, paymentTime, proofDriveFileID string) (*PaymentRecord, bool, error)
	IngestBkashSMS(ctx context.Context, trxID string, amountBDT int, senderPhone, smsTime, rawSMS string) (string, error)
	ListUserPayments(ctx context.Context, userID string) ([]PaymentRecord, error)
	ListPendingPayments(ctx context.Context) ([]PendingPaymentRecord, error)
	GetPaymentByID(ctx context.Context, paymentID string) (*PaymentRecord, error)
	ApprovePayment(ctx context.Context, paymentID, adminEmail string) (string, error)
	RejectPayment(ctx context.Context, paymentID string) error
	PayWithWallet(ctx context.Context, userID string, days, amountBDT int) (*PaymentRecord, error)
	SubscribeWithWallet(ctx context.Context, userID string, days, baseAmountBDT int, couponCode string) (*PaymentRecord, error)
	PreviewCoupon(ctx context.Context, code string, baseAmountBDT int) (*CouponRecord, int, int, error)
	CreateCoupon(ctx context.Context, code, discountType string, discountValue, maxUses int, expiresAt *time.Time) (*CouponRecord, error)
	ListCoupons(ctx context.Context) ([]CouponRecord, error)
	ToggleCoupon(ctx context.Context, id string) error
	DeleteCoupon(ctx context.Context, id string) error
	GetAdminFinanceSummary(ctx context.Context, statusFilter string) (*FinanceSummary, error)
	TransferWalletBalance(ctx context.Context, senderID, targetUIDOrEmail string, amountBDT int, note string) (*WalletTransferRecord, error)
	ListUserTransfers(ctx context.Context, userID string) ([]WalletTransferRecord, error)
	DeleteUser(ctx context.Context, userID string) (string, error)
	GetSystemStats(ctx context.Context) (*SystemStats, error)
	ListFiles(ctx context.Context, userID string, parentFolderID *string) ([]FileRecord, error)
	ListPhotos(ctx context.Context, userID string) ([]FileRecord, error)
	SearchFiles(ctx context.Context, userID, query string) ([]FileRecord, error)
	ListStarredFiles(ctx context.Context, userID string) ([]FileRecord, error)
	ListTrashedFiles(ctx context.Context, userID string) ([]FileRecord, error)
	GetFileByID(ctx context.Context, fileID, userID string) (*FileRecord, error)
	GetFolderDriveID(ctx context.Context, folderID, userID string) (string, error)
	FindFileByHash(ctx context.Context, userID, fileHash string) (*FileRecord, error)
	CreateFolderRecord(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string) (*FileRecord, error)
	InsertFileAndIncrementUsage(ctx context.Context, rec FileRecord) (*FileRecord, error)
	MoveFile(ctx context.Context, fileID, userID string, newParentID *string) error
	RenameFile(ctx context.Context, fileID, userID, newName string) error
	SetFileStarred(ctx context.Context, fileID, userID string, starred bool) error
	TrashFile(ctx context.Context, fileID, userID string) error
	RestoreFile(ctx context.Context, fileID, userID string) error
	EmptyTrash(ctx context.Context, userID string) ([]string, error)
	DeleteFileAndDecrementUsage(ctx context.Context, fileID, userID string) (string, error)
	CreateShareLink(ctx context.Context, link ShareLink) (*ShareLink, error)
	GetShareLinkByToken(ctx context.Context, token string) (*ShareLinkWithFile, error)
	ListUserShareLinks(ctx context.Context, userID string) ([]ShareLinkItem, error)
	DeleteShareLink(ctx context.Context, shareID, userID string) error
	CreateSharedAlbum(ctx context.Context, album SharedAlbum) (*SharedAlbum, error)
	GetSharedAlbumByToken(ctx context.Context, token string) (*SharedAlbumWithFiles, error)
	ListUserSharedAlbums(ctx context.Context, userID string) ([]SharedAlbumItem, error)
	UpdateSharedAlbum(ctx context.Context, albumID, userID, title string, fileIDs []string) error
	DeleteSharedAlbum(ctx context.Context, albumID, userID string) error
	CreateMigrationJob(ctx context.Context, userID, sourceEmail string) (*MigrationJob, error)
	GetMigrationJob(ctx context.Context, jobID, userID string) (*MigrationJob, error)
	ListMigrationJobs(ctx context.Context, userID string) ([]MigrationJob, error)
	UpdateMigrationJobTotals(ctx context.Context, jobID, status string, totalFiles int, totalBytes int64) error
	IncrementMigrationProgress(ctx context.Context, jobID string, copiedBytes int64) error
	FinishMigrationJob(ctx context.Context, jobID, status string, lastCursor, errMsg *string) error
	DeleteMigrationJob(ctx context.Context, jobID, userID string) error
	SaveLinkedGmail(ctx context.Context, userID, email, refreshToken string) (*LinkedGmail, error)
	SaveLinkedGmailWithApp(ctx context.Context, userID, email, refreshToken string, oauthAppID *string) (*LinkedGmail, error)
	ListLinkedGmails(ctx context.Context, userID string) ([]LinkedGmail, error)
	GetLinkedGmail(ctx context.Context, id, userID string) (*LinkedGmail, error)
	DeleteLinkedGmail(ctx context.Context, id, userID string) error
	ListOAuthApps(ctx context.Context) ([]OAuthAppRecord, error)
	GetActiveOAuthApp(ctx context.Context) (*OAuthAppRecord, error)
	GetOAuthAppByID(ctx context.Context, id string) (*OAuthAppRecord, error)
	CreateOAuthApp(ctx context.Context, name, clientID, clientSecret string, capLimit, priorOffset int, activate bool) (*OAuthAppRecord, error)
	ActivateOAuthApp(ctx context.Context, id string) error
	UpdateOAuthApp(ctx context.Context, id string, capLimit, priorOffset int) error
	RecordOAuthConsentedEmail(ctx context.Context, appID, email string) error
	CreateDataExportRequest(ctx context.Context, userID string) (*DataExportRequestRecord, error)
	ListDataExportRequests(ctx context.Context) ([]DataExportRequestRecord, error)
	GetUserLatestDataExportRequest(ctx context.Context, userID string) (*DataExportRequestRecord, error)
	FulfillDataExportRequest(ctx context.Context, id, driveURL, permissionID string) (*DataExportRequestRecord, error)
	RevokeDataExportRequest(ctx context.Context, id string) (*DataExportRequestRecord, error)
	RejectDataExportRequest(ctx context.Context, id string) (*DataExportRequestRecord, error)
	DeleteDataExportRequest(ctx context.Context, id string) error
	ListExpiredDataExportRequests(ctx context.Context, olderThan time.Duration) ([]DataExportRequestRecord, error)
	EnsurePrimaryMasterDrive(ctx context.Context, clientID, clientSecret, refreshToken, rootFolderID, email string) error
	ListMasterDrives(ctx context.Context) ([]MasterDrive, error)
	ListMasterDrivesWithSecrets(ctx context.Context) ([]MasterDrive, error)
	CreateMasterDrive(ctx context.Context, d MasterDrive, setWriteTarget bool) (*MasterDrive, error)
	UpdateMasterDrive(ctx context.Context, id int, label *string, isWriteTarget *bool, isReadOnly *bool) error
	DeleteMasterDrive(ctx context.Context, id int) error
	GetUserDriveRoot(ctx context.Context, userID string, masterDriveID int) (string, error)
	SaveUserDriveRoot(ctx context.Context, userID string, masterDriveID int, folderID string) error
	CreateFolderRecordOnDrive(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string, masterDriveID int) (*FileRecord, error)
}

// PgStore implements Store backed by PostgreSQL (Supabase).
type PgStore struct {
	pool *pgxpool.Pool
}

// Connect initializes a PostgreSQL connection pool.
func Connect(ctx context.Context, databaseURL string) (*PgStore, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	cfg.MaxConns = 10
	cfg.MinConns = 1
	cfg.MaxConnLifetime = 30 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return &PgStore{pool: pool}, nil
}

// Close shuts down the connection pool.
func (s *PgStore) Close() {
	s.pool.Close()
}

func (s *PgStore) CreateInvite(ctx context.Context, code string, quotaBytes int64, label *string, expiresAt *time.Time, createdBy *string) error {
	return s.CreateInviteWithOptions(ctx, InviteRecord{
		Code:                  code,
		Label:                 label,
		AssignedQuotaBytes:    quotaBytes,
		AssignedRole:          "user",
		AssignedBillingStatus: "active",
		AssignedAccessDays:    30,
		AssignedMaxGmails:     0,
		ExpiresAt:             expiresAt,
		CreatedBy:             createdBy,
	})
}

func (s *PgStore) CreateInviteWithOptions(ctx context.Context, inv InviteRecord) error {
	if inv.AssignedRole == "" {
		inv.AssignedRole = "user"
	}
	if inv.AssignedBillingStatus == "" {
		inv.AssignedBillingStatus = "active"
	}
	if inv.AssignedAccessDays <= 0 && inv.AssignedBillingStatus != "free" {
		inv.AssignedAccessDays = 30
	}
	_, err := s.pool.Exec(ctx,
		`INSERT INTO invites (code, assigned_quota_bytes, label, expires_at, created_by, assigned_role, assigned_billing_status, assigned_access_days, assigned_max_gmails)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		inv.Code, inv.AssignedQuotaBytes, inv.Label, inv.ExpiresAt, inv.CreatedBy,
		inv.AssignedRole, inv.AssignedBillingStatus, inv.AssignedAccessDays, inv.AssignedMaxGmails,
	)
	return err
}

func (s *PgStore) CreateInviteFromModPool(ctx context.Context, modID, code string, quotaBytes int64, label *string, expiresAt *time.Time) error {
	// Unused invites do not lock the moderator's pool; pool capacity is checked at invite creation
	// as a soft sanity check and atomically deducted only when a user accepts in RegisterWithInvite.
	var limitBytes, usedBytes int64
	if err := s.pool.QueryRow(ctx,
		`SELECT mod_pool_limit_bytes, mod_pool_used_bytes FROM users WHERE id = $1`,
		modID,
	).Scan(&limitBytes, &usedBytes); err != nil {
		return err
	}
	if usedBytes+quotaBytes > limitBytes {
		return ErrQuotaExceeded
	}
	_, err := s.pool.Exec(ctx,
		`INSERT INTO invites (code, assigned_quota_bytes, label, expires_at, created_by) VALUES ($1, $2, $3, $4, $5)`,
		code, quotaBytes, label, expiresAt, modID,
	)
	return err
}

func (s *PgStore) CountUsers(ctx context.Context) (int64, error) {
	var count int64
	err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&count)
	return count, err
}

func (s *PgStore) CreateAdminUser(ctx context.Context, email, passwordHash, driveRootFolderID string, quotaBytes int64) (*User, error) {
	var u User
	err := s.pool.QueryRow(ctx,
		`INSERT INTO users (email, password_hash, role, can_oauth_migrate, max_linked_gmails, drive_root_folder_id, storage_quota_bytes)
		 VALUES ($1, $2, 'admin', TRUE, 5, $3, $4)
		 RETURNING id, uid_code, email, password_hash, role, is_active, can_oauth_migrate, max_linked_gmails, 0, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, mod_pool_limit_bytes, mod_pool_used_bytes, invited_by, contact_phone, social_link, notes, next_payment_at, billing_status, wallet_balance_bdt, lifetime_paid_bdt, created_at`,
		email, passwordHash, driveRootFolderID, quotaBytes,
	).Scan(&u.ID, &u.UIDCode, &u.Email, &u.PasswordHash, &u.Role, &u.IsActive, &u.CanOAuthMigrate, &u.MaxLinkedGmails, &u.LinkedGmailsCount, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.ModPoolLimitBytes, &u.ModPoolUsedBytes, &u.InvitedBy, &u.ContactPhone, &u.SocialLink, &u.Notes, &u.NextPaymentAt, &u.BillingStatus, &u.WalletBalanceBDT, &u.LifetimePaidBDT, &u.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PgStore) RegisterWithInvite(ctx context.Context, email, passwordHash, inviteCode, driveRootFolderID string) (*User, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var quotaBytes int64
	var assignedRole, assignedBillingStatus string
	var assignedAccessDays, assignedMaxGmails int
	var isUsed bool
	var expiresAt *time.Time
	var createdBy *string
	err = tx.QueryRow(ctx,
		`SELECT assigned_quota_bytes, assigned_role, assigned_billing_status, assigned_access_days, assigned_max_gmails, is_used, expires_at, created_by FROM invites WHERE code = $1 FOR UPDATE`,
		inviteCode,
	).Scan(&quotaBytes, &assignedRole, &assignedBillingStatus, &assignedAccessDays, &assignedMaxGmails, &isUsed, &expiresAt, &createdBy)
	if errors.Is(err, pgx.ErrNoRows) || isUsed {
		return nil, ErrInvalidInvite
	}
	if expiresAt != nil && time.Now().UTC().After(*expiresAt) {
		return nil, ErrInvalidInvite
	}
	if err != nil {
		return nil, err
	}

	var existing string
	err = tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, email).Scan(&existing)
	if err == nil {
		return nil, ErrEmailExists
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	// If invited by a moderator, atomically enforce & deduct from moderator's pool on accept
	if createdBy != nil {
		var modRole string
		var limitBytes, usedBytes int64
		if mErr := tx.QueryRow(ctx,
			`SELECT role, mod_pool_limit_bytes, mod_pool_used_bytes FROM users WHERE id = $1 FOR UPDATE`,
			*createdBy,
		).Scan(&modRole, &limitBytes, &usedBytes); mErr == nil && modRole == "moderator" {
			if usedBytes+quotaBytes > limitBytes {
				return nil, ErrQuotaExceeded
			}
			if _, uErr := tx.Exec(ctx,
				`UPDATE users SET mod_pool_used_bytes = mod_pool_used_bytes + $1 WHERE id = $2`,
				quotaBytes, *createdBy,
			); uErr != nil {
				return nil, uErr
			}
		}
	}

	if assignedRole != "moderator" {
		assignedRole = "user"
	}
	if assignedBillingStatus != "free" {
		assignedBillingStatus = "active"
		if assignedAccessDays <= 0 {
			assignedAccessDays = 30
		}
	}
	canOAuth := assignedMaxGmails > 0
	var nextPayAt *time.Time
	if assignedBillingStatus != "free" {
		t := time.Now().UTC().Add(time.Duration(assignedAccessDays) * 24 * time.Hour)
		nextPayAt = &t
	}
	var modPool int64
	if assignedRole == "moderator" {
		modPool = 536870912000 // 500GB default moderator pool
	}

	var u User
	err = tx.QueryRow(ctx,
		`INSERT INTO users (email, password_hash, role, can_oauth_migrate, max_linked_gmails, mod_pool_limit_bytes, drive_root_folder_id, storage_quota_bytes, invited_by, billing_status, next_payment_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		 RETURNING id, uid_code, email, password_hash, role, is_active, can_oauth_migrate, max_linked_gmails, 0, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, mod_pool_limit_bytes, mod_pool_used_bytes, invited_by, contact_phone, social_link, notes, next_payment_at, billing_status, wallet_balance_bdt, lifetime_paid_bdt, created_at`,
		email, passwordHash, assignedRole, canOAuth, assignedMaxGmails, modPool, driveRootFolderID, quotaBytes, createdBy, assignedBillingStatus, nextPayAt,
	).Scan(&u.ID, &u.UIDCode, &u.Email, &u.PasswordHash, &u.Role, &u.IsActive, &u.CanOAuthMigrate, &u.MaxLinkedGmails, &u.LinkedGmailsCount, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.ModPoolLimitBytes, &u.ModPoolUsedBytes, &u.InvitedBy, &u.ContactPhone, &u.SocialLink, &u.Notes, &u.NextPaymentAt, &u.BillingStatus, &u.WalletBalanceBDT, &u.LifetimePaidBDT, &u.CreatedAt)
	if err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx,
		`DELETE FROM invites WHERE code = $1`,
		inviteCode,
	)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PgStore) GetUserByEmail(ctx context.Context, email string) (*User, error) {
	var u User
	err := s.pool.QueryRow(ctx,
		`SELECT u.id, u.uid_code, u.email, u.password_hash, u.role, u.is_active, u.can_oauth_migrate, u.max_linked_gmails,
		        (SELECT COUNT(*) FROM linked_gmails lg WHERE lg.user_id = u.id),
		        u.drive_root_folder_id, u.storage_quota_bytes, u.storage_used_bytes, u.mod_pool_limit_bytes, u.mod_pool_used_bytes, u.invited_by, u.contact_phone, u.social_link, u.notes, u.next_payment_at, u.billing_status, u.wallet_balance_bdt, u.lifetime_paid_bdt, u.created_at
		 FROM users u WHERE u.email = $1`,
		email,
	).Scan(&u.ID, &u.UIDCode, &u.Email, &u.PasswordHash, &u.Role, &u.IsActive, &u.CanOAuthMigrate, &u.MaxLinkedGmails, &u.LinkedGmailsCount, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.ModPoolLimitBytes, &u.ModPoolUsedBytes, &u.InvitedBy, &u.ContactPhone, &u.SocialLink, &u.Notes, &u.NextPaymentAt, &u.BillingStatus, &u.WalletBalanceBDT, &u.LifetimePaidBDT, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PgStore) GetUserByID(ctx context.Context, userID string) (*User, error) {
	var u User
	err := s.pool.QueryRow(ctx,
		`SELECT u.id, u.uid_code, u.email, u.password_hash, u.role, u.is_active, u.can_oauth_migrate, u.max_linked_gmails,
		        (SELECT COUNT(*) FROM linked_gmails lg WHERE lg.user_id = u.id),
		        u.drive_root_folder_id, u.storage_quota_bytes, u.storage_used_bytes, u.mod_pool_limit_bytes, u.mod_pool_used_bytes, u.invited_by, u.contact_phone, u.social_link, u.notes, u.next_payment_at, u.billing_status, u.wallet_balance_bdt, u.lifetime_paid_bdt, u.created_at
		 FROM users u WHERE u.id = $1`,
		userID,
	).Scan(&u.ID, &u.UIDCode, &u.Email, &u.PasswordHash, &u.Role, &u.IsActive, &u.CanOAuthMigrate, &u.MaxLinkedGmails, &u.LinkedGmailsCount, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.ModPoolLimitBytes, &u.ModPoolUsedBytes, &u.InvitedBy, &u.ContactPhone, &u.SocialLink, &u.Notes, &u.NextPaymentAt, &u.BillingStatus, &u.WalletBalanceBDT, &u.LifetimePaidBDT, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PgStore) GetSetting(ctx context.Context, key string) (string, error) {
	var val string
	err := s.pool.QueryRow(ctx, `SELECT value FROM system_settings WHERE key = $1`, key).Scan(&val)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return val, err
}

func (s *PgStore) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, TIMEZONE('utc', NOW()))
		 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = TIMEZONE('utc', NOW())`,
		key, value,
	)
	return err
}

func (s *PgStore) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT u.id, u.uid_code, u.email, u.password_hash, u.role, u.is_active, u.can_oauth_migrate, u.max_linked_gmails,
		        (SELECT COUNT(*) FROM linked_gmails lg WHERE lg.user_id = u.id),
		        u.drive_root_folder_id,
		        u.storage_quota_bytes, u.storage_used_bytes, u.mod_pool_limit_bytes, u.mod_pool_used_bytes,
		        u.invited_by, inv.email, u.contact_phone, u.social_link, u.notes, u.next_payment_at, u.billing_status, u.wallet_balance_bdt, u.lifetime_paid_bdt, u.created_at
		 FROM users u
		 LEFT JOIN users inv ON inv.id = u.invited_by
		 ORDER BY u.created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var users []User
	for rows.Next() {
		var u User
		if err := rows.Scan(
			&u.ID, &u.UIDCode, &u.Email, &u.PasswordHash, &u.Role, &u.IsActive, &u.CanOAuthMigrate, &u.MaxLinkedGmails, &u.LinkedGmailsCount, &u.DriveRootFolderID,
			&u.StorageQuotaBytes, &u.StorageUsedBytes, &u.ModPoolLimitBytes, &u.ModPoolUsedBytes,
			&u.InvitedBy, &u.InvitedByEmail, &u.ContactPhone, &u.SocialLink, &u.Notes, &u.NextPaymentAt, &u.BillingStatus, &u.WalletBalanceBDT, &u.LifetimePaidBDT, &u.CreatedAt,
		); err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

func (s *PgStore) UpdateUserQuota(ctx context.Context, userID string, quotaBytes int64) error {
	tag, err := s.pool.Exec(ctx, `UPDATE users SET storage_quota_bytes = $1 WHERE id = $2`, quotaBytes, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SetUserActive(ctx context.Context, userID string, isActive bool) error {
	tag, err := s.pool.Exec(ctx, `UPDATE users SET is_active = $1 WHERE id = $2`, isActive, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) DeleteUser(ctx context.Context, userID string) (string, error) {
	var driveFolderID string
	err := s.pool.QueryRow(ctx, `DELETE FROM users WHERE id = $1 RETURNING drive_root_folder_id`, userID).Scan(&driveFolderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return driveFolderID, err
}

func (s *PgStore) ListInvites(ctx context.Context, createdByFilter *string) ([]InviteRecord, error) {
	var rows pgx.Rows
	var err error
	if createdByFilter != nil {
		rows, err = s.pool.Query(ctx,
			`SELECT i.code, i.label, i.assigned_quota_bytes, i.assigned_role, i.assigned_billing_status, i.assigned_access_days, i.assigned_max_gmails, i.is_used, i.used_by, u.email, i.created_by, i.expires_at, i.created_at
			 FROM invites i
			 LEFT JOIN users u ON u.id = i.used_by
			 WHERE i.is_used = FALSE AND i.created_by = $1 AND (i.expires_at IS NULL OR i.expires_at > TIMEZONE('utc', NOW()))
			 ORDER BY i.created_at DESC`,
			*createdByFilter,
		)
	} else {
		rows, err = s.pool.Query(ctx,
			`SELECT i.code, i.label, i.assigned_quota_bytes, i.assigned_role, i.assigned_billing_status, i.assigned_access_days, i.assigned_max_gmails, i.is_used, i.used_by, u.email, i.created_by, i.expires_at, i.created_at
			 FROM invites i
			 LEFT JOIN users u ON u.id = i.used_by
			 WHERE i.is_used = FALSE AND (i.expires_at IS NULL OR i.expires_at > TIMEZONE('utc', NOW()))
			 ORDER BY i.created_at DESC`,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var invites []InviteRecord
	for rows.Next() {
		var inv InviteRecord
		if err := rows.Scan(&inv.Code, &inv.Label, &inv.AssignedQuotaBytes, &inv.AssignedRole, &inv.AssignedBillingStatus, &inv.AssignedAccessDays, &inv.AssignedMaxGmails, &inv.IsUsed, &inv.UsedBy, &inv.UsedByEmail, &inv.CreatedBy, &inv.ExpiresAt, &inv.CreatedAt); err != nil {
			return nil, err
		}
		invites = append(invites, inv)
	}
	return invites, rows.Err()
}

func (s *PgStore) UpdateModPoolLimit(ctx context.Context, userID string, limitBytes int64) error {
	tag, err := s.pool.Exec(ctx, `UPDATE users SET mod_pool_limit_bytes = $1 WHERE id = $2`, limitBytes, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SetUserOAuthMigrate(ctx context.Context, userID string, allowed bool) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users SET can_oauth_migrate = $1, max_linked_gmails = CASE WHEN $1 THEN GREATEST(max_linked_gmails, 1) ELSE 0 END WHERE id = $2`,
		allowed, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SetUserMaxLinkedGmails(ctx context.Context, userID string, maxGmails int) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users SET max_linked_gmails = $1, can_oauth_migrate = ($1 > 0) WHERE id = $2`,
		maxGmails, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) UpdateUserRole(ctx context.Context, userID, role string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE users SET role = $1 WHERE id = $2`, role, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SetResetToken(ctx context.Context, userID, tokenHash string, expiresAt time.Time) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users SET reset_token_hash = $1, reset_token_expires_at = $2 WHERE id = $3`,
		tokenHash, expiresAt, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) ResetPasswordByToken(ctx context.Context, tokenHash, newPasswordHash string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users
		 SET password_hash = $1, reset_token_hash = NULL, reset_token_expires_at = NULL
		 WHERE reset_token_hash = $2 AND reset_token_expires_at > TIMEZONE('utc', NOW())`,
		newPasswordHash, tokenHash,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) UpdateUserPassword(ctx context.Context, userID, newPasswordHash string) error {
	_, err := s.pool.Exec(ctx, `UPDATE users SET password_hash = $1 WHERE id = $2`, newPasswordHash, userID)
	return err
}

func (s *PgStore) DeleteInvite(ctx context.Context, code string, modIDFilter *string) error {
	var tag int64
	var err error
	if modIDFilter != nil {
		res, e := s.pool.Exec(ctx,
			`DELETE FROM invites WHERE code = $1 AND is_used = FALSE AND created_by = $2`,
			code, *modIDFilter,
		)
		err = e
		tag = res.RowsAffected()
	} else {
		res, e := s.pool.Exec(ctx,
			`DELETE FROM invites WHERE code = $1 AND is_used = FALSE`,
			code,
		)
		err = e
		tag = res.RowsAffected()
	}
	if err != nil {
		return err
	}
	if tag == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) UpdateUserDetails(ctx context.Context, userID string, contactPhone, socialLink, notes *string, nextPaymentAt *time.Time, billingStatus *string) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE users
		 SET contact_phone = COALESCE($1, contact_phone),
		     social_link = COALESCE($2, social_link),
		     notes = COALESCE($3, notes),
		     next_payment_at = COALESCE($4, next_payment_at),
		     billing_status = COALESCE($5, billing_status)
		 WHERE id = $6`,
		contactPhone, socialLink, notes, nextPaymentAt, billingStatus, userID,
	)
	return err
}

func (s *PgStore) CreditUserOffline(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if days > 0 {
		tag, err := tx.Exec(ctx,
			`UPDATE users
			 SET billing_status = 'active',
			     is_active = TRUE,
			     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($1 || ' days')::INTERVAL
			 WHERE id = $2`,
			fmt.Sprintf("%d", days), userID,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
	}
	if amountBDT > 0 {
		tag, err := tx.Exec(ctx,
			`UPDATE users
			 SET wallet_balance_bdt = wallet_balance_bdt + $1,
			     lifetime_paid_bdt = lifetime_paid_bdt + $1
			 WHERE id = $2`,
			amountBDT, userID,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
	}

	payType := "subscription"
	walletCredited := 0
	if days == 0 && amountBDT > 0 {
		payType = "wallet"
		walletCredited = amountBDT
	}
	var trx *string
	if strings.TrimSpace(noteTrx) != "" {
		s := strings.TrimSpace(noteTrx)
		trx = &s
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO payments (user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, trx_id, status, verified_at)
		 VALUES ($1, $2, $3, $3, $4, 'manual', $5, $6, 'verified', TIMEZONE('utc', NOW()))`,
		userID, days, amountBDT, walletCredited, payType, trx,
	); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) MarkUserPaid(ctx context.Context, userID string, days int) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE users
		 SET billing_status = 'active',
		     is_active = TRUE,
		     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($1 || ' days')::INTERVAL
		 WHERE id = $2`,
		fmt.Sprintf("%d", days), userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) ProcessBillingGraceAndSuspensions(ctx context.Context) error {
	// Auto-suspend non-admin active users whose 30-day free trial or paid period has expired
	sRows, err := s.pool.Query(ctx,
		`UPDATE users
		 SET billing_status = 'suspended_unpaid', is_active = FALSE
		 WHERE role <> 'admin' AND billing_status IN ('active', 'grace', 'free')
		   AND next_payment_at IS NOT NULL AND next_payment_at < TIMEZONE('utc', NOW())
		 RETURNING id, email`,
	)
	if err == nil {
		var suspUsers [][2]string
		for sRows.Next() {
			var id, email string
			if sRows.Scan(&id, &email) == nil {
				suspUsers = append(suspUsers, [2]string{id, email})
			}
		}
		sRows.Close()
		for _, su := range suspUsers {
			_ = s.NotifyAdmins(ctx, "user_auto_suspended", "User Auto-Suspended (Unpaid)", su[1]+" was automatically suspended because their 30-day cycle expired.", "mark_paid", su[0])
		}
	}
	return nil
}

func (s *PgStore) GetTotalCommittedModRemaining(ctx context.Context) (int64, error) {
	var rem int64
	err := s.pool.QueryRow(ctx,
		`SELECT COALESCE(SUM(GREATEST(0, mod_pool_limit_bytes - mod_pool_used_bytes)), 0)::BIGINT
		 FROM users WHERE role = 'moderator'`,
	).Scan(&rem)
	return rem, err
}

func (s *PgStore) NotifyAdmins(ctx context.Context, typ, title, message, actionType, actionRefID string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO notifications (user_id, type, title, message, action_type, action_ref_id)
		 SELECT id, $1, $2, $3, NULLIF($4, ''), NULLIF($5, '')
		 FROM users WHERE role = 'admin' AND is_active = TRUE`,
		typ, title, message, actionType, actionRefID,
	)
	return err
}

func (s *PgStore) NotifyUser(ctx context.Context, userID, typ, title, message, actionType, actionRefID string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO notifications (user_id, type, title, message, action_type, action_ref_id)
		 VALUES ($1, $2, $3, $4, NULLIF($5, ''), NULLIF($6, ''))`,
		userID, typ, title, message, actionType, actionRefID,
	)
	return err
}

func (s *PgStore) ListNotifications(ctx context.Context, userID string) ([]NotificationRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, type, title, message, action_type, action_ref_id, is_read, created_at
		 FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []NotificationRecord
	for rows.Next() {
		var n NotificationRecord
		if err := rows.Scan(&n.ID, &n.UserID, &n.Type, &n.Title, &n.Message, &n.ActionType, &n.ActionRefID, &n.IsRead, &n.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, n)
	}
	return list, rows.Err()
}

func (s *PgStore) MarkNotificationRead(ctx context.Context, id, userID string) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2`,
		id, userID,
	)
	return err
}

func (s *PgStore) MarkAllNotificationsRead(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE`,
		userID,
	)
	return err
}

func (s *PgStore) GetSystemStats(ctx context.Context) (*SystemStats, error) {
	stats := SystemStats{GmailPoolCap: 100}
	var unlinkedNonAdmin int
	err := s.pool.QueryRow(ctx,
		`SELECT
			(SELECT COUNT(*) FROM users),
			(SELECT COUNT(*) FROM users WHERE is_active = TRUE),
			(SELECT COUNT(*) FROM files WHERE is_folder = FALSE),
			COALESCE((SELECT SUM(storage_used_bytes) FROM users), 0),
			COALESCE((SELECT SUM(storage_quota_bytes) FROM users), 0),
			(SELECT COUNT(*) FROM shared_links WHERE expires_at IS NULL OR expires_at > TIMEZONE('utc', NOW())),
			COALESCE((SELECT SUM(GREATEST(max_linked_gmails, 1)) FROM users WHERE role <> 'admin' AND can_oauth_migrate = TRUE), 0),
			COALESCE((SELECT SUM(GREATEST(0, GREATEST(u.max_linked_gmails, 1) - (SELECT COUNT(*) FROM linked_gmails lg WHERE lg.user_id = u.id))) FROM users u WHERE u.role <> 'admin' AND u.can_oauth_migrate = TRUE), 0)`,
	).Scan(
		&stats.TotalUsers, &stats.ActiveUsers, &stats.TotalFiles,
		&stats.TotalUsedBytes, &stats.TotalQuotaBytes, &stats.ActiveShareLinks,
		&stats.GmailPoolAllocated, &unlinkedNonAdmin,
	)
	if err != nil {
		return nil, err
	}

	if app, appErr := s.GetActiveOAuthApp(ctx); appErr == nil && app != nil {
		stats.GmailPoolCap = app.CapLimit
		stats.GmailPoolUsed = app.TotalUsed
	} else {
		_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM linked_gmails`).Scan(&stats.GmailPoolUsed)
	}
	stats.GmailPoolRemaining = stats.GmailPoolCap - stats.GmailPoolUsed - unlinkedNonAdmin
	if stats.GmailPoolRemaining < 0 {
		stats.GmailPoolRemaining = 0
	}
	return &stats, nil
}

func (s *PgStore) ListFiles(ctx context.Context, userID string, parentFolderID *string) ([]FileRecord, error) {
	var rows pgx.Rows
	var err error
	if parentFolderID == nil {
		rows, err = s.pool.Query(ctx,
			`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, trashed_at, created_at
			 FROM files WHERE user_id = $1 AND parent_folder_id IS NULL AND trashed_at IS NULL
			 ORDER BY is_folder DESC, is_starred DESC, created_at DESC`,
			userID,
		)
	} else {
		rows, err = s.pool.Query(ctx,
			`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, trashed_at, created_at
			 FROM files WHERE user_id = $1 AND parent_folder_id = $2 AND trashed_at IS NULL
			 ORDER BY is_folder DESC, is_starred DESC, created_at DESC`,
			userID, *parentFolderID,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []FileRecord
	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TrashedAt, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) ListPhotos(ctx context.Context, userID string) ([]FileRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, taken_at, trashed_at, created_at
		 FROM files
		 WHERE user_id = $1 AND trashed_at IS NULL AND is_folder = FALSE
		   AND (is_photo = TRUE OR mime_type LIKE 'image/%' OR mime_type LIKE 'video/%')
		 ORDER BY COALESCE(taken_at, created_at) DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []FileRecord
	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TakenAt, &f.TrashedAt, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) SearchFiles(ctx context.Context, userID, query string) ([]FileRecord, error) {
	pattern := "%" + query + "%"
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, trashed_at, created_at
		 FROM files WHERE user_id = $1 AND trashed_at IS NULL AND name ILIKE $2
		 ORDER BY is_folder DESC, is_starred DESC, created_at DESC
		 LIMIT 50`,
		userID, pattern,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []FileRecord
	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TrashedAt, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) ListStarredFiles(ctx context.Context, userID string) ([]FileRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, trashed_at, created_at
		 FROM files WHERE user_id = $1 AND is_starred = TRUE AND trashed_at IS NULL
		 ORDER BY is_folder DESC, created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []FileRecord
	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TrashedAt, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) ListTrashedFiles(ctx context.Context, userID string) ([]FileRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, trashed_at, created_at
		 FROM files WHERE user_id = $1 AND trashed_at IS NOT NULL
		 ORDER BY trashed_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []FileRecord
	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TrashedAt, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) GetFileByID(ctx context.Context, fileID, userID string) (*FileRecord, error) {
	var f FileRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, master_drive_id, created_at
		 FROM files WHERE id = $1 AND user_id = $2`,
		fileID, userID,
	).Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.MasterDriveID, &f.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &f, nil
}

func (s *PgStore) GetFolderDriveID(ctx context.Context, folderID, userID string) (string, error) {
	var driveID string
	err := s.pool.QueryRow(ctx,
		`SELECT drive_file_id FROM files WHERE id = $1 AND user_id = $2 AND is_folder = TRUE`,
		folderID, userID,
	).Scan(&driveID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return driveID, err
}

func (s *PgStore) FindFileByHash(ctx context.Context, userID, fileHash string) (*FileRecord, error) {
	var f FileRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at
		 FROM files WHERE user_id = $1 AND file_hash = $2 LIMIT 1`,
		userID, fileHash,
	).Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &f, nil
}

func (s *PgStore) CreateFolderRecord(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string) (*FileRecord, error) {
	return s.CreateFolderRecordOnDrive(ctx, userID, parentFolderID, driveFileID, name, 1)
}

func (s *PgStore) CreateFolderRecordOnDrive(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string, masterDriveID int) (*FileRecord, error) {
	if masterDriveID <= 0 {
		masterDriveID = 1
	}
	var f FileRecord
	err := s.pool.QueryRow(ctx,
		`INSERT INTO files (user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, master_drive_id)
		 VALUES ($1, $2, $3, $4, 'application/vnd.google-apps.folder', TRUE, 0, $5)
		 RETURNING id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, master_drive_id, created_at`,
		userID, parentFolderID, driveFileID, name, masterDriveID,
	).Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.MasterDriveID, &f.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &f, nil
}

func (s *PgStore) InsertFileAndIncrementUsage(ctx context.Context, rec FileRecord) (*FileRecord, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	if rec.MasterDriveID <= 0 {
		rec.MasterDriveID = 1
	}
	var inserted FileRecord
	err = tx.QueryRow(ctx,
		`INSERT INTO files (user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, taken_at, master_drive_id)
		 VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, $8, $9, $10)
		 RETURNING id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, taken_at, master_drive_id, created_at`,
		rec.UserID, rec.ParentFolderID, rec.DriveFileID, rec.Name, rec.MimeType, rec.SizeBytes, rec.FileHash, rec.IsPhoto, rec.TakenAt, rec.MasterDriveID,
	).Scan(&inserted.ID, &inserted.UserID, &inserted.ParentFolderID, &inserted.DriveFileID, &inserted.Name, &inserted.MimeType, &inserted.IsFolder, &inserted.SizeBytes, &inserted.FileHash, &inserted.IsPhoto, &inserted.TakenAt, &inserted.MasterDriveID, &inserted.CreatedAt)
	if err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx,
		`UPDATE users SET storage_used_bytes = storage_used_bytes + $1 WHERE id = $2`,
		rec.SizeBytes, rec.UserID,
	)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &inserted, nil
}

func (s *PgStore) MoveFile(ctx context.Context, fileID, userID string, newParentID *string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE files SET parent_folder_id = $1 WHERE id = $2 AND user_id = $3`,
		newParentID, fileID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) RenameFile(ctx context.Context, fileID, userID, newName string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE files SET name = $1 WHERE id = $2 AND user_id = $3`,
		newName, fileID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SetFileStarred(ctx context.Context, fileID, userID string, starred bool) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE files SET is_starred = $1 WHERE id = $2 AND user_id = $3`,
		starred, fileID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) TrashFile(ctx context.Context, fileID, userID string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE files SET trashed_at = TIMEZONE('utc', NOW()) WHERE id = $1 AND user_id = $2 AND trashed_at IS NULL`,
		fileID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) RestoreFile(ctx context.Context, fileID, userID string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE files SET trashed_at = NULL WHERE id = $1 AND user_id = $2 AND trashed_at IS NOT NULL`,
		fileID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) EmptyTrash(ctx context.Context, userID string) ([]string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx,
		`DELETE FROM files WHERE user_id = $1 AND trashed_at IS NOT NULL RETURNING drive_file_id, size_bytes`,
		userID,
	)
	if err != nil {
		return nil, err
	}

	var driveIDs []string
	var totalFreed int64
	for rows.Next() {
		var did string
		var sz int64
		if err := rows.Scan(&did, &sz); err != nil {
			rows.Close()
			return nil, err
		}
		driveIDs = append(driveIDs, did)
		totalFreed += sz
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if totalFreed > 0 {
		_, err = tx.Exec(ctx,
			`UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2`,
			totalFreed, userID,
		)
		if err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return driveIDs, nil
}

func (s *PgStore) DeleteFileAndDecrementUsage(ctx context.Context, fileID, userID string) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	var driveFileID string
	var sizeBytes int64
	err = tx.QueryRow(ctx,
		`DELETE FROM files WHERE id = $1 AND user_id = $2 RETURNING drive_file_id, size_bytes`,
		fileID, userID,
	).Scan(&driveFileID, &sizeBytes)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}

	if sizeBytes > 0 {
		_, err = tx.Exec(ctx,
			`UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2`,
			sizeBytes, userID,
		)
		if err != nil {
			return "", err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return driveFileID, nil
}

func (s *PgStore) CreateShareLink(ctx context.Context, link ShareLink) (*ShareLink, error) {
	var created ShareLink
	err := s.pool.QueryRow(ctx,
		`INSERT INTO shared_links (file_id, user_id, short_token, password_hash, expires_at)
		 VALUES ($1, $2, $3, $4, $5)
		 RETURNING id, file_id, user_id, short_token, password_hash, expires_at, created_at`,
		link.FileID, link.UserID, link.ShortToken, link.PasswordHash, link.ExpiresAt,
	).Scan(&created.ID, &created.FileID, &created.UserID, &created.ShortToken, &created.PasswordHash, &created.ExpiresAt, &created.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &created, nil
}

func (s *PgStore) GetShareLinkByToken(ctx context.Context, token string) (*ShareLinkWithFile, error) {
	var res ShareLinkWithFile
	err := s.pool.QueryRow(ctx,
		`SELECT s.id, s.file_id, s.user_id, s.short_token, s.password_hash, s.expires_at, s.created_at,
		        f.name, f.mime_type, f.size_bytes, f.drive_file_id, f.master_drive_id, f.is_folder
		 FROM shared_links s
		 JOIN files f ON f.id = s.file_id
		 WHERE s.short_token = $1`,
		token,
	).Scan(
		&res.Link.ID, &res.Link.FileID, &res.Link.UserID, &res.Link.ShortToken, &res.Link.PasswordHash, &res.Link.ExpiresAt, &res.Link.CreatedAt,
		&res.FileName, &res.MimeType, &res.SizeBytes, &res.DriveFileID, &res.MasterDriveID, &res.IsFolder,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}

func (s *PgStore) ListUserShareLinks(ctx context.Context, userID string) ([]ShareLinkItem, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT s.id, s.file_id, f.name, f.size_bytes, s.short_token, (s.password_hash IS NOT NULL), s.expires_at, s.created_at
		 FROM shared_links s
		 JOIN files f ON f.id = s.file_id
		 WHERE s.user_id = $1 AND (s.expires_at IS NULL OR s.expires_at > TIMEZONE('utc', NOW()))
		 ORDER BY s.created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var items []ShareLinkItem
	for rows.Next() {
		var item ShareLinkItem
		if err := rows.Scan(&item.ID, &item.FileID, &item.FileName, &item.SizeBytes, &item.ShortToken, &item.PasswordProtected, &item.ExpiresAt, &item.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *PgStore) DeleteShareLink(ctx context.Context, shareID, userID string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM shared_links WHERE id = $1 AND user_id = $2`, shareID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) CreateSharedAlbum(ctx context.Context, album SharedAlbum) (*SharedAlbum, error) {
	var created SharedAlbum
	err := s.pool.QueryRow(ctx,
		`INSERT INTO shared_albums (user_id, title, short_token, password_hash, expires_at, file_ids)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 RETURNING id, user_id, title, short_token, password_hash, expires_at, file_ids, created_at`,
		album.UserID, album.Title, album.ShortToken, album.PasswordHash, album.ExpiresAt, album.FileIDs,
	).Scan(&created.ID, &created.UserID, &created.Title, &created.ShortToken, &created.PasswordHash, &created.ExpiresAt, &created.FileIDs, &created.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &created, nil
}

func (s *PgStore) GetSharedAlbumByToken(ctx context.Context, token string) (*SharedAlbumWithFiles, error) {
	var res SharedAlbumWithFiles
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, title, short_token, password_hash, expires_at, file_ids, created_at
		 FROM shared_albums WHERE short_token = $1`,
		token,
	).Scan(&res.Album.ID, &res.Album.UserID, &res.Album.Title, &res.Album.ShortToken, &res.Album.PasswordHash, &res.Album.ExpiresAt, &res.Album.FileIDs, &res.Album.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}

	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, is_starred, taken_at, trashed_at, master_drive_id, created_at
		 FROM files
		 WHERE id = ANY($1) AND user_id = $2 AND trashed_at IS NULL
		 ORDER BY COALESCE(taken_at, created_at) DESC`,
		res.Album.FileIDs, res.Album.UserID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var f FileRecord
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.IsStarred, &f.TakenAt, &f.TrashedAt, &f.MasterDriveID, &f.CreatedAt); err != nil {
			return nil, err
		}
		res.Files = append(res.Files, f)
	}
	return &res, rows.Err()
}

func (s *PgStore) ListUserSharedAlbums(ctx context.Context, userID string) ([]SharedAlbumItem, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT
			a.id, a.title, a.short_token, (a.password_hash IS NOT NULL), a.expires_at, a.file_ids, a.created_at,
			COALESCE((SELECT COUNT(*) FROM files f WHERE f.id = ANY(a.file_ids) AND f.user_id = a.user_id AND f.trashed_at IS NULL), 0)::INT AS item_count,
			COALESCE((SELECT SUM(f.size_bytes) FROM files f WHERE f.id = ANY(a.file_ids) AND f.user_id = a.user_id AND f.trashed_at IS NULL), 0)::BIGINT AS total_bytes,
			(SELECT f.id FROM files f WHERE f.id = ANY(a.file_ids) AND f.user_id = a.user_id AND f.trashed_at IS NULL ORDER BY COALESCE(f.taken_at, f.created_at) DESC LIMIT 1) AS cover_file_id
		 FROM shared_albums a
		 WHERE a.user_id = $1
		 ORDER BY a.created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var items []SharedAlbumItem
	for rows.Next() {
		var item SharedAlbumItem
		if err := rows.Scan(
			&item.ID, &item.Title, &item.ShortToken, &item.PasswordProtected,
			&item.ExpiresAt, &item.FileIDs, &item.CreatedAt,
			&item.ItemCount, &item.TotalBytes, &item.CoverFileID,
		); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *PgStore) UpdateSharedAlbum(ctx context.Context, albumID, userID, title string, fileIDs []string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE shared_albums SET title = $1, file_ids = $2 WHERE id = $3 AND user_id = $4`,
		title, fileIDs, albumID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) DeleteSharedAlbum(ctx context.Context, albumID, userID string) error {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM shared_albums WHERE id = $1 AND user_id = $2`,
		albumID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) CreateMigrationJob(ctx context.Context, userID, sourceEmail string) (*MigrationJob, error) {
	var j MigrationJob
	err := s.pool.QueryRow(ctx,
		`INSERT INTO migration_jobs (user_id, source_email, status)
		 VALUES ($1, $2, 'pending')
		 RETURNING id, user_id, source_email, status, total_files, copied_files, total_bytes, copied_bytes, last_cursor, error_message, created_at, updated_at`,
		userID, sourceEmail,
	).Scan(&j.ID, &j.UserID, &j.SourceEmail, &j.Status, &j.TotalFiles, &j.CopiedFiles, &j.TotalBytes, &j.CopiedBytes, &j.LastCursor, &j.ErrorMessage, &j.CreatedAt, &j.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &j, nil
}

func (s *PgStore) GetMigrationJob(ctx context.Context, jobID, userID string) (*MigrationJob, error) {
	var j MigrationJob
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, source_email, status, total_files, copied_files, total_bytes, copied_bytes, last_cursor, error_message, created_at, updated_at
		 FROM migration_jobs WHERE id = $1 AND user_id = $2`,
		jobID, userID,
	).Scan(&j.ID, &j.UserID, &j.SourceEmail, &j.Status, &j.TotalFiles, &j.CopiedFiles, &j.TotalBytes, &j.CopiedBytes, &j.LastCursor, &j.ErrorMessage, &j.CreatedAt, &j.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &j, nil
}

func (s *PgStore) ListMigrationJobs(ctx context.Context, userID string) ([]MigrationJob, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, source_email, status, total_files, copied_files, total_bytes, copied_bytes, last_cursor, error_message, created_at, updated_at
		 FROM migration_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var jobs []MigrationJob
	for rows.Next() {
		var j MigrationJob
		if err := rows.Scan(&j.ID, &j.UserID, &j.SourceEmail, &j.Status, &j.TotalFiles, &j.CopiedFiles, &j.TotalBytes, &j.CopiedBytes, &j.LastCursor, &j.ErrorMessage, &j.CreatedAt, &j.UpdatedAt); err != nil {
			return nil, err
		}
		jobs = append(jobs, j)
	}
	return jobs, rows.Err()
}

func (s *PgStore) UpdateMigrationJobTotals(ctx context.Context, jobID, status string, totalFiles int, totalBytes int64) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE migration_jobs SET status = $1, total_files = $2, total_bytes = $3 WHERE id = $4`,
		status, totalFiles, totalBytes, jobID,
	)
	return err
}

func (s *PgStore) IncrementMigrationProgress(ctx context.Context, jobID string, copiedBytes int64) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE migration_jobs SET copied_files = copied_files + 1, copied_bytes = copied_bytes + $1 WHERE id = $2`,
		copiedBytes, jobID,
	)
	return err
}

func (s *PgStore) FinishMigrationJob(ctx context.Context, jobID, status string, lastCursor, errMsg *string) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE migration_jobs SET status = $1, last_cursor = $2, error_message = $3 WHERE id = $4`,
		status, lastCursor, errMsg, jobID,
	)
	return err
}

func (s *PgStore) DeleteMigrationJob(ctx context.Context, jobID, userID string) error {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM migration_jobs WHERE id = $1 AND user_id = $2`,
		jobID, userID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) SaveLinkedGmail(ctx context.Context, userID, email, refreshToken string) (*LinkedGmail, error) {
	return s.SaveLinkedGmailWithApp(ctx, userID, email, refreshToken, nil)
}

func (s *PgStore) SaveLinkedGmailWithApp(ctx context.Context, userID, email, refreshToken string, oauthAppID *string) (*LinkedGmail, error) {
	var g LinkedGmail
	err := s.pool.QueryRow(ctx,
		`INSERT INTO linked_gmails (user_id, email, refresh_token, oauth_app_id)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (user_id, email) DO UPDATE SET refresh_token = EXCLUDED.refresh_token, oauth_app_id = COALESCE(EXCLUDED.oauth_app_id, linked_gmails.oauth_app_id)
		 RETURNING id, user_id, email, refresh_token, oauth_app_id, created_at`,
		userID, email, refreshToken, oauthAppID,
	).Scan(&g.ID, &g.UserID, &g.Email, &g.RefreshToken, &g.OAuthAppID, &g.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &g, nil
}

func (s *PgStore) ListLinkedGmails(ctx context.Context, userID string) ([]LinkedGmail, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, email, refresh_token, oauth_app_id, created_at
		 FROM linked_gmails WHERE user_id = $1 ORDER BY created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []LinkedGmail
	for rows.Next() {
		var g LinkedGmail
		if err := rows.Scan(&g.ID, &g.UserID, &g.Email, &g.RefreshToken, &g.OAuthAppID, &g.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *PgStore) GetLinkedGmail(ctx context.Context, id, userID string) (*LinkedGmail, error) {
	var g LinkedGmail
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, email, refresh_token, oauth_app_id, created_at
		 FROM linked_gmails WHERE id = $1 AND user_id = $2`,
		id, userID,
	).Scan(&g.ID, &g.UserID, &g.Email, &g.RefreshToken, &g.OAuthAppID, &g.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}

func (s *PgStore) DeleteLinkedGmail(ctx context.Context, id, userID string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM linked_gmails WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) RecordManualPayment(ctx context.Context, userID string, days, amountBDT int, noteTrx string) error {
	var trx *string
	if noteTrx != "" {
		trx = &noteTrx
	}
	_, err := s.pool.Exec(ctx,
		`INSERT INTO payments (user_id, days_added, amount_bdt, method, trx_id, status, verified_at)
		 VALUES ($1, $2, $3, 'manual', $4, 'verified', TIMEZONE('utc', NOW()))`,
		userID, days, amountBDT, trx,
	)
	return err
}

func (s *PgStore) SubmitBkashPayment(ctx context.Context, userID string, days, planAmountBDT, sentAmountBDT int, trxID, senderPhone, paymentTime, proofDriveFileID string) (*PaymentRecord, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback(ctx)

	normSender := normalizeBDPhone(senderPhone)
	var p PaymentRecord
	var smsID string
	var smsAmount int
	var smsSender *string
	smsErr := tx.QueryRow(ctx,
		`SELECT id, amount_bdt, sender_phone FROM bkash_sms_inbox WHERE trx_id = $1 AND is_matched = FALSE FOR UPDATE`,
		trxID,
	).Scan(&smsID, &smsAmount, &smsSender)

	senderMatches := smsErr == nil && (smsSender == nil || *smsSender == "" || normSender == "" || normalizeBDPhone(*smsSender) == normSender)
	matched := smsErr == nil && smsAmount == sentAmountBDT && smsAmount >= planAmountBDT && senderMatches
	status := "pending"
	if matched {
		status = "verified"
	}

	var verifiedAt *time.Time
	var approvedBy *string
	var excess int
	if matched {
		now := time.Now().UTC()
		verifiedAt = &now
		auto := "Auto (Termux SMS)"
		approvedBy = &auto
		if smsAmount > planAmountBDT {
			excess = smsAmount - planAmountBDT
		}
	}

	payType := "subscription"
	if days == 0 {
		payType = "wallet_topup"
	}

	var sp, pt, pf *string
	if normSender != "" {
		sp = &normSender
	}
	if paymentTime != "" {
		pt = &paymentTime
	}
	if proofDriveFileID != "" {
		pf = &proofDriveFileID
	}
	err = tx.QueryRow(ctx,
		`INSERT INTO payments (user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, trx_id, sender_phone, payment_time, proof_drive_file_id, approved_by, status, verified_at)
		 VALUES ($1, $2, $3, $4, $5, 'bkash', $6, $7, $8, $9, $10, $11, $12, $13)
		 RETURNING id, user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, sender_phone, payment_time, proof_drive_file_id, approved_by, status, verified_at, created_at`,
		userID, days, planAmountBDT, sentAmountBDT, excess, payType, trxID, sp, pt, pf, approvedBy, status, verifiedAt,
	).Scan(&p.ID, &p.UserID, &p.DaysAdded, &p.AmountBDT, &p.SentAmountBDT, &p.WalletCreditedBDT, &p.Method, &p.PaymentType, &p.CouponCode, &p.DiscountBDT, &p.TrxID, &p.SenderPhone, &p.PaymentTime, &p.ProofDriveFileID, &p.ApprovedBy, &p.Status, &p.VerifiedAt, &p.CreatedAt)
	if err != nil {
		return nil, false, err
	}

	if matched {
		_, _ = tx.Exec(ctx, `UPDATE bkash_sms_inbox SET is_matched = TRUE WHERE id = $1`, smsID)
		if days > 0 {
			_, _ = tx.Exec(ctx,
				`UPDATE users
				 SET billing_status = 'active',
				     is_active = TRUE,
				     wallet_balance_bdt = wallet_balance_bdt + $3,
				     lifetime_paid_bdt = lifetime_paid_bdt + $4,
				     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($1 || ' days')::INTERVAL
				 WHERE id = $2`,
				fmt.Sprintf("%d", days), userID, excess, smsAmount,
			)
		} else {
			_, _ = tx.Exec(ctx, `UPDATE users SET wallet_balance_bdt = wallet_balance_bdt + $2, lifetime_paid_bdt = lifetime_paid_bdt + $3 WHERE id = $1`, userID, excess, smsAmount)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, false, err
	}
	return &p, matched, nil
}

func (s *PgStore) IngestBkashSMS(ctx context.Context, trxID string, amountBDT int, senderPhone, smsTime, rawSMS string) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	normSender := normalizeBDPhone(senderPhone)
	var sp, st *string
	if normSender != "" {
		sp = &normSender
	}
	if smsTime != "" {
		st = &smsTime
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO bkash_sms_inbox (trx_id, amount_bdt, sender_phone, sms_time, raw_sms)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (trx_id) DO NOTHING`,
		trxID, amountBDT, sp, st, rawSMS,
	)
	if err != nil {
		return "", err
	}

	var payID, userID string
	var days, reqAmount, sentAmount int
	var pSender *string
	pErr := tx.QueryRow(ctx,
		`SELECT id, user_id, days_added, amount_bdt, sent_amount_bdt, sender_phone
		 FROM payments
		 WHERE trx_id = $1 AND status = 'pending' FOR UPDATE`,
		trxID,
	).Scan(&payID, &userID, &days, &reqAmount, &sentAmount, &pSender)
	senderMatches := pErr == nil && (pSender == nil || *pSender == "" || normSender == "" || normalizeBDPhone(*pSender) == normSender)
	sentMatches := sentAmount == 0 || amountBDT == sentAmount
	if pErr == nil && sentMatches && amountBDT >= reqAmount && senderMatches {
		excess := amountBDT - reqAmount
		_, _ = tx.Exec(ctx, `UPDATE payments SET status = 'verified', approved_by = 'Auto (Termux SMS)', wallet_credited_bdt = $2, verified_at = TIMEZONE('utc', NOW()) WHERE id = $1`, payID, excess)
		_, _ = tx.Exec(ctx, `UPDATE bkash_sms_inbox SET is_matched = TRUE WHERE trx_id = $1`, trxID)
		if days > 0 {
			_, _ = tx.Exec(ctx,
				`UPDATE users
				 SET billing_status = 'active',
				     is_active = TRUE,
				     wallet_balance_bdt = wallet_balance_bdt + $3,
				     lifetime_paid_bdt = lifetime_paid_bdt + $4,
				     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($1 || ' days')::INTERVAL
				 WHERE id = $2`,
				fmt.Sprintf("%d", days), userID, excess, amountBDT,
			)
		} else {
			_, _ = tx.Exec(ctx, `UPDATE users SET wallet_balance_bdt = wallet_balance_bdt + $2, lifetime_paid_bdt = lifetime_paid_bdt + $3 WHERE id = $1`, userID, excess, amountBDT)
		}
		if err := tx.Commit(ctx); err != nil {
			return "", err
		}
		return userID, nil
	}

	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return "", nil
}

func (s *PgStore) ListUserPayments(ctx context.Context, userID string) ([]PaymentRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, sender_phone, payment_time, proof_drive_file_id, approved_by, status, verified_at, created_at
		 FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []PaymentRecord
	for rows.Next() {
		var p PaymentRecord
		if err := rows.Scan(&p.ID, &p.UserID, &p.DaysAdded, &p.AmountBDT, &p.SentAmountBDT, &p.WalletCreditedBDT, &p.Method, &p.PaymentType, &p.CouponCode, &p.DiscountBDT, &p.TrxID, &p.SenderPhone, &p.PaymentTime, &p.ProofDriveFileID, &p.ApprovedBy, &p.Status, &p.VerifiedAt, &p.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

func (s *PgStore) ListPendingPayments(ctx context.Context) ([]PendingPaymentRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT p.id, p.user_id, p.days_added, p.amount_bdt, p.sent_amount_bdt, p.wallet_credited_bdt, p.method, p.payment_type, p.coupon_code, p.discount_bdt, p.trx_id, p.sender_phone, p.payment_time, p.proof_drive_file_id, p.approved_by, p.status, p.verified_at, p.created_at,
		        u.email, sms.amount_bdt, sms.sender_phone, sms.sms_time
		 FROM payments p
		 JOIN users u ON u.id = p.user_id
		 LEFT JOIN bkash_sms_inbox sms ON sms.trx_id = p.trx_id
		 WHERE p.status = 'pending'
		 ORDER BY p.created_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []PendingPaymentRecord
	for rows.Next() {
		var item PendingPaymentRecord
		if err := rows.Scan(
			&item.ID, &item.UserID, &item.DaysAdded, &item.AmountBDT, &item.SentAmountBDT, &item.WalletCreditedBDT, &item.Method, &item.PaymentType, &item.CouponCode, &item.DiscountBDT, &item.TrxID,
			&item.SenderPhone, &item.PaymentTime, &item.ProofDriveFileID, &item.ApprovedBy, &item.Status, &item.VerifiedAt, &item.CreatedAt,
			&item.UserEmail, &item.SMSAmountBDT, &item.SMSSender, &item.SMSTime,
		); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func (s *PgStore) GetPaymentByID(ctx context.Context, paymentID string) (*PaymentRecord, error) {
	var p PaymentRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, sender_phone, payment_time, proof_drive_file_id, approved_by, status, verified_at, created_at
		 FROM payments WHERE id = $1`,
		paymentID,
	).Scan(&p.ID, &p.UserID, &p.DaysAdded, &p.AmountBDT, &p.SentAmountBDT, &p.WalletCreditedBDT, &p.Method, &p.PaymentType, &p.CouponCode, &p.DiscountBDT, &p.TrxID, &p.SenderPhone, &p.PaymentTime, &p.ProofDriveFileID, &p.ApprovedBy, &p.Status, &p.VerifiedAt, &p.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *PgStore) ApprovePayment(ctx context.Context, paymentID, adminEmail string) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	var userID string
	var days, reqAmount, sentAmount int
	var trx *string
	err = tx.QueryRow(ctx,
		`UPDATE payments
		 SET status = 'verified', approved_by = $2, verified_at = TIMEZONE('utc', NOW())
		 WHERE id = $1 AND status = 'pending'
		 RETURNING user_id, days_added, amount_bdt, sent_amount_bdt, trx_id`,
		paymentID, adminEmail,
	).Scan(&userID, &days, &reqAmount, &sentAmount, &trx)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	var excess int
	if sentAmount > reqAmount {
		excess = sentAmount - reqAmount
	}
	if trx != nil && *trx != "" {
		var smsAmount int
		if sErr := tx.QueryRow(ctx, `SELECT amount_bdt FROM bkash_sms_inbox WHERE trx_id = $1`, *trx).Scan(&smsAmount); sErr == nil && smsAmount > reqAmount {
			excess = smsAmount - reqAmount
		}
		_, _ = tx.Exec(ctx, `UPDATE bkash_sms_inbox SET is_matched = TRUE WHERE trx_id = $1`, *trx)
	}
	if excess > 0 {
		_, _ = tx.Exec(ctx, `UPDATE payments SET wallet_credited_bdt = $2 WHERE id = $1`, paymentID, excess)
	}
	paidAmt := sentAmount
	if paidAmt <= 0 {
		paidAmt = reqAmount
	}
	if days > 0 {
		if _, err := tx.Exec(ctx,
			`UPDATE users
			 SET billing_status = 'active',
			     is_active = TRUE,
			     wallet_balance_bdt = wallet_balance_bdt + $3,
			     lifetime_paid_bdt = lifetime_paid_bdt + $4,
			     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($1 || ' days')::INTERVAL
			 WHERE id = $2`,
			fmt.Sprintf("%d", days), userID, excess, paidAmt,
		); err != nil {
			return "", err
		}
	} else {
		if _, err := tx.Exec(ctx, `UPDATE users SET wallet_balance_bdt = wallet_balance_bdt + $2, lifetime_paid_bdt = lifetime_paid_bdt + $3 WHERE id = $1`, userID, excess, paidAmt); err != nil {
			return "", err
		}
	}
	return userID, tx.Commit(ctx)
}

func (s *PgStore) RejectPayment(ctx context.Context, paymentID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, purpose, status string
	var amountBDT int
	err = tx.QueryRow(
		ctx,
		`SELECT user_id, amount_bdt, purpose, status FROM payments WHERE id = $1 FOR UPDATE`,
		paymentID,
	).Scan(&userID, &amountBDT, &purpose, &status)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if status == "rejected" {
		return ErrNotFound
	}
	if status == "verified" && purpose == "wallet_deposit" && amountBDT > 0 {
		if _, err := tx.Exec(
			ctx,
			`UPDATE users SET wallet_balance_bdt = GREATEST(0, wallet_balance_bdt - $2) WHERE id = $1`,
			userID,
			amountBDT,
		); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(
		ctx,
		`UPDATE payments SET status = 'rejected' WHERE id = $1`,
		paymentID,
	); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) PayWithWallet(ctx context.Context, userID string, days, amountBDT int) (*PaymentRecord, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	tag, err := tx.Exec(ctx,
		`UPDATE users
		 SET wallet_balance_bdt = wallet_balance_bdt - $2,
		     billing_status = 'active',
		     is_active = TRUE,
		     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($3 || ' days')::INTERVAL
		 WHERE id = $1 AND wallet_balance_bdt >= $2`,
		userID, amountBDT, fmt.Sprintf("%d", days),
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, fmt.Errorf("insufficient wallet balance")
	}

	var p PaymentRecord
	now := time.Now().UTC()
	err = tx.QueryRow(ctx,
		`INSERT INTO payments (user_id, days_added, amount_bdt, wallet_credited_bdt, method, payment_type, trx_id, status, verified_at)
		 VALUES ($1, $2, $3, 0, 'wallet', 'subscription', 'WALLET-' || UPPER(SUBSTRING(gen_random_uuid()::text, 1, 8)), 'verified', $4)
		 RETURNING id, user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, sender_phone, payment_time, proof_drive_file_id, status, verified_at, created_at`,
		userID, days, amountBDT, &now,
	).Scan(&p.ID, &p.UserID, &p.DaysAdded, &p.AmountBDT, &p.SentAmountBDT, &p.WalletCreditedBDT, &p.Method, &p.PaymentType, &p.CouponCode, &p.DiscountBDT, &p.TrxID, &p.SenderPhone, &p.PaymentTime, &p.ProofDriveFileID, &p.Status, &p.VerifiedAt, &p.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &p, tx.Commit(ctx)
}

func computeCouponDiscount(c *CouponRecord, baseAmountBDT int) (int, int) {
	if c == nil || baseAmountBDT <= 0 {
		return 0, baseAmountBDT
	}
	var disc int
	if c.DiscountType == "percent" {
		disc = (baseAmountBDT * c.DiscountValue) / 100
	} else {
		disc = c.DiscountValue
	}
	if disc > baseAmountBDT {
		disc = baseAmountBDT
	}
	if disc < 0 {
		disc = 0
	}
	return disc, baseAmountBDT - disc
}

func (s *PgStore) PreviewCoupon(ctx context.Context, code string, baseAmountBDT int) (*CouponRecord, int, int, error) {
	norm := strings.ToUpper(strings.TrimSpace(code))
	if norm == "" {
		return nil, 0, baseAmountBDT, fmt.Errorf("coupon code is required")
	}
	var c CouponRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, code, discount_type, discount_value, max_uses, used_count, expires_at, is_active, created_at
		 FROM coupons WHERE code = $1`,
		norm,
	).Scan(&c.ID, &c.Code, &c.DiscountType, &c.DiscountValue, &c.MaxUses, &c.UsedCount, &c.ExpiresAt, &c.IsActive, &c.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, baseAmountBDT, fmt.Errorf("invalid coupon code")
	}
	if err != nil {
		return nil, 0, baseAmountBDT, err
	}
	if !c.IsActive {
		return nil, 0, baseAmountBDT, fmt.Errorf("coupon is inactive")
	}
	if c.UsedCount >= c.MaxUses {
		return nil, 0, baseAmountBDT, fmt.Errorf("coupon usage limit reached")
	}
	if c.ExpiresAt != nil && time.Now().UTC().After(*c.ExpiresAt) {
		return nil, 0, baseAmountBDT, fmt.Errorf("coupon has expired")
	}
	disc, finalAmt := computeCouponDiscount(&c, baseAmountBDT)
	return &c, disc, finalAmt, nil
}

func (s *PgStore) SubscribeWithWallet(ctx context.Context, userID string, days, baseAmountBDT int, couponCode string) (*PaymentRecord, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var disc int
	finalAmt := baseAmountBDT
	var cpPtr *string

	normCode := strings.ToUpper(strings.TrimSpace(couponCode))
	if normCode != "" {
		var c CouponRecord
		err := tx.QueryRow(ctx,
			`SELECT id, code, discount_type, discount_value, max_uses, used_count, expires_at, is_active
			 FROM coupons WHERE code = $1 FOR UPDATE`,
			normCode,
		).Scan(&c.ID, &c.Code, &c.DiscountType, &c.DiscountValue, &c.MaxUses, &c.UsedCount, &c.ExpiresAt, &c.IsActive)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("invalid coupon code")
		}
		if err != nil {
			return nil, err
		}
		if !c.IsActive || c.UsedCount >= c.MaxUses || (c.ExpiresAt != nil && time.Now().UTC().After(*c.ExpiresAt)) {
			return nil, fmt.Errorf("coupon is expired or no longer valid")
		}
		disc, finalAmt = computeCouponDiscount(&c, baseAmountBDT)
		cpPtr = &c.Code
		if _, err := tx.Exec(ctx, `UPDATE coupons SET used_count = used_count + 1 WHERE id = $1`, c.ID); err != nil {
			return nil, err
		}
	}

	tag, err := tx.Exec(ctx,
		`UPDATE users
		 SET wallet_balance_bdt = wallet_balance_bdt - $2,
		     billing_status = 'active',
		     is_active = TRUE,
		     next_payment_at = COALESCE(next_payment_at, TIMEZONE('utc', NOW())) + ($3 || ' days')::INTERVAL
		 WHERE id = $1 AND wallet_balance_bdt >= $2`,
		userID, finalAmt, fmt.Sprintf("%d", days),
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, fmt.Errorf("insufficient wallet balance (need %d BDT)", finalAmt)
	}

	var p PaymentRecord
	now := time.Now().UTC()
	err = tx.QueryRow(ctx,
		`INSERT INTO payments (user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, approved_by, status, verified_at)
		 VALUES ($1, $2, $3, $3, 0, 'wallet', 'subscription', $4, $5, 'SUB-' || UPPER(SUBSTRING(gen_random_uuid()::text, 1, 8)), 'Wallet Auto', 'verified', $6)
		 RETURNING id, user_id, days_added, amount_bdt, sent_amount_bdt, wallet_credited_bdt, method, payment_type, coupon_code, discount_bdt, trx_id, sender_phone, payment_time, proof_drive_file_id, approved_by, status, verified_at, created_at`,
		userID, days, finalAmt, cpPtr, disc, &now,
	).Scan(&p.ID, &p.UserID, &p.DaysAdded, &p.AmountBDT, &p.SentAmountBDT, &p.WalletCreditedBDT, &p.Method, &p.PaymentType, &p.CouponCode, &p.DiscountBDT, &p.TrxID, &p.SenderPhone, &p.PaymentTime, &p.ProofDriveFileID, &p.ApprovedBy, &p.Status, &p.VerifiedAt, &p.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &p, tx.Commit(ctx)
}

func (s *PgStore) CreateCoupon(ctx context.Context, code, discountType string, discountValue, maxUses int, expiresAt *time.Time) (*CouponRecord, error) {
	var c CouponRecord
	err := s.pool.QueryRow(ctx,
		`INSERT INTO coupons (code, discount_type, discount_value, max_uses, expires_at)
		 VALUES ($1, $2, $3, $4, $5)
		 RETURNING id, code, discount_type, discount_value, max_uses, used_count, expires_at, is_active, created_at`,
		strings.ToUpper(strings.TrimSpace(code)), discountType, discountValue, maxUses, expiresAt,
	).Scan(&c.ID, &c.Code, &c.DiscountType, &c.DiscountValue, &c.MaxUses, &c.UsedCount, &c.ExpiresAt, &c.IsActive, &c.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *PgStore) ListCoupons(ctx context.Context) ([]CouponRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, code, discount_type, discount_value, max_uses, used_count, expires_at, is_active, created_at
		 FROM coupons ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []CouponRecord
	for rows.Next() {
		var c CouponRecord
		if err := rows.Scan(&c.ID, &c.Code, &c.DiscountType, &c.DiscountValue, &c.MaxUses, &c.UsedCount, &c.ExpiresAt, &c.IsActive, &c.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, c)
	}
	return list, rows.Err()
}

func (s *PgStore) ToggleCoupon(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE coupons SET is_active = NOT is_active WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) DeleteCoupon(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM coupons WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) GetAdminFinanceSummary(ctx context.Context, statusFilter string) (*FinanceSummary, error) {
	var sum FinanceSummary
	_ = s.pool.QueryRow(ctx,
		`SELECT COALESCE(SUM(wallet_balance_bdt), 0) FROM users`,
	).Scan(&sum.TotalWalletBalanceBDT)

	_ = s.pool.QueryRow(ctx,
		`SELECT
		   COALESCE(SUM(GREATEST(sent_amount_bdt, amount_bdt)) FILTER (WHERE status = 'verified' AND method IN ('bkash', 'manual')), 0),
		   COALESCE(SUM(amount_bdt) FILTER (WHERE status = 'verified' AND payment_type = 'subscription' AND days_added > 0), 0),
		   COUNT(*) FILTER (WHERE status = 'verified' AND payment_type = 'subscription' AND days_added > 0),
		   COUNT(*) FILTER (WHERE status = 'pending'),
		   COUNT(*) FILTER (WHERE status = 'verified'),
		   COUNT(*) FILTER (WHERE status = 'rejected')
		 FROM payments`,
	).Scan(&sum.TotalLifetimeRevenueBDT, &sum.TotalPurchasedBDT, &sum.TotalPurchaseCount, &sum.PendingCount, &sum.ApprovedCount, &sum.RejectedCount)

	lbRows, err := s.pool.Query(ctx,
		`SELECT u.id, u.email,
		        COALESCE(SUM(GREATEST(p.sent_amount_bdt, p.amount_bdt)) FILTER (WHERE p.status = 'verified' AND p.method IN ('bkash', 'manual')), 0) AS paid_bdt,
		        COALESCE(SUM(p.amount_bdt) FILTER (WHERE p.status = 'verified' AND p.payment_type = 'subscription' AND p.days_added > 0), 0) AS purchased_bdt,
		        COUNT(*) FILTER (WHERE p.status = 'verified' AND p.payment_type = 'subscription' AND p.days_added > 0) AS purchase_count,
		        u.wallet_balance_bdt, u.billing_status, u.next_payment_at
		 FROM users u
		 LEFT JOIN payments p ON p.user_id = u.id
		 WHERE u.role <> 'admin'
		 GROUP BY u.id
		 HAVING COALESCE(SUM(GREATEST(p.sent_amount_bdt, p.amount_bdt)) FILTER (WHERE p.status = 'verified'), 0) > 0
		     OR u.wallet_balance_bdt > 0
		     OR u.billing_status = 'active'
		 ORDER BY paid_bdt DESC, purchased_bdt DESC, u.wallet_balance_bdt DESC
		 LIMIT 20`,
	)
	if err == nil {
		defer lbRows.Close()
		for lbRows.Next() {
			var le LeaderboardEntry
			if lbRows.Scan(&le.UserID, &le.Email, &le.LifetimePaidBDT, &le.PurchasedBDT, &le.PurchaseCount, &le.WalletBalanceBDT, &le.BillingStatus, &le.NextPaymentAt) == nil {
				sum.Leaderboard = append(sum.Leaderboard, le)
			}
		}
	}

	whereClause := ""
	var args []any
	if statusFilter == "pending" || statusFilter == "verified" || statusFilter == "rejected" {
		whereClause = "WHERE p.status = $1"
		args = append(args, statusFilter)
	}
	q := fmt.Sprintf(
		`SELECT p.id, p.user_id, p.days_added, p.amount_bdt, p.sent_amount_bdt, p.wallet_credited_bdt, p.method, p.payment_type, p.coupon_code, p.discount_bdt, p.trx_id, p.sender_phone, p.payment_time, p.proof_drive_file_id, p.approved_by, p.status, p.verified_at, p.created_at,
		        u.email, sms.amount_bdt, sms.sender_phone, sms.sms_time
		 FROM payments p
		 JOIN users u ON u.id = p.user_id
		 LEFT JOIN bkash_sms_inbox sms ON sms.trx_id = p.trx_id
		 %s
		 ORDER BY p.created_at DESC LIMIT 100`,
		whereClause,
	)
	lRows, err := s.pool.Query(ctx, q, args...)
	if err == nil {
		defer lRows.Close()
		for lRows.Next() {
			var item PendingPaymentRecord
			if lRows.Scan(
				&item.ID, &item.UserID, &item.DaysAdded, &item.AmountBDT, &item.SentAmountBDT, &item.WalletCreditedBDT, &item.Method, &item.PaymentType, &item.CouponCode, &item.DiscountBDT, &item.TrxID,
				&item.SenderPhone, &item.PaymentTime, &item.ProofDriveFileID, &item.ApprovedBy, &item.Status, &item.VerifiedAt, &item.CreatedAt,
				&item.UserEmail, &item.SMSAmountBDT, &item.SMSSender, &item.SMSTime,
			) == nil {
				sum.Ledger = append(sum.Ledger, item)
			}
		}
	}
	return &sum, nil
}

func (s *PgStore) TransferWalletBalance(ctx context.Context, senderID, targetUIDOrEmail string, amountBDT int, note string) (*WalletTransferRecord, error) {
	if amountBDT <= 0 {
		return nil, fmt.Errorf("transfer amount must be greater than 0")
	}
	target := strings.TrimSpace(targetUIDOrEmail)
	if target == "" {
		return nil, fmt.Errorf("recipient UID or email is required")
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var recvID, recvUID, recvEmail string
	err = tx.QueryRow(ctx,
		`SELECT id, uid_code, email FROM users WHERE UPPER(uid_code) = UPPER($1) OR LOWER(email) = LOWER($1)`,
		target,
	).Scan(&recvID, &recvUID, &recvEmail)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("recipient UID or email not found")
	}
	if err != nil {
		return nil, err
	}
	if recvID == senderID {
		return nil, fmt.Errorf("cannot transfer balance to yourself")
	}

	var senderUID, senderEmail string
	if err := tx.QueryRow(ctx, `SELECT uid_code, email FROM users WHERE id = $1 FOR UPDATE`, senderID).Scan(&senderUID, &senderEmail); err != nil {
		return nil, err
	}

	tag, err := tx.Exec(ctx,
		`UPDATE users SET wallet_balance_bdt = wallet_balance_bdt - $2 WHERE id = $1 AND wallet_balance_bdt >= $2`,
		senderID, amountBDT,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, fmt.Errorf("insufficient wallet balance")
	}

	if _, err := tx.Exec(ctx,
		`UPDATE users SET wallet_balance_bdt = wallet_balance_bdt + $2 WHERE id = $1`,
		recvID, amountBDT,
	); err != nil {
		return nil, err
	}

	var notePtr *string
	if strings.TrimSpace(note) != "" {
		n := strings.TrimSpace(note)
		notePtr = &n
	}
	var tr WalletTransferRecord
	tr.SenderUID = senderUID
	tr.SenderEmail = senderEmail
	tr.ReceiverUID = recvUID
	tr.ReceiverEmail = recvEmail
	err = tx.QueryRow(ctx,
		`INSERT INTO wallet_transfers (sender_id, receiver_id, amount_bdt, note)
		 VALUES ($1, $2, $3, $4)
		 RETURNING id, sender_id, receiver_id, amount_bdt, note, created_at`,
		senderID, recvID, amountBDT, notePtr,
	).Scan(&tr.ID, &tr.SenderID, &tr.ReceiverID, &tr.AmountBDT, &tr.Note, &tr.CreatedAt)
	if err != nil {
		return nil, err
	}

	_, _ = tx.Exec(ctx,
		`INSERT INTO notifications (user_id, type, title, message, action_type, action_ref_id)
		 VALUES ($1, 'wallet_transfer', 'Wallet Balance Received', $2, 'none', $3)`,
		recvID, fmt.Sprintf("%s (%s) sent you à§³%d BDT.", senderEmail, senderUID, amountBDT), tr.ID,
	)

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &tr, nil
}

func (s *PgStore) ListUserTransfers(ctx context.Context, userID string) ([]WalletTransferRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT wt.id, wt.sender_id, s.uid_code, s.email, wt.receiver_id, r.uid_code, r.email, wt.amount_bdt, wt.note, wt.created_at
		 FROM wallet_transfers wt
		 JOIN users s ON s.id = wt.sender_id
		 JOIN users r ON r.id = wt.receiver_id
		 WHERE wt.sender_id = $1 OR wt.receiver_id = $1
		 ORDER BY wt.created_at DESC
		 LIMIT 50`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []WalletTransferRecord
	for rows.Next() {
		var tr WalletTransferRecord
		if err := rows.Scan(&tr.ID, &tr.SenderID, &tr.SenderUID, &tr.SenderEmail, &tr.ReceiverID, &tr.ReceiverUID, &tr.ReceiverEmail, &tr.AmountBDT, &tr.Note, &tr.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, tr)
	}
	return list, rows.Err()
}


func (s *PgStore) ListOAuthApps(ctx context.Context) ([]OAuthAppRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT oa.id, oa.name, oa.client_id, oa.client_secret, oa.cap_limit, oa.prior_used_offset,
		        (SELECT COUNT(*) FROM oauth_consented_emails oce WHERE oce.oauth_app_id = oa.id) AS tracked,
		        oa.is_active, oa.created_at
		 FROM oauth_apps oa
		 ORDER BY oa.is_active DESC, oa.created_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []OAuthAppRecord
	for rows.Next() {
		var a OAuthAppRecord
		if err := rows.Scan(&a.ID, &a.Name, &a.ClientID, &a.ClientSecret, &a.CapLimit, &a.PriorUsedOffset, &a.TrackedUsed, &a.IsActive, &a.CreatedAt); err != nil {
			return nil, err
		}
		a.TotalUsed = a.PriorUsedOffset + a.TrackedUsed
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *PgStore) GetActiveOAuthApp(ctx context.Context) (*OAuthAppRecord, error) {
	var a OAuthAppRecord
	err := s.pool.QueryRow(ctx,
		`SELECT oa.id, oa.name, oa.client_id, oa.client_secret, oa.cap_limit, oa.prior_used_offset,
		        (SELECT COUNT(*) FROM oauth_consented_emails oce WHERE oce.oauth_app_id = oa.id) AS tracked,
		        oa.is_active, oa.created_at
		 FROM oauth_apps oa
		 WHERE oa.is_active = TRUE
		 ORDER BY oa.created_at DESC LIMIT 1`,
	).Scan(&a.ID, &a.Name, &a.ClientID, &a.ClientSecret, &a.CapLimit, &a.PriorUsedOffset, &a.TrackedUsed, &a.IsActive, &a.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	a.TotalUsed = a.PriorUsedOffset + a.TrackedUsed
	return &a, nil
}

func (s *PgStore) GetOAuthAppByID(ctx context.Context, id string) (*OAuthAppRecord, error) {
	var a OAuthAppRecord
	err := s.pool.QueryRow(ctx,
		`SELECT oa.id, oa.name, oa.client_id, oa.client_secret, oa.cap_limit, oa.prior_used_offset,
		        (SELECT COUNT(*) FROM oauth_consented_emails oce WHERE oce.oauth_app_id = oa.id) AS tracked,
		        oa.is_active, oa.created_at
		 FROM oauth_apps oa WHERE oa.id = $1`,
		id,
	).Scan(&a.ID, &a.Name, &a.ClientID, &a.ClientSecret, &a.CapLimit, &a.PriorUsedOffset, &a.TrackedUsed, &a.IsActive, &a.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	a.TotalUsed = a.PriorUsedOffset + a.TrackedUsed
	return &a, nil
}

func (s *PgStore) CreateOAuthApp(ctx context.Context, name, clientID, clientSecret string, capLimit, priorOffset int, activate bool) (*OAuthAppRecord, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	if activate {
		if _, err := tx.Exec(ctx, `UPDATE oauth_apps SET is_active = FALSE WHERE is_active = TRUE`); err != nil {
			return nil, err
		}
	}
	var a OAuthAppRecord
	err = tx.QueryRow(ctx,
		`INSERT INTO oauth_apps (name, client_id, client_secret, cap_limit, prior_used_offset, is_active)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 RETURNING id, name, client_id, client_secret, cap_limit, prior_used_offset, is_active, created_at`,
		name, clientID, clientSecret, capLimit, priorOffset, activate,
	).Scan(&a.ID, &a.Name, &a.ClientID, &a.ClientSecret, &a.CapLimit, &a.PriorUsedOffset, &a.IsActive, &a.CreatedAt)
	if err != nil {
		return nil, err
	}
	a.TotalUsed = a.PriorUsedOffset
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &a, nil
}

func (s *PgStore) ActivateOAuthApp(ctx context.Context, id string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `UPDATE oauth_apps SET is_active = FALSE WHERE is_active = TRUE`); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE oauth_apps SET is_active = TRUE WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

func (s *PgStore) UpdateOAuthApp(ctx context.Context, id string, capLimit, priorOffset int) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE oauth_apps SET cap_limit = $1, prior_used_offset = $2 WHERE id = $3`,
		capLimit, priorOffset, id,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) RecordOAuthConsentedEmail(ctx context.Context, appID, email string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO oauth_consented_emails (oauth_app_id, email)
		 VALUES ($1, LOWER($2)) ON CONFLICT DO NOTHING`,
		appID, strings.TrimSpace(email),
	)
	return err
}

func (s *PgStore) CreateDataExportRequest(ctx context.Context, userID string) (*DataExportRequestRecord, error) {
	var r DataExportRequestRecord
	err := s.pool.QueryRow(ctx,
		`INSERT INTO data_export_requests (user_id, status)
		 VALUES ($1, 'pending')
		 RETURNING id, user_id, status, drive_url, permission_id, created_at, updated_at`,
		userID,
	).Scan(&r.ID, &r.UserID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PgStore) ListDataExportRequests(ctx context.Context) ([]DataExportRequestRecord, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT der.id, der.user_id, u.email, u.uid_code, u.drive_root_folder_id, der.status, der.drive_url, der.permission_id, der.created_at, der.updated_at
		 FROM data_export_requests der
		 JOIN users u ON u.id = der.user_id
		 ORDER BY CASE WHEN der.status = 'pending' THEN 0 ELSE 1 END, der.created_at DESC
		 LIMIT 100`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DataExportRequestRecord
	for rows.Next() {
		var r DataExportRequestRecord
		if err := rows.Scan(&r.ID, &r.UserID, &r.UserEmail, &r.UserUID, &r.FolderID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *PgStore) GetUserLatestDataExportRequest(ctx context.Context, userID string) (*DataExportRequestRecord, error) {
	var r DataExportRequestRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, status, drive_url, permission_id, created_at, updated_at
		 FROM data_export_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
		userID,
	).Scan(&r.ID, &r.UserID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PgStore) FulfillDataExportRequest(ctx context.Context, id, driveURL, permissionID string) (*DataExportRequestRecord, error) {
	var r DataExportRequestRecord
	err := s.pool.QueryRow(ctx,
		`UPDATE data_export_requests
		 SET status = 'ready', drive_url = $1, permission_id = NULLIF($2, ''), updated_at = TIMEZONE('utc', NOW())
		 WHERE id = $3
		 RETURNING id, user_id, status, drive_url, permission_id, created_at, updated_at`,
		driveURL, permissionID, id,
	).Scan(&r.ID, &r.UserID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PgStore) RevokeDataExportRequest(ctx context.Context, id string) (*DataExportRequestRecord, error) {
	var r DataExportRequestRecord
	err := s.pool.QueryRow(ctx,
		`UPDATE data_export_requests
		 SET status = 'revoked', drive_url = NULL, updated_at = TIMEZONE('utc', NOW())
		 WHERE id = $1
		 RETURNING id, user_id, status, drive_url, permission_id, created_at, updated_at`,
		id,
	).Scan(&r.ID, &r.UserID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PgStore) RejectDataExportRequest(ctx context.Context, id string) (*DataExportRequestRecord, error) {
	var r DataExportRequestRecord
	err := s.pool.QueryRow(ctx,
		`UPDATE data_export_requests
		 SET status = 'rejected', drive_url = NULL, updated_at = TIMEZONE('utc', NOW())
		 WHERE id = $1
		 RETURNING id, user_id, status, drive_url, permission_id, created_at, updated_at`,
		id,
	).Scan(&r.ID, &r.UserID, &r.Status, &r.DriveURL, &r.PermissionID, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PgStore) DeleteDataExportRequest(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM data_export_requests WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) ListExpiredDataExportRequests(ctx context.Context, olderThan time.Duration) ([]DataExportRequestRecord, error) {
	cutoff := time.Now().UTC().Add(-olderThan)
	rows, err := s.pool.Query(ctx,
		`SELECT der.id, der.user_id, u.drive_root_folder_id, der.permission_id
		 FROM data_export_requests der
		 JOIN users u ON u.id = der.user_id
		 WHERE der.status = 'ready' AND der.updated_at < $1`,
		cutoff,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []DataExportRequestRecord
	for rows.Next() {
		var r DataExportRequestRecord
		if err := rows.Scan(&r.ID, &r.UserID, &r.FolderID, &r.PermissionID); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *PgStore) EnsurePrimaryMasterDrive(ctx context.Context, clientID, clientSecret, refreshToken, rootFolderID, email string) error {
	var cnt int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM master_drives`).Scan(&cnt); err != nil {
		return err
	}
	if cnt == 0 && refreshToken != "" {
		_, err := s.pool.Exec(ctx,
			`INSERT INTO master_drives (id, label, email, client_id, client_secret, refresh_token, root_folder_id, is_write_target, is_readonly)
			 VALUES (1, 'Primary Master Drive', $1, $2, $3, $4, $5, TRUE, FALSE)
			 ON CONFLICT (id) DO NOTHING`,
			email, clientID, clientSecret, refreshToken, rootFolderID,
		)
		if err != nil {
			return err
		}
		_, _ = s.pool.Exec(ctx, `SELECT setval(pg_get_serial_sequence('master_drives', 'id'), GREATEST(1, (SELECT MAX(id) FROM master_drives)))`)
	}
	_, _ = s.pool.Exec(ctx,
		`INSERT INTO user_drive_roots (user_id, master_drive_id, drive_root_folder_id)
		 SELECT id, 1, drive_root_folder_id FROM users
		 WHERE drive_root_folder_id <> '' AND EXISTS (SELECT 1 FROM master_drives WHERE id = 1)
		 ON CONFLICT (user_id, master_drive_id) DO NOTHING`,
	)
	return nil
}

func (s *PgStore) ListMasterDrives(ctx context.Context) ([]MasterDrive, error) {
	return s.listMasterDrivesInternal(ctx, false)
}

func (s *PgStore) ListMasterDrivesWithSecrets(ctx context.Context) ([]MasterDrive, error) {
	return s.listMasterDrivesInternal(ctx, true)
}

func (s *PgStore) listMasterDrivesInternal(ctx context.Context, withSecrets bool) ([]MasterDrive, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT m.id, m.label, m.email, m.client_id, m.client_secret, m.refresh_token, m.root_folder_id,
		        m.is_write_target, m.is_readonly, m.created_at,
		        COALESCE((SELECT COUNT(*) FROM files f WHERE f.master_drive_id = m.id AND f.is_folder = FALSE), 0)::BIGINT,
		        COALESCE((SELECT SUM(f.size_bytes) FROM files f WHERE f.master_drive_id = m.id AND f.is_folder = FALSE), 0)::BIGINT
		 FROM master_drives m
		 ORDER BY m.id ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MasterDrive
	for rows.Next() {
		var d MasterDrive
		if err := rows.Scan(
			&d.ID, &d.Label, &d.Email, &d.ClientID, &d.ClientSecret, &d.RefreshToken,
			&d.RootFolderID, &d.IsWriteTarget, &d.IsReadOnly, &d.CreatedAt,
			&d.FileCount, &d.UsedDBBytes,
		); err != nil {
			return nil, err
		}
		if !withSecrets {
			d.ClientID = ""
			d.ClientSecret = ""
			d.RefreshToken = ""
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *PgStore) CreateMasterDrive(ctx context.Context, d MasterDrive, setWriteTarget bool) (*MasterDrive, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if setWriteTarget {
		if _, err := tx.Exec(ctx, `UPDATE master_drives SET is_write_target = FALSE`); err != nil {
			return nil, err
		}
	}
	var out MasterDrive
	err = tx.QueryRow(ctx,
		`INSERT INTO master_drives (label, email, client_id, client_secret, refresh_token, root_folder_id, is_write_target, is_readonly)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 RETURNING id, label, email, root_folder_id, is_write_target, is_readonly, created_at`,
		d.Label, d.Email, d.ClientID, d.ClientSecret, d.RefreshToken, d.RootFolderID, setWriteTarget, d.IsReadOnly,
	).Scan(&out.ID, &out.Label, &out.Email, &out.RootFolderID, &out.IsWriteTarget, &out.IsReadOnly, &out.CreatedAt)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &out, nil
}

func (s *PgStore) UpdateMasterDrive(ctx context.Context, id int, label *string, isWriteTarget *bool, isReadOnly *bool) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if isWriteTarget != nil && *isWriteTarget {
		if _, err := tx.Exec(ctx, `UPDATE master_drives SET is_write_target = FALSE`); err != nil {
			return err
		}
	}
	tag, err := tx.Exec(ctx,
		`UPDATE master_drives
		 SET label = COALESCE($1, label),
		     is_write_target = COALESCE($2, is_write_target),
		     is_readonly = COALESCE($3, is_readonly)
		 WHERE id = $4`,
		label, isWriteTarget, isReadOnly, id,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

func (s *PgStore) DeleteMasterDrive(ctx context.Context, id int) error {
	if id == 1 {
		return fmt.Errorf("cannot delete primary master drive")
	}
	var cnt int64
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM files WHERE master_drive_id = $1`, id).Scan(&cnt); err != nil {
		return err
	}
	if cnt > 0 {
		return fmt.Errorf("master drive still holds %d file(s)", cnt)
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM master_drives WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *PgStore) GetUserDriveRoot(ctx context.Context, userID string, masterDriveID int) (string, error) {
	var folderID string
	err := s.pool.QueryRow(ctx,
		`SELECT drive_root_folder_id FROM user_drive_roots WHERE user_id = $1 AND master_drive_id = $2`,
		userID, masterDriveID,
	).Scan(&folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return folderID, err
}

func (s *PgStore) SaveUserDriveRoot(ctx context.Context, userID string, masterDriveID int, folderID string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO user_drive_roots (user_id, master_drive_id, drive_root_folder_id)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (user_id, master_drive_id) DO UPDATE SET drive_root_folder_id = EXCLUDED.drive_root_folder_id`,
		userID, masterDriveID, folderID,
	)
	return err
}
