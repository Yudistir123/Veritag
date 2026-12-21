#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

BINDINGS_TMP="$ROOT_DIR/packages/sdk/generated-tmp"
GENERATED_DIR="$ROOT_DIR/packages/sdk/src/generated"
mkdir -p "$GENERATED_DIR"

# A WASM is stale when any contract source or manifest is newer than it.
wasm_is_stale() {
  local pkg_name="$1"
  local wasm_path="$2"
  local src_dir="$ROOT_DIR/contracts/${pkg_name//_/-}"
  [[ -d "$src_dir" ]] || src_dir="$ROOT_DIR/contracts/$pkg_name"
  find "$src_dir" "$ROOT_DIR/Cargo.toml" -newer "$wasm_path" -print -quit 2>/dev/null | grep -q .
}

generate_binding() {
  local pkg_name="$1"
  local wasm_name="$2"
  local out_file="$3"
  local wasm_path="$ROOT_DIR/target/wasm32v1-none/release/${wasm_name}.wasm"

  # Never bind against a missing or stale WASM: build first, or fail
  # loudly when SKIP_BUILD=1 says the artifact must already be current.
  if [[ ! -f "$wasm_path" ]] || wasm_is_stale "$pkg_name" "$wasm_path"; then
    if [[ "${SKIP_BUILD:-0}" == "1" ]]; then
      echo "Error: $wasm_path is missing or stale and SKIP_BUILD=1; run 'stellar contract build --package $pkg_name' first." >&2
      exit 1
    fi
    echo "==> Building ${pkg_name} WASM first (missing or stale)..."
    stellar contract build --package "$pkg_name"
  fi
  if [[ ! -f "$wasm_path" ]]; then
    echo "Error: WASM artifact not found at $wasm_path after build." >&2
    exit 1
  fi

  echo "==> Generating TypeScript bindings from $wasm_path..."
  rm -rf "$BINDINGS_TMP"
  stellar contract bindings typescript \
    --wasm "$wasm_path" \
    --output-dir "$BINDINGS_TMP" \
    --overwrite

  cp "$BINDINGS_TMP/src/index.ts" "$GENERATED_DIR/$out_file"
  rm -rf "$BINDINGS_TMP"
  echo "==> Contract bindings written to packages/sdk/src/generated/$out_file"
}

generate_binding "registry" "registry" "contract.ts"
generate_binding "passkey_account" "passkey_account" "passkey_account.ts"
generate_binding "account_factory" "account_factory" "account_factory.ts"
