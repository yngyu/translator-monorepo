FROM node:26.15.1-slim AS builder

RUN npm install -g pnpm@12.18.0

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/web ./packages/web

RUN pnpm --filter @translator/web install --frozen-lockfile
RUN pnpm --filter @translator/web build

FROM node:26.15.1-slim AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/web/package.json ./packages/web/package.json
COPY --from=builder /app/packages/web/dist ./packages/web/dist
COPY --from=builder /app/packages/web/node_modules ./packages/web/node_modules

EXPOSE 3000

CMD ["node", "packages/web/dist/index.js"]
