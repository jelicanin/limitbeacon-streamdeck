import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { CodexLimitsController } from "../../src/actions/codex-limits-action.js";
import { LimitBrowserController } from "../../src/actions/limit-browser-action.js";
import { SpecializedDialController } from "../../src/actions/specialized-dials-action.js";
import { CodexAppServerProvider } from "../../src/providers/codex-app-server-provider.js";
import { NeoLimitsController } from "../../src/actions/neo-limits-action.js";
import { neoQuota } from "../../src/actions/quota-view.js";
import { renderNeo } from "../../src/render/neo-renderer.js";
import { UsageService, type UsageServiceState } from "../../src/services/usage-service.js";
import { inspectorConnectionPayload, type InspectorPayload } from "../../src/ui/inspector-connection.js";

function neoDisplay(state: UsageServiceState): string {
  const { model } = neoQuota(state, { window: "automatic", limitGroupId: "" });
  return renderNeo(model);
}

const good = { primary: { usedPercent: 20 } };
const invalid = { primary: { usedPercent: 150 } };
const initial = { accountId: "synthetic-A", ordinaryUsageAllowed: true, rateLimits: good };

function session(t: TestContext) {
  let limits: unknown = initial;
  let tokens: unknown = { summary: { lifetimeTokens: 123 } };
  let notify!: (method: string, params: unknown) => void;
  const provider = new CodexAppServerProvider({
    createClient: async onNotification => {
      notify = onNotification;
      return {
        async request<T>(method: string) {
          if (method === "account/usage/read") return tokens as T;
          assert.equal(method, "account/rateLimits/read");
          if (limits instanceof Error) throw limits;
          return limits as T;
        },
        close: async () => {},
      };
    },
  });
  const service = new UsageService(provider);
  t.after(() => service.close());
  return {
    service,
    changeAccount(response: unknown) {
      limits = response;
      notify("account/updated", {});
      return service.refresh();
    },
    read(response: unknown) {
      limits = response;
      return service.refresh();
    },
    readTokens(response: unknown) {
      tokens = response;
      return service.refreshTokenUsage();
    },
  };
}

function creditsDial(service: UsageService, activeIndex = 0) {
  const controller = new SpecializedDialController(service, "credits");
  let svg = "";
  let alerts = 0;
  const messages: InspectorPayload[] = [];
  controller.appear({
    id: "credits", showAlert: async () => { alerts++; }, setSettings: async () => {},
    setFeedback: async feedback => { svg = decodeURIComponent(String(feedback.canvas)); },
  }, { activeIndex });
  controller.inspectorAppeared("credits", async payload => { messages.push(payload); });
  return {
    display: () => svg,
    status: () => messages.at(-1),
    turn: () => controller.rotate("credits", 1),
    press: () => controller.press("credits"),
    alerts: () => alerts,
  };
}

test("fresh reset credits replace the old count without refreshing a rejected quota", async (t) => {
  const { service, read } = session(t);
  const dial = creditsDial(service);
  await read({ ...initial, rateLimitResetCredits: { availableCount: 3 } });
  assert.match(dial.display(), />3</);
  await assert.rejects(read({
    ...initial, rateLimits: invalid, rateLimitResetCredits: { availableCount: 9 },
  }), { code: "CODEX_INCOMPATIBLE" });
  assert.match(dial.display(), />RESET CREDITS</);
  assert.match(dial.display(), />9</);
  assert.doesNotMatch(dial.display(), /STALE/);
  assert.match(neoDisplay(service.getState()), /STALE/);
  assert.equal(service.getState().snapshot?.accountHealth.resetCreditsAvailable, 9);
});

test("zero reset credits are available without a quota and become stale only on transport failure", async (t) => {
  const { service, read } = session(t);
  const dial = creditsDial(service);
  await assert.rejects(read({
    accountId: "synthetic-B", rateLimits: invalid, rateLimitResetCredits: { availableCount: 0 },
  }));
  assert.equal(service.getState().snapshot, null);
  assert.match(dial.display(), />RESET CREDITS</);
  assert.match(dial.display(), />0</);
  assert.doesNotMatch(dial.display(), /STALE/);
  const capturedAt = service.getState().collection?.capturedAt;
  assert.equal(dial.status()?.status, "connected");
  assert.equal(dial.status()?.lastSuccessAt, capturedAt);
  await dial.press();
  assert.equal(dial.alerts(), 0);
  const refreshedAt = dial.status()?.lastSuccessAt;
  await assert.rejects(read(new Error("offline")), /offline/);
  assert.match(dial.display(), />0</);
  assert.match(dial.display(), /STALE/);
  assert.equal(dial.status()?.status, "stale");
  assert.equal(dial.status()?.lastSuccessAt, refreshedAt);
  await dial.press();
  assert.equal(dial.alerts(), 1);
  await read({ ...initial, rateLimits: good });
  assert.doesNotMatch(dial.display(), /RESET CREDITS/);
});

