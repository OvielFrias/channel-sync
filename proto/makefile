# ==============================================================================
# ChannelSync Proto Runner
# ==============================================================================

export PATH := $(HOME)/.bun/bin:$(PATH)

.PHONY: all run run-backend run-frontend dev build test clean seed setup

all:
	$(MAKE) -C backend all
	$(MAKE) -C frontend all

# Depend on setup so a fresh clone never starts against an empty database.
setup:
	@echo "Setting up ChannelSync environment..."
	@bash scripts/setupenv.sh

# Both servers run in parallel through the backend/frontend makefiles, so their
# run targets (PATH, prisma, dependency handling) apply.
run: setup
	@echo "Starting ChannelSync backend and frontend..."
	@$(MAKE) -j2 run-backend run-frontend

run-backend:
	@$(MAKE) -C backend run

run-frontend:
	@$(MAKE) -C frontend run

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
