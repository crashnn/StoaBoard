# StoaBoard on Coolify: one container, Express serves the API, Socket.IO and the built client.
# Same steps as railway.toml. The schema is NOT pushed here (see CLAUDE.md, "Şema deploy'da kendiliğinden gitmiyor").

FROM node:20-slim

# Prisma's query engine needs OpenSSL on Debian slim.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first so they are cached between deploys.
COPY client/package.json client/package-lock.json client/
RUN cd client && npm ci

# server postinstall runs `prisma generate` (prisma is a devDependency), so a full install with the schema present.
COPY server/package.json server/package-lock.json server/
COPY server/prisma server/prisma
RUN cd server && npm ci

COPY . .
RUN cd client && npm run build

# Deploy id shown to clients (config.js reads STOA_BUILD when RAILWAY_GIT_COMMIT_SHA is absent).
# Coolify passes SOURCE_COMMIT when "Include Source Commit in Build" is on; otherwise config.js falls back to start time.
ARG SOURCE_COMMIT
ENV STOA_BUILD=$SOURCE_COMMIT
ENV NODE_ENV=production
ENV PORT=5000

WORKDIR /app/server
EXPOSE 5000
CMD ["node", "src/index.js"]
