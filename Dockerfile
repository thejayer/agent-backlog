# Build the UI, then serve UI + API from the Node server.
FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY . .
RUN npm run build && node scripts/manage-runtime-files.mjs --copy /runtime

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
ENV HOME=/home/node

COPY package.json package-lock.json* ./
# Runtime needs only optional deps (e.g. Firestore); the UI is prebuilt.
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /runtime/manage ./manage

RUN mkdir -p /app/manage/data && chown node:node /app/manage/data

EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4186)+'/api/health').then((r)=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
CMD ["node", "manage/server.mjs"]