test("an absent or invalid reset count never revives older credits on a rejected quota", async (t) => {
  const { service, read } = session(t);
  const dial = creditsDial(service);
  for (const fields of [{}, { rateLimitResetCredits: { availableCount: -1 } }]) {
    await read({ ...initial, rateLimitResetCredits: { availableCount: 3 } });
    assert.match(dial.display(), />3</);
    await assert.rejects(read({ ...initial, rateLimits: invalid, ...fields }));
    assert.doesNotMatch(dial.display(), /RESET CREDITS/);
    assert.equal(service.getState().snapshot?.accountHealth.resetCreditsAvailable, null);
  }
});

test("a denial and reset count survive a change to an account without usable windows", async (t) => {
  const { service, read, changeAccount } = session(t);
  const dial = creditsDial(service);
  await read({ ...initial, rateLimitResetCredits: { availableCount: 3 } });
  await assert.rejects(read({
    accountId: "synthetic-B", ordinaryUsageAllowed: false,
    rateLimitResetCredits: { availableCount: 7 },
  }));
  assert.match(dial.display(), />USAGE<.*>BLOCKED</s);
  assert.match(neoDisplay(service.getState()), /Usage blocked/);
  assert.equal(dial.status()?.status, "connected");
  assert.equal(dial.status()?.lastSuccessAt, service.getState().collection?.capturedAt);
  await dial.turn();
  assert.match(dial.display(), />7</);
  assert.equal(dial.status()?.status, "connected");
  assert.doesNotMatch(JSON.stringify(dial.status()), /synthetic-/);
  await assert.rejects(changeAccount(new Error("offline")), /offline/);
  assert.doesNotMatch(dial.display(), /RESET CREDITS|BLOCKED/);
  assert.equal(dial.status()?.lastSuccessAt, null);
});

test("the blocked card ages from the last explicit denial independently of the quota", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { service, read, changeAccount } = session(t);
  const dial = creditsDial(service);
  await read(initial);
  t.mock.timers.tick(12 * 60_000);
  const confirmed = Date.now();
  await assert.rejects(read({ ...initial, ordinaryUsageAllowed: false, rateLimits: invalid }));
  assert.match(dial.display(), /BLOCKED/);
  assert.doesNotMatch(dial.display(), /STALE/);
  assert.equal(dial.status()?.status, "connected");
  assert.equal(dial.status()?.lastSuccessAt, confirmed);
  await dial.press();
  assert.equal(dial.alerts(), 0);

  t.mock.timers.tick(12 * 60_000);
  await changeAccount({ accountId: initial.accountId, rateLimits: good });
  assert.match(dial.display(), /STALE · 12m/);
  assert.equal(dial.status()?.status, "stale");
  assert.equal(dial.status()?.lastSuccessAt, confirmed);
  assert.equal(dial.status()?.staleReason, "permission-unconfirmed");
  await read(initial);
  assert.doesNotMatch(dial.display(), /BLOCKED/);
});

test("an account denial without any quota ages on transport failure", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { service, read } = session(t);
  const dial = creditsDial(service);
  await read(initial);
  const confirmed = Date.now();
  await assert.rejects(read({ accountId: "synthetic-B", ordinaryUsageAllowed: false, rateLimits: invalid }));
  t.mock.timers.tick(5 * 60_000);
  await assert.rejects(read(new Error("offline")), /offline/);
  assert.match(dial.display(), /BLOCKED/);
  assert.match(dial.display(), /STALE · 5m/);
  assert.equal(dial.status()?.status, "stale");
  assert.equal(dial.status()?.lastSuccessAt, confirmed);
  assert.equal(dial.status()?.staleReason, "refresh-failed");
  await dial.press();
  assert.equal(dial.alerts(), 1);
});

