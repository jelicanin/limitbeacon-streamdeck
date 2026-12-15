import { mapGroupUsage, mapResetCreditCount, readAccountFields, UsageValidationError, type UsageSnapshot } from "./usage.js";

export type LimitGroup = {
  id: string;
  label: string;
  snapshot: UsageSnapshot | null;
};

export type UsageCollection = {
  /** Opaque cache identity, never a display label or diagnostic value. */
  accountId?: string | null;
  ordinaryUsageAllowed?: boolean | null;
  /** Last explicit denial, independent of quota and reset credit freshness. */
  denial?: { capturedAt: number; stale: boolean };
  /** Account-wide readings can be fresh even when every group's quota is stale. */
  resetCreditsAvailable?: number | null;
  stale?: boolean;
  capturedAt: number;
  defaultGroupId: string | null;
  groups: LimitGroup[];
};

// Only legacy collections omit the field. An explicit null invalidates any cached count.
export function resetCreditsFor(snapshot: UsageSnapshot | null, collection?: UsageCollection): number | null {
  return collection?.resetCreditsAvailable === undefined
    ? snapshot?.accountHealth.resetCreditsAvailable ?? null
    : collection.resetCreditsAvailable;
}

function accountIdentity(response: unknown): string | null {
  return isRecord(response) && typeof response.accountId === "string" && response.accountId.length > 0
    ? response.accountId : null;
}

function directGroupId(limits: unknown): string | null {
  if (!isRecord(limits)) return null;
  // Only legacy readings without an ID can implicitly identify the Codex group.
  if (!Object.hasOwn(limits, "limitId")) return "codex";
  return validGroupId(limits.limitId) ? limits.limitId : null;
}

function groupLabel(id: string, value: unknown, index: number): string {
  const name = isRecord(value) && typeof value.limitName === "string"
    ? value.limitName.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 80) : "";
  if (name && name !== id) return name;
  return id === "codex" ? "Codex" : `Limit group ${index + 1}`;
}

// Salvage only independently valid metadata when the quota itself is unusable.
export function unavailableLimits(response: unknown): UsageCollection {
  const record = isRecord(response) ? response : {};
  const id = directGroupId(record.rateLimits);
  return {
    accountId: accountIdentity(response),
    ordinaryUsageAllowed: typeof record.ordinaryUsageAllowed === "boolean" ? record.ordinaryUsageAllowed : null,
    resetCreditsAvailable: mapResetCreditCount(record.rateLimitResetCredits),
    capturedAt: Date.now(),
    defaultGroupId: id,
    groups: id === null ? [] : [{ id, label: groupLabel(id, record.rateLimits, 0), snapshot: null }],
  };
}

export function mapLimitGroups(response: unknown, capturedAt = Date.now()): UsageCollection {
  if (!isRecord(response) || (!isRecord(response.rateLimits) && !isRecord(response.rateLimitsByLimitId))) {
    throw new UsageValidationError("MISSING_PRIMARY_USAGE", "Codex response does not contain rate limits");
  }
  const accountId = accountIdentity(response);
  const account = readAccountFields(response);
  const entries = new Map<string, unknown>();
  if (isRecord(response.rateLimitsByLimitId)) {
    for (const [id, value] of Object.entries(response.rateLimitsByLimitId)) {
      if (validGroupId(id)) entries.set(id, value);
    }
  }
  const legacy = isRecord(response.rateLimits) ? response.rateLimits : null;
  const legacyId = directGroupId(legacy);
  if (legacyId !== null && !entries.has(legacyId)) entries.set(legacyId, legacy);
  const groups = [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([id, value], index) => {
    const label = groupLabel(id, value, index);
    let snapshot: UsageSnapshot | null = null;
    try {
      snapshot = mapGroupUsage(value, account, capturedAt);
    } catch (error) {
      if (!(error instanceof UsageValidationError)) throw error;
      if (id === legacyId && legacy !== value) {
        try {
          snapshot = mapGroupUsage(legacy, account, capturedAt);
        } catch (legacyError) {
          if (!(legacyError instanceof UsageValidationError)) throw legacyError;
        }
      }
    }
    return { id, label, snapshot };
  });
  if (!isRecord(response.rateLimitsByLimitId) && groups.every(group => group.snapshot === null)) {
    throw new UsageValidationError("INVALID_RATE_LIMIT_WINDOW", "Codex returned invalid rate limits");
  }
  return {
    accountId, ordinaryUsageAllowed: account.ordinaryUsageAllowed,
    resetCreditsAvailable: account.resetCreditsAvailable,
    capturedAt, groups, defaultGroupId: automaticGroupId(groups, legacyId),
  };
}

export function automaticGroupId(groups: readonly LimitGroup[], legacyId: string | null): string | null {
  const available = groups.filter(group => group.snapshot !== null);
  const preferred = available.find(group => group.id === "codex")
    ?? available.find(group => group.id === legacyId)
    ?? available[0];
  // Retain the legacy preference while waiting for same-account cached readings.
  return preferred?.id ?? legacyId ?? groups[0]?.id ?? null;
}

export function validGroupId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export function normalizeGroupSelection(value: unknown): string {
  return validGroupId(value) ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
