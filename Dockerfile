FROM node:26-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4320
# Dentro do container precisa escutar em todas as interfaces, senao o -p 4320:4320 nao alcanca.
ENV HOST=0.0.0.0
COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/server ./server
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
# Roda sem root: se alguem achar uma falha no Node, nao vira dono do servidor.
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 4320
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4320/api/health >/dev/null || exit 1
CMD ["node", "server/index.mjs"]
