import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerProvider, CodexProviderError } from "../../src/providers/codex-app-server-provider.js";
import { CodexLocatorError } from "../../src/platform/codex-locator.js";
import { UsageService } from "../../src/services/usage-service.js";
import { CodexLimitsController } from "../../src/actions/codex-limits-action.js";
import { LimitBrowserController } from "../../src/actions/limit-browser-action.js";
import { NeoLimitsController } from "../../src/actions/neo-limits-action.js";
import { mapLimitGroups } from "../../src/domain/limit-groups.js";

async function quotaDisplays(response: unknown, settings: object = {}) {
  let reads = 0;
  const service = new UsageService({
    async read() {
      reads++;
      if (response instanceof Error) throw response;
      return mapLimitGroups(response);
    },
    async readTokenUsage() { throw new Error("unexpected token read"); },
    async close() {},
  });
  let key = "";
  let neo = "";
  const noop = async () => {};
  try {
    new CodexLimitsController(service).appear({
      id: "key", showOk: noop, showAlert: noop,
      setImage: async image => { key = decodeURIComponent(image); },
    }, settings);
    new NeoLimitsController(service).appear({
      id: "neo", setFeedbackLayout: noop,
      setFeedback: async ({ canvas }) => { neo = decodeURIComponent(canvas); },
    }, settings);
    if (response instanceof Error) await assert.rejects(service.refresh(), error => error === response);
    else await service.refresh();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    return { key, neo };
  } finally {
    await service.close();
  }
}

test("key and Neo distinguish no available usage from an explicitly missing window", async () => {
  const response = { rateLimits: { primary: null, secondary: null } };
  for (const window of ["automatic", "primary", "secondary"]) {
    const displays = await quotaDisplays(response, { window });
    for (const svg of Object.values(displays)) {
      assert.match(svg, window === "automatic" ? />Usage unavailable</u : />Window unavailable</u);
      assert.doesNotMatch(svg, />\d+%</u);
    }
  }
});

const primary = { usedPercent: 100, windowDurationMins: 45 };
const secondary = { usedPercent: 27, windowDurationMins: 180 };
for (const [name, limits, window, percent, duration] of [
  ["exhausted primary", { primary, secondary }, "automatic", "0%", "45M"],
  ["explicit primary", { primary, secondary }, "primary", "0%", "45M"],
  ["explicit secondary", { primary, secondary }, "secondary", "73%", "3H"],
  ["only secondary", { primary: null, secondary }, "automatic", "73%", "3H"],
  ["unknown duration", { primary: { usedPercent: 7 } }, "automatic", "93%", "LIMIT"],
] as const) {
  test(`key and Neo agree on one window and its reported duration for ${name}`, async () => {
    const displays = await quotaDisplays({ rateLimitsByLimitId: {
      codex: { primary: { usedPercent: 10 } },
      team: { ...limits, limitName: "Team" },
    } }, { limitGroupId: "team", window });
    for (const svg of Object.values(displays)) {
      assert.deepEqual(svg.match(/>\d+%</gu), [`>${percent}<`]);
      assert.ok(svg.includes(`>${duration} `));
      assert.match(svg, />Team</u);
    }
  });
}

for (const [name, group, allowed, title] of [
  ["missing primary", "team", true, "Window unavailable"],
  ["missing group", "gone", true, "Group unavailable"],
  ["denial before missing group", "gone", false, "Usage blocked"],
  ["denial before missing window", "team", false, "Usage blocked"],
] as const) {
  test(`key and Neo never substitute a different percentage for ${name}`, async () => {
    const displays = await quotaDisplays({
      ordinaryUsageAllowed: allowed,
      rateLimitsByLimitId: { codex: { primary }, team: { primary: null, secondary } },
    }, { limitGroupId: group, window: "primary" });
    for (const svg of Object.values(displays)) {
      assert.ok(svg.includes(`>${title}<`));
      assert.doesNotMatch(svg, />\d+%</u);
    }
  });
}

test("key style, basis and thresholds stay local while Neo shows remaining quota", async () => {
  const { key, neo } = await quotaDisplays({ rateLimits: { primary: null, secondary } }, {
    basis: "used", displayStyle: "rings", warningThreshold: 90, criticalThreshold: 75,
  });
  assert.match(key, />3H · USED</u);
  assert.match(key, /fill="#FF6B6B">27%</u);
  assert.match(neo, />3H LEFT</u);
  assert.match(neo, /fill="#55C7E8">73%</u);
});

for (const [failure, keyTitle, neoTitle] of [
  [new CodexLocatorError("private-path"), "Install Codex", "Install Codex"],
  [new CodexProviderError("SIGN_IN_REQUIRED", "private-login"), "Sign in to Codex", "Sign in to Codex"],
  [new CodexProviderError("CODEX_INCOMPATIBLE", "private-schema"), "Codex changed", "Update Codex connection"],
  [new Error("private-details"), "Could not refresh", "Could not refresh"],
] as const) {
  test(`quota displays give safe guidance for ${keyTitle}`, async () => {
    const { key, neo } = await quotaDisplays(failure);
    assert.ok(key.includes(`>${keyTitle}<`));
    assert.ok(neo.includes(`>${neoTitle}<`));
    assert.doesNotMatch(key + neo, /private-|>\d+%</u);
  });
}

