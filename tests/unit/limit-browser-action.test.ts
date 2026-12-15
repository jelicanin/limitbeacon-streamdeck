import { mapLimitGroups } from "../../src/domain/limit-groups.js";
import assert from "node:assert/strict";
import test from "node:test";

import { LimitBrowserAction, LimitBrowserController } from "../../src/actions/limit-browser-action.js";
import { CodexLimitsController } from "../../src/actions/codex-limits-action.js";
import { UsageService, type UsageServiceState, type UsageSubscriber } from "../../src/services/usage-service.js";

const readyState: UsageServiceState = {
  status: "ready",
  error: null,
  snapshot: {
    capturedAt: 1_000,
    fiveHour: {
      usedPercent: 20,
      remainingPercent: 80,
      durationMinutes: 300,
      resetsAt: null,
    },
    weekly: {
      usedPercent: 35,
      remainingPercent: 65,
      durationMinutes: 10_080,
      resetsAt: null,
    },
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

const singleWindowState: UsageServiceState = {
  status: "ready",
  error: null,
  snapshot: {
    capturedAt: 1_000,
    fiveHour: {
      usedPercent: 45,
      remainingPercent: 55,
      durationMinutes: 10_080,
      resetsAt: null,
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
}

class FakeDial {
  readonly feedback: Array<Record<string, unknown>> = [];
  readonly settings: Array<Record<string, unknown>> = [];
  alertCount = 0;

  constructor(readonly id: string) {}

  async setFeedback(value: Record<string, unknown>): Promise<void> {
    this.feedback.push(value);
  }

  async setSettings(value: Record<string, unknown>): Promise<void> {
    this.settings.push(value);
  }

  async showAlert(): Promise<void> {
    this.alertCount += 1;
  }
}

function latestSvg(dial: FakeDial): string {
  const canvas = dial.feedback.at(-1)?.canvas;
  assert.equal(typeof canvas, "string");
  const image = canvas as string;
  assert.match(image, /^data:image\/svg\+xml,/u);
  return decodeURIComponent(image.slice("data:image/svg+xml,".length));
}

test("stale dial shows age since its last successful reading", () => {
  const service = new FakeService();
  service.state = structuredClone(readyState);
  service.state.status = "stale";
  service.state.snapshot!.capturedAt = Date.now() - 12 * 60_000;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("stale-age");
  controller.appear(dial, {});
  assert.match(latestSvg(dial), /STALE · 12m/);
});

test("failed manual refresh alerts after the service publishes its error state", async () => {
  const service = new FakeService();
  service.refresh = async () => {
    service.state = { status: "error", snapshot: null, error: new Error("offline") };
    for (const subscriber of service.subscribers) subscriber(service.state);
    throw new Error("offline");
  };
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("refresh-error");
  controller.appear(dial, {});
  await controller.press(dial.id);
  assert.equal(dial.alertCount, 1);
});

test("limit browser ignores rotation during explicit denial despite remaining quota", async () => {
  const service = new FakeService();
  service.state = structuredClone(readyState);
  service.state.snapshot!.accountHealth.ordinaryUsageAllowed = false;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("denied");
  controller.appear(dial, {});
  await controller.rotate(dial.id, 1);
  assert.equal(dial.settings.length, 0);
  assert.match(latestSvg(dial), /Usage blocked/);
  assert.doesNotMatch(latestSvg(dial), /80%/);
  controller.disappear(dial.id);
});

function feedbackSvg(feedback: Record<string, unknown>): string {
  const canvas = feedback.canvas;
  assert.equal(typeof canvas, "string");
  return decodeURIComponent((canvas as string).slice("data:image/svg+xml,".length));
}

function transitionSvgs(dial: FakeDial): string[] {
  return dial.feedback
    .map(feedbackSvg)
    .filter((svg) => svg.includes('class="incoming-page"'));
}

test("dial subscribes and initially shows the first available limit", () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");

  controller.appear(dial, {});

  assert.equal(service.subscribers.size, 1);
  assert.match(latestSvg(dial), />5H · LEFT</u);
  assert.match(latestSvg(dial), />80%</u);
  controller.disappear(dial.id);
  assert.equal(service.subscribers.size, 0);
});

test("rotation browses limits independently for each dial", async () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const first = new FakeDial("first");
  const second = new FakeDial("second");
  controller.appear(first, {});
  controller.appear(second, {});

  await controller.rotate(first.id, 1);

  assert.match(latestSvg(first), />7D · LEFT</u);
  assert.match(latestSvg(second), />5H · LEFT</u);
  assert.deepEqual(first.settings.at(-1), {
    limitGroupId: "",
    activeIndex: 1,
    basis: "remaining",
    displayStyle: "rings",
  });
});

test("rotation toggles remaining and used when only one limit is available", async () => {
  const service = new FakeService();
  service.state = singleWindowState;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  await controller.rotate(dial.id, 1);

  assert.match(latestSvg(dial), />45%</u);
  assert.match(latestSvg(dial), />7D · USED</u);
  assert.deepEqual(dial.settings.at(-1), {
    limitGroupId: "",
    activeIndex: 0,
    basis: "used",
    displayStyle: "rings",
  });
  const transitionFrames = transitionSvgs(dial);
  assert.equal(transitionFrames.length, 12);
  assert.match(transitionFrames[0] ?? "", />55%</u);
  assert.match(transitionFrames[0] ?? "", />45%</u);
});

test("counter-clockwise rotation brings the incoming page from the right", async () => {
  const service = new FakeService();
  service.state = singleWindowState;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  await controller.rotate(dial.id, -1);

  assert.match(
    transitionSvgs(dial)[0] ?? "",
    /class="incoming-page" transform="translate\((?!-)\d/u,
  );
});

for (const interrupt of ["key edit", "key inspector", "minute tick"] as const) {
  test(`two turns survive a ${interrupt} during the first write without another read`, async (t) => {
    let reads = 0;
    let minute!: () => void;
    const service = new UsageService({
      async read() {
        reads++;
        return mapLimitGroups({ rateLimits: { primary: { usedPercent: 20 } } });
      },
      async readTokenUsage() { throw new Error("unexpected token read"); },
      async close() {},
    }, { timers: {
      setInterval(callback, ms) { if (ms === 60_000) minute = callback; return ms; },
      clearInterval() {},
    } });
    t.after(() => service.close());
    const keys = new CodexLimitsController(service);
    const noop = async () => {};
    keys.appear({ id: "key", showOk: noop, showAlert: noop, setImage: noop }, {});
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("dial");
    const write = Promise.withResolvers<void>();
    dial.setSettings = async settings => {
      dial.settings.push(settings);
      if (dial.settings.length === 1) await write.promise;
    };
    controller.appear(dial, {});
    await service.refresh();
    const before = dial.feedback.length;
    const first = controller.rotate(dial.id, 1);
    const second = controller.rotate(dial.id, 1);
    if (interrupt === "key edit") keys.keySettingsChanged("key", { displayStyle: "rings" });
    if (interrupt === "key inspector") keys.inspectorAppeared("key", noop);
    if (interrupt === "minute tick") minute();
    const framesDuringWrite = dial.feedback.length - before;
    write.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(dial.settings.map(settings => settings.basis), ["used", "remaining"]);
    assert.match(latestSvg(dial), />80%</u);
    assert.equal(reads, 1);
    if (interrupt !== "minute tick") assert.equal(framesDuringWrite, 0);
  });
}

for (const change of ["amount", "account", "group", "windows", "blocked"] as const) {
  test(`pending turns require the same usable windows after a change to ${change}`, async () => {
    const reading = (updated: boolean): UsageServiceState => {
      const collection = mapLimitGroups({
        accountId: updated && change === "account" ? "B" : "A",
        ordinaryUsageAllowed: !(updated && change === "blocked"),
        rateLimits: {
          limitId: updated && change === "group" ? "other" : "team",
          primary: { usedPercent: updated ? 40 : 20 },
          secondary: updated && change === "windows" ? { usedPercent: 70 } : null,
        },
      });
      return { status: "ready", snapshot: collection.groups[0]!.snapshot, error: null, collection };
    };
    const service = new FakeService();
    service.state = reading(false);
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("refresh");
    controller.appear(dial, {});
    const first = controller.rotate(dial.id, 1);
    const second = controller.rotate(dial.id, 1);
    for (const subscriber of service.subscribers) subscriber(reading(true));
    await Promise.all([first, second]);
    assert.deepEqual(dial.settings.map(s => s.basis), change === "amount" ? ["used", "remaining"] : ["used"]);
    if (change === "amount") assert.match(latestSvg(dial), />60%</u);
    if (change === "blocked") assert.match(latestSvg(dial), /Usage blocked/u);
  });
}

test("pending turns on a selected group survive a change of automatic group", async () => {
  const service = new FakeService();
  const collection = mapLimitGroups({
    accountId: "A", rateLimitsByLimitId: {
      team: { primary: { usedPercent: 20 } }, other: { primary: { usedPercent: 40 } },
    },
  });
  service.state = { ...service.state, collection: { ...collection, defaultGroupId: "team" } };
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("selected");
  controller.appear(dial, { limitGroupId: "team" });
  const turns = [controller.rotate(dial.id, 1), controller.rotate(dial.id, 1)];
  for (const subscriber of service.subscribers) {
    subscriber({ ...service.state, collection: { ...collection, defaultGroupId: "other" } });
  }
  await Promise.all(turns);
  assert.deepEqual(dial.settings.map(s => s.basis), ["used", "remaining"]);
  assert.match(latestSvg(dial), />80%</u);
});

test("a full turn through both windows does not swallow the next immediate tick", async () => {
  const controller = new LimitBrowserController(new FakeService());
  const dial = new FakeDial("wrap");
  controller.appear(dial, {});
  await Promise.all([controller.rotate(dial.id, 2), controller.rotate(dial.id, 1)]);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1]);
  assert.match(latestSvg(dial), />65%</u);
});

