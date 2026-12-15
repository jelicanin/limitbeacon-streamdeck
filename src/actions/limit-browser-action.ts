import { severity } from "../render/usage-style.js";
import { resetCountdown, windowDuration } from "../domain/quota-time.js";
import type { UsageWindow } from "../domain/usage.js";
import { staleAge } from "../render/stale-age.js";
import {
  action,
  type DidReceiveSettingsEvent,
  type DialDownEvent,
  type DialRotateEvent,
  type PropertyInspectorDidAppearEvent,
  type PropertyInspectorDidDisappearEvent,
  type SendToPluginEvent,
  SingletonAction,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { DialSession, normalizeIndex, type DialBehavior, type DialTarget } from "./dial-session.js";
import { normalizeDialSettings, type DialSettings } from "../domain/dial-settings.js";
import { isUsageBlocked, sameUsageContext, selectUsageGroup } from "../services/usage-service.js";
import { staleDenialSince, visibleGroupLabel } from "./quota-view.js";
import { CodexProviderError } from "../providers/codex-app-server-provider.js";
import { CodexLocatorError } from "../platform/codex-locator.js";
import {
  renderDial,
  renderDialTransition,
  type DialUsageRow,
  type DialViewModel,
} from "../render/dial-renderer.js";
import type {
  UsageService,
  UsageServiceState,
} from "../services/usage-service.js";

import {
  InspectorConnection,
  quotaReading,
  isInspectorRefreshCommand,
  type InspectorSender,
} from "../ui/inspector-connection.js";

type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

type Service = Pick<UsageService, "subscribe" | "refresh">;

export type { DialTarget };

const limits: DialBehavior<UsageServiceState, DialSettings> = {
  render: (state, settings) => renderDial(toViewModel(state, settings)),
  samePages: (previous, next, settings) => sameWindows(previous, next, settings.limitGroupId),
  turn(state, settings, ticks) {
    const now = Date.now();
    const from = toViewModel(state, settings, now);
    if (from.type !== "usage") return;
    const count = from.windows.length;
    let next: DialSettings;
    if (count === 1) {
      if (ticks % 2 === 0) return;
      next = toggleBasis(settings);
    } else {
      const activeIndex = normalizeIndex(settings.activeIndex + ticks, count);
      if (activeIndex === settings.activeIndex) return;
      next = { ...settings, activeIndex };
    }
    const to = toViewModel(state, next, now);
    if (to.type !== "usage") return;
    return {
      settings: next,
      frame: (direction, progress) => renderDialTransition(from, to, direction, progress),
    };
  },
};

function toggleBasis(settings: DialSettings): DialSettings {
  return { ...settings, basis: settings.basis === "remaining" ? "used" : "remaining" };
}

export class LimitBrowserController {
  readonly #service: Service;
  readonly #inspector: InspectorConnection;
  readonly #dials = new Map<string, DialSession<UsageServiceState, DialSettings>>();

  constructor(service: Service) {
    this.#service = service;
    this.#inspector = new InspectorConnection((subscriber, id) => service.subscribe(state => {
      // The inspector can receive a new account before a reappearing dial does.
      const dial = this.#dials.get(id);
      subscriber(quotaReading(dial ? selectUsageGroup(state, dial.settings.limitGroupId) : state));
    }));
  }

  appear(target: DialTarget, rawSettings: unknown): void {
    this.disappear(target.id);
    const session = new DialSession<UsageServiceState, DialSettings>(
      target, normalizeDialSettings(rawSettings), { status: "idle", snapshot: null, error: null },
      limits, receive => this.#service.subscribe(receive),
    );
    this.#dials.set(target.id, session);
    this.#updateInspectorSelection(target.id, session);
  }

  disappear(id: string): void {
    this.#dials.get(id)?.close();
    this.#dials.delete(id);
  }

  settingsChanged(id: string, rawSettings: unknown): void {
    const dial = this.#dials.get(id);
    if (!dial) return;
    dial.settingsChanged(normalizeDialSettings(rawSettings));
    this.#updateInspectorSelection(id, dial);
  }

  #updateInspectorSelection(id: string, dial: DialSession<UsageServiceState, DialSettings>): void {
    this.#inspector.update(id, quotaReading(selectUsageGroup(dial.state, dial.settings.limitGroupId)));
  }

  inspectorAppeared(id: string, send: InspectorSender): void {
    this.#inspector.appear(id, send);
  }

  inspectorDisappeared(id: string): void {
    this.#inspector.disappear(id);
  }

  async rotate(id: string, ticks: number): Promise<void> {
    await this.#dials.get(id)?.rotate(ticks);
  }

  async touch(id: string): Promise<void> {
    const dial = this.#dials.get(id);
    if (dial) await dial.touch(toggleBasis(dial.settings));
  }

  async press(id: string): Promise<void> {
    await this.#dials.get(id)?.press(
      renderDial({ type: "message", tone: "loading", title: "Refreshing" }),
      () => this.#service.refresh(),
    );
  }
}

