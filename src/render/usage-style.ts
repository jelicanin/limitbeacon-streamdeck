export const colors = {
  healthy: "#55C7E8",
  warning: "#F2B84B",
  critical: "#FF6B6B",
} as const;

export type Severity = keyof typeof colors;

export function severity(remaining: number, warning = 35, critical = 15): Severity {
  return remaining <= critical ? "critical" : remaining <= warning ? "warning" : "healthy";
}

export function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

export function ringStroke(percent: number, radius: number, tone: Severity): string {
  // A zero-length dash with a round cap still paints a dot.
  if (percent === 0) return 'stroke="none"';
  const arc = 2 * Math.PI * radius * (percent / 100);
  const dash = Math.round(arc * 10) / 10;
  return `stroke="${colors[tone]}" stroke-dasharray="${dash} 999"`;
}
