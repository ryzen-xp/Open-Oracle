const I128_MAX = (1n << 127n) - 1n;
const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/;

export function decimalToScaled(value: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || !DECIMAL_PATTERN.test(value)) {
    throw new Error(`Invalid positive decimal price: ${value}`);
  }
  const [whole = "", fraction = ""] = value.split(".");
  const retained = fraction.slice(0, decimals).padEnd(decimals, "0");
  let scaled = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(retained || "0");
  if (fraction.length > decimals && fraction[decimals] !== undefined && fraction[decimals] >= "5") {
    scaled += 1n;
  }
  if (scaled <= 0n || scaled > I128_MAX) {
    throw new Error("Price is outside the positive i128 range");
  }
  return scaled;
}

export function scaledToDecimal(value: bigint, decimals: number): string {
  if (value <= 0n) throw new Error("Price must be positive");
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function percentToBasisPoints(value: string): bigint {
  if (!DECIMAL_PATTERN.test(value)) throw new Error(`Invalid percentage: ${value}`);
  const [whole = "", fraction = ""] = value.split(".");
  const scaled = BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, "0") || "0");
  if (fraction.length > 2 && fraction[2] !== undefined && fraction[2] >= "5") {
    return scaled + 1n;
  }
  return scaled;
}

export function median(values: readonly bigint[]): bigint | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return (lower + upper + 1n) / 2n;
}

export function withinDeviation(value: bigint, center: bigint, maxDeviationPct: string): boolean {
  if (center <= 0n || value <= 0n) return false;
  const difference = value > center ? value - center : center - value;
  return difference * 10_000n <= center * percentToBasisPoints(maxDeviationPct);
}

export function percentDeviation(value: bigint, reference: bigint): bigint {
  if (reference <= 0n) throw new Error("Reference price must be positive");
  const difference = value > reference ? value - reference : reference - value;
  return (difference * 10_000n + reference / 2n) / reference;
}

export function withinRoundChange(value: bigint, previous: bigint, maxChangePct: string): boolean {
  return withinDeviation(value, previous, maxChangePct);
}
