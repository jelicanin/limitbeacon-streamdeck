import { normalizeConnectionSettings, type ConnectionSettings } from "./settings.js";

export type { ConnectionSettings };

export function readConnectionSettings(
  raw: unknown,
  previous: ConnectionSettings,
): { settings: ConnectionSettings; valid: boolean } {
  try {
    return { settings: normalizeConnectionSettings(raw), valid: true };
  } catch {
    return { settings: previous, valid: false };
  }
}
