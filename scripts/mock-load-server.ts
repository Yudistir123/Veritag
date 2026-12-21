#!/usr/bin/env tsx
/**
 * mock-load-server.ts
 *
 * Zero-dependency mock of the Veritag backend surface that
 * scripts/load-test.js exercises, for CI / offline smoke runs:
 *
 *   GET  /health                          -> 200 { status: "ok" }
 *   GET  /v1/verify/:brand/:batch/:serial -> 200 { status, authentic, scanCount }
 *   POST /v1/activate                     -> 201 first time per serial,
 *                                            409 on duplicate serial,
 *                                            400 on malformed body
 *
 * The 400/409 activate responses are deliberate: they let the k6 smoke
 * profile prove expected-error handling without a real backend.
 *
 * Usage:
 *   tsx scripts/mock-load-server.ts        # PORT env, default 4000
 *   k6 run -e PROFILE=smoke scripts/load-test.js
 *
 * Implemented on node:http so it runs from the repo root with no extra
 * dependencies (hono lives in the backend workspace only).
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.env["PORT"] ?? 4000);
const activatedSerials = new Set<string>();
let scanCount = 0;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;

  if (req.method === "GET" && path === "/health") {
    return sendJson(res, 200, { status: "ok" });
  }

  const verifyMatch = path.match(/^\/v1\/verify\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (req.method === "GET" && verifyMatch) {
    scanCount += 1;
    return sendJson(res, 200, {
      status: "AuthenticInactive",
      authentic: true,
      scanCount,
      brand: decodeURIComponent(verifyMatch[1]!),
      batchId: decodeURIComponent(verifyMatch[2]!),
      serial: decodeURIComponent(verifyMatch[3]!),
    });
  }

  if (req.method === "POST" && path === "/v1/activate") {
    const body = await readJsonBody(req);
    if (!body || typeof body["serial"] !== "string" || typeof body["brand"] !== "string") {
      return sendJson(res, 400, { error: "invalid_proof", message: "Malformed activate body" });
    }
    const serial = body["serial"];
    if (activatedSerials.has(serial)) {
      return sendJson(res, 409, { error: "already_activated", serial });
    }
    activatedSerials.add(serial);
    return sendJson(res, 201, {
      unitId: typeof body["unitId"] === "string" ? body["unitId"] : "mock-unit",
      serial,
      activatedAt: Date.now(),
    });
  }

  return sendJson(res, 404, { error: "not_found", path });
});

server.listen(PORT, () => {
  console.log(`Mock Veritag backend on http://localhost:${PORT}`);
});
