import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { build } from "esbuild";
import { CodexAppServerProvider } from "../../src/providers/codex-app-server-provider.js";
import { UsageService } from "../../src/services/usage-service.js";
import { inspectorConnectionPayload } from "../../src/ui/inspector-connection.js";

const html = await readFile(new URL("../../com.jelicanin.limitbeacon.sdPlugin/ui/index.html", import.meta.url), "utf8");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../../src/ui/inspector.ts", import.meta.url))],
  bundle: true, write: false, platform: "browser", format: "iife", target: "es2022",
});

// Only the DOM and Stream Deck socket boundary are faked; the actual inspector bundle runs below.
class Element extends EventTarget {
  attributes = new Map<string, string>();
  children: Element[] = [];
  textContent = "";
  hidden = false;
  disabled = false;
  value = "";
  style = { fontFamily: "" };
  focused = false;
  constructor(readonly tag: string) { super(); }
  get name(): string { return this.attributes.get("name") ?? ""; }
  get href(): string { return this.attributes.get("href") ?? ""; }
  set href(value: string) { this.attributes.set("href", value); }
  get tabIndex(): number { return Number(this.attributes.get("tabindex") ?? 0); }
  set tabIndex(value: number) { this.attributes.set("tabindex", String(value)); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  append(element: Element): void { this.children.push(element); }
  replaceChildren(): void { this.children = []; }
  focus(): void { this.focused = true; }
  click(): void { this.dispatchEvent(new Event("click", { cancelable: true })); }
}
class Input extends Element {}
class RadioList { value = ""; }

function setup(actionName = "codex-limits", settings: object = {}, markup = html, deferGlobals = false) {
  const nodes: Element[] = [];
  for (const match of markup.matchAll(/<([a-z][\w-]*)\b([^>]*)>/giu)) {
    const tag = match[1]!;
    const element = tag === "input" || tag === "select" ? new Input(tag) : new Element(tag);
    for (const attr of match[2]!.matchAll(/([\w-]+)(?:="([^"]*)")?/gu)) {
      element.setAttribute(attr[1]!, attr[2] ?? "");
    }
    element.hidden = element.attributes.has("hidden");
    element.value = element.getAttribute("value") ?? "";
    nodes.push(element);
  }
  const matches = (element: Element, selector: string): boolean => {
    if (selector.startsWith(".")) return element.getAttribute("class")?.split(" ").includes(selector.slice(1)) ?? false;
    const attribute = /^\[([^=\]]+)(?:=([^\]]+))?\]$/u.exec(selector)!;
    return attribute[2] === undefined ? element.attributes.has(attribute[1]!) : element.getAttribute(attribute[1]!) === attribute[2];
  };
  const byId = (id: string) => nodes.find(node => node.getAttribute("id") === id)!;
  const form = byId("settings-form") as Element & { elements: { namedItem(name: string): Element | RadioList | null } };
  const radioValues = new Map<string, RadioList>();
  form.elements = {
    namedItem(name) {
      const fields = nodes.filter(node => node.name === name);
      if (fields.length > 1) {
        if (!radioValues.has(name)) radioValues.set(name, new RadioList());
        return radioValues.get(name)!;
      }
      return fields[0] ?? null;
    },
  };
  const sent: Record<string, unknown>[] = [];
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor(_url: string) { super(); socket = this; }
    send(message: string): void { sent.push(JSON.parse(message)); }
  }
  let socket!: Socket;
  const window = {} as { connectElgatoStreamDeckSocket: (...args: string[]) => void };
  runInNewContext(bundle.outputFiles[0]!.text, {
    window, document: {
      getElementById: byId,
      querySelector: (selector: string) => nodes.find(node => matches(node, selector)),
      querySelectorAll: (selector: string) => nodes.filter(node => matches(node, selector)),
      createElement: (tag: string) => new Element(tag),
      documentElement: nodes[0],
    },
    FormData: class { get(name: string) { return form.elements.namedItem(name)?.value ?? null; } },
    WebSocket: Socket, HTMLInputElement: Input, HTMLSelectElement: Input, RadioNodeList: RadioList,
  });
  window.connectElgatoStreamDeckSocket("12345", "inspector-1", "registerPropertyInspector", "{}", JSON.stringify({
    action: `com.jelicanin.limitbeacon.${actionName}`, payload: { settings },
  }));
  socket.dispatchEvent(new Event("open"));
  function receiveSettings(event: "didReceiveSettings" | "didReceiveGlobalSettings", settings: object) {
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ event, payload: { settings } }) }));
  }
  if (!deferGlobals) receiveSettings("didReceiveGlobalSettings", {});
  return {
    byId, sent, nodes, receiveSettings,
    change(name: string, value: string, eventType: "input" | "change" | "focusout" = "change") {
      const field = form.elements.namedItem(name);
      assert.ok(field, `Missing control: ${name}`);
      const input = field instanceof RadioList || field.getAttribute("type") === "radio"
        ? nodes.find(node => node.name === name && node.getAttribute("type") === "radio"
          && node.getAttribute("value") === value)
        : field;
      assert.ok(input, `Missing option: ${name}=${value}`);
      field.value = value;
      const event = new Event(eventType);
      Object.defineProperty(event, "target", {value: input});
      form.dispatchEvent(event);
    },
    receive(payload: unknown) {
      socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({event: "sendToPropertyInspector", payload}) }));
    },
  };
}

