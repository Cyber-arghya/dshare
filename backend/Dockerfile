# Stage 1: Build static Go binary
FROM golang:1.23-alpine AS builder
WORKDIR /src

RUN apk add --no-cache ca-certificates tzdata

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/dshare-server ./cmd/server

# Stage 2: Minimal non-root runtime
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S dshare \
    && adduser -S -G dshare dshare

WORKDIR /app
COPY --from=builder /out/dshare-server /app/dshare-server
RUN chown -R dshare:dshare /app

USER dshare
EXPOSE 8080

ENTRYPOINT ["/app/dshare-server"]
