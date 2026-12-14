package handlers

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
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
	Drive gdrive.DriveClient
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

func (h *BillingHandler) ensureWebhookSecret(r *http.Request) (string, error) {
	sec, err := h.Store.GetSetting(r.Context(), "bkash_webhook_secret")
	if err == nil && sec != "" {
		return sec, nil
	}
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return "", err
	}
	generated, err := security.GenerateRandomHex(16)
	if err != nil || generated == "" {
		return "", fmt.Errorf("failed to generate webhook secret")
	}
	if err := h.Store.SetSetting(r.Context(), "bkash_webhook_secret", generated); err != nil {
		return "", err
	}
	return generated, nil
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

// GetUserBilling returns bKash number, plans, wallet balance, and the current user's payment history.
func (h *BillingHandler) GetUserBilling(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	bkashNum, _ := h.Store.GetSetting(r.Context(), "bkash_personal_number")
	payments, err := h.Store.ListUserPayments(r.Context(), uid)
	if err != nil || payments == nil {
		payments = []db.PaymentRecord{}
	}
	var walletBDT int
	if u, err := h.Store.GetUserByID(r.Context(), uid); err == nil && u != nil {
		walletBDT = u.WalletBalanceBDT
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"bkash_number":       bkashNum,
		"plans":              h.getPlans(r),
		"payments":           payments,
		"wallet_balance_bdt": walletBDT,
	})
}

type payWalletRequest struct {
	Days      int `json:"days"`
	AmountBDT int `json:"amount_bdt"`
}

// PayWithWallet renews a user's subscription using their accumulated overpayment wallet balance.
func (h *BillingHandler) PayWithWallet(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req payWalletRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	validPlan := false
	for _, p := range h.getPlans(r) {
		if p.Days == req.Days && p.AmountBDT == req.AmountBDT {
			validPlan = true
			break
		}
	}
	if !validPlan {
		writeError(w, http.StatusBadRequest, "selected plan duration or amount does not match active plans")
		return
	}
	p, err := h.Store.PayWithWallet(r.Context(), uid, req.Days, req.AmountBDT)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	h.Hub.Broadcast("payment_updated")
	writeJSON(w, http.StatusOK, map[string]any{"payment": p})
}

type subscribeWalletRequest struct {
	Days       int    `json:"days"`
	AmountBDT  int    `json:"amount_bdt"`
	CouponCode string `json:"coupon_code"`
}

// SubscribeWithWallet buys/extends a subscription using Wallet balance + optional Discount Coupon.
func (h *BillingHandler) SubscribeWithWallet(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req subscribeWalletRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	validPlan := false
	for _, p := range h.getPlans(r) {
		if p.Days == req.Days && p.AmountBDT == req.AmountBDT {
			validPlan = true
			break
		}
	}
	if !validPlan {
		writeError(w, http.StatusBadRequest, "selected plan does not match active plans")
		return
	}
	p, err := h.Store.SubscribeWithWallet(r.Context(), uid, req.Days, req.AmountBDT, req.CouponCode)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	h.Hub.Broadcast("payment_updated")
	writeJSON(w, http.StatusOK, map[string]any{"payment": p})
}

type couponPreviewRequest struct {
	Code      string `json:"code"`
	AmountBDT int    `json:"amount_bdt"`
}

// PreviewCoupon checks a discount coupon and returns discount_bdt + final_bdt.
func (h *BillingHandler) PreviewCoupon(w http.ResponseWriter, r *http.Request) {
	var req couponPreviewRequest
	if err := decodeJSON(r, &req); err != nil || req.AmountBDT <= 0 {
		writeError(w, http.StatusBadRequest, "valid code and amount_bdt are required")
		return
	}
	c, disc, finalAmt, err := h.Store.PreviewCoupon(r.Context(), req.Code, req.AmountBDT)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"coupon":       c,
		"discount_bdt": disc,
		"final_bdt":    finalAmt,
	})
}

