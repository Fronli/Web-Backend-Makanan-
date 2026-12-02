# syntax=docker/dockerfile:1

# Bun provides the runtime AND the image processing used by the upload service
# (Bun.Image), so no extra native image library is needed.
FROM oven/bun:1.4-slim

WORKDIR /app

# Install dependencies first so this layer is cached when only source changes.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Application source, schema, and migrations.
COPY tsconfig.json drizzle.config.js ./
COPY drizzle ./drizzle
COPY src ./src

# Uploaded files live here; docker-compose mounts a named volume on this path.
ENV NODE_ENV=production \
    PORT=5000 \
    UPLOAD_DIR=/app/uploads
RUN mkdir -p /app/uploads

EXPOSE 5000

# Fail the container health check early if the API stops responding.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/health'); process.exit(r.ok ? 0 : 1)"

# Apply pending SQL migrations, then start the API.
CMD ["sh", "-c", "bun run src/db/migrate.ts && bun run src/server.ts"]
