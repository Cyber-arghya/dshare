package handlers

import (
	"context"
	"net/http"
	"strings"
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
