# Contributing to LimitBeacon

## Reproduce the problem

Include the plugin, Stream Deck and OS versions, the action you used, the steps to reproduce, and what you expected to see. For quota issues, include the [group and window choices](GLOSSARY.md). A missing secondary window and a secondary window with 0% remaining are different cases.

Use synthetic examples. Leave account identifiers, login output, personal paths and raw Codex responses out of reports and fixtures. Crop screenshots to the affected control. See [Privacy](PRIVACY.md) for what the plugin reads and retains.

## Run a focused check

Use Node.js 24 and run `npm ci` from the repository root. Automated checks use local fixtures. You can run them without linking the plugin, signing in to Codex or connecting a Stream Deck.

| What changed | Start with | What to verify |
| --- | --- | --- |
| Property Inspector | [Inspector tests](tests/unit/inspector.test.ts) | The visible controls and messages sent to Stream Deck after an edit |
| Quota selection or refresh | [Shared reads](tests/contract/limit-groups-integration.test.ts) and [account changes](tests/unit/account-usage-state.test.ts) | Two actions keep independent selections and cached data stays with its account |
| Codex responses | [Provider tests](tests/contract/codex-provider.test.ts) and [fixtures](tests/fixtures/) | Missing fields, invalid values and failures reach the correct display state |
| Action lifecycle | [SDK host test](tests/contract/sdk3-lifecycle.test.mjs) | Settings and display state survive a change of visible actions |

For example, run the inspector tests with the same serial runner used by the full suite. The SDK rotates a shared log, so concurrent test files can interfere with each other.

```sh
node --import tsx --test --test-concurrency=1 tests/unit/inspector.test.ts
```

For a bug fix, reproduce the failure through the interface a caller uses. For example, changing the refresh interval should send only connection settings to the host. Check the message, its destination and its contents. A search for an event name in the source cannot catch a wrong payload.

## Verify the change

Run `npm run check` on macOS or Windows. On Linux, run `npm run check:portable`, which skips plugin startup. Both commands check types, run the tests, build twice to check reproducibility and validate the plugin.

Describe the user-visible effect, the checks you ran and anything still unverified. Distinguish automated tests, previews, live Codex checks and physical device results. For visual changes, label mockups and identify the device or preview size.