@action({ UUID: "com.jelicanin.limitbeacon.limit-browser" })
export class LimitBrowserAction extends SingletonAction {
  constructor(
    private readonly controller: LimitBrowserController,
    private readonly sendToPropertyInspector: InspectorSender = async () => {},
  ) {
    super();
  }

  override onWillAppear(event: WillAppearEvent): void {
    if (event.action.isDial()) this.controller.appear(event.action, event.payload.settings);
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    this.controller.disappear(event.action.id);
  }

  override onDidReceiveSettings(event: DidReceiveSettingsEvent): void {
    this.controller.settingsChanged(event.action.id, event.payload.settings);
  }

  override onPropertyInspectorDidAppear(event: PropertyInspectorDidAppearEvent): void {
    this.controller.inspectorAppeared(event.action.id, this.sendToPropertyInspector);
  }

  override onPropertyInspectorDidDisappear(event: PropertyInspectorDidDisappearEvent): void {
    this.controller.inspectorDisappeared(event.action.id);
  }

  override async onSendToPlugin(event: SendToPluginEvent<JsonValue, JsonObject>): Promise<void> {
    if (isInspectorRefreshCommand(event.payload)) await this.controller.press(event.action.id);
  }

  override async onDialRotate(event: DialRotateEvent): Promise<void> {
    await this.controller.rotate(event.action.id, event.payload.ticks);
  }

  override async onDialDown(event: DialDownEvent): Promise<void> {
    await this.controller.press(event.action.id);
  }

  override async onTouchTap(event: TouchTapEvent): Promise<void> {
    await this.controller.touch(event.action.id);
  }
}

function toViewModel(state: UsageServiceState, settings: DialSettings, now = Date.now()): DialViewModel {
  state = selectUsageGroup(state, settings.limitGroupId);
  if (isUsageBlocked(state)) {
    const since = staleDenialSince(state);
    return {
      type: "message", tone: "error", title: "Usage blocked",
      ...(since === undefined ? {} : { staleAge: staleAge(since, now) }),
    };
  }
  if (state.groupUnavailable) return { type: "message", tone: "error", title: "Group unavailable" };
  if (state.snapshot !== null) {
    const windows = [
      ...(state.snapshot.fiveHour === null ? [] : [windowViewModel("PRIMARY", state.snapshot.fiveHour, settings.basis, now)]),
      ...(state.snapshot.weekly === null
        ? []
        : [windowViewModel("SECONDARY", state.snapshot.weekly, settings.basis, now)]),
    ];
    if (windows.length === 0) return { type: "message", tone: "setup", title: "Usage unavailable" };
    const groupLabel = visibleGroupLabel(state, settings.limitGroupId);
    return {
      type: "usage",
      ...(groupLabel !== undefined ? { groupLabel } : {}),
      basis: settings.basis,
      displayStyle: settings.displayStyle,
      activeIndex: normalizeIndex(settings.activeIndex, windows.length),
      stale: state.status === "stale" || state.snapshot.stale,
      staleAge: staleAge(state.snapshot.capturedAt, now),
      windows,
    };
  }

  if (state.status === "idle" || state.status === "loading") {
    return { type: "message", tone: "loading", title: "Starting" };
  }
  if (state.error instanceof CodexLocatorError) {
    return { type: "message", tone: "setup", title: "Install Codex" };
  }
  if (state.error instanceof CodexProviderError && state.error.code === "SIGN_IN_REQUIRED") {
    return { type: "message", tone: "setup", title: "Sign in to Codex" };
  }
  return { type: "message", tone: "error", title: "Press to retry" };
}

function windowViewModel(
  fallbackLabel: string,
  window: UsageWindow,
  basis: DialSettings["basis"],
  now: number,
): DialUsageRow {
  const remaining = window.remainingPercent;
  return {
    label: windowDuration(window.durationMinutes)?.toUpperCase() ?? fallbackLabel,
    percent: basis === "remaining" ? remaining : window.usedPercent,
    reset: resetCountdown(window.resetsAt, now),
    severity: severity(remaining),
  };
}

function sameWindows(previous: UsageServiceState, next: UsageServiceState, groupId: string): boolean {
  if (previous === next) return true;
  if (!sameUsageContext(previous, next, groupId)) return false;
  const before = selectUsageGroup(previous, groupId);
  const after = selectUsageGroup(next, groupId);
  if (!before.snapshot || !after.snapshot || isUsageBlocked(before) || isUsageBlocked(after)) return false;
  return (before.snapshot.fiveHour !== null) === (after.snapshot.fiveHour !== null)
    && (before.snapshot.weekly !== null) === (after.snapshot.weekly !== null);
}
