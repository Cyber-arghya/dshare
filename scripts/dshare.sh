#!/usr/bin/env bash
set -u

SCRIPT_SOURCE="$(readlink -f "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ACTION="${1:-menu}"

ensure_dockerr() {
  if command -v service >/dev/null 2>&1; then
    service docker status >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || true
  fi
}

show_status() {
  echo "=== Dshare Container Status ==="
  ensure_dockerr
  if command -v docker >/dev/null 2>&1; then
    docker ps -a --filter "name=^/dshare$" --format "Container : {{.Names}}\nState     : {{.Status}}\nPorts     : {{.Ports}}\nImage     : {{.Image}}"
    stats="$(docker stats --no-stream --format "CPU: {{.CPUPerc}} | RAM: {{.MemUsage}} ({{.MemPerc}})" dshare 2>/dev/null || true)"
    if [ -n "$stats" ]; then
      echo "Resources : $stats"
    else
      echo "Resources : N/A (container stopped)"
    fi
  else
    echo "docker CLI not found in this shell."
  fi
  if curl -fsS --max-time 3 "http://127.0.0.1:4321/health" >/dev/null 2>&1; then
    echo "API Health: OK (http://127.0.0.1:4321/health)"
  else
    echo "API Health: UNREACHABLE"
  fi
  echo "URLs      : http://localhost:4320 | https://cloud.arghya.bond"
}

run_action() {
  case "$1" in
    status)
      show_status
      ;;
    start)
      ensure_docker
      cd "$REPO_ROOT" && docker compose up -d
      show_status
      ;;
    stop)
      ensure_docker
      cd "$REPO_ROOT" && docker compose down
      show_status
      ;;
    restart)
      ensure_docker
      cd "$REPO_ROOT" && docker compose down && docker compose up -d
      show_status
      ;;
    rebuild)
      ensure_docker
      cd "$REPO_ROOT" && docker build --network=host -t dshare-dshare . && docker compose up -d --no-build
      show_status
      ;;
    logs)
      ensure_docker
      cd "$REPO_ROOT" && docker compose logs -f --tail=80
      ;;
    heal)
      echo "[Self-Heal] Monitoring dshare container every 30s..."
      while true; do
        ensure_docker
        running="$(docker inspect -f '{{.State.Running}}' dshare 2>/dev/null || echo false)"
        if [ "$running" != "true" ]; then
          echo "[$(date)] dshare not running -> starting..."
          cd "$REPO_ROOT" && docker compose up -d
        fi
        sleep 30
      done
      ;;
    *)
      echo "Usage: dshare {status|start|stop|restart|rebuild|logs|heal}"
      return 1
      ;;
  esac
}

if [ "$ACTION" = "menu" ]; then
  show_status
  if [ -t 0 ]; then
    echo ""
    echo "Actions:"
    echo "  [1] Start     (Start Docker & Dshare container)"
    echo "  [2] Stop      (Stop container - docker compose down)"
    echo "  [3] Restart   (Restart container cleanly)"
    echo "  [4] Rebuild   (Rebuild image & start container)"
    echo "  [5] Logs      (Stream live container logs)"
    echo "  [6] Heal      (Run 24/7 self-healing watchdog)"
    echo "  [0] Exit"
    printf "Select option [0-6]: "
    read -r choice
    case "$choice" in
      1) run_action start ;;
      2) run_action stop ;;
      3) run_action restart ;;
      4) run_action rebuild ;;
      5) run_action logs ;;
      6) run_action heal ;;
      0|"") ;;
      *) echo "Invalid option: $choice" ;;
    esac
  fi
else
  run_action "$ACTION"
fi
