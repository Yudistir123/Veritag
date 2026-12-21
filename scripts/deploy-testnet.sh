#!/usr/bin/env bash
# deploy-testnet.sh — thin wrapper kept for compatibility.
# The unified script handles all three contracts, upgrades and env output:
#   ./scripts/deploy-contracts.sh --network testnet
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec "$ROOT_DIR/scripts/deploy-contracts.sh" --network testnet "$@"