for (const action of ["limit-browser", "daily-tokens", "credits-spend", "activity-stats", "neo-limits"]) {
  test(`${action} exposes connection failures and sends Retry to its own action`, () => {
    const host = setup(action);
    host.receive({ status: "error" });
    const status = host.nodes.find(node => node.getAttribute("class") === "status")!;
    assert.equal(status.hidden, false);
    assert.equal(host.byId("status-title").textContent, "Could not refresh");
    host.byId("status-action").children[0]!.click();
    assert.deepEqual(host.sent.at(-1), {
      event: "sendToPlugin", action: `com.jelicanin.limitbeacon.${action}`, context: "inspector-1", payload: {command: "refresh"},
    });
  });
}

test("tabs support roving focus, arrows with wrapping, Home and End", () => {
  const host = setup();
  const general = host.byId("general-tab");
  const advanced = host.byId("advanced-tab");
  const help = host.byId("help-tab");
  assert.equal(general.tabIndex, 0);
  assert.equal(advanced.tabIndex, -1);
  assert.equal(help.tabIndex, -1);
  const press = (tab: Element, key: string) => {
    const event = new Event("keydown", {cancelable: true});
    Object.defineProperty(event, "key", {value: key});
    tab.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };
  press(general, "ArrowLeft");
  assert.equal(help.getAttribute("aria-selected"), "true");
  assert.equal(help.focused, true);
  assert.equal(host.byId("help-panel").hidden, false);
  assert.equal(host.byId("general-panel").hidden, true);
  assert.equal(general.tabIndex, -1);
  press(help, "ArrowRight");
  assert.equal(general.getAttribute("aria-selected"), "true");
  press(general, "End");
  assert.equal(help.getAttribute("aria-selected"), "true");
  press(help, "Home");
  assert.equal(general.getAttribute("aria-selected"), "true");
  advanced.click();
  assert.equal(advanced.tabIndex, 0);
  assert.equal(host.byId("advanced-panel").hidden, false);
});

for (const action of ["codex-limits", "limit-browser", "daily-tokens", "credits-spend", "activity-stats", "neo-limits"]) {
  test(`${action} can test its connection even when Codex is missing`, () => {
    const host = setup(action);
    host.receive({status: "codex-missing", lastSuccessAt: null});
    const button = host.byId("test-connection");
    assert.ok(button, "Connection test must be available in Advanced");
    button.click();
    assert.deepEqual(host.sent.at(-1), {
      event: "sendToPlugin", action: `com.jelicanin.limitbeacon.${action}`, context: "inspector-1", payload: {command: "refresh"},
    });
  });
}

