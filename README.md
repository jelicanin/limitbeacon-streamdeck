<p align="center">
  <img src="docs/assets/limitbeacon-app-icon.png" width="144" height="144" alt="LimitBeacon app icon">
</p>

<h1 align="center">LimitBeacon</h1>

<p align="center">
  AI Usage Monitor for Codex on Stream Deck
</p>

<p align="center">
  <a href="LICENSE">MIT License</a> · <a href="PRIVACY.md">Privacy</a>
</p>

![LimitBeacon shows Codex usage limits directly on Stream Deck keys](docs/assets/limitbeacon-hero.png)

LimitBeacon is a free, open-source Stream Deck plugin for monitoring Codex usage limits included with supported ChatGPT plans. It keeps remaining or used percentages and reset times visible while you work.

By default, pressing a key refreshes usage immediately. Automatic updates, connection management, and caching are shared efficiently across every LimitBeacon key.

## What it shows

- Remaining or used percentage, configured independently per key
- Primary and secondary usage windows when Codex makes them available
- Reset countdown or local date and time
- Horizontal meters or circular gauges, selected independently per key
- Six focused actions: one key action, four Stream Deck + dial actions, and a Neo Infobar action
- Daily token usage and activity statistics when supplied by Codex
- Credits and spend information when available for the signed-in account
- Smooth directional transitions while browsing dial cards
- Clear warning, critical, stale, loading, and sign-in states
- Stale readings show how long ago they were last updated

![LimitBeacon displays available usage windows without inventing missing data](docs/assets/limitbeacon-limits.png)

## Choose your view

Use the compact horizontal meter or switch any key to a circular gauge. Each key shows one usage window with one progress indicator. In **General → Quota window**, choose **First available**, **Primary window**, or **Secondary window**. Add another key to display another window at the same time. Each key keeps its own display preference, remaining or used basis, and reset-time format.

To see both windows on one key, select **Primary window** and set **Key press → On press** to **Show secondary**. Choose 3, 5 (default), or 10 seconds. Press again to restart the timer. The preview uses the same group's cached data and shows **Window unavailable** if the secondary window is missing. **Advanced → Test connection** still refreshes usage.

When upgrading to 1.3.0, existing keys use **First available** until you select a window. An explicitly selected missing window shows **Window unavailable** rather than switching to another quota.

![LimitBeacon offers horizontal meters and circular gauges](docs/assets/limitbeacon-views.png)

## Stream Deck + dials

LimitBeacon includes four focused Stream Deck + dial actions:

- **Limit Browser** — browse current rate-limit windows and switch between remaining and used
- **Daily Tokens** — browse daily token usage or touch the display for a compact summary
- **Credits & Spend** — browse credits, spend allowance, and reset credits when available
- **Activity Stats** — browse lifetime tokens, peak usage, streaks, and longest turn when available

Rotate any dial to browse its cards and press it for an immediate refresh. Each dial keeps its own position and settings.

Daily details and totals cover seven calendar dates ending on the newest returned date. Missing days are not treated as zero: incomplete coverage is labeled **Reported**, and averages use only the supplied days. The account peak is a separate metric and may fall outside the displayed period.

Every action's Property Inspector shows its connection status, the last successful update, and refresh or setup guidance for the data it uses. Use **Advanced → Test connection** to retry after setup changes.

### Choose a limit group

In **General → Limit group**, choose which group each **Codex Limits** key, **Limit Browser** dial, or **Neo Limits** Infobar displays. Two actions can show different groups while sharing one connection and refresh cycle. **Automatic** preserves the default Codex view for existing profiles; if it is unavailable, it uses the legacy view or a deterministically selected available group.

Only groups returned by your account are offered. An explicitly selected group that disappears shows **Group unavailable** and stays selected until it returns or you choose another group. Window labels follow the durations reported by Codex.

If a group returns invalid data, LimitBeacon can show its last good values as **STALE** only when Codex identifies the same account on both reads. Without a matching account and a previous reading for that group, the group is unavailable.

Daily Tokens and Activity Stats remain account-wide. Credits & Spend continues to use the automatic group's credit and spend data, plus account-wide reset credits; values from separate groups are never added together.

The **Reset credits** card can show a fresh count even when the group's balance is stale or unavailable. The Property Inspector follows the selected card's last successful update. A reported count of zero appears as **0**. If the response omits the count or supplies an invalid value, the card is hidden.

<table>
  <tr>
    <td width="50%"><img src="docs/assets/limitbeacon-dial-limit-browser.png" alt="Browse available Codex limits from a Stream Deck dial"></td>
    <td width="50%"><img src="docs/assets/limitbeacon-dial-daily-tokens.png" alt="Browse daily Codex token usage from a Stream Deck dial"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/limitbeacon-dial-credits-spend.png" alt="Review available credits and spend controls from a Stream Deck dial"></td>
    <td width="50%"><img src="docs/assets/limitbeacon-dial-activity-stats.png" alt="Browse Codex activity statistics from a Stream Deck dial"></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/assets/limitbeacon-refresh.png" alt="Press a LimitBeacon key to refresh Codex usage immediately"></td>
    <td width="50%"><img src="docs/assets/limitbeacon-privacy.png" alt="LimitBeacon uses the official local Codex App Server"></td>
  </tr>
