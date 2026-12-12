# ChatPilot server – runs the shared bot and hosts the dashboard. No npm packages needed.
FROM node:24-alpine
WORKDIR /app
COPY server ./server
COPY web ./web
COPY package.json ./
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server/index.js"]