test("inspector shows the last successful update and rejects invalid timestamps", () => {
  const host = setup();
  host.receive({status: "connected", lastSuccessAt: 1_792_000_000_000});
  const time = host.byId("last-success");
  assert.ok(time, "Last successful refresh must be visible");
  assert.match(time.textContent, /^Last successful update: /);
  assert.equal(time.hidden, false);
  const lastText = time.textContent;
  host.receive({status: "stale", lastSuccessAt: 1_792_000_000_000});
  assert.equal(time.textContent, lastText);
  for (const value of [null, -1, 1e30, "<script>bad</script>"]) {
    host.receive({status: "error", lastSuccessAt: value});
    assert.equal(time.hidden, true);
  }
});

test("stale status explains a safe categorized reason and ignores unknown values", () => {
  const host = setup("daily-tokens");
  host.receive({status: "stale", lastSuccessAt: 1, staleReason: "timeout"});
  assert.match(host.byId("status-detail").textContent, /timed out/i);
  host.receive({status: "stale", lastSuccessAt: 1, staleReason: "permission-unconfirmed"});
  assert.match(host.byId("status-detail").textContent, /permission.*last confirmed/i);
  assert.doesNotMatch(host.byId("status-detail").textContent, /group/i);
  host.receive({status: "stale", lastSuccessAt: 1, staleReason: "<script>private</script>"});
  assert.equal(host.byId("status-detail").textContent, "The last good values remain visible.");
});


for (const action of ["codex-limits", "limit-browser"]) {
  test(`${action} saves the selected group locally and preserves it when options disappear`, () => {
    const host = setup(action, {limitGroupId: "research", activeIndex: 1});
    host.receive({status: "connected", lastSuccessAt: 1000, limitGroups: [
      {id: "codex", label: "Codex", available: true},
      {id: "research", label: "Research <safe>", available: true},
    ]});
    const select = host.byId("limit-group");
    assert.ok(select, "A group selector must be available");
    assert.equal(select.value, "research");
    assert.equal(select.children.find(option => option.value === "research")?.textContent, "Research <safe>");
    host.change("limitGroupId", "codex");
    const message = host.sent.at(-1)!;
    assert.equal(message.event, "setSettings");
    assert.equal((message.payload as Record<string, unknown>).limitGroupId, "codex");
    if (action === "limit-browser") assert.equal((message.payload as Record<string, unknown>).activeIndex, 1);
    host.receive({status: "group-unavailable", lastSuccessAt: null, limitGroups: []});
    assert.equal(select.value, "codex");
    assert.match(select.children.find(option => option.value === "codex")?.textContent ?? "", /unavailable/i);
    assert.equal(host.byId("status-title").textContent, "Group unavailable");
    host.receive({status: "connected", lastSuccessAt: 2000, limitGroups: [{id: "codex", label: "Codex", available: true}]});
    assert.equal(select.value, "codex");
  });
}

test("account changes clear group names even when the next refresh fails", async (t) => {
  let notify!: (method: string, params: unknown) => void;
  let offline = false;
  const provider = new CodexAppServerProvider({
    createClient: async (onNotification) => {
      notify = onNotification;
      return {
        async request<T>() {
          if (offline) throw new Error("offline");
          return { rateLimitsByLimitId: {
            team: { limitName: "Old team", primary: { usedPercent: 20 } },
            other: { limitName: "Other group", primary: { usedPercent: 50 } },
          } } as T;
        },
        close: async () => {},
      };
    },
  });
  const service = new UsageService(provider);
  t.after(() => service.close());
  const hosts = ["codex-limits", "limit-browser", "neo-limits"].map(action =>
    setup(action, { limitGroupId: "team" }));
  service.subscribe(state => {
    for (const host of hosts) host.receive(inspectorConnectionPayload(state));
  });
  const menus = hosts.map(host => host.byId("limit-group"));
  const labels = (menu: Element) => menu.children.map(option => option.textContent);
  await service.refresh();
  for (const menu of menus) assert.ok(labels(menu).includes("Old team"));

  offline = true;
  await assert.rejects(service.refresh(), /offline/);
  for (const menu of menus) assert.ok(labels(menu).includes("Old team"));
  notify("account/updated", {});
  const refresh = assert.rejects(service.refresh(), /offline/);
  for (const menu of menus) assert.ok(!labels(menu).includes("Old team"));
  await refresh;
  for (const menu of menus) {
    assert.equal(menu.value, "team");
    assert.deepEqual(labels(menu), ["Automatic", "Selected group (unavailable)"]);
  }
});

