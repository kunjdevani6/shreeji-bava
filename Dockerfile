FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV DB_PATH=/data/shreeji-bava.sqlite
ENV RECEIPTS_DIR=/data/receipts
ENV BACKUPS_DIR=/data/backups
ENV TRUST_PROXY=true
ENV COOKIE_SECURE=true

VOLUME ["/data"]
EXPOSE 3000

CMD ["node", "server/index.js"]