test("the dial and its inspector distinguish stale group balance from fresh account credits", async (t) => {
  const { service, read } = session(t);
  const dial = creditsDial(service);
  const before = await read({
    ...initial,
    rateLimits: { ...good, credits: { hasCredits: true, unlimited: false, balance: "12.50" } },
    rateLimitResetCredits: { availableCount: 3 },
  });
  const next = await read({
    accountId: initial.accountId, rateLimitsByLimitId: { codex: invalid },
    rateLimitResetCredits: { availableCount: 9 },
  });
  assert.match(dial.display(), />12\.50</);
  assert.match(dial.display(), /STALE/);
  assert.equal(dial.status()?.status, "stale");
  assert.equal(dial.status()?.lastSuccessAt, before.snapshot?.capturedAt);
  await dial.turn();
  assert.match(dial.display(), />9</);
  assert.doesNotMatch(dial.display(), /STALE/);
  assert.equal(dial.status()?.status, "connected");
  assert.equal(dial.status()?.lastSuccessAt, next.collection?.capturedAt);
  service.rerender();
  assert.equal(dial.status()?.status, "connected");
  await dial.turn();
  assert.match(dial.display(), /STALE/);
  assert.equal(dial.status()?.status, "stale");
});

test("a new account with unusable direct limits clears both caches and rejects late tokens", async (t) => {
  const { service, read, readTokens } = session(t);
  await service.refresh();
  await service.refreshTokenUsage();
  assert.equal(service.getState().snapshot?.fiveHour?.remainingPercent, 80);
  assert.equal(service.getTokenUsageState().snapshot?.summary.lifetimeTokens, 123);

  const pending = Promise.withResolvers<unknown>();
  const late = readTokens(pending.promise);
  await assert.rejects(read({ accountId: "synthetic-B", rateLimits: invalid }), {
    code: "CODEX_INCOMPATIBLE",
  });
  pending.resolve({ summary: { lifetimeTokens: 456 } });
  await assert.rejects(late, /Account changed/);
  assert.equal(service.getState().snapshot, null);
  assert.equal(service.getTokenUsageState().snapshot, null);
});

test("partial credit data on account change preserves denial and clears previous tokens", async (t) => {
  const { service, read } = session(t);
  await service.refresh();
  await service.refreshTokenUsage();
  assert.equal(service.getTokenUsageState().snapshot?.summary.lifetimeTokens, 123);

  const next = await read({
    accountId: "synthetic-B",
    ordinaryUsageAllowed: false,
    rateLimits: {
      primary: { usedPercent: 30 },
      credits: { hasCredits: true, unlimited: false, balance: 42 },
      individualLimit: { limit: "100", used: "60", remainingPercent: 40, resetsAt: 123 },
    },
    rateLimitResetCredits: { availableCount: "2" },
  });
  assert.equal(next.status, "ready");
  assert.equal(next.snapshot?.fiveHour?.remainingPercent, 70);
  assert.equal(next.snapshot?.accountHealth.credits, null);
  assert.equal(next.snapshot?.accountHealth.individualLimit?.remainingPercent, 40);
  assert.equal(next.snapshot?.accountHealth.resetCreditsAvailable, null);
  assert.equal(service.getTokenUsageState().snapshot, null);
  const display = neoDisplay(next);
  assert.match(display, /Usage blocked/);
  assert.doesNotMatch(display, /80%|70%/);
});

test("a denial with invalid direct limits overrides cached usage until explicit recovery", async (t) => {
  const { service, read } = session(t);
  const display = () => neoDisplay(service.getState());
  await service.refresh();
  assert.match(display(), /80%/);
  await assert.rejects(read({ ...initial, ordinaryUsageAllowed: false, rateLimits: invalid }));
  assert.match(display(), /Usage blocked/);
  assert.doesNotMatch(display(), /80%/);
  await read({ accountId: initial.accountId, rateLimits: good });
  assert.match(display(), /Usage blocked/);
  await read(initial);
  assert.match(display(), /80%/);
});

test("an account update retains only a known account's denial until explicit recovery", async (t) => {
  const { service, read, changeAccount } = session(t);
  const low = { accountId: initial.accountId, rateLimits: { primary: { usedPercent: 90 } } };
  await read({ ...initial, ordinaryUsageAllowed: false });
  const dial = creditsDial(service);
  await service.refresh();
  await service.refreshTokenUsage();
  assert.ok(service.getTokenUsageState().snapshot);

  const pending = changeAccount(new Error("offline"));
  assert.equal(service.getState().collection, undefined);
  assert.equal(service.getState().snapshot, null);
  assert.equal(service.getTokenUsageState().snapshot, null);
  await assert.rejects(pending, /offline/);
  for (const refresh of [read, changeAccount]) {
    const next = await refresh(low);
    assert.match(neoDisplay(next), /Usage blocked/);
    assert.doesNotMatch(neoDisplay(next), /10%/);
    assert.match(dial.display(), /BLOCKED/);
  }
  assert.match(neoDisplay(await read({ ...low, ordinaryUsageAllowed: true })), /10%/);
  assert.doesNotMatch(dial.display(), /BLOCKED/);
  assert.match(neoDisplay(await changeAccount(low)), /10%/);
});

