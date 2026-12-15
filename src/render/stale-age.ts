export function staleAge(capturedAt: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - capturedAt) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
