# Stage 1: Build decoupled WebView frontend
FROM node:24-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci || npm install
COPY web/ ./
RUN npm run build

# Stage 2: Build pure-Go static binary
FROM golang:alpine AS go-builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY skill/ ./skill/
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/agent-room ./cmd/server

# Stage 3: Minimal runtime image
FROM alpine:3.21
WORKDIR /app
COPY --from=go-builder /out/agent-room /app/agent-room
COPY --from=web-builder /src/web/dist /app/web/dist

ENV PORT=8080 \
    DB_PATH=/data/agent-room.db \
    STATIC_DIR=/app/web/dist

VOLUME ["/data"]
EXPOSE 8080

ENTRYPOINT ["/app/agent-room"]
