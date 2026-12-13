package db

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound     = errors.New("record not found")
	ErrInvalidInvite = errors.New("invite code is invalid or already used")
	ErrEmailExists  = errors.New("email already registered")
)

// User represents a tenant account in the private cloud.
type User struct {
	ID                string    `json:"id"`
	Email             string    `json:"email"`
	PasswordHash      string    `json:"-"`
	Role              string    `json:"role"`
	DriveRootFolderID string    `json:"drive_root_folder_id"`
	StorageQuotaBytes int64     `json:"storage_quota_bytes"`
	StorageUsedBytes  int64     `json:"storage_used_bytes"`
	CreatedAt         time.Time `json:"created_at"`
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
	IsPhoto        bool      `json:"is_photo"`
	CreatedAt      time.Time `json:"created_at"`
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
	Link        ShareLink
	FileName    string
	MimeType    string
	SizeBytes   int64
	DriveFileID string
	IsFolder    bool
}

// Store defines the persistence operations required by HTTP handlers.
type Store interface {
	CreateInvite(ctx context.Context, code string, quotaBytes int64) error
	RegisterWithInvite(ctx context.Context, email, passwordHash, inviteCode, driveRootFolderID string) (*User, error)
	CountUsers(ctx context.Context) (int64, error)
	CreateAdminUser(ctx context.Context, email, passwordHash, driveRootFolderID string, quotaBytes int64) (*User, error)
	GetUserByEmail(ctx context.Context, email string) (*User, error)
	GetUserByID(ctx context.Context, userID string) (*User, error)
	ListFiles(ctx context.Context, userID string, parentFolderID *string) ([]FileRecord, error)
	GetFileByID(ctx context.Context, fileID, userID string) (*FileRecord, error)
	GetFolderDriveID(ctx context.Context, folderID, userID string) (string, error)
	FindFileByHash(ctx context.Context, userID, fileHash string) (*FileRecord, error)
	CreateFolderRecord(ctx context.Context, userID string, parentFolderID *string, driveFileID, name string) (*FileRecord, error)
	InsertFileAndIncrementUsage(ctx context.Context, rec FileRecord) (*FileRecord, error)
	DeleteFileAndDecrementUsage(ctx context.Context, fileID, userID string) (string, error)
	CreateShareLink(ctx context.Context, link ShareLink) (*ShareLink, error)
	GetShareLinkByToken(ctx context.Context, token string) (*ShareLinkWithFile, error)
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

func (s *PgStore) CreateInvite(ctx context.Context, code string, quotaBytes int64) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO invites (code, assigned_quota_bytes) VALUES ($1, $2)`,
		code, quotaBytes,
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
		`INSERT INTO users (email, password_hash, role, drive_root_folder_id, storage_quota_bytes)
		 VALUES ($1, $2, 'admin', $3, $4)
		 RETURNING id, email, password_hash, role, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, created_at`,
		email, passwordHash, driveRootFolderID, quotaBytes,
	).Scan(&u.ID, &u.Email, &u.PasswordHash, &u.Role, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.CreatedAt)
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
	var isUsed bool
	err = tx.QueryRow(ctx,
		`SELECT assigned_quota_bytes, is_used FROM invites WHERE code = $1 FOR UPDATE`,
		inviteCode,
	).Scan(&quotaBytes, &isUsed)
	if errors.Is(err, pgx.ErrNoRows) || isUsed {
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

	var u User
	err = tx.QueryRow(ctx,
		`INSERT INTO users (email, password_hash, role, drive_root_folder_id, storage_quota_bytes)
		 VALUES ($1, $2, 'user', $3, $4)
		 RETURNING id, email, password_hash, role, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, created_at`,
		email, passwordHash, driveRootFolderID, quotaBytes,
	).Scan(&u.ID, &u.Email, &u.PasswordHash, &u.Role, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.CreatedAt)
	if err != nil {
		return nil, err
	}

	_, err = tx.Exec(ctx,
		`UPDATE invites SET is_used = TRUE, used_by = $1 WHERE code = $2`,
		u.ID, inviteCode,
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
		`SELECT id, email, password_hash, role, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, created_at
		 FROM users WHERE email = $1`,
		email,
	).Scan(&u.ID, &u.Email, &u.PasswordHash, &u.Role, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.CreatedAt)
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
		`SELECT id, email, password_hash, role, drive_root_folder_id, storage_quota_bytes, storage_used_bytes, created_at
		 FROM users WHERE id = $1`,
		userID,
	).Scan(&u.ID, &u.Email, &u.PasswordHash, &u.Role, &u.DriveRootFolderID, &u.StorageQuotaBytes, &u.StorageUsedBytes, &u.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PgStore) ListFiles(ctx context.Context, userID string, parentFolderID *string) ([]FileRecord, error) {
	var rows pgx.Rows
	var err error
	if parentFolderID == nil {
		rows, err = s.pool.Query(ctx,
			`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at
			 FROM files WHERE user_id = $1 AND parent_folder_id IS NULL
			 ORDER BY is_folder DESC, created_at DESC`,
			userID,
		)
	} else {
		rows, err = s.pool.Query(ctx,
			`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at
			 FROM files WHERE user_id = $1 AND parent_folder_id = $2
			 ORDER BY is_folder DESC, created_at DESC`,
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
		if err := rows.Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.CreatedAt); err != nil {
			return nil, err
		}
		result = append(result, f)
	}
	return result, rows.Err()
}

func (s *PgStore) GetFileByID(ctx context.Context, fileID, userID string) (*FileRecord, error) {
	var f FileRecord
	err := s.pool.QueryRow(ctx,
		`SELECT id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at
		 FROM files WHERE id = $1 AND user_id = $2`,
		fileID, userID,
	).Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.CreatedAt)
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
	var f FileRecord
	err := s.pool.QueryRow(ctx,
		`INSERT INTO files (user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes)
		 VALUES ($1, $2, $3, $4, 'application/vnd.google-apps.folder', TRUE, 0)
		 RETURNING id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at`,
		userID, parentFolderID, driveFileID, name,
	).Scan(&f.ID, &f.UserID, &f.ParentFolderID, &f.DriveFileID, &f.Name, &f.MimeType, &f.IsFolder, &f.SizeBytes, &f.FileHash, &f.IsPhoto, &f.CreatedAt)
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

	var inserted FileRecord
	err = tx.QueryRow(ctx,
		`INSERT INTO files (user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo)
		 VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, $8)
		 RETURNING id, user_id, parent_folder_id, drive_file_id, name, mime_type, is_folder, size_bytes, file_hash, is_photo, created_at`,
		rec.UserID, rec.ParentFolderID, rec.DriveFileID, rec.Name, rec.MimeType, rec.SizeBytes, rec.FileHash, rec.IsPhoto,
	).Scan(&inserted.ID, &inserted.UserID, &inserted.ParentFolderID, &inserted.DriveFileID, &inserted.Name, &inserted.MimeType, &inserted.IsFolder, &inserted.SizeBytes, &inserted.FileHash, &inserted.IsPhoto, &inserted.CreatedAt)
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
		        f.name, f.mime_type, f.size_bytes, f.drive_file_id, f.is_folder
		 FROM shared_links s
		 JOIN files f ON f.id = s.file_id
		 WHERE s.short_token = $1`,
		token,
	).Scan(
		&res.Link.ID, &res.Link.FileID, &res.Link.UserID, &res.Link.ShortToken, &res.Link.PasswordHash, &res.Link.ExpiresAt, &res.Link.CreatedAt,
		&res.FileName, &res.MimeType, &res.SizeBytes, &res.DriveFileID, &res.IsFolder,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &res, nil
}
