package backup

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"time"

	"github.com/dshare/private-cloud/internal/db"
)

// R2Config holds Cloudflare R2 S3-compatible credentials.
type R2Config struct {
	AccountID       string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
}

func (c R2Config) IsConfigured() bool {
	return c.AccountID != "" && c.AccessKeyID != "" && c.SecretAccessKey != "" && c.Bucket != ""
}

// DumpDatabaseGzip runs pg_dump against databaseURL and returns gzip-compressed SQL bytes.
func DumpDatabaseGzip(ctx context.Context, databaseURL string) ([]byte, error) {
	if strings.TrimSpace(databaseURL) == "" {
		return nil, fmt.Errorf("DATABASE_URL is empty")
	}
	cmd := exec.CommandContext(ctx, "pg_dump", "--clean", "--if-exists", databaseURL)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("pg_dump failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	if stdout.Len() < 256 {
		return nil, fmt.Errorf("pg_dump output unexpectedly small (%d bytes)", stdout.Len())
	}

	var gzBuf bytes.Buffer
	zw, err := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := zw.Write(stdout.Bytes()); err != nil {
		_ = zw.Close()
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return gzBuf.Bytes(), nil
}

func hmacSHA256(key []byte, data string) []byte {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write([]byte(data))
	return h.Sum(nil)
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// UploadToR2 uploads payload bytes to Cloudflare R2 using AWS Signature Version 4.
func UploadToR2(ctx context.Context, cfg R2Config, objectKey string, payload []byte) error {
	if !cfg.IsConfigured() {
		return fmt.Errorf("Cloudflare R2 credentials are not configured")
	}
	objectKey = strings.TrimLeft(objectKey, "/")
	host := fmt.Sprintf("%s.r2.cloudflarestorage.com", cfg.AccountID)
	endpoint := fmt.Sprintf("https://%s/%s/%s", host, cfg.Bucket, objectKey)

	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	payloadHash := sha256Hex(payload)

	canonicalURI := fmt.Sprintf("/%s/%s", cfg.Bucket, objectKey)
	canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n", host, payloadHash, amzDate)
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	canonicalRequest := strings.Join([]string{
		"PUT",
		canonicalURI,
		"",
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	}, "\n")

	credentialScope := fmt.Sprintf("%s/auto/s3/aws4_request", dateStamp)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		sha256Hex([]byte(canonicalRequest)),
	}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+cfg.SecretAccessKey), dateStamp)
	kRegion := hmacSHA256(kDate, "auto")
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	authHeader := fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		cfg.AccessKeyID, credentialScope, signedHeaders, signature,
	)

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Host", host)
	req.Header.Set("Content-Type", "application/gzip")
	req.Header.Set("x-amz-content-sha256", payloadHash)
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("Authorization", authHeader)

	client := &http.Client{Timeout: 60 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return fmt.Errorf("R2 upload failed (%d): %s", res.StatusCode, string(body))
	}
	return nil
}

// RunDailyBackupIfDue dumps the DB and uploads to R2 max once per UTC day unless force=true.
func RunDailyBackupIfDue(ctx context.Context, cfg R2Config, databaseURL string, store db.Store, force bool) (int, error) {
	if !cfg.IsConfigured() {
		return 0, fmt.Errorf("R2 backup not configured")
	}
	today := time.Now().UTC().Format("2006-01-02")
	if !force && store != nil {
		if lastDate, err := store.GetSetting(ctx, "last_r2_backup_date"); err == nil && lastDate == today {
			return 0, nil
		}
	}

	gzBytes, err := DumpDatabaseGzip(ctx, databaseURL)
	if err != nil {
		if store != nil {
			_ = store.SetSetting(ctx, "last_r2_backup_error", err.Error())
			_ = store.NotifyAdmins(ctx, "backup_failed", "Database Backup Failed", err.Error(), "open_settings", "")
		}
		return 0, err
	}

	key := fmt.Sprintf("db/dshare-db-%s.sql.gz", today)
	if err := UploadToR2(ctx, cfg, key, gzBytes); err != nil {
		if store != nil {
			_ = store.SetSetting(ctx, "last_r2_backup_error", err.Error())
			_ = store.NotifyAdmins(ctx, "backup_failed", "Cloudflare R2 Upload Failed", err.Error(), "open_settings", "")
		}
		return 0, err
	}

	if store != nil {
		_ = store.SetSetting(ctx, "last_r2_backup_date", today)
		_ = store.SetSetting(ctx, "last_r2_backup_at", time.Now().UTC().Format(time.RFC3339))
		_ = store.SetSetting(ctx, "last_r2_backup_bytes", fmt.Sprintf("%d", len(gzBytes)))
		_ = store.SetSetting(ctx, "last_r2_backup_error", "")
	}
	return len(gzBytes), nil
}
