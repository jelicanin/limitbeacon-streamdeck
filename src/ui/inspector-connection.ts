import { CodexLocatorError } from "../platform/codex-locator.js";
import { CodexProviderError } from "../providers/codex-app-server-provider.js";
import { JsonlRpcTimeoutError } from "../providers/jsonl-rpc-client.js";
import type { UsageServiceState } from "../services/usage-service.js";
import type { InspectorStatusId, StaleReason } from "./inspector-model.js";

export type InspectorState = Pick<UsageServiceState, "status" | "error"> & {
  snapshot?: { capturedAt: number } | null;
  collection?: UsageServiceState["collection"];
  groupUnavailable?: boolean;
  staleReason?: StaleReason;
};
export type InspectorPayload = {
  status: InspectorStatusId;
  lastSuccessAt: number | null;
  staleReason?: StaleReason;
  limitGroups?: { id: string; label: string; available: boolean }[];
};
export type InspectorSender = (payload: InspectorPayload) => Promise<void>;
type Subscribe = (subscriber: (state: InspectorState) => void, id: string) => () => void;

export class InspectorConnection {
  readonly #subscribe: Subscribe;
  #current: { id: string; send: InspectorSender; unsubscribe: () => void } | undefined;

  constructor(subscribe: Subscribe) {
    this.#subscribe = subscribe;
  }

  appear(id: string, send: InspectorSender): void {
    this.#current?.unsubscribe();
    const current = { id, send, unsubscribe: () => {} };
    this.#current = current;
    current.unsubscribe = this.#subscribe((state) => {
      if (this.#current === current) this.update(id, state);
    }, id);
  }

  update(id: string, state: InspectorState): void {
    if (this.#current?.id !== id) return;
    void this.#current.send(inspectorConnectionPayload(state)).catch(() => {
      // An inspector can close while its last status is being sent.
    });
  }

  disappear(id: string): void {
    if (this.#current?.id !== id) return;
    this.#current.unsubscribe();
    this.#current = undefined;
  }
}

export function isInspectorRefreshCommand(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (value as Record<string, unknown>).command === "refresh";
}

export function accountReading(state: UsageServiceState, kind: "blocked" | "reset"): InspectorState {
  const source = kind === "blocked" ? state.collection?.denial : state.collection;
  if (!source) return state;
  const { stale } = source;
  return {
    status: stale ? "stale" : "ready",
    snapshot: { capturedAt: source.capturedAt },
    ...(kind === "blocked" && stale && !state.error ? { staleReason: "permission-unconfirmed" } : {}),
    error: stale ? state.error : null,
  };
}

// A denial replaces the quota on the device, but the group picker must remain usable.
export function quotaReading(state: UsageServiceState): InspectorState {
  return state.collection?.denial
    ? { ...accountReading(state, "blocked"), collection: state.collection }
    : state;
}

export function inspectorConnectionPayload(state: InspectorState): InspectorPayload {
  return { status: inspectorStatus(state), lastSuccessAt: state.snapshot?.capturedAt ?? null,
    ...(state.status === "stale" ? { staleReason: state.staleReason ?? staleReason(state.error) } : {}),
    ...(state.collection === undefined ? {} : { limitGroups: state.collection.groups.map(group => ({
      id: group.id, label: group.label, available: group.snapshot !== null,
    })) }),
  };
}

function staleReason(error: Error | null): StaleReason {
  if (error === null) return "invalid-data";
  if (error instanceof CodexLocatorError) return "codex-missing";
  if (error instanceof JsonlRpcTimeoutError) return "timeout";
  if (error instanceof CodexProviderError) {
    if (error.code === "SIGN_IN_REQUIRED") return "sign-in-required";
    if (error.code === "CODEX_INCOMPATIBLE") return "incompatible";
  }
  return "refresh-failed";
}

function inspectorStatus(state: InspectorState): InspectorStatusId {
  if (state.groupUnavailable) return "group-unavailable";
  if (state.status === "ready") return "connected";
  if (state.status === "stale") return "stale";
  if (state.status === "idle" || state.status === "loading") return "starting";
  if (state.error instanceof CodexLocatorError) return "codex-missing";
  if (state.error instanceof CodexProviderError) {
    if (state.error.code === "SIGN_IN_REQUIRED") return "sign-in-required";
    if (state.error.code === "CODEX_INCOMPATIBLE") return "incompatible";
  }
  return "error";
}
