#!/data/data/com.termux/files/usr/bin/bash
# Dshare Termux:API One-Line Setup & Auto-Start Script
# Usage: pkg update -y && pkg install -y curl && curl -fsSL https://dshare-api.arghya.bond/scripts/termux-setup.sh | bash -s -- "YOUR_WEBHOOK_SECRET"

set -u
export DEBIAN_FRONTEND=noninteractive

SECRET="${1:-}"
API_URL="${2:-https://dshare-api.arghya.bond}"
API_URL="${API_URL%/}"

echo "[1/5] Checking required Termux packages..."
MISSING=""
command -v curl >/dev/null 2>&1 || MISSING="$MISSING curl"
command -v jq >/dev/null 2>&1 || MISSING="$MISSING jq"
command -v termux-sms-list >/dev/null 2>&1 || MISSING="$MISSING termux-api"
command -v timeout >/dev/null 2>&1 || MISSING="$MISSING coreutils"
command -v pgrep >/dev/null 2>&1 || MISSING="$MISSING procps"

if [ -n "$MISSING" ]; then
  echo "Installing missing packages:$MISSING"
  pkg update -y || { echo "Error: pkg update failed (check internet/repo)."; exit 1; }
  pkg install -y $MISSING || { echo "Error: pkg install failed."; exit 1; }
else
  echo "All required packages already installed."
fi

echo "[2/5] Checking Dshare API connectivity ($API_URL)..."
if ! curl -fsS --max-time 8 "$API_URL/health" >/dev/null 2>&1; then
  echo "Error: Cannot reach $API_URL/health. Check internet or server status."
  exit 1
fi

echo "[3/5] Testing Termux:API SMS permission..."
if ! SMS_TEST=$(timeout 8 termux-sms-list -l 1 -t inbox 2>&1); then
  echo "Error: termux-sms-list timed out or failed!"
  echo "Fix: Install 'Termux:API' app from F-Droid & allow SMS permission in Android Settings -> Apps -> Termux:API."
  exit 1
fi
if ! echo "$SMS_TEST" | jq -e 'type == "array"' >/dev/null 2>&1; then
  echo "Error: Invalid SMS response from Termux:API: $SMS_TEST"
  exit 1
fi

if [ -z "$SECRET" ] && [ -f "$HOME/.dshare_bkash.env" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.dshare_bkash.env"
  SECRET="${DSHARE_WEBHOOK_SECRET:-}"
fi
if [ -z "$SECRET" ] && [ -r /dev/tty ]; then
  read -r -p "Paste X-Webhook-Secret from Admin Console: " SECRET </dev/tty
fi
SECRET="$(printf '%s' "$SECRET" | tr -d '[:space:]')"
if [ -z "$SECRET" ]; then
  echo "Error: Webhook secret is required!"
  exit 1
fi

echo "[4/5] Downloading latest forwarder script..."
SCRIPT_PATH="$HOME/termux-bkash-forwarder.sh"
if ! curl -fsSL --retry 3 --max-time 15 \
  "$API_URL/scripts/termux-bkash-forwarder.sh" \
  -o "${SCRIPT_PATH}.tmp"; then
  rm -f "${SCRIPT_PATH}.tmp"
  echo "Error: Failed to download forwarder script from $API_URL."
  exit 1
fi
mv "${SCRIPT_PATH}.tmp" "$SCRIPT_PATH"
chmod +x "$SCRIPT_PATH"

cat > "$HOME/.dshare_bkash.env" <<EOF
export DSHARE_API_URL="$API_URL"
export DSHARE_WEBHOOK_SECRET="$SECRET"
EOF
chmod 600 "$HOME/.dshare_bkash.env"

echo "[5/5] Starting background forwarder..."
termux-wake-lock 2>/dev/null || true
pkill -f "termux-bkash-forwarder.sh" 2>/dev/null || true
sleep 1

nohup bash -c 'source "$HOME/.dshare_bkash.env" && exec "$HOME/termux-bkash-forwarder.sh"' \
  > "$HOME/dshare-sms.log" 2>&1 &

if ! grep -q "termux-bkash-forwarder.sh" "$HOME/.bashrc" 2>/dev/null; then
  cat >> "$HOME/.bashrc" <<'EOF'
# Dshare bKash SMS Auto-Forwarder auto-start
if [ -f "$HOME/.dshare_bkash.env" ] && ! pgrep -f "termux-bkash-forwarder.sh" >/dev/null 2>&1; then
  termux-wake-lock 2>/dev/null || true
  nohup bash -c 'source "$HOME/.dshare_bkash.env" && exec "$HOME/termux-bkash-forwarder.sh"' > "$HOME/dshare-sms.log" 2>&1 &
fi
EOF
fi

sleep 2
if pgrep -f "termux-bkash-forwarder.sh" >/dev/null 2>&1; then
  echo "SUCCESS! bKash SMS auto-forwarder is running in background."
  echo "Live log: tail -f ~/dshare-sms.log"
else
  echo "Error: Forwarder failed to start! Last logs:"
  tail -n 20 "$HOME/dshare-sms.log" 2>/dev/null || true
  exit 1
fi
