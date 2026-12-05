FROM oven/bun:1 AS build
WORKDIR /app
ARG DATABASE_PROVIDER=sqlite
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN if [ "$DATABASE_PROVIDER" = "postgresql" ]; then DATABASE_URL=postgresql://build:build@localhost:5432/moonlight bun run db:generate:postgres; else DATABASE_URL=file:./dev.db bun run db:generate; fi
RUN bun run build

FROM oven/bun:1
WORKDIR /app
ARG DATABASE_PROVIDER=sqlite
ENV NODE_ENV=production
ENV API_PORT=8787
ENV DATABASE_PROVIDER=${DATABASE_PROVIDER}
COPY --from=build /app /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client \
  && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /data/backups && chown -R bun:bun /data
# SQLite is the local/default deployment. docker-compose.postgres.yml overrides
# this with a PostgreSQL URL and builds with DATABASE_PROVIDER=postgresql.
ENV DATABASE_URL=file:/data/moonlight.db
# Scheduled backups must write to the persisted /data volume, not /app/backups.
ENV BACKUP_DIR=/data/backups
EXPOSE 8787
USER bun
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD bun -e 'const p=process.env.API_PORT||8787; const r=await fetch("http://127.0.0.1:"+p+"/api/health"); process.exit(r.ok?0:1)'
CMD ["sh", "-c", "if [ \"$DATABASE_PROVIDER\" = \"postgresql\" ]; then bun run db:deploy:postgres; else bun scripts/deploy-sqlite.ts; fi && bun backend/src/index.ts"]
