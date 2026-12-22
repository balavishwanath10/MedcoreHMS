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
