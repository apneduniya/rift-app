# Throwaway image for the Linux isolation test (src/isolation.linux.test.ts): Debian with the tools
# the helper needs, nothing else. The helper, installer and scenario are mounted at run time.
FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends sudo procps passwd util-linux jq \
 && rm -rf /var/lib/apt/lists/*
