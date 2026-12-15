import type { UsageSnapshot } from "../domain/usage.js";
import { automaticGroupId, resetCreditsFor, type UsageCollection } from "../domain/limit-groups.js";
import type { TokenUsageSnapshot } from "../domain/token-usage.js";
import { InvalidRateLimitsError, type UsageProvider } from "../providers/codex-app-server-provider.js";

const DEFAULT_REFRESH_INTERVAL_MS = 5 * 60_000;
const COUNTDOWN_INTERVAL_MS = 60_000;

export type UsageServiceStatus =
  "idle" | "loading" | "ready" | "stale" | "error";

export type UsageServiceState = {
  status: UsageServiceStatus;
  snapshot: UsageSnapshot | null;
  error: Error | null;
  collection?: UsageCollection;
  groupLabel?: string;
  groupUnavailable?: boolean;
};

export type UsageSubscriber = (state: UsageServiceState) => void;

export type TokenUsageServiceState = {
  status: UsageServiceStatus;
  snapshot: TokenUsageSnapshot | null;
  error: Error | null;
};

export type TokenUsageSubscriber = (state: TokenUsageServiceState) => void;

export interface UsageServiceTimerDependencies {
  setInterval(callback: () => void, delay: number): unknown;
  clearInterval(id: unknown): void;
}

type UsageWarning = "subscriber-failed" | "invalid-account-metric";

export type UsageServiceOptions = {
  refreshIntervalMs?: number;
  timers?: UsageServiceTimerDependencies;
  onWarning?: (reason: UsageWarning) => void;
};