test("multiple surfaces share reads, preserve group identity through failures, and restore saved selection", async (t) => {
  const limits = (used: number) => ({ primary: { usedPercent: used, windowDurationMins: 15, resetsAt: null } });
  let response: unknown = { rateLimitsByLimitId: {
    codex: limits(10), research: { ...limits(70), limitName: "Research <safe>" },
  }};
  let calls = 0;
  const provider = new CodexAppServerProvider({ createClient: async () => ({
    request: async <T>(method: string) => {
      assert.equal(method, "account/rateLimits/read");
      calls += 1;
      if (response instanceof Error) throw response;
      return response as T;
    },
    close: async () => {},
  }) });
  const service = new UsageService(provider);
  t.after(() => service.close());
  const keys = new CodexLimitsController(service);
  const dials = new LimitBrowserController(service);
  const neo = new NeoLimitsController(service);
  const images = new Map<string, string>();
  const key = (id: string) => ({ id, setImage: async (image: string) => { images.set(id, image); }, showOk: async () => {}, showAlert: async () => {} });
  let saved: Record<string, unknown> = {};
  const dial = {
    id: "dial", setFeedback: async (data: Record<string, unknown>) => { images.set("dial", String(data.canvas)); },
    setSettings: async (settings: Record<string, unknown>) => { saved = settings; }, showAlert: async () => {},
  };
  const svg = (id: string) => decodeURIComponent(images.get(id)?.split(",").slice(1).join(",") ?? "");
  keys.appear(key("default"), {});
  keys.appear(key("research"), {limitGroupId: "research"});
  dials.appear(dial, {limitGroupId: "research"});
  neo.appear({
    id: "neo", setFeedbackLayout: async () => {},
    setFeedback: async ({ canvas }) => { images.set("neo", canvas); },
  }, { limitGroupId: "research" });
  await service.refresh();
  assert.equal(calls, 1);
  assert.match(svg("default"), />90%</u);
  assert.match(svg("research"), />30%</u);
  assert.match(svg("dial"), /Research &lt;safe&gt;/u);
  assert.doesNotMatch(svg("research"), /<safe>/u);
  assert.match(svg("dial"), /15M/u);
  await dials.touch("dial");
  assert.equal(saved.limitGroupId, "research");
  dials.disappear("dial");
  dials.appear(dial, saved);
  assert.match(svg("dial"), />70%</u);
  assert.equal(calls, 1);

  response = {rateLimitsByLimitId: {codex: limits(20), research: {...limits(700), limitName: "Research <safe>"}}};
  await service.refresh();
  assert.match(svg("default"), />80%</u);
  assert.match(svg("research"), /Group unavailable/u);
  response = {rateLimitsByLimitId: {codex: limits(25)}};
  await service.refresh();
  assert.match(svg("research"), /Group unavailable/u);
  assert.match(svg("dial"), /Group unavailable/u);
  response = {rateLimitsByLimitId: {codex: limits(25), research: {...limits(60), limitName: "Research <safe>"}}};
  await service.refresh();
  assert.match(svg("research"), />40%</u);
  assert.match(svg("dial"), />60%</u);
  assert.doesNotMatch(svg("research"), />STALE(?: · [^<]+)?</u);
  response = new Error("Network unavailable");
  await assert.rejects(service.refresh());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(svg("neo"), />40%</u);
  assert.match(svg("neo"), />STALE · \d+[mhd]</u);
  assert.match(svg("research"), />40%</u);
  assert.match(svg("research"), />STALE · [^<]+</u);
  assert.match(svg("dial"), />60%</u);
  assert.equal(calls, 5);
});

test("key, Limit Browser and Neo agree at reset, hour and day boundaries", async t => {
  const now = 1_800_000_000;
  t.mock.timers.enable({ apis: ["Date"], now: now * 1_000 });
  for (const [offset, countdown] of [
    [-1, "0m"], [0, "0m"], [1, "1m"], [3540, "59m"], [3541, "1h 0m"],
    [86340, "23h 59m"], [86341, "1d 0h"], [90000, "1d 1h"],
  ] as const) {
    const response = { rateLimits: { primary: { usedPercent: 85, windowDurationMins: 90, resetsAt: now + offset } } };
    const { key, neo } = await quotaDisplays(response);
    let dial = "";
    const browser = new LimitBrowserController({
      subscribe(receive) {
        receive({ status: "ready", snapshot: null, error: null, collection: mapLimitGroups(response) });
        return () => {};
      },
      async refresh() { throw new Error("unexpected refresh"); },
    });
    browser.appear({
      id: "countdown", async setSettings() {}, async showAlert() {},
      async setFeedback({ canvas }) { dial = decodeURIComponent(String(canvas)); },
    }, {});
    for (const svg of [key, dial, neo]) {
      assert.ok(svg.includes(`${countdown}</text>`), `Expected ${countdown} at offset ${offset}`);
      assert.match(svg, />90M /u);
      assert.match(svg, /fill="#FF6B6B"[^>]*>15%</u);
    }
    browser.disappear("countdown");
  }
});

test("an empty ring shows a zero percentage without a colored round cap", async () => {
  const { key } = await quotaDisplays({ rateLimits: { primary } }, { displayStyle: "rings" });
  assert.match(key, />0%</u);
  assert.match(key, /class="ring-track"/u);
  assert.match(key, /class="ring-fill" stroke="none"/u);
});
