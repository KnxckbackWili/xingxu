#!/usr/bin/env bash
# Dedicated test databases only; never points the fixture at production DATA_DIR.
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"
CI_PYTHON="${PYTHON_BIN:-$PROJECT_ROOT/backend/.venv/bin/python}"
(cd backend && env -u DATABASE_URL -u TEST_DATABASE_URL "$CI_PYTHON" -m pytest tests -q)
if [ -n "${CI_PG_DATABASE_URL:-}" ]; then
  (cd backend && TEST_DATABASE_URL="$CI_PG_DATABASE_URL" "$CI_PYTHON" -m pytest tests -q)
fi
(cd frontend && npm test && npm run build)
if docker compose version >/dev/null 2>&1; then
  docker compose --env-file .env.example -f docker/docker-compose.yml config -q
else
  docker-compose --env-file .env.example -f docker/docker-compose.yml config -q
fi