// GetAdminFinanceSummary returns lifetime revenue, wallet totals, counts, leaderboard, and filtered ledger.
func (h *BillingHandler) GetAdminFinanceSummary(w http.ResponseWriter, r *http.Request) {
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	sum, err := h.Store.GetAdminFinanceSummary(r.Context(), statusFilter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load finance summary")
		return
	}
	if sum.Leaderboard == nil {
		sum.Leaderboard = []db.LeaderboardEntry{}
	}
	if sum.Ledger == nil {
		sum.Ledger = []db.PendingPaymentRecord{}
	}
	writeJSON(w, http.StatusOK, sum)
}

type createCouponRequest struct {
	Code          string `json:"code"`
	DiscountType  string `json:"discount_type"`
	DiscountValue int    `json:"discount_value"`
	MaxUses       int    `json:"max_uses"`
	ExpiresInDays int    `json:"expires_in_days"`
}

// ListCouponsAdmin lists all discount coupons.
func (h *BillingHandler) ListCouponsAdmin(w http.ResponseWriter, r *http.Request) {
	list, err := h.Store.ListCoupons(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load coupons")
		return
	}
	if list == nil {
		list = []db.CouponRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"coupons": list})
}

// CreateCouponAdmin creates a new discount coupon.
func (h *BillingHandler) CreateCouponAdmin(w http.ResponseWriter, r *http.Request) {
	var req createCouponRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(req.Code))
	if len(code) < 3 {
		writeError(w, http.StatusBadRequest, "coupon code must be at least 3 characters")
		return
	}
	if req.DiscountType != "percent" && req.DiscountType != "fixed" {
		writeError(w, http.StatusBadRequest, "discount_type must be percent or fixed")
		return
	}
	if req.DiscountValue <= 0 || (req.DiscountType == "percent" && req.DiscountValue > 100) {
		writeError(w, http.StatusBadRequest, "invalid discount_value")
		return
	}
	if req.MaxUses <= 0 {
		req.MaxUses = 100
	}
	var exp *time.Time
	if req.ExpiresInDays > 0 {
		t := time.Now().UTC().Add(time.Duration(req.ExpiresInDays) * 24 * time.Hour)
		exp = &t
	}
	c, err := h.Store.CreateCoupon(r.Context(), code, req.DiscountType, req.DiscountValue, req.MaxUses, exp)
	if err != nil {
		writeError(w, http.StatusConflict, "coupon code already exists or could not be created")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"coupon": c})
}

