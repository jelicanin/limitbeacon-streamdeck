import { mapLimitGroups } from "../../src/domain/limit-groups.js";
import assert from "node:assert/strict";
import test from "node:test";

import { CodexLimitsController } from "../../src/actions/codex-limits-action.js";
import type { UsageServiceState, UsageSubscriber } from "../../src/services/usage-service.js";

const readyState: UsageServiceState = {
  status: "ready",
  error: null,
  snapshot: {
    capturedAt: 1_000,
    fiveHour: {
      usedPercent: 20,
      remainingPercent: 80,
      durationMinutes: 1_440,
      resetsAt: 10_000,
    },
    weekly: null,
    planLabel: "plus",
    accountHealth: {
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      rateLimitReachedType: null,
      resetCreditsAvailable: null,
    },
    stale: false,
  },
};

class FakeService {
  state: UsageServiceState = readyState;
  subscribers = new Set<UsageSubscriber>();
  refreshCount = 0;

  subscribe(subscriber: UsageSubscriber): () => void {
    this.subscribers.add(subscriber);
    subscriber(this.state);
    return () => this.subscribers.delete(subscriber);
  }

  async refresh(): Promise<UsageServiceState> {
    this.refreshCount += 1;
    return this.state;
  }

  rerender(): void {
    for (const subscriber of this.subscribers) subscriber(this.state);
  }
}

class FakeKey {
  readonly images: string[] = [];
  okCount = 0;
  alertCount = 0;

  constructor(readonly id: string) {}

  async setImage(image: string): Promise<void> {
    this.images.push(image);
  }

  async showOk(): Promise<void> {
    this.okCount += 1;
  }

  async showAlert(): Promise<void> {
    this.alertCount += 1;
  }
}

function latestSvg(key: FakeKey): string {
  const image = key.images.at(-1) ?? "";
  assert.match(image, /^data:image\/svg\+xml,/u);
  return decodeURIComponent(image.slice("data:image/svg+xml,".length));
}

test("stale key shows age since its last successful reading", () => {
  const service = new FakeService();
  service.state = structuredClone(readyState);
  service.state.status = "stale";
  service.state.snapshot!.capturedAt = Date.now() - 12 * 60_000;
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("stale-age");
  controller.appear(key, {});
  assert.match(latestSvg(key), /STALE · 12m/);
});

test("appearing and disappearing keys subscribe and unsubscribe", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("key-1");

  controller.appear(key, {});
  assert.equal(service.subscribers.size, 1);
  assert.match(latestSvg(key), />80%</u);
  assert.match(latestSvg(key), />1D <tspan[^>]*>●<\/tspan> LEFT<\/text>/u);

  controller.disappear(key.id);
  assert.equal(service.subscribers.size, 0);
});

test("a key with broken saved thresholds retains its group and window and recovers in place", () => {
  const service = new FakeService();
  service.state = { ...readyState, collection: mapLimitGroups({ rateLimitsByLimitId: {
    codex: { primary: { usedPercent: 10 } },
    research: { limitName: "Research", primary: { usedPercent: 20 }, secondary: { usedPercent: 70 } },
  } }) };
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("saved");
  const selection = { limitGroupId: "research", window: "secondary", basis: "used" };
  controller.appear(key, { ...selection, warningThreshold: 35, criticalThreshold: 45 });
  assert.equal(key.alertCount, 1);
  assert.match(latestSvg(key), />Research</u);
  assert.match(latestSvg(key), />70%</u);
  controller.keySettingsChanged(key.id, { ...selection, basis: "remaining", criticalThreshold: 10, refreshMinutes: -1 });
  assert.match(latestSvg(key), />30%</u);
  assert.equal(key.alertCount, 1);
  assert.equal(service.refreshCount, 0);
  controller.disappear(key.id);
  assert.equal(service.subscribers.size, 0);
});

test("key press refreshes once and shows success feedback", async () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("key-1");
  controller.appear(key, {});

  await controller.keyDown(key.id);

  assert.equal(service.refreshCount, 1);
  assert.equal(key.okCount, 1);
  assert.equal(key.alertCount, 0);
});

test("a disconnected key does not reject when refresh and alert both fail", async () => {
  const service = new FakeService();
  service.refresh = async () => { throw new Error("offline"); };
  const key = new FakeKey("disconnected");
  key.showAlert = async () => { throw new Error("disconnected"); };
  const controller = new CodexLimitsController(service);
  controller.appear(key, {});
  await assert.doesNotReject(controller.keyDown(key.id));
});

