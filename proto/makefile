# ==============================================================================
# ChannelSync Proto Runner
# ==============================================================================

.PHONY: run dev build test clean seed

run:
	@echo "Starting ChannelSync backend and frontend..."
	@(trap 'kill 0' SIGINT SIGTERM EXIT; \
	  (cd backend && npm run dev) & \
	  (cd frontend && npm run dev) & \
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
