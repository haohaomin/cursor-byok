// Return the original draft unless pretty-printing alters only JSON whitespace.
const withoutLayout = (text: string) => text.replace(
  /"(?:\\[\s\S]|[^"\\])*"|[ \t\r\n]+/g,
  (token) => token[0] === '"' ? token : "",
);

export function formatJsonLayout(value: string): string {
  try {
    const pretty = JSON.stringify(JSON.parse(value), null, 2);
    return withoutLayout(value) === withoutLayout(pretty) ? pretty : value;
  } catch {
    return value;
  }
}
