const SUPPORTED_ISO_CURRENCIES: ReadonlySet<string> = new Set(
  typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('currency').map((code) => code.toUpperCase())
    : ['USD', 'INR', 'EUR', 'GBP', 'AED', 'SGD', 'CAD', 'AUD', 'JPY'],
);

/**
 * Normalizes and validates an active ISO 4217 3-letter currency code.
 * Returns uppercase code if supported, or null otherwise.
 */
export function normalizeIsoCurrency(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    return null;
  }
  return SUPPORTED_ISO_CURRENCIES.has(normalized) ? normalized : null;
}

export function isValidIsoCurrency(value: unknown): value is string {
  return normalizeIsoCurrency(value) !== null;
}

/**
 * Reads and validates the issuing hospital's configured currency.
 * Never silently defaults to USD when missing or invalid.
 */
export function resolveHospitalCurrency(
  hospital: { settings?: { currency?: unknown } } | null | undefined,
): string | null {
  return normalizeIsoCurrency(hospital?.settings?.currency);
}

/**
 * Returns the standard minor-unit fraction digits for an ISO 4217 currency
 * (e.g. USD/INR/EUR -> 2, JPY/KRW -> 0, KWD/BHD/OMR -> 3).
 */
export function getCurrencyMinorUnits(currency: string): number {
  const normalized = normalizeIsoCurrency(currency);
  if (!normalized) {
    return 2;
  }
  try {
    const resolved = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalized,
    }).resolvedOptions();
    return typeof resolved.maximumFractionDigits === 'number' ? resolved.maximumFractionDigits : 2;
  } catch {
    return 2;
  }
}

function numberToPlainDecimalString(value: number): string {
  const raw = value.toString();
  if (!/[eE]/.test(raw)) {
    return raw;
  }
  const match = raw.match(/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) {
    return raw;
  }
  const [, sign, intPart, fracPart = '', expStr] = match;
  const exponent = parseInt(expStr, 10);
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exponent;
  if (decimalPos <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

/**
 * Rounds a monetary amount using exact decimal-string half-away-from-zero rounding
 * to the currency's ISO 4217 minor units (avoids binary `value * 10^d` drift such as 1000.005).
 *
 * Limitation: inputs are IEEE-754 Numbers (~15-17 significant decimal digits); values
 * exceeding Number.MAX_SAFE_INTEGER when scaled to minor units require BigInt/decimal strings.
 */
export function roundCurrencyAmount(value: number, currency: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError('Monetary amount must be a finite number');
  }
  if (value === 0) {
    return 0;
  }

  const digits = getCurrencyMinorUnits(currency);
  const plain = numberToPlainDecimalString(value);
  const isNegative = plain.startsWith('-');
  const unsigned = isNegative ? plain.slice(1) : plain;
  const [intPart, fracPart = ''] = unsigned.split('.');

  if (fracPart.length <= digits) {
    return value === 0 ? 0 : value;
  }

  const keptFrac = fracPart.slice(0, digits);
  const nextDigit = Number(fracPart[digits]);
  let scaled = BigInt(intPart + keptFrac);
  if (nextDigit >= 5) {
    scaled += 1n;
  }

  if (scaled === 0n) {
    return 0;
  }

  const scaledStr = scaled.toString().padStart(digits + 1, '0');
  const formatted =
    digits === 0
      ? scaledStr
      : `${scaledStr.slice(0, scaledStr.length - digits)}.${scaledStr.slice(scaledStr.length - digits)}`;
  const result = Number(isNegative ? `-${formatted}` : formatted);
  return result === 0 ? 0 : result;
}
