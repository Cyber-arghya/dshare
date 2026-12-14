package handlers

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/go-chi/chi/v5"

	"github.com/dshare/private-cloud/internal/db"
	"github.com/dshare/private-cloud/internal/security"
)

// EventHub broadcasts real-time SSE notifications to connected Admin/User clients (0-delay UI sync).
type EventHub struct {
	mu      sync.RWMutex
	clients map[chan string]struct{}
}

func NewEventHub() *EventHub {
	return &EventHub{clients: make(map[chan string]struct{})}
}

func (h *EventHub) Subscribe() chan string {
	ch := make(chan string, 16)
	h.mu.Lock()
	h.clients[ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

func (h *EventHub) Unsubscribe(ch chan string) {
	h.mu.Lock()
	delete(h.clients, ch)
	close(ch)
	h.mu.Unlock()
}

func (h *EventHub) Broadcast(eventName string) {
	if h == nil {
		return
	}
	h.mu.RLock()
	for ch := range h.clients {
		select {
		case ch <- eventName:
		default:
		}
	}
	h.mu.RUnlock()
}

// BillingPlan defines a selectable subscription package.
type BillingPlan struct {
	Label     string `json:"label"`
	Days      int    `json:"days"`
	AmountBDT int    `json:"amount_bdt"`
}

var defaultBillingPlans = []BillingPlan{
	{Label: "1 Month", Days: 30, AmountBDT: 200},
	{Label: "3 Months", Days: 90, AmountBDT: 550},
	{Label: "6 Months", Days: 180, AmountBDT: 1000},
	{Label: "1 Year", Days: 365, AmountBDT: 1800},
}

// BillingHandler manages bKash payment portal, Termux SMS webhook, and SSE live events.
type BillingHandler struct {
	Store db.Store
	Hub   *EventHub
}

func (h *BillingHandler) getPlans(r *http.Request) []BillingPlan {
	raw, err := h.Store.GetSetting(r.Context(), "billing_plans")
	if err != nil || raw == "" {
		return defaultBillingPlans
	}
	var plans []BillingPlan
	if json.Unmarshal([]byte(raw), &plans) != nil || len(plans) == 0 {
		return defaultBillingPlans
	}
	return plans
}

func (h *BillingHandler) ensureWebhookSecret(r *http.Request) string {
	sec, err := h.Store.GetSetting(r.Context(), "bkash_webhook_secret")
	if err == nil && sec != "" {
		return sec
	}
	generated, _ := security.GenerateRandomHex(16)
	if generated != "" {
		_ = h.Store.SetSetting(r.Context(), "bkash_webhook_secret", generated)
	}
	return generated
}

// StreamEvents streams live SSE events so Admin & Billing UIs update with zero delay.
func (h *BillingHandler) StreamEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch := h.Hub.Subscribe()
	defer h.Hub.Unsubscribe(ch)

	_, _ = fmt.Fprintf(w, "data: connected\n\n")
	flusher.Flush()

	for {
		select {
		case <-r.Context().Done():
			return
		case evt := <-ch:
			_, _ = fmt.Fprintf(w, "data: %s\n\n", evt)
			flusher.Flush()
		}
	}
}

// GetUserBilling returns bKash number, plans, and the current user's payment history.
func (h *BillingHandler) GetUserBilling(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	bkashNum, _ := h.Store.GetSetting(r.Context(), "bkash_personal_number")
	payments, err := h.Store.ListUserPayments(r.Context(), uid)
	if err != nil || payments == nil {
		payments = []db.PaymentRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bkash_number": bkashNum,
		"plans":        h.getPlans(r),
		"payments":     payments,
	})
}

type submitBkashRequest struct {
	Days        int    `json:"days"`
	AmountBDT   int    `json:"amount_bdt"`
	TrxID       string `json:"trx_id"`
	SenderPhone string `json:"sender_phone"`
}

// SubmitBkashPayment submits a user's bKash TrxID and auto-verifies immediately if SMS already arrived.
func (h *BillingHandler) SubmitBkashPayment(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req submitBkashRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	trxID := strings.ToUpper(strings.TrimSpace(req.TrxID))
	if trxID == "" || len(trxID) < 6 {
		writeError(w, http.StatusBadRequest, "valid bKash TrxID is required")
		return
	}
	if req.Days <= 0 || req.AmountBDT <= 0 {
		writeError(w, http.StatusBadRequest, "valid plan duration and amount are required")
		return
	}

	p, matched, err := h.Store.SubmitBkashPayment(r.Context(), uid, req.Days, req.AmountBDT, trxID, strings.TrimSpace(req.SenderPhone))
	if err != nil {
		writeError(w, http.StatusConflict, "this TrxID has already been submitted or could not be saved")
		return
	}

	user, _ := h.Store.GetUserByID(r.Context(), uid)
	email := uid
	if user != nil {
		email = user.Email
	}

	if matched {
		_ = h.Store.NotifyAdmins(r.Context(), "payment_verified", "bKash Payment Auto-Verified", fmt.Sprintf("%s paid %d BDT (+%dd, TrxID %s).", email, req.AmountBDT, req.Days, trxID), "view_user", uid)
	} else {
		_ = h.Store.NotifyAdmins(r.Context(), "payment_pending", "bKash TrxID Submitted", fmt.Sprintf("%s submitted TrxID %s (%d BDT, waiting SMS).", email, trxID, req.AmountBDT), "mark_paid", uid)
	}
	h.Hub.Broadcast("payment_updated")

	writeJSON(w, http.StatusCreated, map[string]any{
		"payment":      p,
		"auto_matched": matched,
	})
}

