FROM node:24-alpine AS app
# netcat-openbsd: SSH leaves through the SOCKS5 proxy of the Tailscale sidecar (deploy/ssh_config).
RUN apk add --no-cache openssh-client netcat-openbsd && mkdir /data && chown node:node /data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY deploy ./deploy
USER node
# TMPDIR on the volume: /tmp is tmpfs and a large downloaded file would count against the container memory limit.
ENV SSH_MCP_CONFIG=/app/deploy/config.json NODE_ENV=production TMPDIR=/data/tmp
VOLUME /data
ENTRYPOINT ["sh", "/app/deploy/entrypoint.sh"]

FROM tailscale/tailscale:stable AS tailscale
COPY deploy/serve.json /config/serve.json