// ToggleCouponAdmin toggles a coupon active/inactive.
func (h *BillingHandler) ToggleCouponAdmin(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.Store.ToggleCoupon(r.Context(), id); err != nil {
		writeError(w, http.StatusNotFound, "coupon not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "toggled"})
}

// DeleteCouponAdmin deletes a coupon.
func (h *BillingHandler) DeleteCouponAdmin(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.Store.DeleteCoupon(r.Context(), id); err != nil {
		writeError(w, http.StatusNotFound, "coupon not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

type transferBalanceRequest struct {
	ToUID     string `json:"to_uid"`
	AmountBDT int    `json:"amount_bdt"`
	Note      string `json:"note"`
}

// TransferWalletBalance transfers wallet BDT from the authenticated user to another user by UID or email.
func (h *BillingHandler) TransferWalletBalance(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req transferBalanceRequest
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	tr, err := h.Store.TransferWalletBalance(r.Context(), uid, req.ToUID, req.AmountBDT, req.Note)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	h.Hub.Broadcast("payment_updated")
	writeJSON(w, http.StatusCreated, map[string]any{"transfer": tr})
}

// ListUserTransfers returns sent and received wallet transfers for the authenticated user.
func (h *BillingHandler) ListUserTransfers(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	list, err := h.Store.ListUserTransfers(r.Context(), uid)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load transfers")
		return
	}
	if list == nil {
		list = []db.WalletTransferRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"transfers": list})
}

type submitBkashRequest struct {
	Days          int    `json:"days"`
	AmountBDT     int    `json:"amount_bdt"`
	SentAmountBDT int    `json:"sent_amount_bdt"`
	TrxID         string `json:"trx_id"`
	SenderPhone   string `json:"sender_phone"`
	PaymentTime   string `json:"payment_time"`
}

const maxProofBytes = 5 << 20 // 5 MB

func (h *BillingHandler) uploadPaymentProof(r *http.Request, userID, trxID string, fileData []byte, filename, contentType string) (string, error) {
	if h.Drive == nil {
		return "", nil
	}
	folderID, err := h.Store.GetSetting(r.Context(), "payment_proofs_folder_id")
	if err != nil || folderID == "" {
		folderID, err = h.Drive.FindOrCreateRootFolder(r.Context(), "_Dshare_Payment_Proofs")
		if err != nil {
			return "", err
		}
		_ = h.Store.SetSetting(r.Context(), "payment_proofs_folder_id", folderID)
	}
	ext := strings.ToLower(filepath.Ext(filename))
	if ext == "" {
		ext = ".jpg"
	}
	name := fmt.Sprintf("proof_%s_%s%s", trxID, userID[:8], ext)
	uploadURI, err := h.Drive.InitResumableUpload(r.Context(), name, contentType, int64(len(fileData)), folderID, "")
	if err != nil {
		return "", err
	}
	putReq, err := http.NewRequestWithContext(r.Context(), http.MethodPut, uploadURI, bytes.NewReader(fileData))
	if err != nil {
		return "", err
	}
	putReq.Header.Set("Content-Type", contentType)
	putReq.ContentLength = int64(len(fileData))
	res, err := http.DefaultClient.Do(putReq)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("proof upload failed (%d)", res.StatusCode)
	}
	var uploaded struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&uploaded); err != nil || uploaded.ID == "" {
		return "", fmt.Errorf("missing uploaded proof drive id")
	}
	return uploaded.ID, nil
}

// SubmitBkashPayment submits a user's bKash TrxID (+ optional screenshot proof) and auto-verifies if SMS arrived.
func (h *BillingHandler) SubmitBkashPayment(w http.ResponseWriter, r *http.Request) {
	uid, _ := UserIDFromContext(r.Context())
	var req submitBkashRequest
	var proofDriveFileID string

	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(maxProofBytes + (1 << 20)); err != nil {
			writeError(w, http.StatusBadRequest, "invalid multipart form or file too large (max 5MB)")
			return
		}
		req.Days, _ = strconv.Atoi(r.FormValue("days"))
		req.AmountBDT, _ = strconv.Atoi(r.FormValue("amount_bdt"))
		req.SentAmountBDT, _ = strconv.Atoi(r.FormValue("sent_amount_bdt"))
		req.TrxID = r.FormValue("trx_id")
		req.SenderPhone = r.FormValue("sender_phone")
		req.PaymentTime = strings.TrimSpace(r.FormValue("payment_time"))

		trxID := strings.ToUpper(strings.TrimSpace(req.TrxID))
		if file, hdr, err := r.FormFile("proof"); err == nil {
			defer file.Close()
			if hdr.Size > maxProofBytes {
				writeError(w, http.StatusBadRequest, "screenshot proof must be 5 MB or smaller")
				return
			}
			data, err := io.ReadAll(io.LimitReader(file, maxProofBytes+1))
			if err != nil || len(data) > maxProofBytes {
				writeError(w, http.StatusBadRequest, "failed to read screenshot proof")
				return
			}
			mime := http.DetectContentType(data)
			if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
				writeError(w, http.StatusBadRequest, "proof must be a PNG, JPG, or WEBP image")
				return
			}
			if trxID != "" {
				if dfID, upErr := h.uploadPaymentProof(r, uid, trxID, data, hdr.Filename, mime); upErr == nil {
					proofDriveFileID = dfID
				}
			}
		}
	} else {
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}

	trxID := strings.ToUpper(strings.TrimSpace(req.TrxID))
	if trxID == "" || len(trxID) < 6 {
		writeError(w, http.StatusBadRequest, "valid bKash TrxID is required")
		return
	}
	senderPhone := strings.NewReplacer(" ", "", "-", "", "+", "").Replace(strings.TrimSpace(req.SenderPhone))
	if strings.HasPrefix(senderPhone, "8801") && len(senderPhone) == 13 {
		senderPhone = senderPhone[2:]
	}
	if len(senderPhone) != 11 || !strings.HasPrefix(senderPhone, "01") {
		writeError(w, http.StatusBadRequest, "valid 11-digit sender bKash number (01XXXXXXXXX) is required")
		return
	}

	if req.SentAmountBDT <= 0 {
		writeError(w, http.StatusBadRequest, "sent amount (BDT) must be greater than 0")
		return
	}

	// Plan is optional (days=0, amount_bdt=0 => Wallet Top-Up Only). If selected, validate against billing_plans.
	if req.Days > 0 || req.AmountBDT > 0 {
		plans := h.getPlans(r)
		validPlan := false
		for _, p := range plans {
			if p.Days == req.Days && p.AmountBDT == req.AmountBDT {
				validPlan = true
				break
			}
		}
		if !validPlan {
			writeError(w, http.StatusBadRequest, "selected plan duration or amount does not match active plans")
			return
		}
		if req.SentAmountBDT < req.AmountBDT {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("sent amount (%d BDT) is less than selected plan (%d BDT)", req.SentAmountBDT, req.AmountBDT))
			return
		}
	}

	p, matched, err := h.Store.SubmitBkashPayment(r.Context(), uid, req.Days, req.AmountBDT, req.SentAmountBDT, trxID, senderPhone, strings.TrimSpace(req.PaymentTime), proofDriveFileID)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") || strings.Contains(err.Error(), "23505") {
			writeError(w, http.StatusConflict, "this TrxID has already been submitted")
			return
		}
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("failed to save payment: %v", err))
		return
	}

	user, _ := h.Store.GetUserByID(r.Context(), uid)
	email := uid
	if user != nil {
		email = user.Email
	}

	desc := fmt.Sprintf("+%dd", req.Days)
	if req.Days == 0 {
		desc = "Wallet Deposit"
	}
	if matched {
		_ = h.Store.NotifyAdmins(r.Context(), "payment_verified", "bKash Payment Auto-Verified", fmt.Sprintf("%s paid %d BDT (%s, TrxID %s).", email, req.SentAmountBDT, desc, trxID), "view_user", uid)
	} else {
		_ = h.Store.NotifyAdmins(r.Context(), "payment_pending", "bKash Payment Pending Review", fmt.Sprintf("%s submitted TrxID %s from %s (%d BDT, %s — waiting SMS/approval).", email, trxID, senderPhone, req.SentAmountBDT, desc), "mark_paid", uid)
	}
	h.Hub.Broadcast("payment_updated")

	writeJSON(w, http.StatusCreated, map[string]any{
		"payment":      p,
		"auto_matched": matched,
	})
}

