import { formatPercent, severity } from "../render/usage-style.js";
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
import type { TokenUsageSnapshot } from "../domain/token-usage.js";
import type { UsageSnapshot } from "../domain/usage.js";
import { resetCreditsFor, type UsageCollection } from "../domain/limit-groups.js";
import { CodexLocatorError } from "../platform/codex-locator.js";
import { getSystemLocale } from "../platform/system-locale.js";
import { CodexProviderError } from "../providers/codex-app-server-provider.js";
import {
  renderSpecializedDial,
  renderSpecializedDialTransition,
  type SpecializedCard,
  type SpecializedDialViewModel,
} from "../render/specialized-dial-renderer.js";
import {
  sameUsageContext,
  type TokenUsageServiceState,
  type UsageService,
  type UsageServiceState,
} from "../services/usage-service.js";

import {
  accountReading,
  InspectorConnection,
  isInspectorRefreshCommand,
  type InspectorSender,
} from "../ui/inspector-connection.js";

export type SpecializedDialKind = "daily" | "credits" | "activity";

type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

type Service = Pick<
  UsageService,
  "subscribe" | "subscribeTokenUsage" | "refresh" | "refreshTokenUsage"
>;

type SpecializedSettings = {
  activeIndex: number;
  summary: boolean;
};

export type SpecializedDialTarget = DialTarget;

type DialCard = SpecializedCard & { id: string };

type Reading =
  | ({ kind: "credits" } & UsageServiceState)
  | ({ kind: "daily" | "activity" } & TokenUsageServiceState);

const specialized: DialBehavior<Reading, SpecializedSettings> = {
  render: (state, settings) => renderSpecializedDial(toViewModel(state, settings)),
  samePages(previous, next, settings) {
    if (previous.kind !== next.kind) return false;
    if (previous.kind === "credits" && next.kind === "credits") {
      if (!sameUsageContext(previous, next)) return false;
    }
    if (previous.kind !== "credits" && previous.snapshot === next.snapshot) return true;
    const from = toViewModel(previous, settings);
    const to = toViewModel(next, settings);
    if (from.type !== "cards" || to.type !== "cards" || from.cards.length !== to.cards.length) return false;
    return from.cards.every((card, index) => card.id === to.cards[index]?.id);
  },
  turn(state, settings, ticks) {
    const now = Date.now();
    const from = toViewModel(state, settings, now);
    if (from.type !== "cards" || from.cards.length < 2) return;
    const activeIndex = normalizeIndex(settings.activeIndex + ticks, from.cards.length);
    if (activeIndex === settings.activeIndex) return;
    const to = state.kind === "credits"
      ? toViewModel(state, { ...settings, activeIndex }, now)
      : { ...from, activeIndex };
    if (to.type !== "cards") return;
    return {
      settings: { ...settings, activeIndex },
      frame: (direction, progress) => renderSpecializedDialTransition(from, to, direction, progress),
    };
  },
};

export class SpecializedDialController {
  readonly #service: Service;
  readonly #inspector: InspectorConnection;
  readonly #kind: SpecializedDialKind;
  readonly #dials = new Map<string, DialSession<Reading, SpecializedSettings>>();

