/** Paise as BigInt; null when not a valid amount. No floating point. */
export function toPaise(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  return BigInt(match[1]!) * 100n + BigInt(((match[2] ?? "") + "00").slice(0, 2))
}

export function paiseToString(paise: bigint): string {
  return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`
}
