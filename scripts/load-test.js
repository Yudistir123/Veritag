/**
 * Veritag k6 Load & Stress Test
 * ==============================
 * Simulates consumers scanning QR codes and activating units at high volume.
 *
 * Ramp-up profile
 *   Stage 1 (30 s)  :  0 → 50  VUs   — warm-up
 *   Stage 2 (60 s)  : 50 → 250 VUs   — ramp-up
 *   Stage 3 (120 s) :      250 VUs   — sustained load
 *   Stage 4 (60 s)  :250 → 1000 VUs  — stress peak
 *   Stage 5 (60 s)  :     1000 VUs   — peak hold
 *   Stage 6 (30 s)  :1000 → 0  VUs   — cool-down
 *
 * Thresholds
 *   p(95) of all 200-OK requests < 250 ms
 *   Error rate < 1 %
 *
 * Configuration via environment variables (pass with -e KEY=VALUE):
 *   BASE_URL              Backend base URL   (default: http://localhost:4000)
 *   PROFILE               smoke (1 VU, 30 s sanity) or full (default ramp)
 *   SEED_FILE             JSON fixture file: { brandAddress, batchId,
 *                         unitId, serials[] } from a seeded environment
 *   BRAND_ADDRESS         Stellar brand address (overrides SEED_FILE)
 *   BATCH_ID              64-char hex batch ID (overrides SEED_FILE)
 *   UNIT_ID               64-char hex unit ID (overrides SEED_FILE); sent
 *                         as the expected unit on activate requests
 *
 * Run (requires k6 ≥ 0.49):
 *   k6 run -e PROFILE=smoke scripts/load-test.js
 *   k6 run scripts/load-test.js
 *   k6 run -e BASE_URL=http://staging.example.com -e SEED_FILE=seed.json scripts/load-test.js
 *
 * Run with output summary (HTML report):
 *   k6 run --out json=results.json scripts/load-test.js
 */

import http from "k6/http";
import { check, sleep, group } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

// ---------------------------------------------------------------------------
// Custom metrics
// ---------------------------------------------------------------------------
const verifyOkRate       = new Rate("verify_ok_rate");
const activateOkRate     = new Rate("activate_ok_rate");
const verifyDuration     = new Trend("verify_duration_ms", true);
const activateDuration   = new Trend("activate_duration_ms", true);
const relayerQueueErrors = new Counter("relayer_queue_errors");

// ---------------------------------------------------------------------------
// Test configuration
// ---------------------------------------------------------------------------
const BASE_URL = __ENV.BASE_URL || "http://localhost:4000";
const PROFILE  = (__ENV.PROFILE || "full").toLowerCase();
if (PROFILE !== "smoke" && PROFILE !== "full") {
  throw new Error(`Unknown PROFILE '${__ENV.PROFILE}'. Use PROFILE=smoke or PROFILE=full.`);
}

// Optional seeded fixtures (init context only: open() is not available
// inside VU code). Explicit -e variables win over the seed file.
let seed = {};
if (__ENV.SEED_FILE) {
  seed = JSON.parse(open(__ENV.SEED_FILE));
}
const BRAND_ADDRESS = __ENV.BRAND_ADDRESS || seed.brandAddress ||
  "GCFGKLCBV5IGJYGRR7FJNU53HFV5674PMQNNJT6HRAFGUAHZ7V3ZELXR";
const BATCH_ID = __ENV.BATCH_ID || seed.batchId || "a".repeat(64);
const UNIT_ID  = __ENV.UNIT_ID  || seed.unitId  || "b".repeat(64);
const SEED_SERIALS = Array.isArray(seed.serials) ? seed.serials : [];
// Serial range to spread activate attempts across many unique serials so
// they hit the "unit not yet activated" code path rather than the duplicate
// path (which would short-circuit the relayer queue).
const SERIAL_PREFIX  = "load-test-serial-";

const SMOKE_STAGES = [
  { duration: "10s", target: 1 },
  { duration: "20s", target: 1 },
  { duration: "5s",  target: 0 },
];

export const options = {
  stages: PROFILE === "smoke" ? SMOKE_STAGES : [
    // Stage 1: Warm-up
    { duration: "30s",  target: 50   },
    // Stage 2: Ramp-up
    { duration: "60s",  target: 250  },
    // Stage 3: Sustained load
    { duration: "120s", target: 250  },
    // Stage 4: Stress ramp to peak
    { duration: "60s",  target: 1000 },
    // Stage 5: Peak hold
    { duration: "60s",  target: 1000 },
    // Stage 6: Cool-down
    { duration: "30s",  target: 0    },
  ],

  thresholds: {
    // p95 latency for all successful (HTTP 2xx) requests must be < 250 ms.
    "http_req_duration{status:200}": ["p(95)<250"],
    // Less than 1 % of requests should fail. Expected 400/409 activate
    // responses are marked expected via http.setResponseCallback below,
    // so they no longer trip this threshold unconditionally.
    http_req_failed: ["rate<0.01"],
    "http_req_failed{scenario:activate}": ["rate<0.01"],
    // Scenario-specific thresholds.
    verify_duration_ms:   ["p(95)<250"],
    activate_duration_ms: ["p(95)<500"],
  },
};

