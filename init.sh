#!/usr/bin/env bash
# Prepara o ambiente uma vez: dependências, interface e checks rápidos.
set -euo pipefail
cd "$(dirname "$0")"
npm ci --no-audit --no-fund
npm run build
npm run typecheck
echo "Pronto. Demo: npm run demo  ->  http://127.0.0.1:4320/admin?demo"
