# Stage 1: Build static Go backend binary
FROM golang:1.23-alpine AS backend-builder
WORKDIR /src
RUN apk add --no-cache ca-certificates tzdata
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/dshare-server ./cmd/server

# Stage 2: Build standalone Next.js frontend
FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ .
ARG NEXT_PUBLIC_API_URL=http://localhost:8080
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN npm run build

# Stage 3: Single-container non-root runtime (PostgreSQL 16 + Go API + Next.js)
FROM alpine:3.21 AS runtime
RUN apk add --no-cache postgresql16 postgresql16-contrib nodejs ca-certificates tzdata tini \
    && addgroup -S dshare \
    && adduser -S -G dshare dshare \
    && mkdir -p /app/web /app/db /app/scripts /var/lib/postgresql/data /run/postgresql \
    && chown -R dshare:dshare /app /var/lib/postgresql /run/postgresql

WORKDIR /app

COPY --from=backend-builder --chown=dshare:dshare /out/dshare-server /app/dshare-server
COPY --chown=dshare:dshare db/schema.sql /app/db/schema.sql
COPY --chown=dshare:dshare scripts/termux-setup.sh scripts/termux-bkash-forwarder.sh scripts/termux-ssh-info.sh /app/scripts/
COPY --chown=dshare:dshare scripts/docker-entrypoint.sh /app/docker-entrypoint.sh
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh /app/scripts/*.sh && chmod +x /app/docker-entrypoint.sh

COPY --from=web-builder --chown=dshare:dshare /web/public /app/web/public
COPY --from=web-builder --chown=dshare:dshare /web/.next/standalone /app/web/
COPY --from=web-builder --chown=dshare:dshare /web/.next/static /app/web/.next/static
COPY --from=cloudflare/cloudflared:latest --chown=dshare:dshare /usr/local/bin/cloudflared /usr/local/bin/cloudflared

USER dshare
EXPOSE 3000 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health >/dev/null && wget -qO- http://127.0.0.1:3000 >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/app/docker-entrypoint.sh"]