// ---------------------------------------------------------------------------
// Shared request parameters
// ---------------------------------------------------------------------------
const jsonHeaders = { "Content-Type": "application/json" };

// ---------------------------------------------------------------------------
// Helper: generate a unique-ish serial for this VU iteration so activate
// requests hit many different units rather than hammering a single one.
// ---------------------------------------------------------------------------
function uniqueSerial(vu, iter) {
  return `${SERIAL_PREFIX}${vu}-${iter}`;
}

// Prefer real seeded serials (verify hits existing units); fall back to
// synthetic serials when no seed file was provided.
function pickSerial(vu, iter) {
  if (SEED_SERIALS.length > 0) {
    return SEED_SERIALS[(vu + iter) % SEED_SERIALS.length];
  }
  return uniqueSerial(vu, iter);
}

// ---------------------------------------------------------------------------
// Scenario: GET /v1/verify/:brand/:batch/:serial (read-heavy path)
// ---------------------------------------------------------------------------
function scenarioVerify() {
  const serial = pickSerial(__VU, __ITER);
  const url = `${BASE_URL}/v1/verify/${BRAND_ADDRESS}/${BATCH_ID}/${encodeURIComponent(serial)}`;

  const res = http.get(url, { tags: { scenario: "verify" } });
  const ok = check(res, {
    "verify: status is 200": (r) => r.status === 200,
    "verify: has status field": (r) => {
      try {
        const body = JSON.parse(r.body);
        return typeof body.status === "string";
      } catch {
        return false;
      }
    },
  });

  verifyOkRate.add(ok);
  verifyDuration.add(res.timings.duration);
  return ok;
}

// ---------------------------------------------------------------------------
// Scenario: POST /v1/activate (write-heavy path — exercises relayer queue)
// ---------------------------------------------------------------------------
function scenarioActivate() {
  const serial  = uniqueSerial(__VU, __ITER);
  const payload = JSON.stringify({
    brand:      BRAND_ADDRESS,
    batchId:    BATCH_ID,
    serial:     serial,
    secret:     `secret-${__VU}-${__ITER}`,
    firstOwner: BRAND_ADDRESS, // re-use brand address as a placeholder owner
    proof:      [],
    unitId:     UNIT_ID,
  });

  // 201 newly activated, 400 invalid proof and 409 duplicate are all
  // expected outcomes of this scenario — only 5xx counts as failed.
  http.setResponseCallback(http.expectedStatuses(201, 400, 409));
  const res = http.post(`${BASE_URL}/v1/activate`, payload, {
    headers: jsonHeaders,
    tags: { scenario: "activate" },
  });
  http.setResponseCallback(http.expectedStatuses(200, 299));

  // 201 = newly activated, 400/409 are expected for invalid proof / duplicate
  // — only treat 5xx as queue/relayer failures.
  const queued = res.status < 500;
  if (res.status >= 500) {
    relayerQueueErrors.add(1);
  }

  const ok = check(res, {
    "activate: not a 5xx error": () => queued,
    "activate: has JSON body":   (r) => {
      try { JSON.parse(r.body); return true; } catch { return false; }
    },
  });

  activateOkRate.add(res.status === 201);
  activateDuration.add(res.timings.duration);
  return ok;
}

// ---------------------------------------------------------------------------
// Scenario: GET /health  (baseline sanity check — cheap, always passes)
// ---------------------------------------------------------------------------
function scenarioHealth() {
  const res = http.get(`${BASE_URL}/health`, { tags: { scenario: "health" } });
  check(res, {
    "health: status is 200": (r) => r.status === 200,
  });
}

// ---------------------------------------------------------------------------
// Default function — each VU executes this in a loop
// ---------------------------------------------------------------------------
export default function () {
  // Weight the scenarios: 70 % verify (heavy read), 20 % activate, 10 % health
  const roll = Math.random();

  if (roll < 0.70) {
    group("verify", scenarioVerify);
  } else if (roll < 0.90) {
    group("activate", scenarioActivate);
  } else {
    group("health", scenarioHealth);
  }

  // Brief think-time between requests to emulate realistic user pacing.
  sleep(Math.random() * 0.5 + 0.1);
}

// ---------------------------------------------------------------------------
// Setup — called once before VUs start; confirms the backend is reachable.
// ---------------------------------------------------------------------------
export function setup() {
  const res = http.get(`${BASE_URL}/health`);
  if (res.status !== 200) {
    // Throwing in setup aborts the whole run before any VU starts.
    throw new Error(
      `[setup] Backend not reachable at ${BASE_URL}/health (got ${res.status}). Aborting.`,
    );
  }
  console.log(
    `[setup] Backend healthy at ${BASE_URL} (profile=${PROFILE}, brand=${BRAND_ADDRESS}, batch=${BATCH_ID}, unit=${UNIT_ID}, seeded serials=${SEED_SERIALS.length})`,
  );
}

// ---------------------------------------------------------------------------
// Teardown — called once after all VUs finish.
// ---------------------------------------------------------------------------
export function teardown(data) {
  console.log("[teardown] Load test complete.");
}
