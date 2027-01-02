# Sweepalome CLI for NAS and server hosts. Mount the data you want read as read-only.
# mkdir -p out && docker run --rm --user "$(id -u):$(id -g)" -v /mnt/user:/data:ro -v "$PWD/out:/out" \
#   ghcr.io/thelunalome/sweepalome scan --root /data --machine unraid --hash-all --details --out /out/scan
FROM node:22-alpine
WORKDIR /app
COPY package.json LICENSE README.md SECURITY.md rules.example.json ./
COPY src ./src
USER node
ENTRYPOINT ["node", "/app/src/cli.mjs"]
CMD ["--help"]
LABEL org.opencontainers.image.source="https://github.com/TheLunalome/sweepalome" \
      org.opencontainers.image.description="Read-only duplicate finder for homelabs, across machines and unplugged drives" \
      org.opencontainers.image.licenses="MIT"