</table>

## Neo Infobar

**Neo Limits** adds a display-only 232 × 50 Infobar view with the selected group, remaining quota, actual window duration, reset countdown, and stale or unavailable state. In its inspector, choose **First available**, **Primary window**, or **Secondary window**. An explicitly selected missing window stays unavailable; it never silently switches to a different quota.

The Neo Infobar action is display-only. Use **General → Refresh now** or **Advanced → Test connection** to refresh manually. Existing keys and dials retain their display preferences and action identifiers.

Version 1.3.0 uses Elgato SDK 3 and requires Stream Deck 7.6 or later. Neo rendering and lifecycle are verified with local previews and automated host fixtures; physical Neo display acceptance has not yet been performed.

## Requirements

- macOS 13 or later, or Windows 10 or later
- Stream Deck 7.6 or later (version 1.3.0 adds Neo Infobar support)
- The official Codex CLI, signed in to your account, or the bundled Codex in ChatGPT for macOS

## Installation

Install LimitBeacon from the [Elgato Marketplace](https://marketplace.elgato.com/product/limitbeacon-7e0006fc-2499-4957-a7df-9c594c4712cf), or download a `.streamDeckPlugin` installer from [GitHub Releases](https://github.com/jelicanin/limitbeacon-streamdeck/releases). Verify the installer against the accompanying SHA-256 checksum file when provided. Check the selected release's requirements before installing; the versions available through the two channels may differ.

To run a development build from source:

```bash
npm ci
npm run check
npx streamdeck link com.jelicanin.limitbeacon.sdPlugin
```

After source changes, rebuild and restart the plugin:

```bash
npm run build
npx streamdeck restart com.jelicanin.limitbeacon
```

Add **Codex Limits** to a Stream Deck key. By default, press the key to refresh immediately. Each key has its own display settings and color thresholds. All actions share the connection and refresh interval.

## Privacy and security

LimitBeacon reads limits and account usage through the official local Codex App Server methods `account/rateLimits/read` and `account/usage/read`. It does not read or change Codex credential files, browser cookies, refresh tokens, keychain entries, or private endpoints. It contains no telemetry.

Missing limits, account fields, and statistics stay unavailable; LimitBeacon does not estimate or invent them. See [PRIVACY.md](PRIVACY.md) for the complete data-handling description.

When Codex explicitly blocks ordinary usage, quota displays show **Usage blocked** even if a percentage still looks available. A missing permission value does not clear a prior denial for the same account. When Codex reports an account identity change, cached quota and token data from the previous identity are discarded.

## Troubleshooting

### Codex not found

Install the official Codex CLI and confirm that this command works in a terminal:

```bash
codex --version
```

On macOS, LimitBeacon also checks known ChatGPT application locations, including the current bundled CLI layout, when standalone CLI paths are unavailable. A broken CLI symlink does not prevent this fallback.

If Codex is installed in a non-standard location, select the key, open **Advanced**, and enter the absolute executable path. An explicit override is always respected: clear or correct it if that executable has moved. Use **Test connection** to retry.

### Sign-in required

Check the official Codex session without sharing its output publicly:

```bash
codex login status
```

If needed, restore the session with `codex logout` followed by `codex login`, then press the LimitBeacon key to retry. LimitBeacon never performs login or logout itself.

### Secondary value is missing

LimitBeacon displays only the windows returned by Codex. It does not estimate or invent a secondary limit.

### Values are stale

The last good values remain visible when a temporary refresh fails. **STALE · 12m** means the displayed reading is 12 minutes old. The age updates locally in minutes, hours, or days. Press the key or use **Retry** in the Property Inspector after Codex is available again.

## Development

See [Contributing](CONTRIBUTING.md) for setup, focused tests and platform checks. The [glossary](GLOSSARY.md) explains how group and window choices affect the display.

The project uses TypeScript, the official Stream Deck SDK, and the public Codex App Server protocol. One persistent provider process and one shared scheduler serve every key, with caching and single-flight refresh to avoid duplicate work.

Maintainers and coding agents must follow [RELEASING.md](RELEASING.md) for version selection, verification, approval, GitHub publication, and Marketplace handoff. Repository-specific agent instructions are in [AGENTS.md](AGENTS.md).

## License

LimitBeacon is available under the [MIT License](LICENSE).

LimitBeacon is an independent community project by Milan Jelicanin. It is not affiliated with OpenAI or Elgato.