// GetAdminBillingSettings returns bKash number, webhook secret, and plan prices for Admin.
func (h *BillingHandler) GetAdminBillingSettings(w http.ResponseWriter, r *http.Request) {
	bkashNum, err := h.Store.GetSetting(r.Context(), "bkash_personal_number")
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		writeError(w, http.StatusInternalServerError, "failed to load bKash settings from database")
		return
	}
	secret, err := h.ensureWebhookSecret(r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load or persist webhook secret")
		return
	}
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
	if err := h.Store.SetSetting(r.Context(), "bkash_personal_number", strings.TrimSpace(req.BkashNumber)); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save bKash number to database")
		return
	}
	if len(req.Plans) > 0 {
		for i := range req.Plans {
			req.Plans[i].Label = strings.TrimSpace(req.Plans[i].Label)
			if req.Plans[i].Label == "" || req.Plans[i].Days <= 0 || req.Plans[i].AmountBDT <= 0 {
				writeError(w, http.StatusBadRequest, "each plan must have a label, days > 0, and amount_bdt > 0")
				return
			}
		}
		raw, _ := json.Marshal(req.Plans)
		if err := h.Store.SetSetting(r.Context(), "billing_plans", string(raw)); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save billing plans to database")
			return
		}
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

// ListPendingPaymentsAdmin returns all pending bKash payments for Admin review.
func (h *BillingHandler) ListPendingPaymentsAdmin(w http.ResponseWriter, r *http.Request) {
	list, err := h.Store.ListPendingPayments(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load pending payments")
		return
	}
	if list == nil {
		list = []db.PendingPaymentRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"payments": list})
}

