FROM node:22.23.3-bookworm-slim

ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0
WORKDIR /app
COPY --chown=node:node src/deploy/push/ ./src/deploy/push/
COPY --chown=node:node migrations/push/ ./migrations/push/
# Private published sales/schedule snapshots; never routed publicly by the VPS API.
COPY --chown=node:node snapshots/akb48-69th.json snapshots/push-schedule.json snapshots/push-schedule.synthetic.json ./snapshots/
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:8787/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "--experimental-sqlite", "src/deploy/push/server-entry.mjs"]
