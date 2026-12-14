/**
 * Strict non-negative integer parsing for user-supplied or imported text.
 * Accepts plain digits (up to 15) or comma-grouped thousands such as "1,000".
 * Rejects hexadecimal, exponent, decimal, signed, padded or whitespace input
 * that `Number()` would silently coerce ("0x10", "1e3", " 7 ", "0b1").
 */
const PLAIN = /^(?:0|[1-9]\d{0,14})$/;
const GROUPED = /^[1-9]\d{0,2}(?:,\d{3})+$/;

export function parseStrictInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string') return null;
  if (!PLAIN.test(value) && !GROUPED.test(value)) return null;
  const number = Number(value.replaceAll(',', ''));
  return Number.isSafeInteger(number) ? number : null;
}
