import { escapeXml, fitText, groupHeading, staleText } from "./svg-text.js";
import { colors, formatPercent, ringStroke, type Severity } from "./usage-style.js";

export type UsageKeyViewModel = {
  type: "usage";
  basis: "remaining" | "used";
  displayStyle: "bars" | "rings";
  stale: boolean;
  staleAge?: string;
  groupLabel?: string;
  window: UsageRow;
};

export type MessageKeyViewModel = {
  type: "message";
  tone: "setup" | "loading" | "error";
  title: string;
  hint: string;
};

export type KeyViewModel = UsageKeyViewModel | MessageKeyViewModel;

type UsageRow = {
  label: string;
  percent: number;
  reset: string | null;
  severity: Severity;
};

export function renderKey(model: KeyViewModel): string {
  return model.type === "usage" ? renderUsage(model) : renderMessage(model);
}

function renderUsage(model: UsageKeyViewModel): string {
  const basis = model.basis === "remaining" ? "LEFT" : "USED";
  const group = model.groupLabel === undefined ? "" : groupHeading(model.groupLabel, "key");
  const banner = model.stale
    ? `<text x="72" y="${group ? 28 : 12}" class="stale">${staleText(model.staleAge)}</text>`
    : "";
  const top = (group ? 16 : 0) + (banner ? 16 : 0);
  if (model.displayStyle === "rings") {
    return svg(group + banner + renderSingleRing(model.window, basis, top));
  }

  let row = renderSingleRow(model.window, basis);
  if (banner) row = `<g transform="translate(0 12) scale(1 0.9)">${row}</g>`;
  if (group) row = `<g transform="translate(0 20) scale(1 0.85)">${row}</g>`;
  return svg(group + banner + row);
}

function renderSingleRing(row: UsageRow, basis: string, top: number): string {
  const color = colors[row.severity];
  const reset = row.reset ?? "Reset —";
  // Keep the ring circular when the group or stale banner occupies the top rows.
  const radius = 38 - Math.round(top / 3);
  const cy = 68 + top / 2;
  const percent = formatPercent(row.percent);
  const fontSize = Math.round(radius * 0.64);
  return `
    <text x="72" y="${17 + top}" class="single-ring-label">${escapeXml(row.label)} · ${basis}</text>
    <circle cx="72" cy="${cy}" r="${radius}" class="ring-track"/>
    <circle cx="72" cy="${cy}" r="${radius}" class="ring-fill" ${ringStroke(row.percent, radius, row.severity)} transform="rotate(-90 72 ${cy})"/>
    <text x="72" y="${cy + Math.round(fontSize / 3)}" class="single-ring-value" font-size="${fontSize}" fill="${color}"${fitText(percent, 3, 2 * radius - 16)}>${percent}</text>
    <text x="72" y="136" class="single-ring-reset"${fitText(reset, 12, 132)}>${escapeXml(reset)}</text>
  `;
}

function renderSingleRow(row: UsageRow, basis: string): string {
  const color = colors[row.severity];
  const reset = row.reset ?? "Reset —";
  return `
    <text x="72" y="24" class="single-label">${escapeXml(row.label)} <tspan class="signal" fill="${color}">●</tspan> ${basis}</text>
    <text x="72" y="82" class="single-value" fill="${color}">${formatPercent(row.percent)}</text>
    <rect x="12" y="93" width="120" height="6" rx="3" class="meter-track"/>
    <rect x="12" y="93" width="${meterWidth(row.percent)}" height="6" rx="3" class="meter-fill" fill="${color}"/>
    <text x="72" y="136" class="single-reset" dominant-baseline="text-after-edge"${fitText(reset, 12, 132)}>${escapeXml(reset)}</text>
  `;
}

function renderMessage(model: MessageKeyViewModel): string {
  if (model.tone === "loading") {
    return svg(`
      <circle cx="72" cy="50" r="27" class="loader-track"/>
      <circle cx="72" cy="50" r="27" class="loader"/>
      <text x="72" y="105" class="loader-name">LimitBeacon</text>
    `);
  }

  const color = model.tone === "error" ? colors.critical : colors.healthy;
  const symbol = model.tone === "error" ? "!" : "●";
  return svg(`
    <circle cx="72" cy="43" r="17" fill="#102A41" stroke="${color}" stroke-width="3"/>
    <text x="72" y="50" class="message-symbol" fill="${color}">${symbol}</text>
    <text x="72" y="82" class="message-title">${escapeXml(model.title)}</text>
    <text x="72" y="105" class="message-hint">${escapeXml(model.hint)}</text>
  `);
}

function svg(content: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="18" fill="#071827"/>
  <style>
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .stale { fill: #F2B84B; font-size: 9px; font-weight: 700; letter-spacing: 1.2px; text-anchor: middle; }
    .signal { font-size: 13px; font-weight: 800; baseline-shift: 1px; }
    .meter-track { fill: #233743; }
    .single-label { fill: #A9C0CF; font-size: 18px; font-weight: 700; text-anchor: middle; }
    .single-value { font-size: 42px; font-weight: 800; text-anchor: middle; }
    .single-reset { fill: #A9BBC7; font-size: 18px; font-weight: 600; text-anchor: middle; }
    .ring-track, .ring-fill { fill: none; stroke-width: 7; }
    .ring-track { stroke: #233743; }
    .ring-fill { stroke-linecap: round; }
    .single-ring-label { fill: #A9C0CF; font-size: 16px; font-weight: 700; text-anchor: middle; }
    .single-ring-value { font-weight: 800; text-anchor: middle; }
    .single-ring-reset { fill: #A9BBC7; font-size: 16px; font-weight: 600; text-anchor: middle; }
    .message-symbol { font-size: 20px; font-weight: 800; text-anchor: middle; }
    .message-title { fill: #E9F3F8; font-size: 13px; font-weight: 700; text-anchor: middle; }
    .message-hint { fill: #8EA9BA; font-size: 10px; text-anchor: middle; }
    .loader-track, .loader { fill: none; stroke-width: 8; }
    .loader-track { stroke: #233743; }
    .loader { stroke: #55C7E8; stroke-linecap: round; stroke-dasharray: 102 68; transform: rotate(-90deg); transform-origin: 72px 50px; }
    .loader-name { fill: #E9F3F8; font-size: 17px; font-weight: 800; text-anchor: middle; }
  </style>${content}</svg>`;
}

function meterWidth(percent: number): string {
  return String(Math.round(percent * 12) / 10);
}

function ringDash(percent: number, radius: number): string {
  return String(Math.round((2 * Math.PI * radius * percent) / 100 * 10) / 10);
}
