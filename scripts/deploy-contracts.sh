#!/usr/bin/env bash
# deploy-contracts.sh — unified deployment / upgrade for all Veritag contracts.
#
# Deploys in dependency order:
#   1. registry          (deploy + init --admin)
#   2. passkey_account   (WASM upload; instances are deployed by the factory)
#   3. account_factory   (deploy with --admin + --account_wasm_hash)
#
# Usage:
#   ./scripts/deploy-contracts.sh [--network testnet|mainnet] [--upgrade]
#                                 [--dry-run] [--env-out PATH]
#
#   --network   Target network (default: testnet, or $STELLAR_NETWORK)
#   --upgrade   Upload new WASMs and invoke upgrade on the already-deployed
#               registry/factory (IDs read from the env file), then point
#               the factory at the new passkey_account WASM hash.
#   --dry-run   Print every command without executing anything.
#   --env-out   Where to write the unified env output
#               (default: .env.contracts.<network>)
#
# Identity: $STELLAR_IDENTITY (default: deployer). On testnet a missing
# identity is generated and funded; on mainnet it must already exist.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NETWORK="${STELLAR_NETWORK:-testnet}"
IDENTITY="${STELLAR_IDENTITY:-deployer}"
UPGRADE=0
DRY_RUN=0
ENV_OUT=""

usage() {
  echo "Usage: $0 [--network testnet|mainnet] [--upgrade] [--dry-run] [--env-out PATH]" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --network) NETWORK="${2:?--network needs a value}"; shift 2 ;;
    --upgrade) UPGRADE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --env-out) ENV_OUT="${2:?--env-out needs a value}"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Error: unknown argument '$1'" >&2; usage ;;
  esac
done

case "$NETWORK" in
  testnet|mainnet) ;;
  *) echo "Error: --network must be testnet or mainnet (got '$NETWORK')" >&2; exit 1 ;;
esac

ENV_OUT="${ENV_OUT:-$ROOT_DIR/.env.contracts.$NETWORK}"
REGISTRY_WASM="$ROOT_DIR/target/wasm32v1-none/release/registry.wasm"
PASSKEY_WASM="$ROOT_DIR/target/wasm32v1-none/release/passkey_account.wasm"
FACTORY_WASM="$ROOT_DIR/target/wasm32v1-none/release/account_factory.wasm"