test("fast rotation coalesces pending ticks without overlapping animations", async () => {
  const service = new FakeService();
  service.state = singleWindowState;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  const first = controller.rotate(dial.id, -1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = controller.rotate(dial.id, -1);
  const third = controller.rotate(dial.id, -1);
  await Promise.all([first, second, third]);

  assert.equal(transitionSvgs(dial).length, 12);
  assert.match(latestSvg(dial), />7D · USED</u);
});

test("touch toggles remaining and used for only that dial", async () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  await controller.touch(dial.id);

  assert.match(latestSvg(dial), />20%</u);
  assert.match(latestSvg(dial), />5H · USED</u);
  assert.deepEqual(dial.settings.at(-1), {
    limitGroupId: "",
    activeIndex: 0,
    basis: "used",
    displayStyle: "rings",
  });
});

test("display style changes only the selected dial", () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const first = new FakeDial("first");
  const second = new FakeDial("second");
  controller.appear(first, {});
  controller.appear(second, {});

  controller.settingsChanged(first.id, { displayStyle: "bars" });

  assert.match(latestSvg(first), /class="dial-meter-fill"/u);
  assert.doesNotMatch(latestSvg(first), /class="dial-ring-fill"/u);
  assert.match(latestSvg(second), /class="dial-ring-fill"/u);
});

