# Caddy with two extra modules:
#  - caddy-dns/cloudflare: Let's Encrypt certificates via the DNS challenge
#    (the HTTP challenge can't pass through Cloudflare's proxy reliably).
#  - caddy-cloudflare-ip: keeps the list of Cloudflare proxy IPs current so
#    the real visitor IP (CF-Connecting-IP) is trusted only from Cloudflare.
FROM caddy:2-builder AS builder
# Go libraries pinned above Caddy's own versions for security fixes. Remove a
# pin once the Caddy release in caddy:2-builder ships that version or newer.
#  - golang.org/x/net v0.64.0: CVE-2026-78669, CVE-2026-78661, CVE-2026-97044,
#    CVE-2026-97047 (denial of service)
#  - github.com/klauspost/compress v1.20.5: CVE-2026-116591 (zstd denial of service)
RUN xcaddy build \
    --with github.com/caddy-dns/cloudflare \
    --with github.com/WeidiDeng/caddy-cloudflare-ip \
    --replace golang.org/x/net=golang.org/x/net@v0.64.0 \
    --replace github.com/klauspost/compress=github.com/klauspost/compress@v1.20.5

FROM caddy:2
# Pick up Alpine security fixes (busybox, OpenSSL) published since the
# caddy:2 image was built.
RUN apk upgrade --no-cache
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
