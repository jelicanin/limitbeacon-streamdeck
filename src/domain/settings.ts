import { normalizeGroupSelection } from "./limit-groups.js";

export type QuotaSelection = {
  limitGroupId: string;
  window: "automatic" | "primary" | "secondary";
};

export type KeySettings = QuotaSelection & {
  previewSeconds?: 3 | 5 | 10;
  basis: "remaining" | "used";
  displayStyle: "bars" | "rings";
  warningThreshold: number;
  criticalThreshold: number;
  resetStyle: "countdown" | "local-time";
};

export type ConnectionSettings = {
  refreshMinutes: number;
  codexExecutable: string;
};

export type LimitBeaconSettings = KeySettings & ConnectionSettings;

const DEFAULT_KEY_SETTINGS: KeySettings = {
  limitGroupId: "",
  window: "automatic",
  basis: "remaining",
  displayStyle: "bars",
  warningThreshold: 35,
  criticalThreshold: 15,
  resetStyle: "countdown",
};

const DEFAULT_SETTINGS: LimitBeaconSettings = {
  ...DEFAULT_KEY_SETTINGS,
  refreshMinutes: 5,
  codexExecutable: "",
};

type UnknownSettings = Record<string, unknown>;

function valueOrDefault(
  settings: UnknownSettings,
  field: keyof LimitBeaconSettings,
): unknown {
  return Object.hasOwn(settings, field) ? settings[field] : DEFAULT_SETTINGS[field];
}

function readPercentage(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new RangeError(`${field} must be a finite number between 0 and 100`);
  }
  return value;
}

function settingsRecord(raw: unknown): UnknownSettings {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("settings must be an object");
  }

  return raw as UnknownSettings;
}

export function normalizeSettings(raw: unknown): LimitBeaconSettings {
  return { ...normalizeKeySettings(raw), ...normalizeConnectionSettings(raw) };
}

export function normalizeConnectionSettings(raw: unknown): ConnectionSettings {
  const settings = settingsRecord(raw);
  const refreshMinutes = valueOrDefault(settings, "refreshMinutes");
  if (
    typeof refreshMinutes !== "number" ||
    !Number.isInteger(refreshMinutes) ||
    refreshMinutes < 1 ||
    refreshMinutes > 60
  ) {
    throw new RangeError("refreshMinutes must be an integer between 1 and 60");
  }

  const codexExecutable = valueOrDefault(settings, "codexExecutable");
  if (typeof codexExecutable !== "string") {
    throw new TypeError("codexExecutable must be a string");
  }

  return { refreshMinutes, codexExecutable };
}

export function normalizeKeySettings(raw: unknown): KeySettings {
  const { settings, error } = readStoredKeySettings(raw);
  if (error) throw error;
  return settings;
}

// A saved profile must remain editable even if part of it is no longer valid.
export function readStoredKeySettings(raw: unknown): { settings: KeySettings; error: Error | null } {
  let input: UnknownSettings;
  try {
    input = settingsRecord(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { settings: { ...DEFAULT_KEY_SETTINGS }, error };
  }

  let error: Error | null = null;
  function choice<K extends "window" | "basis" | "displayStyle" | "resetStyle">(
    field: K, options: KeySettings[K][],
  ): KeySettings[K] {
    const value = valueOrDefault(input, field);
    const match = options.find(option => option === value);
    if (match !== undefined) return match;
    error ??= new TypeError(`Invalid ${field}`);
    return DEFAULT_SETTINGS[field];
  }

  const window = choice("window", ["automatic", "primary", "secondary"]);
  const preview = input.previewSeconds;
  const previewSeconds = preview === 3 || preview === 5 || preview === 10 ? preview : undefined;
  if (preview !== undefined && previewSeconds === undefined) {
    error ??= new TypeError("Preview duration must be 3, 5 or 10 seconds");
  }
  const basis = choice("basis", ["remaining", "used"]);
  const displayStyle = choice("displayStyle", ["bars", "rings"]);
  const resetStyle = choice("resetStyle", ["countdown", "local-time"]);
  let warningThreshold: number;
  let criticalThreshold: number;
  try {
    warningThreshold = readPercentage(valueOrDefault(input, "warningThreshold"), "warningThreshold");
    criticalThreshold = readPercentage(valueOrDefault(input, "criticalThreshold"), "criticalThreshold");
    if (criticalThreshold > warningThreshold) {
      throw new RangeError("criticalThreshold must be less than or equal to warningThreshold");
    }
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    error ??= cause;
    warningThreshold = DEFAULT_SETTINGS.warningThreshold;
    criticalThreshold = DEFAULT_SETTINGS.criticalThreshold;
  }

  return {
    settings: {
      limitGroupId: normalizeGroupSelection(input.limitGroupId),
      ...(window === "primary" && previewSeconds !== undefined ? { previewSeconds } : {}),
      window, basis, displayStyle, warningThreshold, criticalThreshold, resetStyle,
    },
    error,
  };
}
