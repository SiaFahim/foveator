FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
COPY scripts ./scripts
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY package.json ./
COPY server ./server
COPY --from=builder /app/dist ./dist

EXPOSE 8080
USER node
CMD ["node", "server/index.mjs"]
