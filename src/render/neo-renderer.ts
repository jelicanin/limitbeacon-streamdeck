import { escapeXml, shorten, staleText } from "./svg-text.js";
import { colors, formatPercent, type Severity } from "./usage-style.js";

export type NeoViewModel =
  | { type: "message"; title: string; detail: string }
  | {
      type: "usage";
      groupLabel: string;
      duration: string;
      remaining: number;
      reset: string;
      severity: Severity;
      stale: boolean;
      staleAge?: string;
    };

export function renderNeo(model: NeoViewModel): string {
  if (model.type === "message") return message(model.title, model.detail);
  return canvas(`
    <text x="8" y="13" font-size="10" fill="#ADC5D8">${escapeXml(shorten(model.groupLabel, 16))}</text>
    <text x="8" y="30" font-size="12" fill="#E9F3F8">${escapeXml(shorten(model.duration, 12))} LEFT</text>
    <text x="8" y="44" font-size="10" fill="#ADC5D8">${escapeXml(shorten("RESET " + model.reset, 23))}</text>
    <text x="224" y="33" text-anchor="end" font-size="23" font-weight="700" fill="${colors[model.severity]}">${formatPercent(model.remaining)}</text>
    ${model.stale ? `<text x="224" y="12" text-anchor="end" font-size="9" fill="#F2B84B">${staleText(model.staleAge)}</text>` : ""}
  `);
}

function message(title: string, detail: string): string {
  return canvas(`<text x="8" y="21" font-size="13" fill="#E9F3F8">${escapeXml(title)}</text>
    <text x="8" y="39" font-size="10" fill="#ADC5D8">${escapeXml(detail)}</text>`);
}

function canvas(content: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="232" height="50" viewBox="0 0 232 50">
    <rect width="232" height="50" fill="#071827"/>
    <g font-family="Arial, sans-serif">${content}</g></svg>`;
}
