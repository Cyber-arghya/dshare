-- Dshare Private Cloud - PostgreSQL Schema
-- Automatically executed on first container boot via docker-entrypoint-initdb.d

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. SYSTEM SETTINGS TABLE (Optional UI-configured Drive credentials)
CREATE TABLE IF NOT EXISTS system_settings (
    key VARCHAR(128) PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 2. USERS TABLE
CREATE SEQUENCE IF NOT EXISTS user_uid_seq START 1001;

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    uid_code VARCHAR(32) UNIQUE NOT NULL DEFAULT ('DS-' || nextval('user_uid_seq')::TEXT),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'moderator', 'user')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    can_oauth_migrate BOOLEAN NOT NULL DEFAULT FALSE,
    max_linked_gmails INT NOT NULL DEFAULT 0 CHECK (max_linked_gmails >= 0),
    reset_token_hash VARCHAR(128),
    reset_token_expires_at TIMESTAMP WITH TIME ZONE,
    drive_root_folder_id VARCHAR(255) NOT NULL,
    storage_quota_bytes BIGINT NOT NULL DEFAULT 536870912000, -- Default 500GB
    storage_used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (storage_used_bytes >= 0),
    mod_pool_limit_bytes BIGINT NOT NULL DEFAULT 0,
    mod_pool_used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (mod_pool_used_bytes >= 0),
    invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
    contact_phone VARCHAR(64),
    social_link TEXT,
    notes TEXT,
    next_payment_at TIMESTAMP WITH TIME ZONE,
    billing_status VARCHAR(32) NOT NULL DEFAULT 'free' CHECK (billing_status IN ('free', 'active', 'grace', 'suspended_unpaid')),
    wallet_balance_bdt INT NOT NULL DEFAULT 0,
    lifetime_paid_bdt INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 3. INVITES TABLE
CREATE TABLE IF NOT EXISTS invites (
    code VARCHAR(64) PRIMARY KEY,
    label VARCHAR(128),
    assigned_quota_bytes BIGINT NOT NULL DEFAULT 536870912000,
    assigned_role VARCHAR(32) NOT NULL DEFAULT 'user',
    assigned_billing_status VARCHAR(32) NOT NULL DEFAULT 'active',
    assigned_access_days INT NOT NULL DEFAULT 30,
    assigned_max_gmails INT NOT NULL DEFAULT 0,
    is_used BOOLEAN NOT NULL DEFAULT FALSE,
    used_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 4. FILES TABLE (Files & Folders)
CREATE TABLE IF NOT EXISTS files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_folder_id UUID REFERENCES files(id) ON DELETE CASCADE,
    drive_file_id VARCHAR(255) UNIQUE NOT NULL,
    name VARCHAR(512) NOT NULL,
    mime_type VARCHAR(255) NOT NULL,
    is_folder BOOLEAN NOT NULL DEFAULT FALSE,
    size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    file_hash VARCHAR(64),
    is_photo BOOLEAN NOT NULL DEFAULT FALSE,
    is_starred BOOLEAN NOT NULL DEFAULT FALSE,
    source_gmail VARCHAR(255),
    taken_at TIMESTAMP WITH TIME ZONE,
    trashed_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 5. SHARED LINKS TABLE
CREATE TABLE IF NOT EXISTS shared_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    short_token VARCHAR(32) UNIQUE NOT NULL,
    password_hash VARCHAR(255),
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 5b. SHARED ALBUMS TABLE (Bulk Photo/Video Album Sharing)
CREATE TABLE IF NOT EXISTS shared_albums (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    short_token VARCHAR(32) UNIQUE NOT NULL,
    password_hash VARCHAR(255),
    expires_at TIMESTAMP WITH TIME ZONE,
    file_ids UUID[] NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 6. LINKED GMAILS TABLE (Persistent OAuth for Secondary Gmail Import)
CREATE TABLE IF NOT EXISTS linked_gmails (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    refresh_token TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL,
    UNIQUE(user_id, email)
);

-- 7. MIGRATION JOBS TABLE
CREATE TABLE IF NOT EXISTS migration_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_email VARCHAR(255) NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'paused', 'paused_rate_limit', 'completed', 'failed')),
    total_files INT NOT NULL DEFAULT 0,
    copied_files INT NOT NULL DEFAULT 0,
    total_bytes BIGINT NOT NULL DEFAULT 0,
    copied_bytes BIGINT NOT NULL DEFAULT 0,
    last_cursor VARCHAR(255),
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 8. NOTIFICATIONS TABLE
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(64) NOT NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    action_type VARCHAR(64),
    action_ref_id VARCHAR(128),
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, created_at DESC);

-- 9. PAYMENTS & BKASH SMS INBOX TABLES
CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    days_added INT NOT NULL CHECK (days_added >= 0),
    amount_bdt INT NOT NULL DEFAULT 0,
    sent_amount_bdt INT NOT NULL DEFAULT 0,
    wallet_credited_bdt INT NOT NULL DEFAULT 0,
    method VARCHAR(32) NOT NULL DEFAULT 'bkash' CHECK (method IN ('bkash', 'manual', 'wallet')),
    payment_type VARCHAR(32) NOT NULL DEFAULT 'subscription' CHECK (payment_type IN ('wallet_topup', 'subscription', 'manual')),
    coupon_code VARCHAR(64),
    discount_bdt INT NOT NULL DEFAULT 0,
    trx_id VARCHAR(64) UNIQUE,
    sender_phone VARCHAR(32),
    payment_time VARCHAR(64),
    proof_drive_file_id VARCHAR(255),
    approved_by VARCHAR(255),
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
    verified_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE TABLE IF NOT EXISTS bkash_sms_inbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trx_id VARCHAR(64) UNIQUE NOT NULL,
    amount_bdt INT NOT NULL,
    sender_phone VARCHAR(32),
    sms_time VARCHAR(64),
    raw_sms TEXT NOT NULL,
    is_matched BOOLEAN NOT NULL DEFAULT FALSE,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_trx ON payments(trx_id);