test("a disconnected key handles image and fallback alert failures", async () => {
  const key = new FakeKey("disconnected-image");
  key.setImage = async () => { throw new Error("disconnected"); };
  key.showAlert = async () => { throw new Error("disconnected"); };
  const controller = new CodexLimitsController(new FakeService());
  controller.appear(key, {});
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test("key settings changes rerender cache without refreshing", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("key-1");
  controller.appear(key, {});

  controller.keySettingsChanged(key.id, { basis: "used" });

  assert.equal(key.images.length, 2);
  assert.equal(service.refreshCount, 0);
  assert.match(latestSvg(key), />20%</u);
});

test("key display style changes only the selected key", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const ringKey = new FakeKey("ring-key");
  const barKey = new FakeKey("bar-key");
  controller.appear(ringKey, {});
  controller.appear(barKey, {});

  controller.keySettingsChanged(ringKey.id, { displayStyle: "rings" });

  assert.match(latestSvg(ringKey), /class="ring-fill"/u);
  assert.match(latestSvg(barKey), /class="meter-fill"/u);
  assert.equal(barKey.images.length, 1, "an unrelated key must receive no extra image");
});

test("two keys keep independent display settings", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const remainingKey = new FakeKey("remaining-key");
  const usedKey = new FakeKey("used-key");

  controller.appear(remainingKey, { basis: "remaining" });
  controller.appear(usedKey, { basis: "remaining" });

  assert.match(latestSvg(remainingKey), />80%</u);
  assert.match(latestSvg(usedKey), />80%</u);

  controller.keySettingsChanged(remainingKey.id, { basis: "used" });

  assert.match(latestSvg(remainingKey), />20%</u);
  assert.match(latestSvg(usedKey), />80%</u);
});

test("two key contexts use the same service", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);

  controller.appear(new FakeKey("key-1"), {});
  controller.appear(new FakeKey("key-2"), {});

  assert.equal(service.subscribers.size, 2);
});

test("error state renders without throwing", () => {
  const service = new FakeService();
  service.state = { status: "error", snapshot: null, error: new Error("offline") };
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("key-1");

  controller.appear(key, {});

  assert.match(latestSvg(key), />Could not refresh</u);
});

test("opening the property inspector delivers the current status without redrawing any key", () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const first = new FakeKey("key-1");
  const second = new FakeKey("key-2");
  controller.appear(first, {});
  controller.appear(second, {});
  const messages: unknown[] = [];

  controller.inspectorAppeared("key-1", async (payload) => {
    messages.push(payload);
  });

  assert.deepEqual(messages.at(-1), { status: "connected", lastSuccessAt: 1_000 });
  assert.deepEqual([first.images.length, second.images.length, service.refreshCount], [1, 1, 0]);
});


test("key group selection is independent and never substitutes a missing group", () => {
  const service = new FakeService();
  const collection = mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}},
    other: {limitName: "Research", primary: {usedPercent: 70, windowDurationMins: 60}},
  }}, 1000);
  service.state = {...readyState, collection};
  const controller = new CodexLimitsController(service);
  const first = new FakeKey("first");
  const second = new FakeKey("second");
  controller.appear(first, {});
  controller.appear(second, {limitGroupId: "other"});
  assert.match(latestSvg(first), />90%</u);
  assert.match(latestSvg(second), />30%</u);
  assert.match(latestSvg(second), /Research/u);
  controller.keySettingsChanged(first.id, {limitGroupId: "other"});
  assert.match(latestSvg(first), />30%</u);
  assert.equal(service.refreshCount, 0);
  service.state = {...service.state, collection: mapLimitGroups({rateLimitsByLimitId: {codex: {primary: {usedPercent: 20}}}})};
  service.rerender();
  assert.match(latestSvg(second), /Group unavailable/u);
  assert.doesNotMatch(latestSvg(second), />80%</u);
  service.state = {...service.state, collection};
  service.rerender();
  assert.match(latestSvg(second), />30%</u);
  controller.disappear(second.id);
  controller.appear(second, {limitGroupId: "other"});
  assert.match(latestSvg(second), />30%</u);
});


