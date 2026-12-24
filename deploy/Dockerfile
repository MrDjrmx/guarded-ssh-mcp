FROM node:24-alpine AS app
# netcat-openbsd: SSH odchádza cez SOCKS5 Tailscale sidecaru (deploy/ssh_config).
RUN apk add --no-cache openssh-client netcat-openbsd && mkdir /data && chown node:node /data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY deploy ./deploy
USER node
# TMPDIR na zväzku: /tmp je tmpfs a veľký stiahnutý súbor by sa počítal do pamäťového limitu kontajnera.
ENV SSH_MCP_CONFIG=/app/deploy/config.json NODE_ENV=production TMPDIR=/data/tmp
VOLUME /data
ENTRYPOINT ["sh", "/app/deploy/entrypoint.sh"]

FROM tailscale/tailscale:stable AS tailscale
COPY deploy/serve.json /config/serve.json