for (const [draft, confirmation] of [["/example/new", "change"], ["", "focusout"]] as const) {
  test(`an executable draft survives settings arriving before ${confirmation}`, () => {
    const host = setup("limit-browser", {}, html, true);
    const start = host.sent.length;
    const field = host.nodes.find(node => node.name === "codexExecutable")!;
    host.byId("advanced-tab").click();
    field.focus();
    host.change(field.name, "/example/n", "input");
    host.change(field.name, draft, "input");
    host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: -1 });
    assert.equal(field.value, draft);
    host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 30, codexExecutable: "/example/old" });
    assert.equal(field.value, draft);
    assert.deepEqual(host.sent.slice(start), []);
    host.change(field.name, field.value, confirmation);
    if (confirmation === "change") host.change(field.name, field.value, "focusout");
    assert.deepEqual(host.sent.slice(start), [{
      event: "setGlobalSettings", context: "inspector-1",
      payload: { refreshMinutes: 30, codexExecutable: draft },
    }]);
    host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 15, codexExecutable: "/example/next" });
    assert.equal(field.value, "/example/next");
    assert.equal(host.sent.length, start + 1);
  });
}

test("an interval edit and unfinished path wait for one confirmation", () => {
  const host = setup("codex-limits", {}, html, true);
  const start = host.sent.length;
  host.change("refreshMinutes", "15");
  host.change("codexExecutable", "/example/new", "input");
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 30, codexExecutable: "/example/old" });
  assert.equal(host.nodes.find(node => node.name === "codexExecutable")?.value, "/example/new");
  assert.deepEqual(host.sent.slice(start), []);
  host.change("codexExecutable", "/example/new");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "/example/new" },
  }]);
});

test("early interval edits wait for global settings and preserve the host's executable override", () => {
  const host = setup("limit-browser", {}, html, true);
  const start = host.sent.length;
  host.change("refreshMinutes", "30");
  host.change("refreshMinutes", "15");
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: -1 });
  assert.deepEqual(host.sent.slice(start), []);
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 5, codexExecutable: "/example/codex" });
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "/example/codex" },
  }]);
  assert.equal(host.nodes.find(node => node.name === "refreshMinutes")?.value, "15");
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 15, codexExecutable: "/example/codex" });
  assert.equal(host.sent.length, start + 1);
});

for (const [field, first, latest, partial, expected] of [
  ["refreshMinutes", "30", "15", { refreshMinutes: -1 }, { refreshMinutes: 15, codexExecutable: "/example/codex" }],
  ["codexExecutable", "/example/draft", "/example/new", { codexExecutable: 42 }, { refreshMinutes: 30, codexExecutable: "/example/new" }],
] as const) {
  test(`editing ${field} between a malformed partial reply and a full reply preserves the other field`, () => {
    const host = setup("limit-browser", {}, html, true);
    const start = host.sent.length;
    host.change(field, first);
    host.receiveSettings("didReceiveGlobalSettings", partial);
    host.change(field, latest);
    assert.deepEqual(host.sent.slice(start), []);
    host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 30, codexExecutable: "/example/codex" });
    assert.deepEqual(host.sent.slice(start), [{
      event: "setGlobalSettings", context: "inspector-1", payload: expected,
    }]);
  });
}

