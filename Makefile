.PHONY: dev install build test lint up down

install:
	npm ci

# Both apps on the host, no Docker, mock adapter (no Hermes needed). API :3000, web :5173.
dev: node_modules
	npm run build -w @evals/shared
	@trap 'kill 0' INT TERM EXIT; \
	  ADAPTER=$${ADAPTER:-mock} npm run start:dev -w @evals/api & \
	  npm run dev -w @evals/web & \
	  wait

node_modules: package-lock.json
	npm ci
	@touch node_modules

build:
	npm run build

test:
	npm test

lint:
	npm run lint

up:
	docker compose up --build

down:
	docker compose down
