// Overview boundaries must round-trip through Date as exact integer milliseconds.
export function isValidOverviewTimestamp(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && new Date(value).getTime() === value;
}