// ApprovePaymentAdmin manually approves a pending payment and activates/extends the user's account.
func (h *BillingHandler) ApprovePaymentAdmin(w http.ResponseWriter, r *http.Request) {
	pid := chi.URLParam(r, "id")
	adminUID, _ := UserIDFromContext(r.Context())
	adminEmail := "Admin"
	if adm, err := h.Store.GetUserByID(r.Context(), adminUID); err == nil && adm != nil {
		adminEmail = adm.Email
	}
	userID, err := h.Store.ApprovePayment(r.Context(), pid, adminEmail)
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "pending payment not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to approve payment")
		return
	}
	h.Hub.Broadcast("payment_updated")
	writeJSON(w, http.StatusOK, map[string]string{"status": "approved", "user_id": userID})
}

// RejectPaymentAdmin marks a pending payment as rejected.
func (h *BillingHandler) RejectPaymentAdmin(w http.ResponseWriter, r *http.Request) {
	pid := chi.URLParam(r, "id")
	if err := h.Store.RejectPayment(r.Context(), pid); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			writeError(w, http.StatusNotFound, "pending payment not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to reject payment")
		return
	}
	h.Hub.Broadcast("payment_updated")
	writeJSON(w, http.StatusOK, map[string]string{"status": "rejected"})
}

// GetPaymentProofAdmin streams a user's uploaded bKash screenshot proof from Master Drive for Admin verification.
func (h *BillingHandler) GetPaymentProofAdmin(w http.ResponseWriter, r *http.Request) {
	pid := chi.URLParam(r, "id")
	p, err := h.Store.GetPaymentByID(r.Context(), pid)
	if err != nil || p.ProofDriveFileID == nil || *p.ProofDriveFileID == "" {
		writeError(w, http.StatusNotFound, "payment proof not found")
		return
	}
	if h.Drive == nil {
		writeError(w, http.StatusServiceUnavailable, "drive not configured")
		return
	}
	resp, err := h.Drive.OpenDownloadStream(r.Context(), *p.ProofDriveFileID, "")
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to fetch proof from Drive")
		return
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

var (
	reBkashAmount = regexp.MustCompile(`(?i)Tk\s*([\d,]+(?:\.\d+)?)`)
	reBkashTrx    = regexp.MustCompile(`(?i)TrxID\s*([A-Za-z0-9]+)`)
	reBkashSender = regexp.MustCompile(`(?i)from\s*(01\d{9})`)
	reBkashTime   = regexp.MustCompile(`(?i)at\s+(\d{2}/\d{2}/\d{4}\s+\d{2}:\d{2})`)
)

type bkashSMSWebhookRequest struct {
	SMS       string `json:"sms"`
	TrxID     string `json:"trx_id"`
	AmountBDT int    `json:"amount_bdt"`
	Sender    string `json:"sender"`
}

// IngestBkashSMSWebhook receives forwarded bKash SMS from Termux:API and auto-verifies pending payments.
func (h *BillingHandler) IngestBkashSMSWebhook(w http.ResponseWriter, r *http.Request) {
	expected, err := h.ensureWebhookSecret(r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load webhook secret")
		return
	}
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
	var smsTime string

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
		if m := reBkashTime.FindStringSubmatch(req.SMS); len(m) > 1 {
			smsTime = strings.TrimSpace(m[1])
		}
	}

	if trxID == "" || amount <= 0 {
		writeError(w, http.StatusBadRequest, "could not parse trx_id and amount from SMS")
		return
	}

	matchedUID, err := h.Store.IngestBkashSMS(r.Context(), trxID, amount, sender, smsTime, req.SMS)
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