const defaultTimers: UsageServiceTimerDependencies = {
  setInterval: (callback, delay) => setInterval(callback, delay),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

export class UsageService {
  readonly #provider: UsageProvider;
  readonly #unsubscribeProviderUpdates: () => void;
  readonly #unsubscribeAccountUpdates: () => void;
  #refreshIntervalMs: number;
  readonly #timers: UsageServiceTimerDependencies;
  readonly #onWarning: UsageServiceOptions["onWarning"];
  readonly #subscribers = new Set<UsageSubscriber>();
  readonly #tokenSubscribers = new Set<TokenUsageSubscriber>();
  #state: UsageServiceState = { status: "idle", snapshot: null, error: null };
  #tokenState: TokenUsageServiceState = {
    status: "idle",
    snapshot: null,
    error: null,
  };
  #inFlight: Promise<UsageServiceState> | undefined;
  #refreshQueued = false;
  #usageEpoch = 0;
  // An account update clears all readings before the next identity is known.
  #denial: { accountId: string; capturedAt: number } | undefined;
  #tokenInFlight: Promise<TokenUsageServiceState> | undefined;
  #tokenEpoch = 0;
  #pollTimer: unknown;
  #countdownTimer: unknown;
  #closed = false;
  #closePromise: Promise<void> | undefined;

  constructor(provider: UsageProvider, options: UsageServiceOptions = {}) {
    this.#provider = provider;
    this.#onWarning = options.onWarning;
    this.#unsubscribeProviderUpdates =
      provider.subscribeUpdates?.(() => {
        if (this.#closed || this.#subscribers.size === 0) return;
        if (this.#inFlight !== undefined) {
          this.#refreshQueued = true;
          return;
        }
        void this.refresh().catch(() => {
          // The stale or error state has already been published.
        });
      }) ?? (() => {});
    this.#unsubscribeAccountUpdates = provider.subscribeAccountUpdates?.(() => {
      if (this.#closed) return;
      this.#usageEpoch += 1;
      this.#inFlight = undefined;
      this.#refreshQueued = false;
      this.#state = { status: "idle", snapshot: null, error: null };
      this.#invalidateTokenUsage();
      this.#notify();
      if (this.#subscribers.size > 0) void this.refresh().catch(() => {});
    }) ?? (() => {});
    this.#refreshIntervalMs =
      options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
    this.#timers = options.timers ?? defaultTimers;
    if (
      !Number.isSafeInteger(this.#refreshIntervalMs) ||
      this.#refreshIntervalMs <= 0
    ) {
      throw new RangeError("refreshIntervalMs must be a positive integer");
    }
  }

  subscribe(subscriber: UsageSubscriber): () => void {
    if (this.#closed) {
      throw new Error("UsageService is closed");
    }

    const wasInactive = this.#subscriberCount() === 0;
    this.#subscribers.add(subscriber);
    void this.#deliver(subscriber, this.#state);
    if (wasInactive) {
      this.#startTimers();
    }
    if (this.#subscribers.size === 1) {
      void this.refresh().catch(() => {
        // The current error state is delivered to subscribers by refresh().
      });
    }

    let subscribed = true;
    return () => {
      if (!subscribed) {
        return;
      }
      subscribed = false;
      this.#subscribers.delete(subscriber);
      if (this.#subscriberCount() === 0) {
        this.#stopTimers();
      }
    };
  }

  subscribeTokenUsage(subscriber: TokenUsageSubscriber): () => void {
    if (this.#closed) throw new Error("UsageService is closed");

    const wasInactive = this.#subscriberCount() === 0;
    this.#tokenSubscribers.add(subscriber);
    void this.#deliver(subscriber, this.#tokenState);
    if (wasInactive) this.#startTimers();
    if (this.#tokenSubscribers.size === 1) {
      void this.refreshTokenUsage().catch(() => {
        // The current error state is delivered to subscribers by refreshTokenUsage().
      });
    }

    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.#tokenSubscribers.delete(subscriber);
      if (this.#subscriberCount() === 0) this.#stopTimers();
    };
  }

  getState(): UsageServiceState {
    return this.#state;
  }

  getTokenUsageState(): TokenUsageServiceState {
    return this.#tokenState;
  }

  rerender(): void {
    if (!this.#closed) {
      this.#notify();
    }
  }

  setRefreshInterval(refreshIntervalMs: number): void {
    if (!Number.isSafeInteger(refreshIntervalMs) || refreshIntervalMs <= 0) {
      throw new RangeError("refreshIntervalMs must be a positive integer");
    }
    if (refreshIntervalMs === this.#refreshIntervalMs) return;
    this.#refreshIntervalMs = refreshIntervalMs;
    if (this.#subscriberCount() > 0) {
      this.#stopTimers();
      this.#startTimers();
    }
  }

  refresh(): Promise<UsageServiceState> {
    if (this.#closed) {
      return Promise.reject(new Error("UsageService is closed"));
    }
    if (this.#inFlight !== undefined) {
      return this.#inFlight;
    }
    if (this.#state.snapshot === null && this.#state.collection === undefined) {
      this.#state = { status: "loading", snapshot: null, error: null };
      this.#notify();
    }

    const epoch = this.#usageEpoch;
    const operation = Promise.resolve()
      .then(() => this.#provider.read())
      .then((incoming) => {
        if (epoch !== this.#usageEpoch) throw new Error("Account changed during usage refresh");
        this.#acceptLimits(incoming, null);
        return this.#state;
      })
      .catch((error: unknown) => {
        const normalized =
          error instanceof Error ? error : new Error("Usage refresh failed");
        if (epoch !== this.#usageEpoch) throw normalized;
        if (error instanceof InvalidRateLimitsError) {
          this.#acceptLimits(error.limits, error);
          throw error;
        }
        const previous = this.#state.snapshot;
        const collection =
          this.#state.collection === undefined
            ? undefined
            : {
                ...this.#state.collection,
                stale: true,
                ...(this.#state.collection.denial ? {
                  denial: { ...this.#state.collection.denial, stale: true },
                } : {}),
                groups: this.#state.collection.groups.map((group) => ({
                  ...group,
                  snapshot:
                    group.snapshot === null
                      ? null
                      : { ...group.snapshot, stale: true },
                })),
              };
        this.#state = {
          ...(collection === undefined ? {} : { collection }),
          ...(previous === null
            ? { status: "error", snapshot: null, error: normalized }
            : {
                status: "stale",
                snapshot: { ...previous, stale: true },
                error: normalized,
              }),
        };
        this.#notify();
        throw normalized;
      });

    this.#inFlight = operation;
    void operation.then(
      () => this.#finishRefresh(operation),
      () => this.#finishRefresh(operation),
    );
    return operation;
  }

  refreshTokenUsage(): Promise<TokenUsageServiceState> {
    if (this.#closed)
      return Promise.reject(new Error("UsageService is closed"));
    if (this.#tokenInFlight !== undefined) return this.#tokenInFlight;
    if (this.#tokenState.snapshot === null) {
      this.#tokenState = { status: "loading", snapshot: null, error: null };
      this.#notifyTokens();
    }

    const epoch = this.#tokenEpoch;
    const operation = Promise.resolve()
      .then(() => this.#provider.readTokenUsage())
      .then((snapshot) => {
        if (epoch !== this.#tokenEpoch)
          throw new Error("Account changed during token usage refresh");
        this.#tokenState = {
          status: "ready",
          snapshot: { ...snapshot, stale: false },
          error: null,
        };
        this.#notifyTokens();
        return this.#tokenState;
      })
      .catch((error: unknown) => {
        const normalized =
          error instanceof Error
            ? error
            : new Error("Token usage refresh failed");
        if (epoch !== this.#tokenEpoch) throw normalized;
        const previous = this.#tokenState.snapshot;
        this.#tokenState =
          previous === null
            ? { status: "error", snapshot: null, error: normalized }
            : {
                status: "stale",
                snapshot: { ...previous, stale: true },
                error: normalized,
              };
        this.#notifyTokens();
        throw normalized;
      });

    this.#tokenInFlight = operation;
    void operation.then(
      () => this.#finishTokenRefresh(operation),
      () => this.#finishTokenRefresh(operation),
    );
    return operation;
  }

  close(): Promise<void> {
    if (this.#closePromise !== undefined) {
      return this.#closePromise;
    }
    this.#closed = true;
    this.#denial = undefined;
    this.#unsubscribeProviderUpdates();
    this.#unsubscribeAccountUpdates();
    this.#stopTimers();
    this.#subscribers.clear();
    this.#tokenSubscribers.clear();
    this.#closePromise = this.#provider.close();
    return this.#closePromise;
  }

  #acceptLimits(incoming: UsageCollection, error: InvalidRateLimitsError | null): void {
    if (incoming.groups.some(group => group.snapshot?.accountHealth.hasInvalidMetrics)) {
      void this.#warn("invalid-account-metric");
    }
    const previous = this.#state.collection;
    const accountId = incoming.accountId ?? null;
    const previousAccountId = previous?.accountId ?? null;
    const accountChanged = accountId !== previousAccountId;
    const permission = incoming.ordinaryUsageAllowed ?? null;
    if (permission === false && accountId !== null) {
      this.#denial = { accountId, capturedAt: incoming.capturedAt };
    } else if (permission === true || this.#denial?.accountId !== accountId) {
      this.#denial = undefined;
    }
    const ordinaryUsageAllowed = this.#denial ? false : permission;
    const collection = {
      ...incoming,
      accountId,
      ordinaryUsageAllowed,
      ...(ordinaryUsageAllowed === false ? {
        denial: { capturedAt: this.#denial?.capturedAt ?? incoming.capturedAt, stale: permission !== false },
      } : {}),
      groups: incoming.groups.map((group) => {
        const old = accountChanged || accountId === null
          ? null
          : previous?.groups.find((candidate) => candidate.id === group.id)
              ?.snapshot;
        const snapshot =
          group.snapshot ?? (old == null ? null : { ...old, stale: true });
        return snapshot === null
          ? group
          : {
              ...group,
              snapshot: {
                ...snapshot,
                accountHealth: {
                  ...snapshot.accountHealth,
                  resetCreditsAvailable: resetCreditsFor(snapshot, incoming),
                  ordinaryUsageAllowed,
                },
              },
            };
      }),
    };
    // Only fall back to cached readings when no group supplied a fresh one.
    if (!incoming.groups.some(group => group.snapshot !== null)) {
      collection.defaultGroupId = automaticGroupId(collection.groups, incoming.defaultGroupId);
    }
    this.#state = selectUsageGroup(
      { status: "ready", snapshot: null, error, collection },
      "",
    );
    if (accountChanged) this.#invalidateTokenUsage();
    this.#notify();
  }

  #finishRefresh(operation: Promise<UsageServiceState>): void {
    if (this.#inFlight === operation) {
      this.#inFlight = undefined;
      if (this.#refreshQueued) {
        this.#refreshQueued = false;
        if (!this.#closed && this.#subscribers.size > 0)
          void this.refresh().catch(() => {});
      }
    }
  }

  #finishTokenRefresh(operation: Promise<TokenUsageServiceState>): void {
    if (this.#tokenInFlight === operation) this.#tokenInFlight = undefined;
  }

  #invalidateTokenUsage(): void {
    this.#tokenEpoch += 1;
    this.#tokenInFlight = undefined;
    this.#tokenState = { status: "idle", snapshot: null, error: null };
    this.#notifyTokens();
    if (!this.#closed && this.#tokenSubscribers.size > 0) {
      void this.refreshTokenUsage().catch(() => {
        // Only the current account's request may publish token state.
      });
    }
  }

  #startTimers(): void {
    this.#pollTimer = this.#timers.setInterval(() => {
      if (this.#subscribers.size > 0) {
        void this.refresh().catch(() => {
          // The stale or error state has already been published.
        });
      }
      if (this.#tokenSubscribers.size > 0) {
        void this.refreshTokenUsage().catch(() => {
          // The stale or error state has already been published.
        });
      }
    }, this.#refreshIntervalMs);
    this.#countdownTimer = this.#timers.setInterval(
      () => { this.rerender(); this.#notifyTokens(); },
      COUNTDOWN_INTERVAL_MS,
    );
  }

  #stopTimers(): void {
    if (this.#pollTimer !== undefined) {
      this.#timers.clearInterval(this.#pollTimer);
      this.#pollTimer = undefined;
    }
    if (this.#countdownTimer !== undefined) {
      this.#timers.clearInterval(this.#countdownTimer);
      this.#countdownTimer = undefined;
    }
  }

  async #warn(reason: UsageWarning): Promise<void> {
    try {
      await this.#onWarning?.(reason);
    } catch {
      // Logging must not interrupt delivery to the remaining displays.
    }
  }

  // Dispatch immediately and handle async failures without waiting for a slow display.
  async #deliver<T>(subscriber: (state: T) => unknown, state: T): Promise<void> {
    try {
      await subscriber(state);
    } catch {
      void this.#warn("subscriber-failed");
    }
  }

  #notify(): void {
    for (const subscriber of this.#subscribers) {
      void this.#deliver(subscriber, this.#state);
    }
  }

  #notifyTokens(): void {
    for (const subscriber of this.#tokenSubscribers) {
      void this.#deliver(subscriber, this.#tokenState);
    }
  }

  #subscriberCount(): number {
    return this.#subscribers.size + this.#tokenSubscribers.size;
  }
}

