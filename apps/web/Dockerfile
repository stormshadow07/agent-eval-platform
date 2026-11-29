# Web image: build the SPA, serve it with nginx, proxy /api to the API container (adding the shared API token).
# Build context is the repository root:  docker build -f apps/web/Dockerfile .
FROM node:20-bookworm AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --include-workspace-root -w @evals/shared -w @evals/web
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w @evals/shared && npm run build -w @evals/web

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/api.conf.tmpl
COPY apps/web/40-api-token.sh /docker-entrypoint.d/40-api-token.sh
RUN chmod +x /docker-entrypoint.d/40-api-token.sh
COPY --from=build /src/apps/web/dist /usr/share/nginx/html
EXPOSE 80
