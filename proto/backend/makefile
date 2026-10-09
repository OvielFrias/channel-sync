# ==============================================================================
# VARIABLES
# ==============================================================================
RUNTIME       := bun
export PATH := $(HOME)/.bun/bin:$(PATH)
export DATABASE_URL := file://$(abspath prisma/dev.db)

# ==============================================================================
# RULES
# ==============================================================================
# Default target
all: dependencies prisma ts-compile

run: run-dev

# Writes .env, installs dependencies, generates the Prisma client, applies
# migrations and seeds the demo environment. Safe to re-run.
# Use this instead of `make dependencies`, which only runs `bun install`.
setup:
	@echo "Setting up backend environment..."
	@bash scripts/setupenv.sh

run-dev: dependencies prisma
	@echo "Running the application with Bun..."
	$(RUNTIME) run --bun dev

dependencies:
	@which $(RUNTIME) > /dev/null || (echo "$(RUNTIME) not found. Please install Bun from https://bun.sh." && exit 1)
	@echo "Installing dependencies..."
	$(RUNTIME) install

prisma: dependencies
	@echo "Generating Prisma client and applying migrations..."
	$(RUNTIME) x prisma generate
	$(RUNTIME) x prisma migrate deploy

ts-compile:
	@echo "Checking TypeScript types..."
	bun run --bun tsc --noEmit

clean:
	@echo "Cleaning node_modules..."
	rm -rf node_modules

.PHONY: all run run-dev dependencies prisma ts-compile clean setup
