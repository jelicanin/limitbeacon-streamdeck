import assert from "node:assert/strict";
import test from "node:test";

import { renderKey, type UsageKeyViewModel } from "../../src/render/key-renderer.js";

function usage(overrides: Partial<UsageKeyViewModel> = {}): UsageKeyViewModel {
  return {
    type: "usage",
    basis: "remaining",
    displayStyle: "bars",
    stale: false,
    window: { label: "5H", percent: 76, reset: "2h 14m", severity: "healthy" },
    ...overrides,
  };
}

for (const displayStyle of ["bars", "rings"] as const) {
  test(`${displayStyle} renders one indicator, percentage, duration and reset`, () => {
    const svg = renderKey(usage({displayStyle}));
    assert.equal(svg.match(/class="(?:meter|ring)-track"/gu)?.length, 1);
    assert.equal(svg.match(/class="(?:meter|ring)-fill"/gu)?.length, 1);
    assert.equal(svg.match(/>\d+%</gu)?.length, 1);
    assert.match(svg, />76%</u);
    assert.match(svg, />5H(?: ·| <tspan)/u);
    assert.equal(svg.match(/>2h 14m</gu)?.length, 1);
  });
}

test("shows USED beside the selected window label", () => {
  const svg = renderKey(usage({basis: "used"}));
  assert.equal(svg.match(/ USED<\/text>/gu)?.length, 1);
});

test("uses the duration label supplied by Codex", () => {
  const svg = renderKey(usage({
    window: { label: "1D", percent: 76, reset: "6h", severity: "healthy" },
  }));

  assert.match(svg, />76%</u);
  assert.match(svg, />1D <tspan[^>]*>●<\/tspan> LEFT<\/text>/u);
  assert.match(svg, /x="72" y="24" class="single-label"/u);
  assert.match(svg, /x="72" y="136" class="single-reset" dominant-baseline="text-after-edge"/u);
  assert.doesNotMatch(svg, />7D /u);
});

test("warning and critical states differ by color", () => {
  const warning = renderKey(
    usage({ window: { label: "5H", percent: 30, reset: null, severity: "warning" } }),
  );
  const critical = renderKey(
    usage({ window: { label: "5H", percent: 10, reset: null, severity: "critical" } }),
  );

  assert.match(warning, /#F2B84B/u);
  assert.match(critical, /#FF6B6B/u);
});

test("stale state keeps values visible", () => {
  const svg = renderKey(usage({ stale: true }));

  assert.match(svg, />STALE</u);
  assert.match(svg, />76%</u);
});

test("stale state displays the age of the last successful reading", () => {
  const svg = renderKey(usage({ stale: true, staleAge: "12m" }));
  assert.match(svg, />STALE · 12m</u);
  assert.match(svg, /transform="translate\(0 12\) scale\(1 0\.9\)"/u);
  assert.match(svg, />76%</u);
});

test("setup and error states use short actionable labels", () => {
  assert.match(
    renderKey({ type: "message", tone: "setup", title: "Install Codex", hint: "Open setup" }),
    />Install Codex</u,
  );
  assert.match(
    renderKey({ type: "message", tone: "error", title: "Could not refresh", hint: "Press to retry" }),
    />Press to retry</u,
  );
});

test("loading state uses a large branded spinner", () => {
  const svg = renderKey({
    type: "message",
    tone: "loading",
    title: "Codex is starting",
    hint: "Please wait",
  });

  assert.match(svg, /class="loader"/u);
  assert.match(svg, /r="27"/u);
  assert.match(svg, />LimitBeacon<\/text>/u);
  assert.doesNotMatch(svg, />Codex is starting<\/text>/u);
});

test("dynamic message text is XML escaped", () => {
  const svg = renderKey({
    type: "message",
    tone: "error",
    title: "A < B & C",
    hint: 'Retry "now"',
  });

  assert.match(svg, /A &lt; B &amp; C/u);
  assert.match(svg, /Retry &quot;now&quot;/u);
  assert.doesNotMatch(svg, /A < B & C/u);
});

test("rendered UI contains no internal namespace", () => {
  assert.doesNotMatch(renderKey(usage()), /com\.jelicanin|limitbeacon-streamdeck/iu);
});

test("ring reset stays unavailable when Codex supplies no reset time", () => {
  const svg = renderKey(usage({displayStyle: "rings", window: {label: "5H", percent: 76, reset: null, severity: "healthy"}}));
  assert.equal(svg.match(/>Reset —</gu)?.length, 1);
  assert.doesNotMatch(svg, />No reset</u);
});

test("both key styles use the same short label for a missing reset", () => {
  for (const displayStyle of ["bars", "rings"] as const) {
    const svg = renderKey(usage({ displayStyle, window: { ...usage().window, reset: null } }));
    assert.match(svg, />Reset —</u);
  }
});

test("long group names stay within the key without clipping the reset time", () => {
  for (const displayStyle of ["bars", "rings"] as const) {
    const svg = renderKey(usage({
      displayStyle, groupLabel: "W & " + "W".repeat(32),
      window: { ...usage().window, reset: "12/31, 11:59 PM" },
    }));
    for (const value of ["W &amp; WWWWWWWWWWWWWWW…", "12/31, 11:59 PM"]) {
      const match = [...svg.matchAll(/<text [^>]*textLength="(\d+)"[^>]*>([^<]*)<\/text>/gu)]
        .find(([, , text]) => text === value);
      assert.ok(match && Number(match[1]) <= 132, value);
    }
    assert.equal(svg.match(/>76%</gu)?.length, 1);
  }
});

test("the full percentage stays inside the key ring with space for its stroke", () => {
  const svg = renderKey(usage({
    displayStyle: "rings", stale: true, staleAge: "1h", groupLabel: "Research",
    window: { ...usage().window, percent: 100 },
  }));
  const radius = Number(svg.match(/r="(\d+)" class="ring-track"/u)?.[1]);
  const width = Number(svg.match(/textLength="(\d+)"[^>]*>100%</u)?.[1]);
  assert.ok(width > 0 && width <= 2 * radius - 16);
  assert.equal(svg.match(/>STALE · 1h</gu)?.length, 1);
});