test("key inspector reports the selected group's timestamp and availability", () => {
  const service = new FakeService();
  const collection = mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}}, other: {limitName: "Research", primary: {usedPercent: 70}},
  }}, 2000);
  collection.groups.find(group => group.id === "other")!.snapshot!.capturedAt = 1000;
  collection.groups.find(group => group.id === "other")!.snapshot!.stale = true;
  service.state = {...readyState, collection};
  const controller = new CodexLimitsController(service);
  const target = new FakeKey("selected");
  controller.appear(target, {limitGroupId: "other"});
  const sent: unknown[] = [];
  controller.inspectorAppeared(target.id, async payload => {sent.push(payload);});
  assert.equal((sent.at(-1) as {status?: string})?.status, "stale");
  assert.equal((sent.at(-1) as {lastSuccessAt?: number | null})?.lastSuccessAt, 1000);
  assert.equal((sent.at(-1) as {limitGroups?: unknown[]})?.limitGroups?.length, 2);
  controller.keySettingsChanged(target.id, {limitGroupId: "missing"});
  assert.equal((sent.at(-1) as {status?: string})?.status, "group-unavailable");
  assert.equal((sent.at(-1) as {lastSuccessAt?: number | null})?.lastSuccessAt, null);
  controller.inspectorDisappeared(target.id);
  controller.disappear(target.id);
});

for (const displayStyle of ["bars", "rings"] as const) {
  for (const [window, percent, label] of [
    [undefined, "80", "1D"],
    ["automatic", "80", "1D"],
    ["primary", "80", "1D"],
    ["secondary", "35", "7D"],
  ] as const) {
    test(`${displayStyle} key with ${window ?? "legacy"} selection renders exactly one available quota window`, () => {
      const service = new FakeService();
      service.state = {...readyState, snapshot: {...readyState.snapshot!, weekly: {
        usedPercent: 65, remainingPercent: 35, durationMinutes: 10_080, resetsAt: 20_000,
      }}};
      const controller = new CodexLimitsController(service);
      const key = new FakeKey("selected");
      controller.appear(key, {displayStyle, ...(window === undefined ? {} : {window})});
      const svg = latestSvg(key);
      assert.equal(svg.match(/class="(?:meter|ring)-fill"/gu)?.length, 1);
      assert.equal(svg.match(/>\d+%</gu)?.length, 1);
      assert.match(svg, new RegExp(`>${percent}%<`, "u"));
      assert.match(svg, new RegExp(`>${label}(?: ·| <tspan)`, "u"));
      assert.equal(svg.match(/class="single-(?:ring-)?reset"/gu)?.length, 1);
    });
  }
}

for (const window of ["primary", "secondary"] as const) {
  test(`missing selected ${window} window never silently falls back`, () => {
    const service = new FakeService();
    service.state = {...readyState, snapshot: {...readyState.snapshot!,
      fiveHour: window === "primary" ? null : readyState.snapshot!.fiveHour,
      weekly: window === "secondary" ? null : readyState.snapshot!.fiveHour,
    }};
    const controller = new CodexLimitsController(service);
    const selected = new FakeKey("selected");
    const automatic = new FakeKey("automatic");
    controller.appear(selected, {window});
    controller.appear(automatic, {});
    assert.match(latestSvg(selected), />Window unavailable</u);
    assert.doesNotMatch(latestSvg(selected), />\d+%</u);
    assert.match(latestSvg(automatic), />80%</u);
    assert.equal(latestSvg(automatic).match(/class="meter-fill"/gu)?.length, 1);
  });
}

test("window selection is independent per key and rerenders cached group data", () => {
  const service = new FakeService();
  service.state = {...readyState, collection: mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}, secondary: {usedPercent: 40}},
    research: {limitName: "Research", primary: {usedPercent: 20}, secondary: {usedPercent: 70, windowDurationMins: 120}},
  }}, 1000)};
  const controller = new CodexLimitsController(service);
  const first = new FakeKey("first");
  const second = new FakeKey("second");
  controller.appear(first, {});
  controller.appear(second, {limitGroupId: "research", window: "secondary", basis: "used", displayStyle: "rings"});
  assert.match(latestSvg(first), />90%</u);
  assert.match(latestSvg(second), />70%</u);
  assert.match(latestSvg(second), />2H · USED</u);
  assert.match(latestSvg(second), />Research</u);
  controller.keySettingsChanged(first.id, {window: "secondary"});
  assert.match(latestSvg(first), />60%</u);
  assert.match(latestSvg(second), />70%</u);
  assert.equal(service.refreshCount, 0);
  service.state = {...service.state, collection: mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}}, research: {primary: {usedPercent: 20}},
  }})};
  service.rerender();
  assert.match(latestSvg(first), />Window unavailable</u);
  assert.match(latestSvg(second), />Window unavailable</u);
});

