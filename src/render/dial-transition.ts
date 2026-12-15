import { staleText } from "./svg-text.js";

export function staleLabel(model: { stale: boolean; staleAge?: string }, centered = false): string {
  if (!model.stale) return "";
  return `<text x="${centered ? 100 : 173}" y="12" class="stale">${staleText(model.staleAge)}</text>`;
}

// Only the incoming page moves. The status belongs to the whole display.
export function slidePages(
  from: string,
  to: string,
  direction: -1 | 1,
  progress: number,
  overlay: string,
): string {
  const position = Math.min(1, Math.max(0, progress));
  const offset = Math.round(direction * (1 - position) * 200 * 100) / 100;
  const edgeX = direction === 1 ? 0 : 198;
  return `
    <g class="stationary-page">${from}</g>
    <g class="incoming-page" transform="translate(${offset} 0)">
      <rect width="200" height="100" fill="#071827"/>
      ${to}
      <rect class="page-edge" x="${edgeX}" y="0" width="2" height="100" fill="#16394A"/>
    </g>${overlay}
  `;
}
