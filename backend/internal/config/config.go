package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/joho/godotenv"
)

// Config holds all runtime configuration loaded from environment variables.
type Config struct {
	Port                 string
	Environment          string
	AllowedOrigins       []string
	GoogleClientID       string
	GoogleClientSecret   string
	GoogleRefreshToken   string
	AdminGoogleEmail     string
	MasterDriveFolderID  string
	DatabaseURL          string
	JWTSecret            string
	JWTExpirationHours   int
	AdminBootstrapSecret string
}

// Load reads .env (if present) and validates required environment variables.
func Load() (*Config, error) {
	_ = godotenv.Load()

	expHours := 720
	if raw := os.Getenv("JWT_EXPIRATION_HOURS"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			return nil, fmt.Errorf("invalid JWT_EXPIRATION_HOURS: %q", raw)
		}
		expHours = parsed
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	env := os.Getenv("ENVIRONMENT")
	if env == "" {
		env = "development"
	}

	originsRaw := os.Getenv("ALLOWED_ORIGINS")
	var origins []string
	for _, o := range strings.Split(originsRaw, ",") {
		trimmed := strings.TrimSpace(o)
		if trimmed != "" {
			origins = append(origins, trimmed)
		}
	}

	cfg := &Config{
		Port:                 port,
		Environment:          env,
		AllowedOrigins:       origins,
		GoogleClientID:       strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID")),
		GoogleClientSecret:   strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_SECRET")),
		GoogleRefreshToken:   strings.TrimSpace(os.Getenv("GOOGLE_REFRESH_TOKEN")),
		AdminGoogleEmail:     strings.TrimSpace(os.Getenv("ADMIN_GOOGLE_EMAIL")),
		MasterDriveFolderID:  strings.TrimSpace(os.Getenv("MASTER_DRIVE_FOLDER_ID")),
		DatabaseURL:          strings.TrimSpace(os.Getenv("DATABASE_URL")),
		JWTSecret:            strings.TrimSpace(os.Getenv("JWT_SECRET")),
		JWTExpirationHours:   expHours,
		AdminBootstrapSecret: strings.TrimSpace(os.Getenv("ADMIN_BOOTSTRAP_SECRET")),
	}

	if cfg.DatabaseURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}
	if len(cfg.JWTSecret) < 32 {
		return nil, fmt.Errorf("JWT_SECRET must be at least 32 characters")
	}

	return cfg, nil
}
