// Discovery sends a parsed string map, not the editor's JSON layout. Keep
// invalid drafts as distinct raw values: formatting must never make an invalid
// or genuinely changed header inherit an earlier discovery result.
const headerName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const invalidValue = /[\u0000-\u0008\u000a-\u001f\u007f]|\p{Surrogate}/u;

export function discoveryHeadersKey(text: string): string {
  const invalid = () => `invalid:${text}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text || "{}");
  } catch {
    return invalid();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid();
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.some(([name, value]) => !headerName.test(name) || typeof value !== "string" || invalidValue.test(value))) {
    return invalid();
  }
  // Distinct header names form an unordered map. For case-colliding HTTP
  // names, conservatively retain order rather than equate duplicate values.
  const distinctNames = new Set(entries.map(([name]) => name.toLowerCase()));
  if (distinctNames.size === entries.length) entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `valid:${JSON.stringify(entries)}`;
}
