# ── Build stage: compile the SIMD .so so gcc never reaches the runtime image ──
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS simd-builder

WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

COPY packages/api/src/services/rag/vector-simd.c .
RUN gcc -O3 -mavx2 -mfma -shared -fPIC -o vector-simd.linux-amd64.so vector-simd.c

# ── Runtime stage: slim, no compiler toolchain ──
FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d

WORKDIR /app

# Git is needed by GitService for diff operations.
# adduser provides the addgroup/adduser commands used in the non-root step
# below; with --no-install-recommends it isn't pulled transitively.
# ca-certificates is needed for `git push` over HTTPS in the daily pipeline
# (Step 1.5 of daily-pipeline.sh) — without it git fails with "Problem with
# the SSL CA cert".
RUN apt-get update && apt-get install -y --no-install-recommends git adduser ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy workspace config + package files for dependency install
COPY package.json bun.lock ./
COPY packages/api/package.json packages/api/
COPY packages/eval/package.json packages/eval/
COPY packages/pipeline/package.json packages/pipeline/
COPY packages/web/package.json packages/web/
COPY packages/tsgo/ packages/tsgo/

# Install production dependencies
RUN bun install --frozen-lockfile

# Copy source code (only api + pipeline + shared, not web)
COPY packages/api/ packages/api/
COPY packages/pipeline/ packages/pipeline/
COPY packages/shared/ packages/shared/
COPY tsconfig.json ./

# Pull in just the precompiled SIMD library from the builder stage.
COPY --from=simd-builder /build/vector-simd.linux-amd64.so \
     packages/api/src/services/rag/vector-simd.linux-amd64.so

EXPOSE 3000

ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV DB_PATH=/data/leyabierta.db
ENV REPO_PATH=/data/leyes

# Symlink so pipeline's default ./data resolves to the mounted volume
RUN ln -sf /data /app/data

# Run as non-root user
RUN addgroup --gid 1001 app && adduser --uid 1001 --gid 1001 --disabled-password --gecos "" app \
    && chown -R app:app /app \
    && mkdir -p /data && chown app:app /data

USER app
RUN git config --global --add safe.directory /data/leyes \
    && git config --global user.name "Ley Abierta" \
    && git config --global user.email "bot@leyabierta.es"

HEALTHCHECK --interval=30s --timeout=3s \
  CMD bun -e "fetch('http://localhost:3000/health').then(r => r.ok ? process.exit(0) : process.exit(1))" || exit 1

CMD ["bun", "run", "packages/api/src/index.ts"]
