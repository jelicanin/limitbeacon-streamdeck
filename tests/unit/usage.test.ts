import assert from "node:assert/strict";
import test from "node:test";

import {
  mapRateLimits,
  UsageValidationError,
  type UsageErrorCode,
} from "../../src/domain/usage.js";

const capturedAt = 1_750_000_000_000;

function primary(usedPercent: unknown, overrides: Record<string, unknown> = {}) {
  return {
    usedPercent,
    windowDurationMins: 300,
    resetsAt: 1_750_000_300,
    ...overrides,
  };
}

function assertUsageError(response: unknown, code: UsageErrorCode): void {
  assert.throws(
    () => mapRateLimits(response, capturedAt),
    (error: unknown) => error instanceof UsageValidationError && error.code === code,
  );
}

test("maps valid five-hour and weekly windows", () => {
  const snapshot = mapRateLimits(
    {
      rateLimits: {
        primary: primary(25),
        secondary: {
          usedPercent: 60,
          windowDurationMins: 10_080,
          resetsAt: 1_750_604_800,
        },
        planType: "plus",
      },
    },
    capturedAt,
  );

  assert.deepEqual(snapshot, {
    capturedAt,
    fiveHour: {
      usedPercent: 25,
      remainingPercent: 75,
      durationMinutes: 300,
      resetsAt: 1_750_000_300,
    },
    weekly: {
      usedPercent: 60,
      remainingPercent: 40,
      durationMinutes: 10_080,
      resetsAt: 1_750_604_800,
    },
    planLabel: "plus",
    accountHealth: {
      ordinaryUsageAllowed: null,
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      rateLimitReachedType: null,
      resetCreditsAvailable: null,
    },
    stale: false,
  });
});

test("does not invent a weekly window", () => {
  const snapshot = mapRateLimits({ rateLimits: { primary: primary(25) } }, capturedAt);

  assert.equal(snapshot.weekly, null);
  assert.equal(snapshot.fiveHour?.usedPercent, 25);
});

test("preserves absent reset and duration values as null", () => {
  const snapshot = mapRateLimits(
    { rateLimits: { primary: { usedPercent: 10 } } },
    capturedAt,
  );

  assert.equal(snapshot.fiveHour?.resetsAt, null);
  assert.equal(snapshot.fiveHour?.durationMinutes, null);
  assert.notEqual(snapshot.fiveHour?.resetsAt, capturedAt);
});

test("keeps usage available when the reset timestamp exceeds the supported date range", () => {
  const snapshot = mapRateLimits({ rateLimits: { primary: primary(25, { resetsAt: 9e15 }) } });
  assert.equal(snapshot.fiveHour?.remainingPercent, 75);
  assert.equal(snapshot.fiveHour?.resetsAt, null);
});

test("computes remaining percentage from used percentage", () => {
  const snapshot = mapRateLimits({ rateLimits: { primary: primary(33.3) } }, capturedAt);

  assert.equal(snapshot.fiveHour?.remainingPercent, 100 - 33.3);
});

test("maps optional read-only credits and spend data", () => {
  const snapshot = mapRateLimits({
    rateLimits: {
      primary: primary(25),
      credits: { hasCredits: true, unlimited: false, balance: "12.50" },
      individualLimit: {
        limit: "100.00",
        used: "40.00",
        remainingPercent: 60,
        resetsAt: 1_750_604_800,
      },
      spendControlReached: false,
      rateLimitReachedType: null,
    },
    rateLimitResetCredits: { availableCount: 2 },
  }, capturedAt);

  assert.deepEqual(snapshot.accountHealth, {
    ordinaryUsageAllowed: null,
    credits: { hasCredits: true, unlimited: false, balance: "12.50" },
    individualLimit: {
      limit: "100.00",
      used: "40.00",
      remainingPercent: 60,
      resetsAt: 1_750_604_800,
    },
    spendControlReached: false,
    rateLimitReachedType: null,
    resetCreditsAvailable: 2,
  });
});

test("malformed optional spending fields cannot hide valid credits, quota or denial", () => {
  const snapshot = mapRateLimits({
    ordinaryUsageAllowed: false,
    rateLimits: {
      primary: primary(25),
      credits: { hasCredits: true, unlimited: false, balance: "8.00" },
      individualLimit: { limit: "50", used: "20", remainingPercent: 120, resetsAt: 123 },
      spendControlReached: "false",
      rateLimitReachedType: 3,
    },
    rateLimitResetCredits: { availableCount: 0 },
  });
  assert.equal(snapshot.fiveHour?.remainingPercent, 75);
  assert.equal(snapshot.accountHealth.ordinaryUsageAllowed, false);
  assert.equal(snapshot.accountHealth.credits?.balance, "8.00");
  assert.equal(snapshot.accountHealth.individualLimit, null);
  assert.equal(snapshot.accountHealth.spendControlReached, null);
  assert.equal(snapshot.accountHealth.rateLimitReachedType, null);
  assert.equal(snapshot.accountHealth.resetCreditsAvailable, 0);
});

for (const [name, response] of [
  ["missing response", undefined],
  ["missing rate limits", {}],
  ["missing primary window", { rateLimits: {} }],
] as const) {
  test(`rejects ${name}`, () => {
    assertUsageError(response, "MISSING_PRIMARY_USAGE");
  });
}

test("preserves an explicitly unavailable primary window instead of inventing zero usage", () => {
  const snapshot = mapRateLimits({ rateLimits: { primary: null, secondary: primary(60) } }, capturedAt);
  assert.equal(snapshot.fiveHour, null);
  assert.equal(snapshot.weekly?.usedPercent, 60);
});

for (const value of ["25", "NaN", Number.NaN, Number.POSITIVE_INFINITY, -1, 100.01]) {
  test(`rejects invalid primary usage percentage ${String(value)}`, () => {
    assertUsageError(
      { rateLimits: { primary: primary(value) } },
      "INVALID_USAGE_PERCENT",
    );
  });
}

test("rejects an invalid weekly percentage instead of hiding it", () => {
  assertUsageError(
    { rateLimits: { primary: primary(10), secondary: primary(101) } },
    "INVALID_USAGE_PERCENT",
  );
});

for (const [field, value] of [
  ["windowDurationMins", -1],
  ["windowDurationMins", "300"],
  ["resetsAt", -1],
  ["resetsAt", "soon"],
] as const) {
  test(`rejects invalid ${field}`, () => {
    assertUsageError(
      { rateLimits: { primary: primary(10, { [field]: value }) } },
      "INVALID_RATE_LIMIT_WINDOW",
    );
  });
}