for (const [field, value, stored] of [
  ["codexExecutable", "/tools/codex", { refreshMinutes: 15, codexExecutable: 42 }],
  ["refreshMinutes", "15", { refreshMinutes: -1, codexExecutable: "/tools/codex" }],
] as const) {
  test(`an early correction to ${field} saves a complete record before Test connection`, () => {
    const host = setup("codex-limits", {}, html, true);
    const start = host.sent.length;
    host.change(field, value);
    assert.equal(host.sent.length, start);
    host.receiveSettings("didReceiveGlobalSettings", stored);
    const payload = { refreshMinutes: 15, codexExecutable: "/tools/codex" };
    assert.deepEqual(host.sent.slice(start), [{
      event: "setGlobalSettings", context: "inspector-1", payload,
    }]);
    host.byId("test-connection").click();
    assert.equal(host.sent.at(-1)?.event, "sendToPlugin");
    host.receiveSettings("didReceiveGlobalSettings", payload);
    assert.equal(host.sent.length, start + 2);
  });
}

test("repairing the first invalid interval preserves the incoming path and discards obsolete fields", () => {
  const host = setup("codex-limits", {}, html, true);
  const start = host.sent.length;
  host.receiveSettings("didReceiveGlobalSettings", {
    refreshMinutes: -1, codexExecutable: "/tools/codex", notificationsEnabled: true, basis: "used",
  });
  assert.equal(host.sent.length, start);
  assert.equal(host.nodes.find(node => node.name === "codexExecutable")?.value, "/tools/codex");
  host.change("refreshMinutes", "15");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "/tools/codex" },
  }]);
});

test("repairing the first invalid path keeps early edits and waits for every correction", () => {
  const host = setup("codex-limits", {}, html, true);
  const start = host.sent.length;
  host.change("refreshMinutes", "15");
  host.receiveSettings("didReceiveGlobalSettings", {
    refreshMinutes: 5, codexExecutable: 42, notificationsEnabled: true,
  });
  assert.equal(host.sent.length, start);
  host.change("codexExecutable", "");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "" },
  }]);
});

test("early executable edits keep the incoming interval and do not delay key edits", () => {
  const host = setup("codex-limits", {}, html, true);
  const start = host.sent.length;
  host.change("codexExecutable", "/tools/codex");
  host.change("refreshMinutes", "");
  host.change("displayStyle", "rings");
  assert.deepEqual(host.sent.slice(start).map(message => message.event), ["setSettings"]);
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 30 });
  assert.deepEqual(host.sent.at(-1)?.payload, { refreshMinutes: 30, codexExecutable: "/tools/codex" });
});

test("early edits to both connection fields are saved once, including an explicit clear", () => {
  const host = setup("daily-tokens", {}, html, true);
  const start = host.sent.length;
  host.change("refreshMinutes", "15");
  host.change("codexExecutable", "");
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: 30, codexExecutable: "/old/codex" });
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "" },
  }]);
});

test("connection changes save only global settings and preserve the host's executable override", () => {
  const host = setup("codex-limits", { limitGroupId: "team", window: "secondary" });
  const start = host.sent.length;
  host.receiveSettings("didReceiveGlobalSettings", { codexExecutable: "/example/codex", refreshMinutes: 5 });
  host.change("refreshMinutes", "15");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { codexExecutable: "/example/codex", refreshMinutes: 15 },
  }]);
});

test("connection edits work while a key threshold is invalid and do not clear its error", () => {
  const host = setup();
  const start = host.sent.length;
  host.change("criticalThreshold", "45");
  assert.equal(host.byId("threshold-error").hidden, false);
  host.byId("advanced-tab").click();
  host.change("refreshMinutes", "15");
  host.change("codexExecutable", "/tools/codex");
  assert.deepEqual(host.sent.slice(start), [
    { event: "setGlobalSettings", context: "inspector-1", payload: { refreshMinutes: 15, codexExecutable: "" } },
    { event: "setGlobalSettings", context: "inspector-1", payload: { refreshMinutes: 15, codexExecutable: "/tools/codex" } },
  ]);
  host.byId("general-tab").click();
  assert.equal(host.byId("threshold-error").hidden, false);
  host.change("criticalThreshold", "25");
  assert.equal(host.byId("threshold-error").hidden, true);
  assert.equal(host.sent.at(-1)?.event, "setSettings");
});

