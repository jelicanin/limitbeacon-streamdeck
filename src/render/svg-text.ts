/** Reserve a fixed width only for long labels. Short text keeps the font's natural spacing. */
export function fitText(value: string, naturalLength: number, width: number): string {
  return [...value].length > naturalLength ? ` textLength="${width}" lengthAdjust="spacingAndGlyphs"` : "";
}

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, character => entities[character]!);
}

export function shorten(value: string, length: number): string {
  const chars = [...value];
  return chars.length > length ? chars.slice(0, length - 1).join("") + "…" : value;
}

export function groupHeading(name: string, surface: "key" | "dial"): string {
  const key = surface === "key";
  const label = shorten(name, key ? 20 : 28);
  // At 10px, lowercase Latin letters and digits typically need less than a full em.
  // Leave ordinary names at natural width while reserving space for wide glyphs.
  const width = key ? 132 : 184;
  const estimate = [...label].reduce((sum, char) => sum + (/[a-z0-9 ]/u.test(char) ? 7 : 10), 0);
  const fit = estimate > width ? fitText(label, 0, width) : "";
  return `<text x="${key ? 72 : 100}" y="${key ? 13 : 11}" fill="#A9C0CF" font-size="10" text-anchor="middle"${fit}>${escapeXml(label)}</text>`;
}

export function staleText(age?: string): string {
  return age && /^\d+[mhd]$/u.test(age) ? `STALE · ${age}` : "STALE";
}
