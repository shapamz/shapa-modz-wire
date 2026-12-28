FROM ghcr.io/xtls/xray-core@sha256:79bff179bca033e4ffd65b44ff194561330e1514ebf55a9da44aadd6a195afb7 AS xray

FROM node:24-alpine
WORKDIR /app
COPY --from=xray /usr/local/bin/xray /usr/local/bin/xray
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js dripwire.js ./
COPY public ./public
ENV NODE_ENV=production
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.js"]
