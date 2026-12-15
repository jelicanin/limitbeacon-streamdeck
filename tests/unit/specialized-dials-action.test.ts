import assert from "node:assert/strict";
import test from "node:test";

import {
  ActivityStatsAction,
  CreditsSpendAction,
  DailyTokensAction,
  buildActivityCards,
  buildCreditsCards,
  buildDailyCards,
  SpecializedDialController,
} from "../../src/actions/specialized-dials-action.js";
import type { TokenUsageSnapshot } from "../../src/domain/token-usage.js";
import type { UsageSnapshot } from "../../src/domain/usage.js";
import type {
  TokenUsageServiceState,
  TokenUsageSubscriber,
  UsageServiceState,
  UsageSubscriber,
} from "../../src/services/usage-service.js";

const tokenSnapshot: TokenUsageSnapshot = {
  capturedAt: 1,
  daily: [
    { startDate: "2026-07-22", tokens: 700_000 },
    { startDate: "2026-07-21", tokens: 400_000 },
    { startDate: "2026-07-20", tokens: 100_000 },
  ],
  summary: {
    currentStreakDays: 3,
    lifetimeTokens: 123_500_000,
    longestRunningTurnSec: 905,
    longestStreakDays: 8,
    peakDailyTokens: 2_400_000,
  },
  stale: false,
};

const usageSnapshot: UsageSnapshot = {
  capturedAt: 1,
  fiveHour: { usedPercent: 20, remainingPercent: 80, durationMinutes: 300, resetsAt: null },
  weekly: null,
  planLabel: "plus",
  accountHealth: {
    credits: { hasCredits: true, unlimited: false, balance: "12.50" },
    individualLimit: { limit: "100", used: "40", remainingPercent: 60, resetsAt: 1_800_000_000 },
    spendControlReached: false,
    rateLimitReachedType: null,
    resetCreditsAvailable: 2,
  },
  stale: false,
};

test("daily cards use returned buckets and derive only the visible seven-day summaries", () => {
  const daily = buildDailyCards(tokenSnapshot, false, new Date(2026, 6, 22));
  const summary = buildDailyCards(tokenSnapshot, true, new Date(2026, 6, 22));

  assert.equal(daily.length, 3);
  assert.deepEqual(daily.map((card) => card.kind === "daily" ? card.value : null), ["700K", "400K", "100K"]);
  assert.equal(daily[0]?.kind === "daily" ? daily[0].label : null, "TODAY");
  assert.deepEqual(summary.map((card) => card.label), ["REPORTED TOTAL", "REPORTED AVG", "ACCOUNT PEAK"]);
  assert.deepEqual(summary.map((card) => card.value), ["1.2M", "400K", "2.4M"]);
});

test("daily card dates include the localized two-digit year", () => {
  const cards = buildDailyCards(tokenSnapshot, false, new Date(2026, 6, 22));
  const previousDay = cards[1];

  assert.equal(previousDay?.kind, "daily");
  assert.match(previousDay?.kind === "daily" ? previousDay.detail : "", /26/u);
});

test("daily summary does not invent a peak when Codex omits it", () => {
  const snapshot = { ...tokenSnapshot, summary: { ...tokenSnapshot.summary, peakDailyTokens: null } };
  assert.deepEqual(buildDailyCards(snapshot, true).map((card) => card.label), ["REPORTED TOTAL", "REPORTED AVG"]);
});

test("credits cards include only account data supplied by Codex", () => {
  const cards = buildCreditsCards(usageSnapshot);

  assert.deepEqual(cards.map((card) => card.label), ["CREDIT BALANCE", "SPEND LEFT", "RESET CREDITS"]);
  assert.deepEqual(cards.map((card) => card.value), ["12.50", "60%", "2"]);
  assert.deepEqual(buildCreditsCards({
    ...usageSnapshot,
    accountHealth: {
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      rateLimitReachedType: null,
      resetCreditsAvailable: null,
    },
  }), []);
});

test("reset credits use the legacy snapshot only when the account field is absent", () => {
  const collection = { capturedAt: 1, defaultGroupId: null, groups: [] };
  const reset = (fields: { resetCreditsAvailable?: number | null }) =>
    buildCreditsCards(usageSnapshot, { ...collection, ...fields }).find(card => card.id === "reset");
  assert.equal(reset({})?.value, "2");
  assert.equal(reset({ resetCreditsAvailable: null }), undefined);
  assert.equal(reset({ resetCreditsAvailable: 0 })?.value, "0");
});

