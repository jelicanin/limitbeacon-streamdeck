export type UsageWindow = {
  usedPercent: number;
  remainingPercent: number;
  durationMinutes: number | null;
  resetsAt: number | null;
};

export type AccountHealth = {
  hasInvalidMetrics?: true;
  /** Backend permission; an unavailable value does not establish recovery. */
  ordinaryUsageAllowed?: boolean | null;
  credits: {
    hasCredits: boolean;
    unlimited: boolean;
    balance: string | null;
  } | null;
  individualLimit: {
    limit: string;
    used: string;
    remainingPercent: number;
    resetsAt: number;
  } | null;
  spendControlReached: boolean | null;
  rateLimitReachedType: string | null;
  resetCreditsAvailable: number | null;
};

export type UsageSnapshot = {
  capturedAt: number;
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
  planLabel: string | null;
  accountHealth: AccountHealth;
  stale: boolean;
};

export type UsageErrorCode =
  | "MISSING_PRIMARY_USAGE"
  | "INVALID_USAGE_PERCENT"
  | "INVALID_RATE_LIMIT_WINDOW";

export class UsageValidationError extends Error {
  readonly code: UsageErrorCode;

  constructor(code: UsageErrorCode, message: string) {
    super(message);
    this.name = "UsageValidationError";
    this.code = code;
  }
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPercentage(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new UsageValidationError(
      "INVALID_USAGE_PERCENT",
      "Rate-limit usage percentage must be a finite number between 0 and 100",
    );
  }
  return value;
}

function readNullableNonNegativeNumber(window: UnknownRecord, field: string): number | null {
  const value = window[field];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new UsageValidationError(
      "INVALID_RATE_LIMIT_WINDOW",
      `${field} must be a non-negative finite number or null`,
    );
  }
  return value;
}

function mapWindow(value: unknown, label: string): UsageWindow {
  if (!isRecord(value)) {
    throw new UsageValidationError(
      "INVALID_RATE_LIMIT_WINDOW",
      `${label} rate-limit window must be an object`,
    );
  }

  const usedPercent = readPercentage(value.usedPercent);
  const resetsAt = readNullableNonNegativeNumber(value, "resetsAt");
  return {
    usedPercent,
    remainingPercent: 100 - usedPercent,
    durationMinutes: readNullableNonNegativeNumber(value, "windowDurationMins"),
    resetsAt: resetsAt !== null && Number.isFinite(new Date(resetsAt * 1_000).getTime()) ? resetsAt : null,
  };
}

export function mapRateLimits(response: unknown, capturedAt = Date.now()): UsageSnapshot {
  if (!isRecord(response)) {
    throw new UsageValidationError(
      "MISSING_PRIMARY_USAGE",
      "Codex response does not contain rate limits",
    );
  }
  return mapGroupUsage(response.rateLimits, readAccountFields(response), capturedAt);
}

type AccountFields = {
  ordinaryUsageAllowed: boolean | null;
  resetCreditsAvailable: number | null;
  hasInvalidMetrics?: true;
};

export function readAccountFields(response: UnknownRecord): AccountFields {
  const ordinaryUsageAllowed = readNullableBoolean(response, "ordinaryUsageAllowed");
  const credits = response.rateLimitResetCredits;
  const resetCreditsAvailable = mapResetCreditCount(credits);
  return {
    ordinaryUsageAllowed,
    resetCreditsAvailable,
    ...(credits != null && resetCreditsAvailable === null ? { hasInvalidMetrics: true } : {}),
  };
}

export function mapGroupUsage(
  rateLimits: unknown,
  account: AccountFields,
  capturedAt: number,
): UsageSnapshot {
  if (!isRecord(rateLimits) || (rateLimits.primary !== null && !isRecord(rateLimits.primary))) {
    throw new UsageValidationError(
      "MISSING_PRIMARY_USAGE",
      "Codex response does not contain a primary rate-limit window",
    );
  }

  const secondary = rateLimits.secondary;
  return {
    capturedAt,
    fiveHour: rateLimits.primary === null ? null : mapWindow(rateLimits.primary, "primary"),
    weekly:
      secondary === undefined || secondary === null ? null : mapWindow(secondary, "weekly"),
    planLabel: typeof rateLimits.planType === "string" ? rateLimits.planType : null,
    accountHealth: mapAccountHealth(rateLimits, account),
    stale: false,
  };
}

function mapAccountHealth(rateLimits: UnknownRecord, account: AccountFields): AccountHealth {
  // Only optional metrics can fail independently. Permission and quota windows stay strict.
  let invalid = false;
  function optional<T>(read: () => T): T | null {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof UsageValidationError)) throw error;
      invalid = true;
      return null;
    }
  }

  const health: AccountHealth = {
    ...account,
    credits: rateLimits.credits == null ? null : optional(() => mapCredits(rateLimits.credits)),
    individualLimit: rateLimits.individualLimit == null ? null : optional(() => mapIndividualLimit(rateLimits.individualLimit)),
    spendControlReached: optional(() => readNullableBoolean(rateLimits, "spendControlReached")),
    rateLimitReachedType: optional(() => readNullableString(rateLimits, "rateLimitReachedType")),
  };
  if (invalid) health.hasInvalidMetrics = true;
  return health;
}

function mapCredits(value: unknown): NonNullable<AccountHealth["credits"]> {
  if (!isRecord(value) || typeof value.hasCredits !== "boolean" || typeof value.unlimited !== "boolean") {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", "credits is invalid");
  }
  const balance = value.balance;
  if (balance !== undefined && balance !== null && typeof balance !== "string") {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", "credit balance is invalid");
  }
  return { hasCredits: value.hasCredits, unlimited: value.unlimited, balance: balance ?? null };
}

function mapIndividualLimit(value: unknown): NonNullable<AccountHealth["individualLimit"]> {
  if (!isRecord(value) || typeof value.limit !== "string" || typeof value.used !== "string") {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", "individual limit is invalid");
  }
  return {
    limit: value.limit,
    used: value.used,
    remainingPercent: readPercentage(value.remainingPercent),
    resetsAt: readRequiredNonNegativeNumber(value, "resetsAt"),
  };
}

export function mapResetCreditCount(value: unknown): number | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.availableCount) || Number(value.availableCount) < 0) {
    return null;
  }
  return Number(value.availableCount);
}

function readRequiredNonNegativeNumber(record: UnknownRecord, field: string): number {
  const value = readNullableNonNegativeNumber(record, field);
  if (value === null) {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", `${field} is required`);
  }
  return value;
}

function readNullableBoolean(record: UnknownRecord, field: string): boolean | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", `${field} must be a boolean or null`);
  }
  return value;
}

function readNullableString(record: UnknownRecord, field: string): string | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", `${field} must be a string or null`);
  }
  return value;
}