test("a missing refresh choice cannot block a key edit or report a threshold error", () => {
  const host = setup("codex-limits", { limitGroupId: "team", window: "secondary" });
  const start = host.sent.length;
  host.change("refreshMinutes", "");
  host.change("displayStyle", "rings");
  assert.equal(host.byId("threshold-error").hidden, true);
  assert.deepEqual(host.sent.slice(start), [{
    event: "setSettings", context: "inspector-1", action: "com.jelicanin.limitbeacon.codex-limits",
    payload: {
      displayStyle: "rings", limitGroupId: "team", window: "secondary", basis: "remaining",
      resetStyle: "countdown", warningThreshold: 35, criticalThreshold: 15,
    },
  }]);
});

test("legacy settings in the wrong scope never cross over to the saved payload", () => {
  const host = setup("codex-limits", { limitGroupId: "team", window: "secondary", refreshMinutes: 0 });
  host.receiveSettings("didReceiveGlobalSettings", {
    refreshMinutes: 30, codexExecutable: "/tools/codex", warningThreshold: "obsolete",
  });
  host.receiveSettings("didReceiveGlobalSettings", { refreshMinutes: -1, codexExecutable: "/bad" });
  const start = host.sent.length;
  host.change("refreshMinutes", "15");
  host.change("basis", "used");
  assert.deepEqual(host.sent.slice(start), [
    { event: "setGlobalSettings", context: "inspector-1", payload: { refreshMinutes: 15, codexExecutable: "/tools/codex" } },
    { event: "setSettings", context: "inspector-1", action: "com.jelicanin.limitbeacon.codex-limits",
      payload: { limitGroupId: "team", window: "secondary", basis: "used", warningThreshold: 35,
        criticalThreshold: 15, displayStyle: "bars", resetStyle: "countdown" } },
  ]);
});

test("a broken saved threshold can be corrected without losing the key selection or writing defaults", () => {
  const saved = { limitGroupId: "team", window: "secondary", basis: "used", displayStyle: "rings",
    warningThreshold: 35, criticalThreshold: 45, resetStyle: "local-time" };
  const host = setup("codex-limits", saved);
  assert.equal(host.byId("threshold-error").hidden, false);
  assert.equal(host.byId("quota-window").value, "secondary");
  assert.equal(host.byId("limit-group").value, "team");
  assert.equal(host.sent.some(message => message.event === "setSettings"), false);
  const start = host.sent.length;
  host.change("refreshMinutes", "15");
  host.change("warningThreshold", "50");
  assert.equal(host.byId("threshold-error").hidden, true);
  assert.deepEqual(host.sent.slice(start), [
    { event: "setGlobalSettings", context: "inspector-1", payload: { refreshMinutes: 15, codexExecutable: "" } },
    { event: "setSettings", context: "inspector-1", action: "com.jelicanin.limitbeacon.codex-limits",
      payload: { ...saved, warningThreshold: 50 } },
  ]);
  host.receiveSettings("didReceiveSettings", saved);
  assert.equal(host.byId("threshold-error").hidden, false);
  host.receiveSettings("didReceiveSettings", { ...saved, criticalThreshold: 10 });
  assert.equal(host.byId("threshold-error").hidden, true);
  assert.equal(host.sent.length, start + 2);
});

test("a missing or malformed critical threshold is not saved as zero", () => {
  const host = setup("codex-limits", { criticalThreshold: "broken" });
  const start = host.sent.length;
  assert.equal(host.byId("threshold-error").hidden, false);
  host.change("criticalThreshold", "");
  host.change("displayStyle", "rings");
  assert.equal(host.sent.length, start);
  host.change("criticalThreshold", "0");
  assert.equal(host.byId("threshold-error").hidden, true);
  assert.equal(host.sent.length, start + 1);
  assert.equal((host.sent.at(-1)?.payload as Record<string, unknown>).criticalThreshold, 0);
});

