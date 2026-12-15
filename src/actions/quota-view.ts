import { severity } from "../render/usage-style.js";
import { resetCountdown, windowDuration } from "../domain/quota-time.js";
import type { KeySettings, QuotaSelection } from "../domain/settings.js";
import type { UsageWindow } from "../domain/usage.js";
import { CodexLocatorError } from "../platform/codex-locator.js";
import { getSystemLocale } from "../platform/system-locale.js";
import { CodexProviderError } from "../providers/codex-app-server-provider.js";
import type { KeyViewModel } from "../render/key-renderer.js";
import type { NeoViewModel } from "../render/neo-renderer.js";
import { staleText } from "../render/svg-text.js";
import { staleAge } from "../render/stale-age.js";
import { isUsageBlocked, selectUsageGroup, type UsageServiceState } from "../services/usage-service.js";

type QuotaView =
  | { type: "usage"; window: UsageWindow; stale: boolean; capturedAt: number }
  | { type: "blocked"; staleSince: number | undefined }
  | { type: "group-unavailable" | "window-unavailable" | "usage-unavailable" }
  | { type: "starting" | "codex-missing" | "sign-in-required" | "incompatible" | "error" };

export function visibleGroupLabel(group: UsageServiceState, selectedId: string): string | undefined {
  if (selectedId === "" && group.collection?.defaultGroupId === "codex" && group.collection.groups.length <= 1) {
    return undefined;
  }
  return group.groupLabel;
}

// Keep the selected group for inspector status. Only the display model goes to the renderer.
export function keyQuota(state: UsageServiceState, settings: KeySettings, now = Date.now()) {
  const { group, view } = selectQuota(state, settings);
  return { group, model: keyViewModel(view, settings, now, visibleGroupLabel(group, settings.limitGroupId)) };
}

export function neoQuota(state: UsageServiceState, selection: QuotaSelection, now = Date.now()) {
  const { group, view } = selectQuota(state, selection);
  return { group, model: neoViewModel(view, now, group.groupLabel) };
}

function selectQuota(state: UsageServiceState, selection: QuotaSelection) {
  const group = selectUsageGroup(state, selection.limitGroupId);
  return { group, view: selectWindow(group, selection) };
}

export function staleDenialSince(state: UsageServiceState): number | undefined {
  const denial = state.collection?.denial;
  return denial?.stale ? denial.capturedAt : undefined;
}

function blockedHint(view: Extract<QuotaView, { type: "blocked" }>, now: number): string {
  return view.staleSince === undefined ? "Check Codex" : staleText(staleAge(view.staleSince, now));
}

function selectWindow(group: UsageServiceState, selection: QuotaSelection): QuotaView {
  if (isUsageBlocked(group)) return { type: "blocked", staleSince: staleDenialSince(group) };
  if (group.groupUnavailable) return { type: "group-unavailable" };
  const { snapshot, error } = group;
  if (!snapshot) {
    if (group.status === "idle" || group.status === "loading") return { type: "starting" };
    if (error instanceof CodexLocatorError) return { type: "codex-missing" };
    if (error instanceof CodexProviderError) {
      if (error.code === "SIGN_IN_REQUIRED") return { type: "sign-in-required" };
      if (error.code === "CODEX_INCOMPATIBLE") return { type: "incompatible" };
    }
    return { type: "error" };
  }

  const { fiveHour: primary, weekly: secondary } = snapshot;
  const window = selection.window === "primary" ? primary
    : selection.window === "secondary" ? secondary : primary ?? secondary;
  if (window === null) {
    return { type: selection.window === "automatic" ? "usage-unavailable" : "window-unavailable" };
  }
  return {
    type: "usage",
    window,
    stale: group.status === "stale" || snapshot.stale,
    capturedAt: snapshot.capturedAt,
  };
}

const messages = {
  blocked: { title: "Usage blocked", tone: "error" },
  "group-unavailable": { title: "Group unavailable", tone: "error", hint: "Choose a group" },
  "window-unavailable": { title: "Window unavailable", tone: "setup", hint: "Choose a window" },
  "usage-unavailable": { title: "Usage unavailable", tone: "setup", hint: "Choose a window" },
  starting: { title: "Codex is starting", tone: "loading", hint: "Please wait" },
  "codex-missing": { title: "Install Codex", tone: "setup", hint: "Open setup" },
  "sign-in-required": { title: "Sign in to Codex", tone: "setup", hint: "Then press retry" },
  incompatible: { title: "Codex changed", tone: "error", hint: "Open support" },
  error: { title: "Could not refresh", tone: "error", hint: "Press to retry" },
} as const;

function keyViewModel(view: QuotaView, settings: KeySettings, now: number, groupLabel?: string): KeyViewModel {
  if (view.type === "blocked") return { type: "message", ...messages.blocked, hint: blockedHint(view, now) };
  if (view.type !== "usage") return { type: "message", ...messages[view.type] };
  const { window } = view;
  return {
    type: "usage",
    basis: settings.basis,
    displayStyle: settings.displayStyle,
    stale: view.stale,
    staleAge: staleAge(view.capturedAt, now),
    ...(groupLabel !== undefined ? { groupLabel } : {}),
    window: {
      label: windowDuration(window.durationMinutes)?.toUpperCase() ?? "LIMIT",
      percent: settings.basis === "remaining" ? window.remainingPercent : window.usedPercent,
      reset: resetLabel(window.resetsAt, settings.resetStyle, now),
      severity: severity(window.remainingPercent, settings.warningThreshold, settings.criticalThreshold),
    },
  };
}

function neoViewModel(view: QuotaView, now: number, groupLabel?: string): NeoViewModel {
  if (view.type !== "usage") {
    const title = view.type === "incompatible" ? "Update Codex connection" : messages[view.type].title;
    const detail = view.type === "blocked" ? blockedHint(view, now)
      : view.type === "group-unavailable" ? "Choose a group in settings"
      : view.type === "window-unavailable" || view.type === "usage-unavailable" ? "Choose a window in settings"
      : "Open LimitBeacon settings";
    return { type: "message", title, detail };
  }
  return {
    type: "usage",
    groupLabel: groupLabel ?? "Codex",
    stale: view.stale,
    staleAge: staleAge(view.capturedAt, now),
    duration: windowDuration(view.window.durationMinutes)?.toUpperCase() ?? "LIMIT",
    remaining: view.window.remainingPercent,
    severity: severity(view.window.remainingPercent),
    reset: resetCountdown(view.window.resetsAt, now) ?? "unavailable",
  };
}

function resetLabel(resetsAt: number | null, style: KeySettings["resetStyle"], now: number): string | null {
  if (resetsAt === null) return null;
  if (style === "local-time") {
    return new Intl.DateTimeFormat(getSystemLocale(), {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    }).format(new Date(resetsAt * 1000));
  }
  return resetCountdown(resetsAt, now);
}