test("dial press refreshes shared usage without an alert", async () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  await controller.press(dial.id);

  assert.equal(service.refreshCount, 1);
  assert.equal(dial.alertCount, 0);
});

test("dial press shows refresh feedback before new usage arrives", async () => {
  let resolveRefresh!: (state: UsageServiceState) => void;
  const service = new FakeService();
  service.refresh = () => {
    service.refreshCount += 1;
    return new Promise<UsageServiceState>((resolve) => {
      resolveRefresh = resolve;
    });
  };
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("dial-1");
  controller.appear(dial, {});

  const refresh = controller.press(dial.id);
  assert.match(latestSvg(dial), />Refreshing</u);

  await Promise.resolve();
  resolveRefresh(service.state);
  await refresh;
  assert.match(latestSvg(dial), />5H · LEFT</u);
});

test("unknown duration never becomes a five-hour or weekly duration", async () => {
  const service = new FakeService();
  service.state = { ...readyState, snapshot: { ...readyState.snapshot!, fiveHour: { ...readyState.snapshot!.fiveHour!, durationMinutes: null }, weekly: { ...readyState.snapshot!.weekly!, durationMinutes: null } } };
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("unknown");
  controller.appear(dial, {});
  assert.match(latestSvg(dial), />PRIMARY · LEFT</u);
  await controller.rotate(dial.id, 1);
  assert.match(latestSvg(dial), />SECONDARY · LEFT</u);
  assert.doesNotMatch(latestSvg(dial), />5H|>7D/u);
});

