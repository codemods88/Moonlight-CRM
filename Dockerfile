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
RUN mkdir -p /data
# SQLite is the local/default deployment. docker-compose.postgres.yml overrides
# this with a PostgreSQL URL and builds with DATABASE_PROVIDER=postgresql.
ENV DATABASE_URL=file:/data/moonlight.db
EXPOSE 8787
CMD ["sh", "-c", "if [ \"$DATABASE_PROVIDER\" = \"postgresql\" ]; then SCHEMA=backend/prisma/postgresql/schema.prisma; else SCHEMA=backend/prisma/schema.prisma; fi; bunx prisma migrate deploy --schema \"$SCHEMA\" && bun backend/src/index.ts"]
