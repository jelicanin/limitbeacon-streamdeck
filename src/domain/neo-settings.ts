import { normalizeGroupSelection } from "./limit-groups.js";
import type { QuotaSelection } from "./settings.js";

export type NeoSettings = QuotaSelection;

export function normalizeNeoSettings(raw: unknown): NeoSettings {
  const value =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    limitGroupId: normalizeGroupSelection(value.limitGroupId),
    window:
      value.window === "primary" || value.window === "secondary"
        ? value.window
        : "automatic",
  };
}
