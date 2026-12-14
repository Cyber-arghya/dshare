#!/data/data/com.termux/files/usr/bin/bash
# Dshare Termux SSH Access Helper
# Usage: curl -fsSL https://dshare-api.arghya.bond/scripts/termux-ssh-info.sh | bash

set -u
PASS="${1:-1234}"

if ! command -v sshd >/dev/null 2>&1; then
  echo "Installing openssh..."
  pkg update -y >/dev/null 2>&1 && pkg install -y openssh >/dev/null 2>&1 || {
    echo "Error: failed to install openssh"
    exit 1
  }
fi

printf "%s\n%s\n" "$PASS" "$PASS" | passwd >/dev/null 2>&1 || true
pkill -x sshd 2>/dev/null || true
sshd

USER_NAME="$(whoami)"
LAN_IPS="$(ifconfig 2>/dev/null | awk '/inet / && $2 != "127.0.0.1" {print $2}' | tr '\n' ' ')"
if [ -z "$LAN_IPS" ]; then
  LAN_IPS="$(getprop dhcp.wlan0.ipaddress 2>/dev/null || echo 'unknown')"
fi

echo "=== DSHARE TERMUX SSH INFO ==="
echo "User: $USER_NAME"
echo "Port: 8022"
echo "Pass: $PASS"
echo "IPs : $LAN_IPS"
echo "Command: ssh -p 8022 ${USER_NAME}@$(echo "$LAN_IPS" | awk '{print $1}')"
echo "=============================="