test("limit touch waits for the rotation write and supersedes its animation", async () => {
  const controller = new LimitBrowserController(new FakeService());
  const dial = new FakeDial("overlap");
  const gate = Promise.withResolvers<void>();
  const completed: unknown[] = [];
  dial.setSettings = async settings => {
    dial.settings.push(settings);
    if (dial.settings.length === 1) await gate.promise;
    completed.push(settings.basis);
  };
  controller.appear(dial, {});
  const rotation = controller.rotate(dial.id, 1);
  const touch = controller.touch(dial.id);
  const started = dial.settings.length;
  gate.resolve();
  await Promise.all([rotation, touch]);
  assert.equal(started, 1);
  assert.deepEqual(completed, ["remaining", "used"]);
  assert.match(latestSvg(dial), />7D · USED</u);
  assert.equal(dial.feedback.length, 2, "only the initial and touched page should be sent");
});

for (const interrupt of ["press", "settings", "replace"] as const) {
  test(`a queued touch is saved only for the same dial and settings after ${interrupt}`, async () => {
    const service = new FakeService();
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("queued");
    const gate = Promise.withResolvers<void>();
    dial.setSettings = async settings => {
      dial.settings.push(settings);
      if (dial.settings.length === 1) await gate.promise;
    };
    controller.appear(dial, {});
    const rotation = controller.rotate(dial.id, 1);
    const touch = controller.touch(dial.id);
    if (interrupt === "press") await controller.press(dial.id);
    if (interrupt === "settings") controller.settingsChanged(dial.id, { displayStyle: "bars" });
    if (interrupt === "replace") controller.appear(new FakeDial(dial.id), {});
    gate.resolve();
    await Promise.all([rotation, touch]);
    assert.deepEqual(dial.settings.map(s => s.basis),
      interrupt === "press" ? ["remaining", "used"] : ["remaining"]);
    assert.equal(transitionSvgs(dial).length, 0);
  });
}

test("a rejected turn cannot change the basis on a later redraw or retry", async () => {
  const service = new FakeService();
  service.state = singleWindowState;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("retry");
  controller.appear(dial, {});
  const save = dial.setSettings.bind(dial);
  dial.setSettings = async () => { throw new Error("write failed"); };
  await controller.rotate(dial.id, 1);
  assert.equal(dial.alertCount, 1);
  for (const subscriber of service.subscribers) subscriber(service.state);
  assert.match(latestSvg(dial), />7D · LEFT</u);
  dial.setSettings = save;
  await controller.touch(dial.id);
  assert.equal(dial.settings.at(-1)?.basis, "used");
  assert.match(latestSvg(dial), />7D · USED</u);
});

for (const rejected of [true, false]) {
  test(`a late ${rejected ? "rejection" : "success"} cannot replace newer host settings`, async () => {
    const service = new FakeService();
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("host");
    const gate = Promise.withResolvers<void>();
    dial.setSettings = () => gate.promise;
    controller.appear(dial, {});
    const turn = controller.rotate(dial.id, 1);
    controller.settingsChanged(dial.id, { basis: "used" });
    if (rejected) gate.reject(new Error("late rejection"));
    else gate.resolve();
    await turn;
    for (const receive of service.subscribers) receive(service.state);
    assert.match(latestSvg(dial), />5H · USED</u);
    assert.equal(dial.alertCount, 0);
  });
}

test("a failed limit settings write and alert cannot strand the next turn", async () => {
  const controller = new LimitBrowserController(new FakeService());
  const dial = new FakeDial("failed-write");
  controller.appear(dial, {});
  dial.setSettings = async settings => {
    dial.settings.push(settings);
    if (dial.settings.length === 1) throw new Error("write failed");
  };
  dial.showAlert = async () => { throw new Error("alert unavailable"); };
  await Promise.all([controller.rotate(dial.id, 1), controller.rotate(dial.id, 1)]);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1, 0]);
  assert.match(latestSvg(dial), />80%</u);
});

