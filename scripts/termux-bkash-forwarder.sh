#!/data/data/com.termux/files/usr/bin/bash
# Dshare Termux:API bKash SMS Auto-Forwarder
# Reads incoming bKash SMS from Android inbox and forwards them to Dshare for 0-delay payment verification.

API_URL="${DSHARE_API_URL:-https://dshare-api.arghya.bond}"
WEBHOOK_SECRET="${DSHARE_WEBHOOK_SECRET:-CHANGE_ME_FROM_ADMIN_CONSOLE}"
SEEN_FILE="$HOME/.dshare_forwarded_sms.txt"
POLL_SECONDS="${POLL_SECONDS:-10}"

touch "$SEEN_FILE"
termux-wake-lock 2>/dev/null || true

echo "[Dshare] bKash SMS forwarder started -> $API_URL/webhooks/bkash-sms (every ${POLL_SECONDS}s)"

while true; do
  SMS_JSON=$(termux-sms-list -l 100 -t inbox 2>/dev/null)
  if [ -n "$SMS_JSON" ]; then
    echo "$SMS_JSON" | jq -c '.[] | select((.number // "" | ascii_downcase | contains("bkash")) or ((.body // "") | test("TrxID"; "i") and test("Tk"; "i")))' | while read -r msg; do
      MSG_ID=$(echo "$msg" | jq -r '._id // .received // ""')
      BODY=$(echo "$msg" | jq -r '.body // ""')
      if [ -z "$MSG_ID" ] || [ -z "$BODY" ]; then
        continue
      fi
      if grep -Fxq "$MSG_ID" "$SEEN_FILE"; then
        continue
      fi

      PAYLOAD=$(jq -n --arg sms "$BODY" '{sms: $sms}')
      HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" \
        -X POST "$API_URL/webhooks/bkash-sms" \
        -H "Content-Type: application/json" \
        -H "X-Webhook-Secret: $WEBHOOK_SECRET" \
        -d "$PAYLOAD")

      if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "201" ]; then
        echo "$MSG_ID" >> "$SEEN_FILE"
        echo "[$(date '+%H:%M:%S')] Forwarded SMS #$MSG_ID (HTTP $HTTP_CODE)"
      elif [ "$HTTP_CODE" = "400" ]; then
        echo "$MSG_ID" >> "$SEEN_FILE"
        echo "[$(date '+%H:%M:%S')] Skipped non-payment SMS #$MSG_ID (HTTP 400)"
      else
        echo "[$(date '+%H:%M:%S')] Failed SMS #$MSG_ID (HTTP $HTTP_CODE), will retry"
      fi
    done
  fi
  sleep "$POLL_SECONDS"
done
