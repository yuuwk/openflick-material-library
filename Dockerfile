FROM node:24-bookworm-slim AS base
WORKDIR /srv/library
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates ffmpeg python3 python3-venv && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir yt-dlp==2026.11.23 \
    && ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM base AS release
ENV NODE_ENV=production APP_PROFILE=prod
COPY --from=build /srv/library/node_modules ./node_modules
COPY --from=build /srv/library/.next ./.next
COPY --from=build /srv/library/src ./src
COPY --from=build /srv/library/prisma ./prisma
COPY --from=build /srv/library/configs ./configs
COPY --from=build /srv/library/package.json /srv/library/tsconfig.json /srv/library/next.config.ts /srv/library/prisma.config.ts ./
RUN mkdir -p runtime .next/cache && chown node:node runtime .next/cache
USER node
EXPOSE 3000
CMD ["npm","run","start"]