for (const interrupt of ["disappear", "replace", "touch", "settings", "state", "press"] as const) {
  test(`limit animation stops after ${interrupt} supersedes it`, async () => {
    const service = new FakeService();
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("cancel");
    controller.appear(dial, {});
    let releaseFrame!: () => void;
    const setFeedback = dial.setFeedback.bind(dial);
    let block = true;
    dial.setFeedback = async (feedback) => {
      await setFeedback(feedback);
      if (block) {
        block = false;
        await new Promise<void>((resolve) => { releaseFrame = resolve; });
      }
    };
    const rotation = controller.rotate(dial.id, 1);
    while (releaseFrame === undefined) await Promise.resolve();
    const replacement = new FakeDial(dial.id);
    const queued = interrupt === "replace" || interrupt === "disappear"
      ? controller.rotate(dial.id, 1) : Promise.resolve();
    if (interrupt === "replace") controller.appear(replacement, {});
    if (interrupt === "disappear") controller.disappear(dial.id);
    if (interrupt === "touch") await controller.touch(dial.id);
    if (interrupt === "settings") controller.settingsChanged(dial.id, { displayStyle: "bars" });
    if (interrupt === "state") for (const subscriber of service.subscribers) subscriber(singleWindowState);
    if (interrupt === "press") await controller.press(dial.id);
    const latest = latestSvg(dial);
    const count = dial.feedback.length;
    releaseFrame();
    await Promise.all([rotation, queued]);
    if (interrupt === "replace" || interrupt === "disappear") {
      assert.equal(dial.settings.length, 1);
      assert.equal(replacement.settings.length, 0);
      assert.equal(replacement.feedback.length, interrupt === "replace" ? 1 : 0);
    }
    assert.equal(dial.feedback.length, count, "obsolete animation must not send another frame");
    assert.equal(latestSvg(dial), latest);
  });
}

test("limit inspector receives live status and stops after closing", () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const messages: unknown[] = [];
  controller.inspectorAppeared("inspector", async (payload) => { messages.push(payload); });
  assert.deepEqual(messages, [{ status: "connected", lastSuccessAt: 1_000 }]);
  for (const subscriber of service.subscribers) subscriber({ status: "loading", snapshot: null, error: null });
  assert.deepEqual(messages.at(-1), { status: "starting", lastSuccessAt: null });
  controller.inspectorDisappeared("inspector");
  for (const subscriber of service.subscribers) subscriber(readyState);
  assert.equal(messages.length, 2);
});


test("limit inspector Retry refreshes usage but ignores unrelated commands", async () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  controller.appear(new FakeDial("retry"), {});
  const action = new LimitBrowserAction(controller);
  for (const command of ["ignored", "refresh"]) {
    await action.onSendToPlugin({ type: "sendToPlugin", action: { id: "retry" }, payload: { command } } as unknown as Parameters<LimitBrowserAction["onSendToPlugin"]>[0]);
  }
  assert.equal(service.refreshCount, 1);
});


for (const interrupt of ["disappear", "settings"] as const) {
  test(`limit render failure cannot alert after ${interrupt}`, async () => {
    const service = new FakeService();
    const controller = new LimitBrowserController(service);
    const dial = new FakeDial("late-error");
    let rejectFeedback!: (error: Error) => void;
    dial.setFeedback = () => new Promise<void>((_resolve, reject) => { rejectFeedback = reject; });
    controller.appear(dial, {});
    const rejectOldRender = rejectFeedback;
    dial.setFeedback = async () => {};
    if (interrupt === "disappear") controller.disappear(dial.id);
    else controller.settingsChanged(dial.id, {});
    rejectOldRender(new Error("closed connection"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(dial.alertCount, 0);
  });
}

test("limit render alert failure does not create an unhandled rejection", async () => {
  const service = new FakeService();
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("failed-alert");
  dial.setFeedback = async () => { throw new Error("feedback unavailable"); };
  dial.showAlert = async () => {
    dial.alertCount += 1;
    throw new Error("alert unavailable");
  };
  controller.appear(dial, {});
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(dial.alertCount, 1);
  controller.disappear(dial.id);
});


test("dial group selection is independent and never substitutes a missing group", () => {
  const service = new FakeService();
  const collection = mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}},
    other: {limitName: "Research", primary: {usedPercent: 70, windowDurationMins: 60}},
  }}, 1000);
  service.state = {...readyState, collection};
  const controller = new LimitBrowserController(service);
  const first = new FakeDial("first");
  const second = new FakeDial("second");
  controller.appear(first, {});
  controller.appear(second, {limitGroupId: "other"});
  assert.match(latestSvg(first), />90%</u);
  assert.match(latestSvg(second), />30%</u);
  assert.match(latestSvg(second), /Research/u);
  controller.settingsChanged(first.id, {limitGroupId: "other"});
  assert.match(latestSvg(first), />30%</u);
  assert.equal(service.refreshCount, 0);
  service.state = {...service.state, collection: mapLimitGroups({rateLimitsByLimitId: {codex: {primary: {usedPercent: 20}}}})};
  for (const subscriber of service.subscribers) subscriber(service.state);
  assert.match(latestSvg(second), /Group unavailable/u);
  assert.doesNotMatch(latestSvg(second), />80%</u);
  service.state = {...service.state, collection};
  for (const subscriber of service.subscribers) subscriber(service.state);
  assert.match(latestSvg(second), />30%</u);
  controller.disappear(second.id);
  controller.appear(second, {limitGroupId: "other"});
  assert.match(latestSvg(second), />30%</u);
});