export function sameUsageContext(previous: UsageServiceState, next: UsageServiceState, groupId = ""): boolean {
  return previous.collection?.accountId === next.collection?.accountId
    && (groupId !== "" || previous.collection?.defaultGroupId === next.collection?.defaultGroupId);
}

export function isUsageBlocked(state: {
  snapshot: UsageSnapshot | null;
  collection?: UsageCollection | undefined;
}): boolean {
  return state.collection?.ordinaryUsageAllowed === false
    || state.snapshot?.accountHealth.ordinaryUsageAllowed === false;
}

/** Select from one shared read; never substitute another group for an explicit selection. */
export function selectUsageGroup(
  state: UsageServiceState,
  groupId: string,
): UsageServiceState {
  if (state.collection === undefined) return state;
  const group = state.collection.groups.find(
    (item) => item.id === (groupId || state.collection!.defaultGroupId),
  );
  if (group?.snapshot == null) {
    const { groupLabel: _label, ...rest } = state;
    return {
      ...rest,
      status: "error",
      snapshot: null,
      ...(group ? { groupLabel: group.label } : {}),
      // A rejected response cannot establish that a group has disappeared.
      groupUnavailable: !(state.error instanceof InvalidRateLimitsError),
    };
  }
  const stale = group.snapshot.stale;
  return {
    ...state,
    snapshot: group.snapshot,
    status: stale ? "stale" : "ready",
    groupLabel: group.label,
    groupUnavailable: false,
  };
}
