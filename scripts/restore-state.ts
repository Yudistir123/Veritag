#!/usr/bin/env tsx
/**
 * restore-state.ts
 *
 * Restores a Veritag DB snapshot created by snapshot-state.ts.
 * Tables are wiped and re-populated inside a single transaction,
 * respecting FK constraints (delete leaf → root, insert root → leaf).
 * Accepts schema version 2 and legacy version 1 snapshots (v1 restores
 * only its five tables; the v2-only tables are left untouched).
 *
 * Usage:
 *   tsx scripts/restore-state.ts <name> [--dry-run] [--force]
 *
 * Safeguards: --dry-run reports what would change and writes nothing.
 * A real restore requires --force; in production (NODE_ENV=production)
 * --force is mandatory and there is no other way through.
 *
 * Example:
 *   tsx scripts/restore-state.ts pre-deploy-v2 --dry-run
 *   tsx scripts/restore-state.ts pre-deploy-v2 --force
 */

import pg from "pg";
import { readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

interface Snapshot {
  version: 1 | 2;
  name: string;
  createdAt: string;
  tables: {
    brands: Row[];
    batches: Row[];
    batch_units: Row[];
    units: Row[];
    claims: Row[];
    // Version 2 only; absent in legacy v1 snapshots.
    service_centers?: Row[];
    passkey_wallets?: Row[];
    unit_events?: Row[];
    unit_provenance_edges?: Row[];
    indexer_state?: Row[];
  };
}

export const SNAPSHOT_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/** Reject names that could escape .snapshots/ (path traversal, separators). */
export function validateSnapshotName(name: string): boolean {
  return SNAPSHOT_NAME_PATTERN.test(name) && !name.includes("..");
}

export interface RestoreArgs {
  name: string | undefined;
  dryRun: boolean;
  force: boolean;
  unknown: string[];
}

export function parseRestoreArgs(argv: string[]): RestoreArgs {
  const args: RestoreArgs = { name: undefined, dryRun: false, force: false, unknown: [] };
  for (const arg of argv) {
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--force") args.force = true;
    else if (arg.startsWith("--")) args.unknown.push(arg);
    else if (args.name === undefined) args.name = arg;
    else args.unknown.push(arg);
  }
  return args;
}

/**
 * Decide whether a restore may proceed. Dry runs always may; a writing
 * restore needs --force, and production never proceeds without it.
 */
export function restoreGuard(args: RestoreArgs, nodeEnv: string | undefined): string | null {
  if (args.dryRun) return null;
  if (args.force) return null;
  if (nodeEnv === "production") {
    return "Refusing to restore in production without --force. Re-run with --dry-run to preview, or --force to proceed.";
  }
  return "Refusing to wipe and restore without --force. Re-run with --dry-run to preview, or --force to proceed.";
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const WORKSPACE_ROOT = join(__dirname, "..");

function usage(): never {
  console.error("Usage: tsx scripts/restore-state.ts <name> [--dry-run] [--force]");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Per-table INSERT helpers (parameterized, upsert-safe)
// ---------------------------------------------------------------------------

async function insertBrands(
  client: pg.PoolClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO brands (address, admin, domain, verified, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (address) DO UPDATE
         SET admin    = EXCLUDED.admin,
             domain   = EXCLUDED.domain,
             verified = EXCLUDED.verified`,
      [row["address"], row["admin"], row["domain"], row["verified"], row["created_at"]],
    );
  }
}

async function insertBatches(
  client: pg.PoolClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO batches
         (brand, batch_id, merkle_root, warranty_months, product_meta_hash,
          unit_count, recalled, recall_reason_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (brand, batch_id) DO UPDATE
         SET merkle_root        = EXCLUDED.merkle_root,
             warranty_months    = EXCLUDED.warranty_months,
             product_meta_hash  = EXCLUDED.product_meta_hash,
             unit_count         = EXCLUDED.unit_count,
             recalled           = EXCLUDED.recalled,
             recall_reason_hash = EXCLUDED.recall_reason_hash`,
      [
        row["brand"],
        row["batch_id"],
        row["merkle_root"],
        row["warranty_months"],
        row["product_meta_hash"],
        row["unit_count"],
        row["recalled"],
        row["recall_reason_hash"] ?? null,
        row["created_at"],
      ],
    );
  }
}

async function insertBatchUnits(
  client: pg.PoolClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    // proof may be stored as a parsed array or a JSON string
    const proof =
      typeof row["proof"] === "string" ? row["proof"] : JSON.stringify(row["proof"]);

    await client.query(
      `INSERT INTO batch_units
         (unit_id, brand, batch_id, serial, serial_hash, secret_hash,
          encrypted_secret, proof, exported_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
       ON CONFLICT (unit_id) DO UPDATE
         SET brand            = EXCLUDED.brand,
             batch_id         = EXCLUDED.batch_id,
             serial           = EXCLUDED.serial,
             serial_hash      = EXCLUDED.serial_hash,
             secret_hash      = EXCLUDED.secret_hash,
             encrypted_secret = EXCLUDED.encrypted_secret,
             proof            = EXCLUDED.proof,
             exported_at      = EXCLUDED.exported_at`,
      [
        row["unit_id"],
        row["brand"],
        row["batch_id"],
        row["serial"],
        row["serial_hash"],
        row["secret_hash"],
        row["encrypted_secret"] ?? null,
        proof,
        row["exported_at"] ?? null,
        row["created_at"],
      ],
    );
  }
}

async function insertUnits(
  client: pg.PoolClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO units
         (unit_id, brand, batch_id, owner, status, activated_at, warranty_expiry,
          claims_used, duplicate_attempts, scan_count, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (unit_id) DO UPDATE
         SET brand              = EXCLUDED.brand,
             batch_id           = EXCLUDED.batch_id,
             owner              = EXCLUDED.owner,
             status             = EXCLUDED.status,
             activated_at       = EXCLUDED.activated_at,
             warranty_expiry    = EXCLUDED.warranty_expiry,
             claims_used        = EXCLUDED.claims_used,
             duplicate_attempts = EXCLUDED.duplicate_attempts,
             scan_count         = EXCLUDED.scan_count,
             updated_at         = EXCLUDED.updated_at`,
      [
        row["unit_id"],
        row["brand"],
        row["batch_id"],
        row["owner"],
        row["status"],
        row["activated_at"],
        row["warranty_expiry"],
        row["claims_used"],
        row["duplicate_attempts"],
        row["scan_count"],
        row["updated_at"] ?? new Date().toISOString(),
      ],
    );
  }
}

async function insertClaims(
  client: pg.PoolClient,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO claims
         (unit_id, claim_id, service_center, outcome, report_hash, filed_at, resolved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (unit_id, claim_id) DO UPDATE
         SET service_center = EXCLUDED.service_center,
             outcome        = EXCLUDED.outcome,
             report_hash    = EXCLUDED.report_hash,
             filed_at       = EXCLUDED.filed_at,
             resolved_at    = EXCLUDED.resolved_at`,
      [
        row["unit_id"],
        row["claim_id"],
        row["service_center"],
        row["outcome"],
        row["report_hash"],
        row["filed_at"],
        row["resolved_at"] ?? null,
      ],
    );
  }
}