test("an account update never transfers a denial to another or unidentified account", async (t) => {
  const { read, changeAccount } = session(t);
  for (const next of [{ accountId: "synthetic-B", rateLimits: good }, { rateLimits: good }]) {
    await read({ ...initial, ordinaryUsageAllowed: false });
    assert.match(neoDisplay(await changeAccount(next)), /80%/);
    assert.match(neoDisplay(await read({ accountId: initial.accountId, rateLimits: good })), /80%/);
  }
});

test("incompatible limits keep setup guidance and redact identity from diagnostics", async (t) => {
  const { service, read } = session(t);
  await assert.rejects(read({ accountId: "synthetic-B", rateLimits: invalid }), {
    code: "CODEX_INCOMPATIBLE",
  });
  const state = service.getState();
  const payload = inspectorConnectionPayload(state);
  assert.equal(payload.status, "incompatible");
  assert.equal(payload.lastSuccessAt, null);
  assert.doesNotMatch(JSON.stringify([payload, state.error]), /synthetic-B/);
  assert.doesNotMatch(String(state.error), /synthetic-B/);
});

test("stale direct readings require a matching known account and group", async (t) => {
  const { service, read } = session(t);
  const team = { limitId: "team", limitName: "Team" };
  await read({ ...initial, rateLimits: { ...team, ...good } });
  const capturedAt = service.getState().snapshot?.capturedAt;
  await assert.rejects(read({ ...initial, rateLimits: { ...team, ...invalid } }));
  const stale = service.getState();
  assert.equal(stale.groupLabel, "Team");
  assert.equal(stale.snapshot?.capturedAt, capturedAt);
  assert.equal(stale.snapshot?.stale, true);
  assert.equal(stale.snapshot?.fiveHour?.remainingPercent, 80);

  await assert.rejects(read({ ...initial, rateLimits: invalid }));
  assert.equal(service.getState().snapshot, null);
  await read(initial);
  await assert.rejects(read({ rateLimits: invalid }));
  assert.equal(service.getState().snapshot, null);
});

test("an invalid direct group ID cannot relabel a cached Codex quota", async (t) => {
  const { service, read } = session(t);
  assert.match(neoDisplay(await service.refresh()), /80%/);
  await assert.rejects(read({
    ...initial,
    rateLimits: { ...invalid, limitId: "x".repeat(257), limitName: "Team" },
  }), { code: "CODEX_INCOMPATIBLE" });

  const state = service.getState();
  assert.doesNotMatch(neoDisplay(state), /Team|80%|STALE/);
  assert.deepEqual(inspectorConnectionPayload(state), {
    status: "incompatible", lastSuccessAt: null, limitGroups: [],
  });
});

test("an unidentified direct reading cannot override a valid mapped group", async (t) => {
  const { read } = session(t);
  const state = await read({
    ...initial,
    rateLimits: { ...good, limitId: "", limitName: "Unidentified" },
    rateLimitsByLimitId: { team: { limitName: "Team", primary: { usedPercent: 70 } } },
  });
  assert.match(neoDisplay(state), /Team/);
  assert.match(neoDisplay(state), /30%/);
  assert.deepEqual(inspectorConnectionPayload(state).limitGroups, [
    { id: "team", label: "Team", available: true },
  ]);
});

test("an invalid group ID still preserves a new account's denial and clears prior tokens", async (t) => {
  const { service, read } = session(t);
  await service.refresh();
  await service.refreshTokenUsage();
  await assert.rejects(read({
    accountId: "synthetic-B", ordinaryUsageAllowed: false,
    rateLimits: { ...good, limitId: 42 },
  }), { code: "CODEX_INCOMPATIBLE" });
  assert.equal(service.getTokenUsageState().snapshot, null);
  assert.match(neoDisplay(service.getState()), /Usage blocked/);
  assert.match(neoDisplay(await read({ accountId: "synthetic-B", rateLimits: good })), /Usage blocked/);
});

