#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ACTION="${1:-status}"

ensure_docker() {
  if command -v service >/dev/null 2>&1; then
    service docker status >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || true
  fi
}

show_status() {
  echo "=== Dshare Container Status ==="
  ensure_docker
  if command -v docker >/dev/null 2>&1; then
    docker ps -a --filter "name=dshare" --format "Container : {{.Names}}\nState     : {{.Status}}\nPorts     : {{.Ports}}\nImage     : {{.Image}}"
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

case "$ACTION" in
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
    cd "$REPO_ROOT" && docker compose up -d --build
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
    exit 1
    ;;
esac