// GetAdminBillingSettings returns bKash number, webhook secret, and plan prices for Admin.
func (h *BillingHandler) GetAdminBillingSettings(w http.ResponseWriter, r *http.Request) {
	bkashNum, _ := h.Store.GetSetting(r.Context(), "bkash_personal_number")
	secret := h.ensureWebhookSecret(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"bkash_number":   bkashNum,
		"webhook_secret": secret,
		"plans":          h.getPlans(r),
	})
}

type updateBillingSettingsRequest struct {
	BkashNumber string        `json:"bkash_number"`
	Plans       []BillingPlan `json:"plans"`
}

// UpdateAdminBillingSettings updates Admin's bKash personal number and plan pricing.
func (h *BillingHandler) UpdateAdminBillingSettings(w http.ResponseWriter, r *http.Request) {
	var req updateBillingSettingsRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	_ = h.Store.SetSetting(r.Context(), "bkash_personal_number", strings.TrimSpace(req.BkashNumber))
	if len(req.Plans) > 0 {
		raw, _ := json.Marshal(req.Plans)
		_ = h.Store.SetSetting(r.Context(), "billing_plans", string(raw))
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
}

// ListUserPaymentsAdmin returns a specific user's payment history for the Admin Manage modal.
func (h *BillingHandler) ListUserPaymentsAdmin(w http.ResponseWriter, r *http.Request) {
	targetID := chi.URLParam(r, "id")
	list, err := h.Store.ListUserPayments(r.Context(), targetID)
	if err != nil || list == nil {
		list = []db.PaymentRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"payments": list})
}

var (
	reBkashAmount = regexp.MustCompile(`(?i)Tk\s*([\d,]+(?:\.\d+)?)`)
	reBkashTrx    = regexp.MustCompile(`(?i)TrxID\s*([A-Za-z0-9]+)`)
	reBkashSender = regexp.MustCompile(`(?i)from\s*(01\d{9})`)
)

type bkashSMSWebhookRequest struct {
	SMS       string `json:"sms"`
	TrxID     string `json:"trx_id"`
	AmountBDT int    `json:"amount_bdt"`
	Sender    string `json:"sender"`
}

// IngestBkashSMSWebhook receives forwarded bKash SMS from Termux:API and auto-verifies pending payments.
func (h *BillingHandler) IngestBkashSMSWebhook(w http.ResponseWriter, r *http.Request) {
	expected := h.ensureWebhookSecret(r)
	provided := strings.TrimSpace(r.Header.Get("X-Webhook-Secret"))
	if expected == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) != 1 {
		writeError(w, http.StatusUnauthorized, "invalid webhook secret")
		return
	}

	var req bkashSMSWebhookRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	trxID := strings.ToUpper(strings.TrimSpace(req.TrxID))
	amount := req.AmountBDT
	sender := strings.TrimSpace(req.Sender)

	if req.SMS != "" {
		if trxID == "" {
			if m := reBkashTrx.FindStringSubmatch(req.SMS); len(m) > 1 {
				trxID = strings.ToUpper(strings.TrimSpace(m[1]))
			}
		}
		if amount <= 0 {
			if m := reBkashAmount.FindStringSubmatch(req.SMS); len(m) > 1 {
				cleaned := strings.ReplaceAll(m[1], ",", "")
				if f, err := strconv.ParseFloat(cleaned, 64); err == nil {
					amount = int(f)
				}
			}
		}
		if sender == "" {
			if m := reBkashSender.FindStringSubmatch(req.SMS); len(m) > 1 {
				sender = m[1]
			}
		}
	}

	if trxID == "" || amount <= 0 {
		writeError(w, http.StatusBadRequest, "could not parse trx_id and amount from SMS")
		return
	}

	matchedUID, err := h.Store.IngestBkashSMS(r.Context(), trxID, amount, sender, req.SMS)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to record bKash SMS")
		return
	}

	if matchedUID != "" {
		user, _ := h.Store.GetUserByID(r.Context(), matchedUID)
		email := matchedUID
		if user != nil {
			email = user.Email
		}
		_ = h.Store.NotifyAdmins(r.Context(), "payment_verified", "bKash Payment Auto-Verified", fmt.Sprintf("%s paid %d BDT (TrxID %s) via Termux SMS.", email, amount, trxID), "view_user", matchedUID)
		h.Hub.Broadcast("payment_updated")
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ingested",
		"trx_id":       trxID,
		"amount_bdt":   amount,
		"matched_user": matchedUID,
	})
}