test("credits status distinguishes included-usage denial from available spend", () => {
  const snapshot = structuredClone(usageSnapshot);
  snapshot.accountHealth.ordinaryUsageAllowed = false;
  const cards = buildCreditsCards(snapshot);
  assert.deepEqual(cards[0], {
    id: "blocked", kind: "stat", label: "ACCOUNT STATUS", value: "USAGE BLOCKED", detail: "CHECK CODEX", tone: "critical",
  });
  snapshot.accountHealth.ordinaryUsageAllowed = true;
  snapshot.accountHealth.spendControlReached = true;
  assert.equal(buildCreditsCards(snapshot).at(-1)?.id, "reached");
  assert.ok(cards.some(card => card.label === "CREDIT BALANCE"));
});

test("activity cards omit unavailable statistics", () => {
  const cards = buildActivityCards({
    ...tokenSnapshot,
    summary: { ...tokenSnapshot.summary, currentStreakDays: null, longestStreakDays: null },
  });

  assert.deepEqual(cards.map((card) => card.label), ["LIFETIME TOKENS", "PEAK DAY", "LONGEST TURN"]);
  assert.deepEqual(cards.map((card) => card.value), ["123.5M", "2.4M", "15m 5s"]);
});

test("long activity durations stay compact enough for the dial", () => {
  const cards = buildActivityCards({
    ...tokenSnapshot,
    summary: {
      ...tokenSnapshot.summary,
      lifetimeTokens: null,
      peakDailyTokens: null,
      currentStreakDays: null,
      longestStreakDays: null,
      longestRunningTurnSec: 771_653,
    },
  });

  assert.deepEqual(cards.map((card) => card.value), ["8d 22h"]);
});

class FakeService {
  rateState: UsageServiceState = { status: "ready", snapshot: usageSnapshot, error: null };
  tokenState: TokenUsageServiceState = { status: "ready", snapshot: tokenSnapshot, error: null };
  rateSubscribers = new Set<UsageSubscriber>();
  tokenSubscribers = new Set<TokenUsageSubscriber>();
  rateRefreshCount = 0;
  tokenRefreshCount = 0;

  subscribe(subscriber: UsageSubscriber): () => void {
    this.rateSubscribers.add(subscriber);
    subscriber(this.rateState);
    return () => this.rateSubscribers.delete(subscriber);
  }

  subscribeTokenUsage(subscriber: TokenUsageSubscriber): () => void {
    this.tokenSubscribers.add(subscriber);
    subscriber(this.tokenState);
    return () => this.tokenSubscribers.delete(subscriber);
  }

  async refresh(): Promise<UsageServiceState> {
    this.rateRefreshCount += 1;
    return this.rateState;
  }

  async refreshTokenUsage(): Promise<TokenUsageServiceState> {
    this.tokenRefreshCount += 1;
    return this.tokenState;
  }
}