test("an open inspector follows the reappearing dial's group before the next refresh", () => {
  const service = new FakeService();
  service.state = { ...readyState, collection: mapLimitGroups({
    rateLimitsByLimitId: { codex: { primary: { usedPercent: 10 } } },
  }) };
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("reappearing");
  const statuses: string[] = [];
  controller.appear(dial, {});
  controller.inspectorAppeared(dial.id, async payload => { statuses.push(payload.status); });
  assert.equal(statuses.at(-1), "connected");
  controller.disappear(dial.id);
  controller.appear(dial, { limitGroupId: "missing" });
  assert.equal(statuses.at(-1), "group-unavailable");
});

test("dial inspector reports the selected group's timestamp and availability", () => {
  const service = new FakeService();
  const collection = mapLimitGroups({rateLimitsByLimitId: {
    codex: {primary: {usedPercent: 10}}, other: {limitName: "Research", primary: {usedPercent: 70}},
  }}, 2000);
  collection.groups.find(group => group.id === "other")!.snapshot!.capturedAt = 1000;
  collection.groups.find(group => group.id === "other")!.snapshot!.stale = true;
  service.state = {...readyState, collection};
  const controller = new LimitBrowserController(service);
  const target = new FakeDial("selected");
  controller.appear(target, {limitGroupId: "other"});
  const sent: { status?: string; lastSuccessAt?: number | null; limitGroups?: unknown[] }[] = [];
  controller.inspectorAppeared(target.id, async payload => {sent.push(payload);});
  assert.equal(sent.at(-1)?.status, "stale");
  assert.equal(sent.at(-1)?.lastSuccessAt, 1000);
  assert.equal(sent.at(-1)?.limitGroups?.length, 2);
  controller.settingsChanged(target.id, {limitGroupId: "missing"});
  assert.equal(sent.at(-1)?.status, "group-unavailable");
  assert.equal(sent.at(-1)?.lastSuccessAt, null);
  controller.inspectorDisappeared(target.id);
  controller.disappear(target.id);
});


test("missing quota windows display unavailable instead of a zero percentage", () => {
  const service = new FakeService();
  service.state = {...readyState, snapshot: {...readyState.snapshot!, fiveHour: null, weekly: null}};
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("empty");
  controller.appear(dial, {});
  assert.match(latestSvg(dial), /Usage unavailable/u);
  assert.doesNotMatch(latestSvg(dial), />0%</u);
});

test("the stale age and countdown on one dial share the same instant at a minute boundary", t => {
  const service = new FakeService();
  service.state = structuredClone(singleWindowState);
  service.state.status = "stale";
  const snapshot = service.state.snapshot!;
  snapshot.capturedAt = 60_000;
  snapshot.fiveHour!.resetsAt = 180;
  const controller = new LimitBrowserController(service);
  const dial = new FakeDial("boundary");
  let time = 119_999;
  t.mock.method(Date, "now", () => time++);
  controller.appear(dial, {});
  const svg = latestSvg(dial);
  assert.match(svg, />RESET 2m</u);
  assert.match(svg, />STALE · 0m</u);
});