# run <cmd...> — execute, or only print under --dry-run.
run() {
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

# capture <cmd...> — run and echo stdout; under --dry-run print the command
# to stderr and echo a placeholder so downstream steps stay readable.
capture() {
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '[dry-run] %s\n' "$*" >&2
    echo "<dry-run-output>"
  else
    "$@"
  fi
}

if [[ "$DRY_RUN" != "1" ]] && ! command -v stellar >/dev/null 2>&1; then
  echo "Error: stellar CLI not found on PATH. Install stellar-cli first." >&2
  exit 1
fi

echo "==> Veritag contracts: network=$NETWORK identity=$IDENTITY upgrade=$UPGRADE dry_run=$DRY_RUN"

echo "==> Building all Veritag Soroban contracts..."
run stellar contract build

if [[ "$DRY_RUN" != "1" ]]; then
  for f in "$REGISTRY_WASM" "$PASSKEY_WASM" "$FACTORY_WASM"; do
    if [[ ! -f "$f" ]]; then
      echo "Error: WASM artifact not found at $f" >&2
      exit 1
    fi
  done
fi

if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  if [[ "$NETWORK" == "mainnet" ]]; then
    echo "Error: identity '$IDENTITY' does not exist; refusing to generate one on mainnet." >&2
    exit 1
  fi
  echo "==> Generating and funding testnet identity '$IDENTITY'..."
  run stellar keys generate "$IDENTITY" --network "$NETWORK" --fund
fi

if [[ "$DRY_RUN" == "1" ]]; then
  ADMIN_ADDRESS="<admin-address>"
else
  ADMIN_ADDRESS="$(stellar keys address "$IDENTITY")"
fi
echo "==> Admin address: $ADMIN_ADDRESS"

invoke() { # invoke <contract-id> <fn> [args...]
  local id="$1"; shift
  run stellar contract invoke --id "$id" --source-account "$IDENTITY" \
    --network "$NETWORK" -- "$@"
}

if [[ "$UPGRADE" == "1" ]]; then
  # Existing IDs come from the env file written by the deploy run.
  if [[ -f "$ENV_OUT" ]]; then
    # shellcheck disable=SC1090
    source "$ENV_OUT"
  fi
  : "${REGISTRY_CONTRACT_ID:?--upgrade needs REGISTRY_CONTRACT_ID (in $ENV_OUT or env)}"
  : "${ACCOUNT_FACTORY_CONTRACT_ID:?--upgrade needs ACCOUNT_FACTORY_CONTRACT_ID (in $ENV_OUT or env)}"

  echo "==> Uploading new WASMs to $NETWORK..."
  REGISTRY_WASM_HASH="$(capture stellar contract upload --wasm "$REGISTRY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK")"
  PASSKEY_ACCOUNT_WASM_HASH="$(capture stellar contract upload --wasm "$PASSKEY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK")"
  FACTORY_WASM_HASH="$(capture stellar contract upload --wasm "$FACTORY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK")"

  echo "==> Upgrading registry $REGISTRY_CONTRACT_ID..."
  invoke "$REGISTRY_CONTRACT_ID" upgrade --new_wasm_hash "$REGISTRY_WASM_HASH"
  echo "==> Upgrading account factory $ACCOUNT_FACTORY_CONTRACT_ID..."
  invoke "$ACCOUNT_FACTORY_CONTRACT_ID" upgrade --new_wasm_hash "$FACTORY_WASM_HASH"
  echo "==> Pointing factory at new passkey_account WASM..."
  invoke "$ACCOUNT_FACTORY_CONTRACT_ID" update_wasm_hash \
    --new_wasm_hash "$PASSKEY_ACCOUNT_WASM_HASH"
else
  echo "==> Deploying registry to $NETWORK..."
  REGISTRY_CONTRACT_ID="$(capture stellar contract deploy --wasm "$REGISTRY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK" --alias veritag-registry)"
  echo "==> Initializing registry with admin $ADMIN_ADDRESS..."
  invoke "$REGISTRY_CONTRACT_ID" init --admin "$ADMIN_ADDRESS"

  echo "==> Uploading passkey_account WASM to $NETWORK..."
  PASSKEY_ACCOUNT_WASM_HASH="$(capture stellar contract upload --wasm "$PASSKEY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK")"

  echo "==> Deploying account factory to $NETWORK..."
  ACCOUNT_FACTORY_CONTRACT_ID="$(capture stellar contract deploy --wasm "$FACTORY_WASM" \
    --source-account "$IDENTITY" --network "$NETWORK" --alias veritag-account-factory \
    -- --admin "$ADMIN_ADDRESS" --account_wasm_hash "$PASSKEY_ACCOUNT_WASM_HASH")"
fi

ENV_BODY="# Veritag contracts on $NETWORK (generated by scripts/deploy-contracts.sh)
STELLAR_NETWORK=$NETWORK
ADMIN_ADDRESS=$ADMIN_ADDRESS
REGISTRY_CONTRACT_ID=$REGISTRY_CONTRACT_ID
ACCOUNT_FACTORY_CONTRACT_ID=$ACCOUNT_FACTORY_CONTRACT_ID
PASSKEY_ACCOUNT_WASM_HASH=$PASSKEY_ACCOUNT_WASM_HASH"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[dry-run] Would write $ENV_OUT:"
  echo "$ENV_BODY"
else
  printf '%s\n' "$ENV_BODY" > "$ENV_OUT"
  echo "==> Wrote $ENV_OUT"
fi

echo ""
echo "============================================================"
echo "Veritag contracts $([[ "$UPGRADE" == "1" ]] && echo upgraded || echo deployed) on $NETWORK"
echo "$ENV_BODY"
echo "============================================================"