class FakeDial {
  feedback: Array<Record<string, unknown>> = [];
  settings: Array<Record<string, unknown>> = [];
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

for (const kind of ["daily", "credits", "activity"] as const) {
  test(`${kind} dial alerts when a failed refresh publishes an error state`, async () => {
    const service = new FakeService();
    service.refresh = async () => {
      service.rateState = { status: "error", snapshot: null, error: new Error("offline") };
      for (const subscriber of service.rateSubscribers) subscriber(service.rateState);
      throw new Error("offline");
    };
    service.refreshTokenUsage = async () => {
      service.tokenState = { status: "error", snapshot: null, error: new Error("offline") };
      for (const subscriber of service.tokenSubscribers) subscriber(service.tokenState);
      throw new Error("offline");
    };
    const controller = new SpecializedDialController(service, kind);
    const dial = new FakeDial("refresh-error");
    controller.appear(dial, {});
    await controller.press(dial.id);
    assert.equal(dial.alertCount, 1);
  });
}

function latestSvg(dial: FakeDial): string {
  const canvas = dial.feedback.at(-1)?.canvas;
  assert.equal(typeof canvas, "string");
  return decodeURIComponent((canvas as string).slice("data:image/svg+xml,".length));
}

test("specialized dial displays the age of stale data", () => {
  const service = new FakeService();
  service.rateState = { status: "stale", error: null, snapshot: { ...usageSnapshot, capturedAt: Date.now() - 12 * 60_000, stale: true } };
  const controller = new SpecializedDialController(service, "credits");
  const dial = new FakeDial("stale-age");
  controller.appear(dial, {});
  assert.match(latestSvg(dial), /STALE · 12m/);
});

test("each specialized dial subscribes only to its required shared data channel", () => {
  const service = new FakeService();
  const daily = new SpecializedDialController(service, "daily");
  const credits = new SpecializedDialController(service, "credits");
  const activity = new SpecializedDialController(service, "activity");

  daily.appear(new FakeDial("daily"), {});
  credits.appear(new FakeDial("credits"), {});
  activity.appear(new FakeDial("activity"), {});

  assert.equal(service.tokenSubscribers.size, 2);
  assert.equal(service.rateSubscribers.size, 1);
});

test("rotation remains local to one specialized dial", async () => {
  const service = new FakeService();
  const controller = new SpecializedDialController(service, "activity");
  const first = new FakeDial("first");
  const second = new FakeDial("second");
  controller.appear(first, {});
  controller.appear(second, {});

  await controller.rotate(first.id, 1);

  assert.match(latestSvg(first), />PEAK DAY</u);
  assert.match(latestSvg(second), />LIFETIME TOKENS</u);
  assert.deepEqual(first.settings.at(-1), { activeIndex: 1, summary: false });
});

for (const kind of ["credits", "activity", "daily"] as const) {
  for (const changedCards of [false, true]) {
    test(`${kind} pending turns ${changedCards ? "stop at a different card list" : "survive a data update"}`, async () => {
      const service = new FakeService();
      const controller = new SpecializedDialController(service, kind);
      const dial = new FakeDial("pending");
      controller.appear(dial, {});
      const first = controller.rotate(dial.id, 1);
      const second = controller.rotate(dial.id, 1);
      if (kind === "credits") {
        const snapshot = { ...usageSnapshot, accountHealth: { ...usageSnapshot.accountHealth,
          resetCreditsAvailable: changedCards ? null : 9 } };
        for (const subscriber of service.rateSubscribers) subscriber({ ...service.rateState, snapshot });
      } else {
        const snapshot = { ...tokenSnapshot,
          daily: changedCards ? tokenSnapshot.daily.slice(1) : tokenSnapshot.daily,
          summary: { ...tokenSnapshot.summary, currentStreakDays: changedCards ? null : 9 },
        };
        for (const subscriber of service.tokenSubscribers) subscriber({ ...service.tokenState, snapshot });
      }
      await Promise.all([first, second]);
      assert.deepEqual(dial.settings.map(s => s.activeIndex), changedCards ? [1] : [1, 2]);
      if (!changedCards && kind === "credits") assert.match(latestSvg(dial), />9</u);
      if (!changedCards && kind === "activity") assert.match(latestSvg(dial), />9d</u);
    });
  }
}

test("a daily summary keeps queued turns when complete coverage changes only its labels", async () => {
  const service = new FakeService();
  const controller = new SpecializedDialController(service, "daily");
  const dial = new FakeDial("summary");
  controller.appear(dial, { summary: true });
  assert.match(latestSvg(dial), /REPORTED TOTAL/);
  const turns = [controller.rotate(dial.id, 1), controller.rotate(dial.id, 1)];
  const daily = Array.from({ length: 7 }, (_, i) => ({ startDate: `2026-07-${22 - i}`, tokens: 100 }));
  for (const subscriber of service.tokenSubscribers) {
    subscriber({ ...service.tokenState, snapshot: { ...tokenSnapshot, daily } });
  }
  await Promise.all(turns);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1, 2]);
  assert.match(latestSvg(dial), /ACCOUNT PEAK/);
});

test("a new day cancels a queued turn even if the number of daily cards stays the same", async () => {
  const service = new FakeService();
  const controller = new SpecializedDialController(service, "daily");
  const dial = new FakeDial("midnight");
  controller.appear(dial, {});
  const first = controller.rotate(dial.id, 1);
  const second = controller.rotate(dial.id, 1);
  const snapshot = { ...tokenSnapshot, daily: [
    { startDate: "2026-07-23", tokens: 123 },
    ...tokenSnapshot.daily.slice(0, 2),
  ] };
  for (const subscriber of service.tokenSubscribers) subscriber({ ...service.tokenState, snapshot });
  await Promise.all([first, second]);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1]);
  assert.match(latestSvg(dial), />700K</u);
});

test("a full turn through all credit cards does not swallow the next immediate tick", async () => {
  const controller = new SpecializedDialController(new FakeService(), "credits");
  const dial = new FakeDial("wrap");
  controller.appear(dial, {});
  await Promise.all([controller.rotate(dial.id, 3), controller.rotate(dial.id, 1)]);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1]);
  assert.match(latestSvg(dial), />SPEND LEFT</u);
});

