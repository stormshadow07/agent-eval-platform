# API image: built ON the pinned Hermes image (PLAN section 2, "Milestone 0 results"), plus Node 20.
# Build context is the repository root:  docker build -f apps/api/Dockerfile .

# ---- build stage: Node 20 with a compiler toolchain, so better-sqlite3 can be built if no prebuilt binary fits
FROM node:20-bookworm AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --include-workspace-root -w @evals/shared -w @evals/api
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @evals/shared && npm run build -w @evals/api
# Reinstall production dependencies only (the native module is rebuilt for Node 20 in the same stage).
RUN rm -rf node_modules apps/api/node_modules && npm ci --omit=dev --include-workspace-root -w @evals/shared -w @evals/api

# ---- runtime: the Hermes image, pinned by digest (`latest` moves). Hermes v0.23.4, Debian 13.
FROM nousresearch/hermes-agent@sha256:ef0650d523ee1b5ab32c779acabc446d9936869a9932591553688a62bcf0c42f
# The image ships Node 26 for its own use. The API runs on Node 20, kept in its own prefix so Hermes is untouched.
COPY --from=build /usr/local/bin/node /opt/node20/bin/node
# One unprivileged unix user per concurrency slot (agent1..agent8, uid 10001..10008), each with its own group and home.
# Trials run as these users, so concurrent trials cannot read each other's home, workspace or process environment, and none of
# them can read the application, the task sets, the skill sources, the exports, the database or the API token (all root-only).
RUN for i in 1 2 3 4 5 6 7 8; do \
      groupadd -g $((10000 + i)) agent$i && useradd -u $((10000 + i)) -g agent$i -m -d /home/agent$i -s /bin/sh agent$i && chmod 700 /home/agent$i; \
    done \
    && mkdir -p /app/data /trials /secret && chmod 700 /secret
WORKDIR /app
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages/shared/package.json packages/shared/package.json
COPY --from=build /src/packages/shared/dist packages/shared/dist
COPY --from=build /src/apps/api/package.json apps/api/package.json
COPY --from=build /src/apps/api/dist apps/api/dist
# Sources of tasks and skills, and committed exports. Baked into the image (not bind-mounted) so they can be made root-only.
COPY task-sets task-sets
COPY skills skills
COPY experiments experiments
RUN chown -R root:root /app && chmod -R go-rwx /app
ENV NODE_ENV=production REPO_ROOT=/app DATA_DIR=/app/data TRIALS_DIR=/trials PORT=3000 HERMES_BIN=/opt/hermes/bin/hermes \
    AGENT_UID_BASE=10001 AGENT_SLOTS=8 API_TOKEN_FILE=/secret/api-token
EXPOSE 3000
VOLUME /app/data
VOLUME /trials
# Never the image's default entrypoint: it prints bootstrap lines to stdout and seeds skills and config
# (docs/spike/FINDINGS.md section 2). Hermes is always invoked by its binary, directly.
ENTRYPOINT ["/opt/node20/bin/node"]
CMD ["apps/api/dist/main.js"]
