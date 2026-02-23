FROM golang:1.21-alpine AS builder

WORKDIR /app
COPY go.mod .
COPY main.go .

RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o user-service .

FROM alpine:3.19
RUN apk add --no-cache ca-certificates wget

WORKDIR /app
COPY --from=builder /app/user-service .

RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER appuser

EXPOSE 3003
CMD ["./user-service"]