test("touch toggles daily detail and summary but is inert for other specialized dials", async () => {
  const service = new FakeService();
  const dailyController = new SpecializedDialController(service, "daily");
  const creditsController = new SpecializedDialController(service, "credits");
  const daily = new FakeDial("daily");
  const credits = new FakeDial("credits");
  dailyController.appear(daily, {});
  creditsController.appear(credits, {});

  await dailyController.touch(daily.id);
  await creditsController.touch(credits.id);

  assert.match(latestSvg(daily), />REPORTED TOTAL</u);
  assert.deepEqual(daily.settings.at(-1), { activeIndex: 0, summary: true });
  assert.equal(credits.settings.length, 0);
});

test("press refreshes the channel used by each specialized dial", async () => {
  const service = new FakeService();
  const dailyController = new SpecializedDialController(service, "daily");
  const creditsController = new SpecializedDialController(service, "credits");
  const daily = new FakeDial("daily");
  const credits = new FakeDial("credits");
  dailyController.appear(daily, {});
  creditsController.appear(credits, {});

  await dailyController.press(daily.id);
  await creditsController.press(credits.id);

  assert.equal(service.tokenRefreshCount, 1);
  assert.equal(service.rateRefreshCount, 1);
  assert.equal(daily.alertCount + credits.alertCount, 0);
});

test("daily details and summaries share the latest seven calendar dates", () => {
  const snapshot = { ...tokenSnapshot, daily: [
    { startDate: "2026-07-14", tokens: 9_000 },
    ...Array.from({ length: 8 }, (_, index) => ({ startDate: `2026-07-${22 - index}`, tokens: 100 })),
  ] };
  const detail = buildDailyCards(snapshot, false);
  const summary = buildDailyCards(snapshot, true);
  assert.equal(detail.length, 7);
  assert.deepEqual(detail.map((card) => card.value), ["100", "100", "100", "100", "100", "100", "100"]);
  assert.equal(summary[0]?.label, "7D TOTAL");
  assert.equal(summary[0]?.value, "700");
  assert.equal(summary[1]?.value, "100");
});

test("gapped daily coverage neither spans older dates nor invents zero days", () => {
  const snapshot = { ...tokenSnapshot, daily: [
    { startDate: "2026-07-22", tokens: 600 },
    { startDate: "2026-07-20", tokens: 200 },
    { startDate: "2026-07-16", tokens: 100 },
    { startDate: "2026-07-15", tokens: 9_000 },
  ] };
  const detail = buildDailyCards(snapshot, false);
  const summary = buildDailyCards(snapshot, true);
  assert.equal(detail.length, 3);
  assert.deepEqual(detail.map((card) => card.kind === "daily" ? card.bars : null), [[17, 33, 100], [17, 33, 100], [17, 33, 100]]);
  assert.deepEqual(summary.slice(0, 2).map((card) => [card.label, card.value, card.detail]), [["REPORTED TOTAL", "900", "3 OF 7 DAYS"], ["REPORTED AVG", "300", "3 OF 7 DAYS"]]);
});

test("daily touch waits for the rotation write and supersedes its animation", async () => {
  const controller = new SpecializedDialController(new FakeService(), "daily");
  const dial = new FakeDial("overlap");
  const gate = Promise.withResolvers<void>();
  const completed: unknown[] = [];
  dial.setSettings = async settings => {
    dial.settings.push(settings);
    if (dial.settings.length === 1) await gate.promise;
    completed.push(settings.summary);
  };
  controller.appear(dial, {});
  const rotation = controller.rotate(dial.id, 1);
  const touch = controller.touch(dial.id);
  const started = dial.settings.length;
  gate.resolve();
  await Promise.all([rotation, touch]);
  assert.equal(started, 1);
  assert.deepEqual(completed, [false, true]);
  assert.match(latestSvg(dial), />REPORTED TOTAL</u);
  assert.equal(dial.feedback.length, 2, "only the initial and touched page should be sent");
});

test("a rejected summary touch restores the preceding successful turn after a redraw", async () => {
  const service = new FakeService();
  const controller = new SpecializedDialController(service, "daily");
  const dial = new FakeDial("summary");
  const gate = Promise.withResolvers<void>();
  dial.setSettings = async settings => {
    if (settings.summary) throw new Error("rejected");
    await gate.promise;
  };
  controller.appear(dial, {});
  const turn = controller.rotate(dial.id, 1);
  const touch = controller.touch(dial.id);
  for (const receive of service.tokenSubscribers) receive(service.tokenState);
  assert.match(latestSvg(dial), />700K</u);
  gate.resolve();
  await Promise.all([turn, touch]);
  assert.equal(dial.alertCount, 1);
  assert.match(latestSvg(dial), />400K</u);
  for (const receive of service.tokenSubscribers) receive(service.tokenState);
  assert.match(latestSvg(dial), />400K</u);
});