  constructor(service: Service, kind: SpecializedDialKind) {
    this.#service = service;
    this.#inspector = new InspectorConnection((subscriber, id) => kind === "credits"
      ? service.subscribe(state => {
          const index = this.#dials.get(id)?.confirmedSettings.activeIndex ?? 0;
          subscriber(creditView(state, index).reading);
        })
      : service.subscribeTokenUsage(subscriber));
    this.#kind = kind;
  }

  appear(target: SpecializedDialTarget, rawSettings: unknown): void {
    this.disappear(target.id);
    const kind = this.#kind;
    const session = new DialSession<Reading, SpecializedSettings>(
      target, normalizeSettings(rawSettings), { kind, status: "idle", snapshot: null, error: null },
      specialized, receive => kind === "credits"
        ? this.#service.subscribe(state => receive({ ...state, kind }))
        : this.#service.subscribeTokenUsage(state => receive({ ...state, kind })),
    );
    this.#dials.set(target.id, session);
    this.#updateCreditSelection(target.id);
  }

  disappear(id: string): void {
    this.#dials.get(id)?.close();
    this.#dials.delete(id);
  }

  settingsChanged(id: string, rawSettings: unknown): void {
    this.#dials.get(id)?.settingsChanged(normalizeSettings(rawSettings));
    this.#updateCreditSelection(id);
  }

  #updateCreditSelection(id: string): void {
    const dial = this.#dials.get(id);
    if (dial?.state.kind === "credits") {
      this.#inspector.update(id, creditView(dial.state, dial.confirmedSettings.activeIndex).reading);
    }
  }

  inspectorAppeared(id: string, send: InspectorSender): void {
    this.#inspector.appear(id, send);
  }

  inspectorDisappeared(id: string): void {
    this.#inspector.disappear(id);
  }

  async rotate(id: string, ticks: number): Promise<void> {
    const dial = this.#dials.get(id);
    if (!dial) return;
    await dial.rotate(ticks);
    if (this.#dials.get(id) === dial) this.#updateCreditSelection(id);
  }

  async touch(id: string): Promise<void> {
    const dial = this.#dials.get(id);
    if (dial && this.#kind === "daily") {
      await dial.touch({ summary: !dial.settings.summary, activeIndex: 0 });
    }
  }

  async press(id: string): Promise<void> {
    const dial = this.#dials.get(id);
    if (!dial) return;
    await dial.press(renderSpecializedDial({ type: "message", tone: "loading", title: "Refreshing" }), async () => {
      if (this.#kind !== "credits") return this.#service.refreshTokenUsage();
      try {
        await this.#service.refresh();
      } catch (error) {
        // A rejected quota can still supply fresh account data for the visible card.
        const state = dial.state;
        if (state.kind !== "credits" || state.error !== error) throw error;
        const { reading } = creditView(state, dial.confirmedSettings.activeIndex);
        if (reading.status !== "ready") throw error;
      }
    });
  }
}

class SpecializedDialAction extends SingletonAction {
  constructor(
    private readonly controller: SpecializedDialController,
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

@action({ UUID: "com.jelicanin.limitbeacon.daily-tokens" })
export class DailyTokensAction extends SpecializedDialAction {}

@action({ UUID: "com.jelicanin.limitbeacon.credits-spend" })
export class CreditsSpendAction extends SpecializedDialAction {}

@action({ UUID: "com.jelicanin.limitbeacon.activity-stats" })
export class ActivityStatsAction extends SpecializedDialAction {}

function visibleDays(snapshot: TokenUsageSnapshot) {
  // The newest returned date anchors coverage, even for stale snapshots. Missing
  // dates remain unknown: do not extend the period or average in invented zeroes.
  const newest = [...snapshot.daily].sort((a, b) => b.startDate.localeCompare(a.startDate));
  const end = newest[0];
  if (end === undefined) return [];
  const cutoff = Date.parse(`${end.startDate}T00:00:00Z`) - 6 * 86_400_000;
  return newest.filter((bucket) => Date.parse(`${bucket.startDate}T00:00:00Z`) >= cutoff);
}

export function buildDailyCards(
  snapshot: TokenUsageSnapshot,
  summary: boolean,
  now = new Date(),
): DialCard[] {
  const newestSeven = visibleDays(snapshot);
  if (newestSeven.length === 0) return [];
  if (summary) {
    const complete = newestSeven.length === 7;
    const coverage = complete ? "TOKENS" : `${newestSeven.length} OF 7 DAYS`;
    const total = newestSeven.reduce((sum, bucket) => sum + bucket.tokens, 0);
    const cards: DialCard[] = [
      statCard("total", complete ? "7D TOTAL" : "REPORTED TOTAL", compactNumber(total), coverage),
      statCard("average", complete ? "DAILY AVG" : "REPORTED AVG", compactNumber(Math.round(total / newestSeven.length)), coverage),
    ];
    if (snapshot.summary.peakDailyTokens !== null) {
      cards.push(statCard("peak", "ACCOUNT PEAK", compactNumber(snapshot.summary.peakDailyTokens), "TOKENS"));
    }
    return cards;
  }

  const chronological = [...newestSeven].reverse();
  const peak = Math.max(...chronological.map((bucket) => bucket.tokens), 1);
  const bars = chronological.map((bucket) => Math.round((bucket.tokens / peak) * 100));
  const today = localDateKey(now);
  return newestSeven.map((bucket, index) => ({
    id: bucket.startDate,
    kind: "daily",
    label: bucket.startDate === today ? "TODAY" : "DAILY TOKENS",
    value: compactNumber(bucket.tokens),
    detail: formatBucketDate(bucket.startDate),
    bars,
    activeBar: newestSeven.length - 1 - index,
  }));
}

type CreditCard = SpecializedCard & { id: "balance" | "spend" | "reset" | "blocked" | "reached" };

export function buildCreditsCards(snapshot: UsageSnapshot | null, collection?: UsageCollection): CreditCard[] {
  const health = snapshot?.accountHealth;
  const cards: CreditCard[] = [];
  if (health?.credits != null) {
    const value = health.credits.unlimited
      ? "UNLIMITED"
      : health.credits.balance ?? (health.credits.hasCredits ? "AVAILABLE" : "NONE");
    cards.push(statCard("balance", "CREDIT BALANCE", value, "CODEX CREDITS"));
  }
  if (health?.individualLimit != null) {
    const limit = health.individualLimit;
    cards.push({
      id: "spend", kind: "meter",
      label: "SPEND LEFT",
      value: formatPercent(limit.remainingPercent),
      detail: `${limit.used} / ${limit.limit}`,
      percent: limit.remainingPercent,
      tone: severity(limit.remainingPercent),
    });
  }
  const reset = resetCreditsFor(snapshot, collection);
  if (reset !== null) {
    cards.push(statCard("reset", "RESET CREDITS", String(reset), "AVAILABLE"));
  }
  if (collection?.ordinaryUsageAllowed === false || health?.ordinaryUsageAllowed === false) {
    cards.unshift({ id: "blocked", kind: "stat", label: "ACCOUNT STATUS", value: "USAGE BLOCKED", detail: "CHECK CODEX", tone: "critical" });
  } else if (health?.spendControlReached === true || health?.rateLimitReachedType != null) {
    cards.push({ id: "reached", kind: "stat", label: "ACCOUNT STATUS", value: "LIMIT REACHED", detail: "CHECK CODEX", tone: "critical" });
  }
  return cards;
}

function creditView(state: UsageServiceState, index: number) {
  const cards = buildCreditsCards(state.snapshot, state.collection);
  const activeIndex = normalizeIndex(index, cards.length);
  const id = cards[activeIndex]?.id;
  const reading = id === "blocked" || id === "reset" ? accountReading(state, id) : state;
  return { cards, activeIndex, reading };
}

export function buildActivityCards(snapshot: TokenUsageSnapshot): DialCard[] {
  const summary = snapshot.summary;
  const cards: DialCard[] = [];
  if (summary.lifetimeTokens !== null) cards.push(statCard("lifetime", "LIFETIME TOKENS", compactNumber(summary.lifetimeTokens), "ALL TIME"));
  if (summary.peakDailyTokens !== null) cards.push(statCard("peak", "PEAK DAY", compactNumber(summary.peakDailyTokens), "TOKENS"));
  if (summary.currentStreakDays !== null) cards.push(statCard("current-streak", "CURRENT STREAK", `${summary.currentStreakDays}d`, "DAYS"));
  if (summary.longestStreakDays !== null) cards.push(statCard("longest-streak", "LONGEST STREAK", `${summary.longestStreakDays}d`, "DAYS"));
  if (summary.longestRunningTurnSec !== null) cards.push(statCard("longest-turn", "LONGEST TURN", compactDuration(summary.longestRunningTurnSec), "DURATION"));
  return cards;
}

function toViewModel(
  state: Reading,
  settings: SpecializedSettings,
  now = Date.now(),
): SpecializedDialViewModel<DialCard> {
  if (state.kind === "credits") {
    const { cards, activeIndex, reading } = creditView(state, settings.activeIndex);
    if (cards.length) return {
      type: "cards", activeIndex, cards,
      stale: reading.status === "stale",
      ...(reading.snapshot ? { staleAge: staleAge(reading.snapshot.capturedAt, now) } : {}),
    };
    if (state.snapshot) return { type: "message", tone: "empty", title: "Not available" };
  } else if (state.snapshot !== null) {
    const cards = state.kind === "daily"
      ? buildDailyCards(state.snapshot, settings.summary, new Date(now))
      : buildActivityCards(state.snapshot);
    if (cards.length === 0) return { type: "message", tone: "empty", title: "Not available" };
    const activeIndex = normalizeIndex(settings.activeIndex, cards.length);
    return {
      type: "cards",
      activeIndex,
      stale: state.status === "stale" || state.snapshot.stale,
      staleAge: staleAge(state.snapshot.capturedAt, now),
      cards,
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

function statCard<Id extends string>(id: Id, label: string, value: string, detail: string): SpecializedCard & { id: Id } {
  return { id, kind: "stat", label, value, detail, tone: "healthy" };
}

function normalizeSettings(value: unknown): SpecializedSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { activeIndex: 0, summary: false };
  }
  const record = value as Record<string, unknown>;
  return {
    activeIndex: Number.isSafeInteger(record.activeIndex) ? Number(record.activeIndex) : 0,
    summary: record.summary === true,
  };
}

function compactNumber(value: number): string {
  if (value >= 1_000_000_000) return `${trimDecimal(value / 1_000_000_000)}B`;
  if (value >= 1_000_000) return `${trimDecimal(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trimDecimal(value / 1_000)}K`;
  return String(value);
}

function trimDecimal(value: number): string {
  return value.toFixed(value >= 100 ? 1 : value >= 10 ? 1 : 2).replace(/\.0+$/u, "").replace(/(\.\d*[1-9])0+$/u, "$1");
}

function compactDuration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  if (days > 0) {
    const hours = Math.floor((seconds % 86_400) / 3_600);
    return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
  }
  const hours = Math.floor(seconds / 3_600);
  if (hours > 0) {
    const minutes = Math.floor((seconds % 3_600) / 60);
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes === 0) return `${remainingSeconds}s`;
  if (remainingSeconds === 0) return `${minutes}m`;
  return `${minutes}m ${remainingSeconds}s`;
}

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatBucketDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return value;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Intl.DateTimeFormat(getSystemLocale(), {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  }).format(new Date(year, month - 1, day));
}