for (const ordinaryUsageAllowed of [false, true, null]) {
  test(`key respects explicit ordinary usage permission ${ordinaryUsageAllowed}`, () => {
    const service = new FakeService();
    service.state = {...readyState, snapshot: {...readyState.snapshot!,
      fiveHour: {...readyState.snapshot!.fiveHour!, remainingPercent: 90, usedPercent: 10},
      accountHealth: {...readyState.snapshot!.accountHealth, ordinaryUsageAllowed},
    }};
    const controller = new CodexLimitsController(service);
    const key = new FakeKey("permission");
    controller.appear(key, {});
    const svg = latestSvg(key);
    if (ordinaryUsageAllowed === false) {
      assert.match(svg, />Usage blocked</u);
      assert.match(svg, />Check Codex</u);
      assert.doesNotMatch(svg, />90%</u);
      assert.doesNotMatch(svg, /class="(?:meter|ring)-fill"/u);
    } else {
      assert.match(svg, />90%</u);
      assert.doesNotMatch(svg, />Usage blocked</u);
    }
  });
}

test("secondary preview survives updates, restarts on press and restores the primary window", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const service = new FakeService();
  service.state = structuredClone(readyState);
  const primary = service.state.snapshot!.fiveHour!;
  primary.durationMinutes = 300;
  service.state.snapshot!.weekly = { ...primary, durationMinutes: 10080, usedPercent: 100, remainingPercent: 0 };
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("music");
  const other = new FakeKey("standalone");
  controller.appear(key, { window: "primary", previewSeconds: 5 });
  controller.appear(other, { window: "primary" });
  assert.match(latestSvg(key), />5H /);
  await controller.keyDown(key.id);
  assert.match(latestSvg(key), />7D /);
  assert.match(latestSvg(key), />0%</);
  t.mock.timers.tick(3000);
  await controller.keyDown(key.id);
  service.rerender();
  t.mock.timers.tick(4999);
  assert.match(latestSvg(key), />7D /);
  assert.match(latestSvg(other), />5H /);
  t.mock.timers.tick(1);
  assert.match(latestSvg(key), />5H /);
  assert.equal(service.refreshCount, 0);
  await controller.keyDown(other.id);
  assert.equal(service.refreshCount, 1);
});

test("missing secondary quota is explicit and profile switches cancel the preview", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new CodexLimitsController(new FakeService());
  const key = new FakeKey("music");
  controller.appear(key, { window: "primary", previewSeconds: 5 });
  await controller.keyDown(key.id);
  assert.match(latestSvg(key), /Window unavailable/);
  controller.disappear(key.id);
  controller.appear(key, { window: "primary" });
  const count = key.images.length;
  t.mock.timers.tick(5000);
  assert.equal(key.images.length, count);
});

for (const seconds of [3, 10]) {
  test(`preview lasts ${seconds}s and can be disabled while visible`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const service = new FakeService();
    const controller = new CodexLimitsController(service);
    const key = new FakeKey("preview");
    controller.appear(key, { window: "primary", previewSeconds: seconds });
    await controller.keyDown(key.id);
    t.mock.timers.tick(seconds * 1000 - 1);
    assert.match(latestSvg(key), /Window unavailable/);
    t.mock.timers.tick(1);
    assert.match(latestSvg(key), />80%</);
    await controller.keyDown(key.id);
    controller.keySettingsChanged(key.id, { window: "primary" });
    assert.match(latestSvg(key), />80%</);
    const count = key.images.length;
    t.mock.timers.tick(seconds * 1000);
    assert.equal(key.images.length, count);
    await controller.keyDown(key.id);
    assert.equal(service.refreshCount, 1);
  });
}

test("invalid preview durations cannot activate a timer or change the configured window", async () => {
  const service = new FakeService();
  const controller = new CodexLimitsController(service);
  const key = new FakeKey("invalid");
  controller.appear(key, { window: "primary", previewSeconds: -1 });
  assert.equal(key.alertCount, 1);
  await controller.keyDown(key.id);
  assert.equal(service.refreshCount, 1);
  controller.keySettingsChanged(key.id, { window: "secondary", previewSeconds: 5 });
  await controller.keyDown(key.id);
  assert.equal(service.refreshCount, 2);
  assert.match(latestSvg(key), /Window unavailable/);
});
