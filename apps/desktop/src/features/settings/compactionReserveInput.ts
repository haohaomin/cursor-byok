const MAX_RESERVE_TOKENS = 1_000_000;
const RESERVE_DIGITS = 7;

function decimalDigit(code: number): number {
  return code >= 48 && code <= 57 ? code - 48 : -1;
}

function readReserveRadix(input: string, start: number, end: number, radix: number): number | undefined {
  let value = 0;
  for (let i = start; i < end; i++) {
    const code = input.charCodeAt(i);
    const decimal = decimalDigit(code);
    const lower = code | 32;
    const digit = decimal >= 0 ? decimal : lower >= 97 && lower <= 102 ? lower - 87 : -1;
    if (digit < 0 || digit >= radix) return undefined;
    value = value * radix + digit;
    if (value > MAX_RESERVE_TOKENS) return undefined;
  }
  return value || undefined;
}

function readReserveExponent(
  input: string, start: number, end: number, min: bigint, max: bigint,
): bigint | undefined {
  const negative = input[start] === "-";
  if (negative || input[start] === "+") start++;
  if (start === end) return undefined;
  const limit = negative ? -min : max;
  if (limit < 0n) return undefined;
  let value = 0n;
  for (let i = start; i < end; i++) {
    const digit = decimalDigit(input.charCodeAt(i));
    if (digit < 0) return undefined;
    if (value === 0n && digit === 0) continue;
    // Only exponents near the decimal position can work. Never accumulate an unbounded bigint.
    value = value * 10n + BigInt(digit);
    if (value > limit) return undefined;
  }
  return negative ? -value : value;
}

// null selects automatic sizing; undefined marks invalid text.
export function parseCompactionReserveTokens(input: string): number | null | undefined {
  let start = 0;
  let end = input.length;
  while (start < end && /\s/.test(input[start])) start++;
  while (end > start && /\s/.test(input[end - 1])) end--;
  if (start === end) return null;
  if (input[start] === "-") return undefined;

  // Preserve the same unsigned hex, octal and binary syntax the old Number conversion accepted.
  if (input[start] === "0" && start + 1 < end) {
    const prefix = input.charCodeAt(start + 1) | 32;
    const radix = prefix === 120 ? 16 : prefix === 111 ? 8 : prefix === 98 ? 2 : 0;
    if (radix) return readReserveRadix(input, start + 2, end, radix);
  }

  let i = input[start] === "+" ? start + 1 : start;
  let afterPoint = false;
  let fractionDigits = 0;
  let trailingZeros = 0;
  let significand = 0;
  let width = 0;
  for (; i < end; i++) {
    if (input[i] === "." && !afterPoint) { afterPoint = true; continue; }
    const digit = decimalDigit(input.charCodeAt(i));
    if (digit < 0) break;
    if (afterPoint) fractionDigits++;
    if (digit === 0) {
      if (width) trailingZeros++;
      continue;
    }
    // Keep only the digits from the first to the last nonzero. Longer spans cannot
    // become an in-range whole number, regardless of decimal position or exponent.
    width += trailingZeros + 1;
    if (width > RESERVE_DIGITS) return undefined;
    significand = significand * 10 ** (trailingZeros + 1) + digit;
    trailingZeros = 0;
  }
  if (width === 0 || (i < end && input[i] !== "e" && input[i] !== "E")) return undefined;

  // The significand ends in a nonzero digit. Only a nonnegative, at most six-place
  // shift can be integral and small enough. Multiply only after checking that shift.
  const minExponent = BigInt(fractionDigits) - BigInt(trailingZeros);
  const maxExponent = minExponent + BigInt(RESERVE_DIGITS - width);
  const exponent = i === end ? 0n : readReserveExponent(input, i + 1, end, minExponent, maxExponent);
  if (exponent === undefined || exponent < minExponent || exponent > maxExponent) return undefined;
  const value = significand * 10 ** Number(exponent - minExponent);
  return value <= MAX_RESERVE_TOKENS ? value : undefined;
}