test("changing the Limit Browser display preserves the latest dial position and group", () => {
  const host = setup("limit-browser");
  const keyControls = host.nodes.filter(node => node.attributes.has("data-key-only"));
  assert.ok(keyControls.length > 0 && keyControls.every(control => control.hidden));
  assert.equal(host.nodes.find(node => node.attributes.has("data-configurable-display"))?.hidden, false);
  const start = host.sent.length;
  host.receiveSettings("didReceiveSettings", {
    activeIndex: 2, limitGroupId: "team", basis: "used", displayStyle: "rings",
  });
  host.change("displayStyle", "bars");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setSettings", action: "com.jelicanin.limitbeacon.limit-browser", context: "inspector-1",
    payload: { activeIndex: 2, limitGroupId: "team", basis: "used", displayStyle: "bars" },
  }]);
});

test("the inspector host cannot select a missing radio option or rewrite the remaining one", () => {
  const withoutRings = html.replace(/<input [^>]*name="displayStyle" value="rings"[^>]*>/u, "");
  const host = setup("codex-limits", {}, withoutRings);
  const start = host.sent.length;
  assert.throws(() => host.change("displayStyle", "rings"), /Missing option: displayStyle=rings/);
  assert.equal(host.sent.length, start);
  assert.deepEqual(host.nodes.filter(n => n.name === "displayStyle").map(n => n.value), ["bars"]);
});

test("each key display choice is saved to that key alone", () => {
  const host = setup("codex-limits", { limitGroupId: "team", window: "secondary" });
  const styles = host.nodes.filter(node => node.name === "displayStyle" && node.getAttribute("type") === "radio");
  assert.deepEqual(styles.map(node => node.getAttribute("value")).sort(), ["bars", "rings"]);
  const start = host.sent.length;
  for (const displayStyle of ["rings", "bars"]) {
    host.change("displayStyle", displayStyle);
    assert.deepEqual(host.sent.at(-1), {
      event: "setSettings", action: "com.jelicanin.limitbeacon.codex-limits", context: "inspector-1",
      payload: {
        displayStyle, limitGroupId: "team", window: "secondary", basis: "remaining",
        resetStyle: "countdown", warningThreshold: 35, criticalThreshold: 15,
      },
    });
  }
  assert.equal(host.sent.length, start + 2);
});

for (const [action, title] of [
  ["daily-tokens", "Daily Tokens"],
  ["credits-spend", "Credits & Spend"],
  ["activity-stats", "Activity Stats"],
] as const) {
  test(`${title} shows its own guide and hides group and display settings`, () => {
    const host = setup(action);
    assert.equal(host.byId("specialized-guide").hidden, false);
    assert.equal(host.byId("specialized-guide-title").textContent, title);
    assert.equal(host.byId("limit-group-field").hidden, true);
    const display = host.nodes.find(node => node.attributes.has("data-configurable-display"));
    assert.equal(display?.hidden, true);
  });
}

test("Neo inspector keeps window and group selection together without writing key-only settings", () => {
  const host = setup("neo-limits", {limitGroupId:"team", window:"secondary"});
  assert.equal(host.byId("quota-window-field")?.hidden, false);
  assert.equal(host.nodes.filter(n => n.attributes.has("data-configurable-display")).every(n=>n.hidden), true);
  assert.match(host.byId("specialized-guide-controls").textContent, /display-only/i);
  host.change("limitGroupId", "codex");
  assert.deepEqual(host.sent.at(-1), {event:"setSettings", action:"com.jelicanin.limitbeacon.neo-limits", context:"inspector-1",
    payload:{limitGroupId:"codex",window:"secondary"}});
  host.change("window", "primary");
  assert.deepEqual(host.sent.at(-1)?.payload, {limitGroupId:"codex",window:"primary"});
  assert.equal(host.byId("limit-group-field").hidden, false);
});