test("a failed specialized settings write and alert cannot strand the next turn", async () => {
  const controller = new SpecializedDialController(new FakeService(), "credits");
  const dial = new FakeDial("failed-write");
  controller.appear(dial, {});
  dial.setSettings = async settings => {
    dial.settings.push(settings);
    if (dial.settings.length === 1) throw new Error("write failed");
  };
  dial.showAlert = async () => { throw new Error("alert unavailable"); };
  await Promise.all([controller.rotate(dial.id, 1), controller.rotate(dial.id, 1)]);
  assert.deepEqual(dial.settings.map(s => s.activeIndex), [1, 2]);
  assert.match(latestSvg(dial), />RESET CREDITS</u);
});

for (const interrupt of ["disappear", "replace", "touch", "settings", "state", "press"] as const) {
  test(`specialized animation stops after ${interrupt} supersedes it`, async () => {
    const service = new FakeService();
    const controller = new SpecializedDialController(service, "daily");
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
    if (interrupt === "settings") controller.settingsChanged(dial.id, { summary: true });
    if (interrupt === "state") for (const subscriber of service.tokenSubscribers) subscriber({ status: "error", snapshot: null, error: new Error("unavailable") });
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

for (const kind of ["daily", "credits", "activity"] as const) {
  test(`${kind} inspector follows its own data channel and unsubscribes`, () => {
    const service = new FakeService();
    service.rateState = { status: "loading", snapshot: null, error: null };
    const controller = new SpecializedDialController(service, kind);
    const messages: unknown[] = [];
    controller.inspectorAppeared("inspector", async (payload) => { messages.push(payload); });
    assert.deepEqual(messages, [{ status: kind === "credits" ? "starting" : "connected", lastSuccessAt: kind === "credits" ? null : 1 }]);
    controller.inspectorDisappeared("inspector");
    for (const subscriber of service.rateSubscribers) subscriber(service.rateState);
    for (const subscriber of service.tokenSubscribers) subscriber(service.tokenState);
    assert.equal(messages.length, 1);
  });
}


for (const [kind, Action] of [["daily", DailyTokensAction], ["credits", CreditsSpendAction], ["activity", ActivityStatsAction]] as const) {
  test(`${kind} inspector Retry refreshes only its own channel`, async () => {
    const service = new FakeService();
    const controller = new SpecializedDialController(service, kind);
    controller.appear(new FakeDial("retry"), {});
    const action = new Action(controller);
    for (const command of ["ignored", "refresh"]) {
      await action.onSendToPlugin({ type: "sendToPlugin", action: { id: "retry" }, payload: { command } } as unknown as Parameters<DailyTokensAction["onSendToPlugin"]>[0]);
    }
    assert.equal(service.rateRefreshCount, kind === "credits" ? 1 : 0);
    assert.equal(service.tokenRefreshCount, kind === "credits" ? 0 : 1);
  });
}


for (const interrupt of ["disappear", "settings"] as const) {
  test(`specialized render failure cannot alert after ${interrupt}`, async () => {
    const service = new FakeService();
    const controller = new SpecializedDialController(service, "daily");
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

test("specialized render alert failure does not create an unhandled rejection", async () => {
  const service = new FakeService();
  const controller = new SpecializedDialController(service, "daily");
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

test("stale credit cards use the timestamp of their own reading", () => {
  const service = new FakeService();
  const now = Date.now();
  service.rateState = {
    status: "stale", error: null,
    snapshot: { ...usageSnapshot, capturedAt: now - 2 * 86_400_000, stale: true },
    collection: { capturedAt: now - 3 * 3_600_000, stale: true, resetCreditsAvailable: 4, groups: [], defaultGroupId: null },
  };
  const controller = new SpecializedDialController(service, "credits");
  const balance = new FakeDial("balance");
  const resets = new FakeDial("resets");
  controller.appear(balance, { activeIndex: 0 });
  controller.appear(resets, { activeIndex: 2 });
  assert.match(latestSvg(balance), /STALE · 2d/);
  assert.match(latestSvg(resets), /RESET CREDITS/);
  assert.match(latestSvg(resets), /STALE · 3h/);
});
