import {
  action,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type PropertyInspectorDidAppearEvent,
  type PropertyInspectorDidDisappearEvent,
  type SendToPluginEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { normalizeKeySettings, readStoredKeySettings, type KeySettings } from "../domain/settings.js";
import { keyQuota } from "./quota-view.js";
import { inspectorConnectionPayload, quotaReading } from "../ui/inspector-connection.js";
import { selectUsageGroup } from "../services/usage-service.js";
import { renderKey } from "../render/key-renderer.js";
import type {
  UsageService,
  UsageServiceState,
  UsageSubscriber,
} from "../services/usage-service.js";

type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

type Service = Pick<UsageService, "subscribe" | "refresh">;

export type KeyTarget = {
  id: string;
  setImage(image: string): Promise<void>;
  showOk(): Promise<void>;
  showAlert(): Promise<void>;
};

type VisibleKey = {
  previewTimer: ReturnType<typeof setTimeout> | undefined;
  target: KeyTarget;
  settings: KeySettings;
  state: UsageServiceState;
  unsubscribe: () => void;
};

type Inspector = {
  keyId: string;
  send(payload: JsonValue): Promise<void>;
};

export class CodexLimitsController {
  readonly #service: Service;
  readonly #keys = new Map<string, VisibleKey>();
  #inspector: Inspector | undefined;

  constructor(service: Service) {
    this.#service = service;
  }

  appear(target: KeyTarget, rawSettings: unknown): void {
    this.disappear(target.id);
    const { settings, error } = readStoredKeySettings(rawSettings);
    const key: VisibleKey = {
      target,
      settings,
      previewTimer: undefined,
      state: { status: "idle", snapshot: null, error: null },
      unsubscribe: () => {},
    };
    const subscriber: UsageSubscriber = (state) => {
      key.state = state;
      this.#render(key);
    };
    key.unsubscribe = this.#service.subscribe(subscriber);
    this.#keys.set(target.id, key);
    if (error) void target.showAlert().catch(() => {});
  }

  disappear(id: string): void {
    const key = this.#keys.get(id);
    clearTimeout(key?.previewTimer);
    key?.unsubscribe();
    this.#keys.delete(id);
  }

  keySettingsChanged(id: string, rawSettings: unknown): void {
    const key = this.#keys.get(id);
    if (key === undefined) return;
    try {
      key.settings = normalizeKeySettings(rawSettings);
      clearTimeout(key.previewTimer);
      key.previewTimer = undefined;
      this.#render(key);
    } catch {
      void key.target.showAlert().catch(() => {});
    }
  }

  inspectorAppeared(keyId: string, send: Inspector["send"]): void {
    this.#inspector = { keyId, send };
    const key = this.#keys.get(keyId);
    if (key) this.#sendStatus(key);
  }

  inspectorDisappeared(keyId: string): void {
    if (this.#inspector?.keyId === keyId) this.#inspector = undefined;
  }

  async keyDown(id: string): Promise<void> {
    const key = this.#keys.get(id);
    if (key === undefined) return;
    const seconds = key.settings.previewSeconds;
    if (seconds === undefined) return this.refresh(id);

    // Keep the configured window intact, including across live usage updates.
    clearTimeout(key.previewTimer);
    key.previewTimer = setTimeout(() => {
      if (this.#keys.get(id) !== key) return;
      key.previewTimer = undefined;
      this.#render(key);
    }, seconds * 1000);
    this.#render(key);
  }

  async refresh(id: string): Promise<void> {
    const key = this.#keys.get(id);
    if (key === undefined) return;

    try {
      await this.#service.refresh();
      await key.target.showOk();
    } catch {
      await key.target.showAlert().catch(() => {});
    }
  }

  #render(key: VisibleKey): void {
    const { group, model } = keyQuota(key.state, key.previewTimer === undefined
      ? key.settings
      : { ...key.settings, window: "secondary" });
    const image = renderKey(model);
    void key.target.setImage(svgDataUrl(image)).catch(() => key.target.showAlert()).catch(() => {});
    this.#sendStatus(key, group);
  }

  #sendStatus(key: VisibleKey, state = selectUsageGroup(key.state, key.settings.limitGroupId)): void {
    if (this.#inspector?.keyId === key.target.id) {
      void this.#inspector.send(inspectorConnectionPayload(quotaReading(state))).catch(() => {});
    }
  }
}

@action({ UUID: "com.jelicanin.limitbeacon.codex-limits" })
export class CodexLimitsAction extends SingletonAction {
  constructor(
    private readonly controller: CodexLimitsController,
    private readonly sendToPropertyInspector: (payload: JsonValue) => Promise<void> = async () => {},
  ) {
    super();
  }

  override onWillAppear(event: WillAppearEvent): void {
    if (event.action.isKey()) {
      this.controller.appear(event.action, event.payload.settings);
    }
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    this.controller.disappear(event.action.id);
  }

  override onDidReceiveSettings(event: DidReceiveSettingsEvent): void {
    this.controller.keySettingsChanged(event.action.id, event.payload.settings);
  }

  override async onKeyDown(event: KeyDownEvent): Promise<void> {
    await this.controller.keyDown(event.action.id);
  }

  override onPropertyInspectorDidAppear(event: PropertyInspectorDidAppearEvent): void {
    this.controller.inspectorAppeared(event.action.id, this.sendToPropertyInspector);
  }

  override onPropertyInspectorDidDisappear(event: PropertyInspectorDidDisappearEvent): void {
    this.controller.inspectorDisappeared(event.action.id);
  }

  override async onSendToPlugin(event: SendToPluginEvent<JsonValue, JsonObject>): Promise<void> {
    if (isRefreshCommand(event.payload)) await this.controller.refresh(event.action.id);
  }
}

function isRefreshCommand(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (value as Record<string, unknown>).command === "refresh";
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