-- 11. USER-TO-USER WALLET TRANSFERS TABLE
CREATE TABLE IF NOT EXISTS wallet_transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_bdt INT NOT NULL CHECK (amount_bdt > 0),
    note VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_transfers_sender ON wallet_transfers(sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_transfers_receiver ON wallet_transfers(receiver_id, created_at DESC);

-- 10. DISCOUNT COUPONS TABLE
CREATE TABLE IF NOT EXISTS coupons (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(64) UNIQUE NOT NULL,
    discount_type VARCHAR(16) NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_value INT NOT NULL CHECK (discount_value > 0),
    max_uses INT NOT NULL DEFAULT 100 CHECK (max_uses > 0),
    used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    expires_at TIMESTAMP WITH TIME ZONE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

-- 11. OAUTH APPS (100-User Cap Rotation for Gmail Migration)
CREATE TABLE IF NOT EXISTS oauth_apps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(128) NOT NULL,
    client_id TEXT NOT NULL,
    client_secret TEXT NOT NULL,
    cap_limit INT NOT NULL DEFAULT 100 CHECK (cap_limit > 0),
    prior_used_offset INT NOT NULL DEFAULT 0 CHECK (prior_used_offset >= 0),
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_consented_emails (
    oauth_app_id UUID NOT NULL REFERENCES oauth_apps(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL,
    PRIMARY KEY (oauth_app_id, email)
);

ALTER TABLE linked_gmails ADD COLUMN IF NOT EXISTS oauth_app_id UUID REFERENCES oauth_apps(id) ON DELETE SET NULL;

-- 12. DATA EXPORT REQUESTS ("Request My Data" from 5TB Vault Owner)
CREATE TABLE IF NOT EXISTS data_export_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'revoked')),
    drive_url TEXT,
    permission_id TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_export_requests_user ON data_export_requests(user_id, created_at DESC);

-- 13. MULTI-MASTER DRIVE POOL (5TB + 5TB+ seamless expansion)
CREATE TABLE IF NOT EXISTS master_drives (
    id SERIAL PRIMARY KEY,
    label VARCHAR(128) NOT NULL DEFAULT 'Primary Master Drive',
    email VARCHAR(255) NOT NULL DEFAULT '',
    client_id TEXT NOT NULL,
    client_secret TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    root_folder_id VARCHAR(255) NOT NULL DEFAULT '',
    is_write_target BOOLEAN NOT NULL DEFAULT FALSE,
    is_readonly BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL
);

CREATE TABLE IF NOT EXISTS user_drive_roots (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    master_drive_id INT NOT NULL REFERENCES master_drives(id) ON DELETE CASCADE,
    drive_root_folder_id VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc', NOW()) NOT NULL,
    PRIMARY KEY (user_id, master_drive_id)
);

ALTER TABLE files ADD COLUMN IF NOT EXISTS master_drive_id INT NOT NULL DEFAULT 1;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS proof_master_drive_id INT NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_files_master_drive ON files(master_drive_id);

-- PERFORMANCE INDEXES
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_files_user_id ON files(user_id);
CREATE INDEX IF NOT EXISTS idx_files_parent_folder ON files(user_id, parent_folder_id);
CREATE INDEX IF NOT EXISTS idx_files_hash ON files(user_id, file_hash);
CREATE INDEX IF NOT EXISTS idx_files_is_photo ON files(user_id, is_photo);
CREATE INDEX IF NOT EXISTS idx_shared_links_token ON shared_links(short_token);
CREATE INDEX IF NOT EXISTS idx_migration_jobs_user ON migration_jobs(user_id);
CREATE INDEX IF NOT EXISTS idx_migration_jobs_status ON migration_jobs(status);

-- TRIGGER FOR UPDATED_AT ON MIGRATION JOBS
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = TIMEZONE('utc', NOW());
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_migration_jobs_updated_at ON migration_jobs;
CREATE TRIGGER trg_migration_jobs_updated_at
BEFORE UPDATE ON migration_jobs
FOR EACH ROW EXECUTE PROCEDURE update_updated_at_column();

-- ATOMIC STORAGE COUNTER HELPERS
CREATE OR REPLACE FUNCTION increment_storage_used(user_id_param UUID, bytes_param BIGINT)
RETURNS VOID AS $$
BEGIN
    UPDATE users
    SET storage_used_bytes = storage_used_bytes + GREATEST(0, bytes_param)
    WHERE id = user_id_param;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION decrement_storage_used(user_id_param UUID, bytes_param BIGINT)
RETURNS VOID AS $$
BEGIN
    UPDATE users
    SET storage_used_bytes = GREATEST(0, storage_used_bytes - GREATEST(0, bytes_param))
    WHERE id = user_id_param;
END;
$$ LANGUAGE plpgsql;
