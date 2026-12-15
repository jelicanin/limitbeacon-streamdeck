/** Use a larger unit only when the whole window fits it exactly. */
export function windowDuration(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes % 1_440 === 0) return `${minutes / 1_440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** Codex reports reset times in Unix seconds. A partial remaining minute rounds up. */
export function resetCountdown(
  resetsAt: number | null,
  nowMs: number,
): string | null {
  if (resetsAt === null) return null;
  const minutes = Math.max(0, Math.ceil((resetsAt * 1_000 - nowMs) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
