# ==============================================================================
# VARIABLES
# ==============================================================================
RUNTIME       := bun

# ==============================================================================
# RULES
# ==============================================================================
# Default target
all: dependencies ts-compile

# Writes .env, installs dependencies, generates the Prisma client, applies
# migrations and seeds the demo environment. Safe to re-run.
# Use this instead of `make dependencies`, which only runs `bun install`.
setup:
	@echo "Setting up backend environment..."
	@bash scripts/setupenv.sh

run-dev: dependencies
	@echo "Running the application with Bun..."
	$(RUNTIME) run --bun dev

dependencies:
	@which $(RUNTIME) > /dev/null || (echo "$(RUNTIME) not found. Please install Bun from https://bun.sh." && exit 1)
	@echo "Installing dependencies..."
	$(RUNTIME) install

ts-compile:
	@echo "Checking TypeScript types..."
	bun run --bun tsc --noEmit

clean:
	@echo "Cleaning node_modules..."
	rm -rf node_modules

.PHONY: all run dependencies ts-compile clean setup