test("key inspector saves its quota window while preserving existing presentation settings", () => {
  const host = setup("codex-limits", {limitGroupId: "research", window: "secondary", basis: "used",
    displayStyle: "rings", resetStyle: "local-time", warningThreshold: 40, criticalThreshold: 20});
  assert.equal(host.byId("quota-window-field").hidden, false);
  assert.equal(host.byId("quota-window").value, "secondary");
  host.change("window", "primary");
  assert.deepEqual(host.sent.at(-1), {event: "setSettings", action: "com.jelicanin.limitbeacon.codex-limits",
    context: "inspector-1", payload: {limitGroupId: "research", window: "primary", basis: "used",
      displayStyle: "rings", resetStyle: "local-time", warningThreshold: 40, criticalThreshold: 20}});
  host.change("limitGroupId", "codex");
  assert.equal((host.sent.at(-1)?.payload as {window: string}).window, "primary");
});

test("legacy key settings expose automatic quota selection without changing dial controls", () => {
  const host = setup();
  assert.equal(host.byId("quota-window").value, "automatic");
  for (const action of ["limit-browser", "daily-tokens", "credits-spend", "activity-stats"]) {
    assert.equal(setup(action).byId("quota-window-field").hidden, true);
  }
});

test("obsolete desktop preferences do not appear in the inspector or trigger automatic writes", () => {
  const host = setup("codex-limits", { warningThreshold: 35, criticalThreshold: 45 }, html, true);
  const start = host.sent.length;
  host.receiveSettings("didReceiveGlobalSettings", {
    refreshMinutes: 30, codexExecutable: "/tools/codex", notificationsEnabled: true,
  });
  assert.equal(host.sent.length, start);
  assert.equal(host.nodes.some(node => node.name === "notificationsEnabled"), false);
  host.change("refreshMinutes", "15");
  assert.deepEqual(host.sent.slice(start), [{
    event: "setGlobalSettings", context: "inspector-1",
    payload: { refreshMinutes: 15, codexExecutable: "/tools/codex" },
  }]);
  assert.equal(host.byId("threshold-error").hidden, false);
});

test("early connection edits preserve the host path and ignore obsolete desktop preferences", () => {
  for (const notificationsEnabled of [true, false, "invalid"]) {
    const host = setup("daily-tokens", {}, html, true);
    const start = host.sent.length;
    host.change("refreshMinutes", "15");
    assert.equal(host.sent.length, start);
    host.receiveSettings("didReceiveGlobalSettings", { notificationsEnabled, codexExecutable: "/tools/codex" });
    assert.deepEqual(host.sent.slice(start), [{
      event: "setGlobalSettings", context: "inspector-1",
      payload: { refreshMinutes: 15, codexExecutable: "/tools/codex" },
    }]);
  }
});

test("primary key preview is opt-in and saves the duration per key", () => {
  const host = setup();
  assert.ok(host.byId("key-press-field").hidden);
  host.change("window", "primary");
  assert.equal(host.byId("key-press-field").hidden, false);
  assert.ok(host.byId("preview-duration").hidden);
  const payload = () => host.sent.at(-1)!.payload as Record<string, unknown>;
  assert.equal(payload().previewSeconds, undefined);
  host.change("keyPress", "preview");
  assert.equal(host.byId("preview-duration").hidden, false);
  assert.equal(payload().previewSeconds, 5);
  for (const seconds of [3, 10]) {
    host.change("previewSeconds", String(seconds));
    assert.equal(host.sent.at(-1)!.event, "setSettings");
    assert.equal(payload().previewSeconds, seconds);
    assert.equal(payload().window, "primary");
  }
  host.receiveSettings("didReceiveSettings", { window: "primary", previewSeconds: 3 });
  assert.equal(host.byId("preview-seconds").value, "3");
  host.change("keyPress", "refresh");
  assert.equal(payload().previewSeconds, undefined);
  host.change("keyPress", "preview");
  host.change("window", "secondary");
  assert.ok(host.byId("key-press-field").hidden);
  assert.equal(payload().previewSeconds, undefined);
});
