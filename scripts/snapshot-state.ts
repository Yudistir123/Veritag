#!/usr/bin/env tsx
/**
 * snapshot-state.ts
 *
 * Dumps the core Veritag DB tables into a versioned JSON file under .snapshots/.
 * Schema version 2 covers the five original tables plus service_centers,
 * passkey_wallets, unit_events, unit_provenance_edges and indexer_state.
 * All queries run inside one REPEATABLE READ READ ONLY transaction so the
 * snapshot is a single consistent point in time.
 *
 * Usage:
 *   tsx scripts/snapshot-state.ts <name>
 *
 * Example:
 *   tsx scripts/snapshot-state.ts pre-deploy-v2
 */

import pg from "pg";
import { mkdir, writeFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const SNAPSHOT_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/** Reject names that could escape .snapshots/ (path traversal, separators). */
export function validateSnapshotName(name: string): boolean {
  return SNAPSHOT_NAME_PATTERN.test(name) && !name.includes("..");
}

/** Tables dumped by schema version 2, in FK-safe restore order. */
export const SNAPSHOT_TABLES = [
  "brands",
  "batches",
  "batch_units",
  "units",
  "claims",
  "service_centers",
  "passkey_wallets",
  "unit_events",
  "unit_provenance_edges",
  "indexer_state",
] as const;

export type SnapshotTable = (typeof SNAPSHOT_TABLES)[number];

const TABLE_ORDER_BY: Record<SnapshotTable, string> = {
  brands: "created_at",
  batches: "created_at",
  batch_units: "created_at",
  units: "activated_at",
  claims: "filed_at",
  service_centers: "brand, service_center",
  passkey_wallets: "created_at",
  unit_events: "created_at",
  unit_provenance_edges: "block_time",
  indexer_state: "id",
};

export interface Snapshot {
  version: 2;
  name: string;
  createdAt: string; // ISO timestamp
  tables: Record<SnapshotTable, unknown[]>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const WORKSPACE_ROOT = join(__dirname, "..");

function usage(): never {
  console.error("Usage: tsx scripts/snapshot-state.ts <name>");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const name = process.argv[2];
  if (!name || name.trim() === "") {
    console.error("Error: snapshot name is required.");
    usage();
  }
  if (!validateSnapshotName(name)) {
    console.error(
      `Error: invalid snapshot name '${name}'. Use only letters, digits, '.', '_' and '-' (no path separators or '..').`,
    );
    usage();
  }

  const databaseUrl = process.env["DATABASE_URL"] ?? "postgres://veritag:veritag@localhost:5432/veritag";

  const snapshotsDir = join(WORKSPACE_ROOT, ".snapshots");
  const outFile = join(snapshotsDir, `${name}.json`);

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    await mkdir(snapshotsDir, { recursive: true });

    // One consistent read view across every table.
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = {} as Record<SnapshotTable, unknown[]>;
    for (const table of SNAPSHOT_TABLES) {
      const res = await client.query(
        `SELECT * FROM ${table} ORDER BY ${TABLE_ORDER_BY[table]}`,
      );
      tables[table] = res.rows;
    }
    await client.query("COMMIT");

    const snapshot: Snapshot = {
      version: 2,
      name,
      createdAt: new Date().toISOString(),
      tables,
    };

    await writeFile(outFile, JSON.stringify(snapshot, null, 2), "utf8");

    const counts = SNAPSHOT_TABLES.map((t) => `${t}: ${tables[t].length}`).join(", ");
    console.log(`Snapshot saved to .snapshots/${name}.json (${counts})`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Error creating snapshot:", err);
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