for (const reappear of [true, false]) {
  test(`Limit Browser sends the new account's groups immediately ${reappear ? "after reappearing" : "while visible"}`, async (t) => {
    const { service, read, changeAccount } = session(t);
    const controller = new LimitBrowserController(service);
    const noop = async () => {};
    const dial = { id: "dial", setSettings: noop, setFeedback: noop, showAlert: noop };
    const settings = { limitGroupId: "team" };
    const messages: InspectorPayload[] = [];
    controller.appear(dial, settings);
    await service.refresh();
    await read({
      accountId: "synthetic-A",
      rateLimitsByLimitId: { team: { ...good, limitName: "Earlier" } },
    });
    controller.inspectorAppeared(dial.id, async payload => { messages.push(payload); });
    if (reappear) {
      controller.disappear(dial.id);
      controller.appear(dial, settings);
    }
    assert.equal(messages.at(-1)?.limitGroups?.[0]?.label, "Earlier");
    messages.length = 0;
    await read({
      accountId: "synthetic-B",
      rateLimitsByLimitId: { other: { ...good, limitName: "Later" } },
    });
    assert.deepEqual(messages[0], {
      status: "group-unavailable", lastSuccessAt: null,
      limitGroups: [{ id: "other", label: "Later", available: true }],
    });
    assert.doesNotMatch(JSON.stringify(messages), /Earlier|synthetic-/);

    messages.length = 0;
    await assert.rejects(changeAccount(new Error("offline")), /offline/);
    assert.deepEqual(messages[0], { status: "starting", lastSuccessAt: null });
    assert.equal(messages.at(-1)?.status, "error");
    assert.doesNotMatch(JSON.stringify(messages), /Earlier|Later|synthetic-/);
  });
}

test("a new account's explicit denial reaches all quota displays without a usable window", async (t) => {
  const { service, read } = session(t);
  let key = "";
  let dial = "";
  const noop = async () => {};
  new CodexLimitsController(service).appear({
    id: "key", showOk: noop, showAlert: noop,
    setImage: async image => { key = decodeURIComponent(image); },
  }, {});
  new LimitBrowserController(service).appear({
    id: "dial", showAlert: noop, setSettings: noop,
    setFeedback: async feedback => { dial = decodeURIComponent(String(feedback.canvas)); },
  }, {});
  await service.refresh();
  assert.match(key, /80%/);
  assert.match(dial, /80%/);
  await assert.rejects(read({
    accountId: "synthetic-B", ordinaryUsageAllowed: false, rateLimits: invalid,
  }));
  const neo = neoDisplay(service.getState());
  for (const svg of [key, dial, neo]) {
    assert.match(svg, /Usage blocked/);
    assert.doesNotMatch(svg, /80%/);
  }
});

test("quota displays and their inspectors age a retained denial independently of fresh limits", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { service, read } = session(t);
  const key = new CodexLimitsController(service);
  const dial = new LimitBrowserController(service);
  const neo = new NeoLimitsController(service);
  const noop = async () => {};
  const images = new Map<string, string>();
  const statuses = new Map<string, unknown>();
  key.appear({
    id: "key", showOk: noop, showAlert: noop,
    setImage: async image => { images.set("key", decodeURIComponent(image)); },
  }, {});
  dial.appear({
    id: "dial", showAlert: noop, setSettings: noop,
    setFeedback: async feedback => { images.set("dial", decodeURIComponent(String(feedback.canvas))); },
  }, {});
  neo.appear({
    id: "neo", setFeedbackLayout: noop,
    setFeedback: async feedback => { images.set("neo", decodeURIComponent(feedback.canvas)); },
  }, {});
  for (const [id, controller] of [["key", key], ["dial", dial], ["neo", neo]] as const) {
    controller.inspectorAppeared(id, async payload => { statuses.set(id, payload); });
  }
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const confirmed = Date.now();
  await read({ ...initial, ordinaryUsageAllowed: false });
  await settle();
  assert.equal(images.size, 3);
  for (const svg of images.values()) assert.doesNotMatch(svg, /STALE/);

  t.mock.timers.tick(12 * 60_000);
  await read({ accountId: initial.accountId, rateLimits: good });
  await settle();
  for (const [id, svg] of images) {
    assert.match(svg, /Usage blocked/);
    assert.match(svg, /STALE · 12m/);
    assert.doesNotMatch(svg, /80%/);
    assert.deepEqual(statuses.get(id), {
      status: "stale", lastSuccessAt: confirmed, staleReason: "permission-unconfirmed",
      limitGroups: [{ id: "codex", label: "Codex", available: true }],
    });
  }
  t.mock.timers.tick(60_000);
  service.rerender();
  await settle();
  for (const svg of images.values()) assert.match(svg, /STALE · 13m/);

  await read({ ...initial, ordinaryUsageAllowed: false });
  t.mock.timers.tick(5 * 60_000);
  await assert.rejects(read(new Error("offline")), /offline/);
  await settle();
  for (const [id, svg] of images) {
    assert.match(svg, /STALE · 5m/);
    assert.equal((statuses.get(id) as InspectorPayload).staleReason, "refresh-failed");
  }
  await read(initial);
  await settle();
  for (const svg of images.values()) {
    assert.doesNotMatch(svg, /Usage blocked|STALE/);
    assert.match(svg, /80%/);
  }
});
