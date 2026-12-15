package handlers

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/security"
)

type ctxKey string

const (
	ctxUserIDKey ctxKey = "user_id"
	ctxRoleKey   ctxKey = "user_role"
)

// UserIDFromContext extracts the authenticated user ID from request context.
func UserIDFromContext(ctx context.Context) (string, bool) {
	uid, ok := ctx.Value(ctxUserIDKey).(string)
	return uid, ok && uid != ""
}

// RoleFromContext extracts the authenticated user role from request context.
func RoleFromContext(ctx context.Context) string {
	role, _ := ctx.Value(ctxRoleKey).(string)
	return role
}

// RequireAuth validates the Bearer JWT, checks active status in DB (instant suspend revoke), and injects claims.
func RequireAuth(jwtSecret string, store db.Store) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			authHeader := r.Header.Get("Authorization")
			if !strings.HasPrefix(authHeader, "Bearer ") {
				writeError(w, http.StatusUnauthorized, "missing or invalid authorization header")
				return
			}
			tokenStr := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
			claims, err := security.ParseJWT(tokenStr, jwtSecret)
			if err != nil {
				writeError(w, http.StatusUnauthorized, "invalid or expired token")
				return
			}

			role := claims.Role
			if store != nil {
				user, err := store.GetUserByID(r.Context(), claims.UserID)
				if err != nil {
					writeError(w, http.StatusUnauthorized, "account is suspended or unavailable")
					return
				}
				if user.Role != "admin" && user.IsActive && (user.BillingStatus == "active" || user.BillingStatus == "grace") && user.NextPaymentAt != nil && user.NextPaymentAt.Before(time.Now()) {
					_ = store.ProcessBillingGraceAndSuspensions(r.Context())
					user.IsActive = false
					user.BillingStatus = "suspended_unpaid"
				}
				if !user.IsActive {
					// Allow suspended_unpaid users to access billing, /auth/me, notifications, and Request My Data routes
					allowBilling := user.BillingStatus == "suspended_unpaid" &&
						(r.URL.Path == "/auth/me" || r.URL.Path == "/account/export-request" || r.URL.Path == "/notifications" || r.URL.Path == "/notifications/read" || r.URL.Path == "/billing/config" || r.URL.Path == "/billing/submit" || r.URL.Path == "/billing/pay-wallet" || r.URL.Path == "/billing/subscribe" || r.URL.Path == "/billing/coupon/preview" || r.URL.Path == "/events/stream")
					if !allowBilling {
						writeError(w, http.StatusUnauthorized, "account is suspended or unavailable")
						return
					}
				}
				role = user.Role
			}

			ctx := context.WithValue(r.Context(), ctxUserIDKey, claims.UserID)
			ctx = context.WithValue(ctx, ctxRoleKey, role)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// RequireAdmin ensures the authenticated user has the admin role.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if RoleFromContext(r.Context()) != "admin" {
			writeError(w, http.StatusForbidden, "admin access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAdminOrMod allows admin or moderator roles.
func RequireAdminOrMod(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		role := RoleFromContext(r.Context())
		if role != "admin" && role != "moderator" {
			writeError(w, http.StatusForbidden, "admin or moderator access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// CORSMiddleware enforces strict allowed origins.
func CORSMiddleware(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allowed[o] = struct{}{}
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" {
				if _, ok := allowed[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, X-Share-Password, X-Bootstrap-Secret")
					w.Header().Set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
				}
			}

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

type rateLimitBucket struct {
	count   int
	resetAt time.Time
}

// RateLimitByIP restricts an endpoint to maxRequests per window for each client IP.
func RateLimitByIP(maxRequests int, window time.Duration) func(http.Handler) http.Handler {
	var mu sync.Mutex
	buckets := make(map[string]rateLimitBucket)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))
			if ip == "" {
				ip = strings.TrimSpace(r.Header.Get("X-Real-IP"))
			}
			if ip == "" {
				host, _, err := net.SplitHostPort(r.RemoteAddr)
				if err == nil && host != "" {
					ip = host
				} else {
					ip = r.RemoteAddr
				}
			}

			now := time.Now()
			mu.Lock()
			if len(buckets) > 2048 {
				for k, b := range buckets {
					if now.After(b.resetAt) {
						delete(buckets, k)
					}
				}
			}
			b, ok := buckets[ip]
			if !ok || now.After(b.resetAt) {
				b = rateLimitBucket{count: 1, resetAt: now.Add(window)}
				buckets[ip] = b
				mu.Unlock()
				next.ServeHTTP(w, r)
				return
			}
			if b.count >= maxRequests {
				mu.Unlock()
				writeError(w, http.StatusTooManyRequests, "too many requests — please wait a minute and try again")
				return
			}
			b.count++
			buckets[ip] = b
			mu.Unlock()
			next.ServeHTTP(w, r)
		})
	}
}
