/** Stable non-cryptographic 64-bit FNV-1a fingerprint for local identifiers. */
export function hashText(value) {
  let hash = 14_695_981_039_346_656_037n;
  for (const byte of new TextEncoder().encode(String(value))) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 1_099_511_628_211n);
  }
  return hash.toString(16).padStart(16, '0');
}
