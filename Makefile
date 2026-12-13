# S7 board - convenience targets

.PHONY: help up down logs dev build clean test shell ps

help:
	@echo "make up      - start the production-like stack (http://127.0.0.1:8080)"
	@echo "make dev     - start the app with auto-reload (http://127.0.0.1:3000)"
	@echo "make down    - stop all services"
	@echo "make logs    - follow the app logs"
	@echo "make test    - run the unit tests (no network, no Docker needed)"
	@echo "make shell   - shell in the app container"

up:
	docker compose up --build -d

dev:
	docker compose -f docker-compose.dev.yml up --build

down:
	docker compose down

logs:
	docker compose logs -f s7-app

build:
	docker compose build

clean:
	docker compose down --rmi local

test:
	npm test

shell:
	docker compose exec s7-app sh

ps:
	docker compose ps