// ---------------------------------------------------------------------------
// Generic INSERT for version-2 tables (explicit column allowlists)
// ---------------------------------------------------------------------------

const V2_TABLE_COLUMNS: Record<string, { columns: string[]; conflict: string }> = {
  service_centers: {
    columns: ["brand", "service_center", "authorized", "updated_at"],
    conflict: "brand, service_center",
  },
  passkey_wallets: {
    columns: [
      "credential_id", "wallet_address", "public_key_hex", "salt_hex",
      "recovery_address", "deployed", "created_at",
    ],
    conflict: "credential_id",
  },
  unit_events: {
    columns: [
      "id", "unit_id", "brand", "batch_id", "type", "data",
      "ledger", "tx_hash", "finalized", "created_at",
    ],
    conflict: "id",
  },
  unit_provenance_edges: {
    columns: ["id", "unit_id", "from_node", "to_node", "transition_type", "tx_hash", "block_time"],
    conflict: "id",
  },
  indexer_state: {
    columns: ["id", "last_ledger", "last_cursor", "updated_at"],
    conflict: "id",
  },
};

async function insertGeneric(
  client: pg.PoolClient,
  table: string,
  rows: Row[],
): Promise<void> {
  const spec = V2_TABLE_COLUMNS[table];
  if (!spec) throw new Error(`No column allowlist for table ${table}`);
  const { columns, conflict } = spec;
  const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
  const updates = columns
    .filter((c) => !conflict.split(", ").includes(c))
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(", ");
  const sql =
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ` +
    `ON CONFLICT (${conflict}) DO UPDATE SET ${updates}`;
  for (const row of rows) {
    await client.query(
      sql,
      columns.map((c) => {
        const v = row[c] ?? null;
        return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
      }),
    );
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseRestoreArgs(process.argv.slice(2));
  const name = args.name;
  if (!name || name.trim() === "") {
    console.error("Error: snapshot name is required.");
    usage();
  }
  if (args.unknown.length > 0) {
    console.error(`Error: unknown argument(s): ${args.unknown.join(", ")}`);
    usage();
  }
  if (!validateSnapshotName(name)) {
    console.error(
      `Error: invalid snapshot name '${name}'. Use only letters, digits, '.', '_' and '-' (no path separators or '..').`,
    );
    usage();
  }
  const guardError = restoreGuard(args, process.env["NODE_ENV"]);
  if (guardError) {
    console.error(`Error: ${guardError}`);
    process.exit(1);
  }

  const databaseUrl =
    process.env["DATABASE_URL"] ?? "postgres://veritag:veritag@localhost:5432/veritag";

  const snapshotFile = join(WORKSPACE_ROOT, ".snapshots", `${name}.json`);

  // Read and parse snapshot
  let snapshot: Snapshot;
  try {
    const raw = await readFile(snapshotFile, "utf8");
    snapshot = JSON.parse(raw) as Snapshot;
  } catch (err) {
    console.error(`Error reading snapshot file '${snapshotFile}':`, err);
    process.exit(1);
  }

  if (snapshot.version !== 1 && snapshot.version !== 2) {
    console.error(
      `Error: unsupported snapshot version '${snapshot.version}'. Supported versions: 1, 2.`,
    );
    process.exit(1);
  }

  const v2Tables = [
    "service_centers",
    "passkey_wallets",
    "unit_events",
    "unit_provenance_edges",
    "indexer_state",
  ] as const;
  const presentV2 = v2Tables.filter((t) => Array.isArray(snapshot.tables[t]));

  if (args.dryRun) {
    const counts = [
      ...(["brands", "batches", "batch_units", "units", "claims"] as const).map(
        (t) => `${t}: ${snapshot.tables[t].length}`,
      ),
      ...presentV2.map((t) => `${t}: ${snapshot.tables[t]!.length}`),
    ].join(", ");
    console.log(
      `[dry-run] Would wipe and restore snapshot '${name}' (version ${snapshot.version}) (${counts}). No changes written.`,
    );
    return;
  }

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // -----------------------------------------------------------------------
    // DELETE in reverse FK order: leaf tables first, root tables last
    // claims → units → batch_units → batches → brands
    // -----------------------------------------------------------------------
    // v2-only tables first (service_centers references brands); a v1
    // snapshot leaves them untouched.
    for (const table of [...presentV2].reverse()) {
      await client.query(`DELETE FROM ${table}`);
    }
    await client.query("DELETE FROM claims");
    await client.query("DELETE FROM units");
    await client.query("DELETE FROM batch_units");
    await client.query("DELETE FROM batches");
    await client.query("DELETE FROM brands");

    // -----------------------------------------------------------------------
    // INSERT in FK-safe order: root tables first, leaf tables last
    // brands → batches → batch_units → units → claims
    // -----------------------------------------------------------------------
    await insertBrands(client, snapshot.tables.brands);
    await insertBatches(client, snapshot.tables.batches);
    await insertBatchUnits(client, snapshot.tables.batch_units);
    await insertUnits(client, snapshot.tables.units);
    await insertClaims(client, snapshot.tables.claims);
    for (const table of presentV2) {
      await insertGeneric(client, table, snapshot.tables[table]!);
    }

    await client.query("COMMIT");

    const counts = [
      ...(["brands", "batches", "batch_units", "units", "claims"] as const).map(
        (t) => `${t}: ${snapshot.tables[t].length}`,
      ),
      ...presentV2.map((t) => `${t}: ${snapshot.tables[t]!.length}`),
    ].join(", ");
    console.log(`Restored snapshot '${name}' (version ${snapshot.version}) (${counts})`);
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Error restoring snapshot (transaction rolled back):", err);
    client.release();
    await pool.end();
    process.exit(1);
  }

  client.release();
  await pool.end();
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  main();
}
