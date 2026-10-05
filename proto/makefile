# ==============================================================================
# ChannelSync Proto Runner
# ==============================================================================

.PHONY: run dev build test clean seed setup

setup:
	@echo "Setting up ChannelSync environment..."
	@bash scripts/setupenv.sh

# Depend on setup so a fresh clone never starts against an empty database.
run: setup
	@echo "Starting ChannelSync backend and frontend..."
	@(trap 'kill 0' SIGINT SIGTERM EXIT; \
	  (cd backend && bun run dev) & \
	  (cd frontend && bun run dev) & \
	  wait)

dev: run

test:
	@echo "Running backend unit tests..."
	cd backend && npm test

build:
	@echo "Building backend and frontend..."
	cd backend && npm run build
	cd frontend && npm run build

seed:
	@echo "Seeding demo environment..."
	cd backend && npm run seed:demo
