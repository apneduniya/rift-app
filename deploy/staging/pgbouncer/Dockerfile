# syntax=docker/dockerfile:1
# PgBouncer for the portal on Vercel (ADR-0031; deploy/staging/compose.yml, service `pgbouncer`):
# the one database endpoint reachable from the internet. Alpine's package (PgBouncer is ISC,
# Alpine's build scripts MIT); the configuration is written at start from the environment by
# entrypoint.sh, into a tmpfs, and nothing secret is baked into the image.
FROM alpine:3.22
RUN apk add --no-cache pgbouncer \
 && adduser -S -D -H -u 10002 -s /sbin/nologin otie-pgbouncer
COPY entrypoint.sh /usr/local/bin/otie-pgbouncer
USER otie-pgbouncer
EXPOSE 6432
ENTRYPOINT ["/usr/local/bin/otie-pgbouncer"]
