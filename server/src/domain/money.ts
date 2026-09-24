/**
 * Money, and what it was worth at the time.
 *
 * Two things here are easy to get wrong and expensive to get wrong quietly.
 *
 * **Minor units are not always hundredths.** ¥10,000 is ten thousand minor units, not a
 * million: the yen has no subunit. Kuwait's dinar has three decimal places. Assuming two
 * everywhere silently multiplies or divides real amounts by a hundred, and the error only
 * surfaces when somebody notices their Tokyo flight cost a hundred times too much.
 *
 * **A conversion needs a date.** The point of storing a purchase date is that a rate is a
 * fact about a day. Converting at today's rate and presenting it as what something cost is
 * the error the whole feature exists to avoid — so nothing here converts without being
 * told which day, and "today" is always an explicit second answer rather than a default.
 */

/**
 * How many decimal places a currency has, where that is not two.
 *
 * From ISO 4217. Only the exceptions are listed; everything absent is two, which covers
 * the overwhelming majority and every currency the ECB publishes except the yen.
 */
const EXPONENT: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0,
  PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

export function exponentFor(currency: string): number {
  return EXPONENT[currency.toUpperCase()] ?? 2;
}

/** `"10000.50"` in TRY becomes 1000050. Rounded, because minor units are integers. */
export function toMinor(amount: number, currency: string): number {
  return Math.round(amount * 10 ** exponentFor(currency));
}

export function fromMinor(minor: number, currency: string): number {
  return minor / 10 ** exponentFor(currency);
}

export interface Rate {
  /** Units of this currency per 1 EUR. */
  rate: number;
  /** The day the rate is from, which may be earlier than the day asked for. */
  day: string;
}

export interface Conversion {
  currency: string;
  amountMinor: number;
  /** The day whose rates produced this. */
  asOf: string;
  /** True when that day had no published rate and an earlier one was used. */
  approximate: boolean;
}

/**
 * Convert between two currencies using rates quoted against the euro.
 *
 * Both rates must come from the same day, or the answer is a cross rate that never
 * existed. The euro itself has no row — it is the unit everything else is quoted in — so
 * callers pass `EUR_RATE` for it.
 */
export const EUR_RATE: Rate = { rate: 1, day: "" };

export function convert(
  amountMinor: number,
  from: string,
  fromRate: Rate,
  to: string,
  toRate: Rate,
): Conversion {
  const major = fromMinor(amountMinor, from);
  const inEuro = major / fromRate.rate;
  const converted = inEuro * toRate.rate;

  return {
    currency: to.toUpperCase(),
    amountMinor: toMinor(converted, to),
    // Whichever rate is actually dated tells the truth about when this was priced; for a
    // conversion out of euro, that is the target's day.
    asOf: fromRate.day || toRate.day,
    approximate: false,
  };
}

/**
 * The currencies worth offering without being asked.
 *
 * Deliberately short. A list of thirty is a list nobody reads; these are the ones a
 * traveller is most likely to want a number in, plus the euro as the anchor everything is
 * quoted against. Anything else the ECB publishes still works — it is just not suggested.
 */
export const SUGGESTED_CURRENCIES = ["EUR", "USD", "TRY", "GBP", "JPY"] as const;

/**
 * Whether a string is a currency we can price in.
 *
 * Shape only. Whether we hold a rate for it is a separate question with a different
 * answer per day, and conflating the two produces "unknown currency" for a code that is
 * perfectly valid and simply was not published on a public holiday.
 */
export function isCurrencyCode(value: string): boolean {
  return /^[A-Z]{3}$/.test(value);
}
