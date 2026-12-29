/**
 * Delaware franchise tax and LLC/LP/GP annual tax, 8 Del. C. ch. 5 and 6 Del. C. § 18-1107.
 *
 * Zero dependencies. All arithmetic is exact (BigInt); results are US dollars rounded to the cent.
 * Rules checked December 28, 2026 against:
 *   https://corp.delaware.gov/frtaxcalc/            methods, rounding, worked examples
 *   https://corp.delaware.gov/paytaxes/             report fees, penalty and interest
 *   https://corp.delaware.gov/alt-entitytaxinstructions/   $400 LLC/LP/GP tax, no proration
 *   https://delcode.delaware.gov/title8/c005/       §§ 502-505
 *   https://corpfiles.delaware.gov/frtaxcalwksht.pdf       proration, month-end on dissolution
 *   https://corpfiles.delaware.gov/Fee_Schedule/AugustFee2026.pdf   filing fees from Aug 1, 2026
 *
 * An estimate for preparing a filing, not legal or tax advice. Delaware's own figure controls.
 */

/** Strings may contain "$", "," and spaces. Use strings for more than 15 significant digits. */
export type Decimal = number | string;
/** Calendar date as YYYY-MM-DD. */
export type IsoDate = string;

export interface StockClass {
  authorized: Decimal;
  issued: Decimal;
  /** 0 means no-par stock. */
  parValue: Decimal;
}

export interface FranchiseTaxInput {
  /** Calendar year being reported. Tax year 2026 is due March 1, 2027. */
  taxYear: number;
  classes: StockClass[];
  /** "Total assets" from Form 1120 Schedule L, for the fiscal year ending in the tax year. */
  grossAssets: Decimal;
  /** Incorporation date, if during the tax year. */
  incorporatedOn?: IsoDate;
  /** Date the certificate of dissolution is filed. Tax runs through the end of that month. */
  dissolvedOn?: IsoDate;
  /** The state has identified the corporation as a Large Corporate Filer, § 503(c). */
  largeCorporateFiler?: boolean;
}

export type Method = "authorized-shares" | "assumed-par-value";

export interface MethodResult {
  /** Tax for a full year. */
  annualTax: number;
  /** Tax after proration. */
  tax: number;
  /** Prorated tax plus the annual report fee. */
  total: number;
}

export interface ClassCapital {
  authorized: number;
  issued: number;
  parValue: string;
  /** The greater of actual and assumed par, or null for no-par stock. */
  parUsed: string | null;
  capital: number;
}

export interface AssumedParResult extends MethodResult {
  /** Gross assets divided by issued shares, to 6 decimal places. */
  assumedPar: string;
  /** Assumed par value capital, excluding no-par stock. */
  capital: number;
  classes: ClassCapital[];
}

export type Notice =
  /** Delaware tells filers with zero assets or zero issued shares to call (302) 739-3073, option 3. */
  | "contact-state-zero"
  | "contact-state-no-par"
  | "issued-exceeds-authorized"
  /** Tax of $5,000 or more is paid in quarterly installments, § 504(a). */
  | "quarterly-installments";

export interface FranchiseTaxResult {
  authorizedShares: MethodResult;
  /** Null when no shares are issued, because assumed par is then undefined. */
  assumedParValue: AssumedParResult | null;
  /** The method producing the lesser tax, which § 503(a) makes the tax owed. */
  method: Method;
  tax: number;
  reportFee: number;
  total: number;
  /** Authorized-shares total minus the total owed. */
  savings: number;
  days: number;
  daysInYear: number;
  notices: Notice[];
}

export const REPORT_FEE = 50;
/** Exempt corporations owe no franchise tax, only the annual report fee. */
export const EXEMPT_REPORT_FEE = 25;
export const LATE_PENALTY = 200;
export const MONTHLY_INTEREST = 0.015;
/** Division of Corporations fee schedule effective August 1, 2026. */
export const FILING_FEES_EFFECTIVE: IsoDate = "2026-08-01";
export const FILING_FEES = {
  shortFormDissolution: 50,
  standardDissolution: 224,
  additionalPage: 9,
  llcCancellation: 220,
  certifiedCopy: 50,
} as const;

const FIRST_SUPPORTED_YEAR = 2018;
const PAR_DIGITS = 10;
const MILLION = 1_000_000n;
const CAP = 200_000_00n;
const LARGE_FILER_TAX = 250_000_00n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const roundDiv = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);
const clamp = (n: bigint, low: bigint, high: bigint) => (n < low ? low : n > high ? high : n);
const dollars = (cents: bigint) => Number(cents) / 100;
const toCents = (amount: number) => BigInt(Math.round(amount * 100));

function scaled(value: Decimal, digits: number, label: string): bigint {
  let text = typeof value === "string" ? value.replace(/[$,\s]/g, "") : String(value);
  if (typeof value === "number" && text.includes("e") && Number.isFinite(value)) {
    text = value < 1 ? value.toFixed(20).replace(/0+$/, "") : BigInt(value).toString();
  }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || !/\d/.test(text)) throw new RangeError(`${label} must be a number of zero or more.`);
  const [, whole = "", fraction = ""] = match;
  if (/[1-9]/.test(fraction.slice(digits))) {
    throw new RangeError(
      digits === 0 ? `${label} must be a whole number.` : `${label} can have at most ${digits} decimal places.`,
    );
  }
  return BigInt((whole || "0") + fraction.slice(0, digits).padEnd(digits, "0"));
}

function unscaled(value: bigint, digits: number, minDigits = 0): string {
  const text = value.toString().padStart(digits + 1, "0");
  const fraction = text.slice(-digits).replace(/0+$/, "").padEnd(minDigits, "0");
  return text.slice(0, -digits) + (fraction && "." + fraction);
}

function day(date: IsoDate, label: string): number {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError(`${label} must be a valid date.`);
  }
  return time / 86_400_000;
}

function checkYear(taxYear: number) {
  if (!Number.isInteger(taxYear) || taxYear < FIRST_SUPPORTED_YEAR) {
    throw new RangeError(`Tax year must be ${FIRST_SUPPORTED_YEAR} or later.`);
  }
}

/** Days in existence, counting both ends. A dissolution counts through the end of its month. */
export function daysInExistence(taxYear: number, incorporatedOn?: IsoDate, dissolvedOn?: IsoDate) {
  const first = day(`${taxYear}-01-01`, "Tax year");
  const last = day(`${taxYear}-12-31`, "Tax year");
  let from = first;
  let through = last;
  if (incorporatedOn) {
    from = Math.max(first, day(incorporatedOn, "Incorporation date"));
    if (from > last) throw new RangeError("Incorporation date is after the tax year.");
  }
  if (dissolvedOn) {
    const filed = day(dissolvedOn, "Dissolution date");
    if (filed < first) throw new RangeError("Dissolution date is before the tax year.");
    if (filed < from) throw new RangeError("Dissolution date is before the incorporation date.");
    const [year = 0, month = 0] = dissolvedOn.split("-").map(Number);
    through = Math.min(last, Date.UTC(year, month, 0) / 86_400_000);
  }
  return { days: through - from + 1, daysInYear: last - first + 1 };
}

function authorizedSharesTax(shares: bigint): bigint {
  if (shares <= 5_000n) return 175_00n;
  if (shares <= 10_000n) return 250_00n;
  return clamp(250_00n + 85_00n * ceilDiv(shares - 10_000n, 10_000n), 0n, CAP);
}

/** § 503(a)(2) tax on no-par shares, valued at $100 each. */
function noParTax(shares: bigint): bigint {
  if (shares === 0n) return 0n;
  const capital = shares * 100n;
  if (capital <= 500_000n) return 175_00n;
  if (capital <= MILLION) return 250_00n;
  return 250_00n + 85_00n * ceilDiv(capital - MILLION, MILLION);
}

export function calculateFranchiseTax(input: FranchiseTaxInput): FranchiseTaxResult {
  checkYear(input.taxYear);
  if (input.classes.length === 0) throw new RangeError("Add at least one class of stock.");
  const classes = input.classes.map((c) => ({
    authorized: scaled(c.authorized, 0, "Authorized shares"),
    issued: scaled(c.issued, 0, "Issued shares"),
    par: scaled(c.parValue, PAR_DIGITS, "Par value"),
  }));
  const assets = scaled(input.grossAssets, 2, "Total gross assets");
  const authorized = classes.reduce((sum, c) => sum + c.authorized, 0n);
  const issued = classes.reduce((sum, c) => sum + c.issued, 0n);
  if (authorized === 0n) throw new RangeError("Authorized shares must be at least 1.");

  const { days, daysInYear } = daysInExistence(input.taxYear, input.incorporatedOn, input.dissolvedOn);
  const result = (annual: bigint): MethodResult => {
    const owed = input.largeCorporateFiler ? LARGE_FILER_TAX : annual;
    const tax = roundDiv(owed * BigInt(days), BigInt(daysInYear));
    return { annualTax: dollars(owed), tax: dollars(tax), total: dollars(tax + toCents(REPORT_FEE)) };
  };

  const authorizedShares = result(authorizedSharesTax(authorized));
  let assumedParValue: AssumedParResult | null = null;
  if (issued > 0n) {
    const one = 10n ** BigInt(PAR_DIGITS);
    const assumedPar = roundDiv(assets * 10_000n, issued);
    const assumedParScaled = assumedPar * 10n ** BigInt(PAR_DIGITS - 6);
    let capital = 0n;
    let noPar = 0n;
    const detail = classes.map((c): ClassCapital => {
      const used = c.par > assumedParScaled ? c.par : assumedParScaled;
      const base = {
        authorized: Number(c.authorized),
        issued: Number(c.issued),
        parValue: unscaled(c.par, PAR_DIGITS, 2),
      };
      if (c.par === 0n) {
        noPar += c.authorized;
        return { ...base, parUsed: null, capital: Number(c.authorized * 100n) };
      }
      capital += c.authorized * used;
      return {
        ...base,
        parUsed: unscaled(used, PAR_DIGITS, 6),
        capital: dollars(roundDiv(c.authorized * used * 100n, one)),
      };
    });
    const parTax =
      capital > MILLION * one
        ? 400_00n * ceilDiv(capital, MILLION * one)
        : roundDiv(400_00n * capital, MILLION * one);
    assumedParValue = {
      ...result(clamp(noParTax(noPar) + parTax, 400_00n, CAP)),
      assumedPar: unscaled(assumedPar, 6, 6),
      capital: dollars(roundDiv(capital * 100n, one)),
      classes: detail,
    };
  }

  const useAssumedPar = assumedParValue !== null && assumedParValue.annualTax < authorizedShares.annualTax;
  const best = useAssumedPar ? assumedParValue! : authorizedShares;
  const notices: Notice[] = [];
  if (assets === 0n || issued === 0n) notices.push("contact-state-zero");
  if (classes.some((c) => c.par === 0n)) notices.push("contact-state-no-par");
  if (classes.some((c) => c.issued > c.authorized)) notices.push("issued-exceeds-authorized");
  if (best.tax >= 5_000) notices.push("quarterly-installments");
  return {
    authorizedShares,
    assumedParValue,
    method: useAssumedPar ? "assumed-par-value" : "authorized-shares",
    tax: best.tax,
    reportFee: REPORT_FEE,
    total: best.total,
    savings: dollars(toCents(authorizedShares.total) - toCents(best.total)),
    days,
    daysInYear,
    notices,
  };
}

/** Annual tax for LLCs, LPs and GPs. Never prorated. HB 400 raised it for tax years from 2026. */
export function alternativeEntityTax(taxYear: number): number {
  checkYear(taxYear);
  return taxYear >= 2026 ? 400 : 300;
}

export const franchiseTaxDueDate = (taxYear: number): IsoDate => `${taxYear + 1}-03-01`;
export const alternativeEntityTaxDueDate = (taxYear: number): IsoDate => `${taxYear + 1}-06-01`;

export interface LateCharges {
  /** Months or parts of a month after the due date. */
  months: number;
  penalty: number;
  interest: number;
  total: number;
}

/**
 * $200 penalty plus 1.5% simple interest per month or part of a month, on tax and penalty.
 * Excludes interest on missed quarterly installments.
 */
export function lateCharges(tax: number, dueOn: IsoDate, paidOn: IsoDate): LateCharges {
  if (day(paidOn, "Payment date") <= day(dueOn, "Due date")) {
    return { months: 0, penalty: 0, interest: 0, total: 0 };
  }
  const [y1 = 0, m1 = 0, d1 = 0] = dueOn.split("-").map(Number);
  const [y2 = 0, m2 = 0, d2 = 0] = paidOn.split("-").map(Number);
  const months = (y2 - y1) * 12 + (m2 - m1) + (d2 > d1 ? 1 : 0);
  const interest = roundDiv((toCents(tax) + toCents(LATE_PENALTY)) * 15n * BigInt(months), 1000n);
  return {
    months,
    penalty: LATE_PENALTY,
    interest: dollars(interest),
    total: dollars(interest + toCents(LATE_PENALTY)),
  };
}

export interface DissolutionFacts {
  noAssets: boolean;
  ceasedBusiness: boolean;
  /** Franchise tax paid for each year since incorporation. */
  taxHistory: "always-175" | "assumed-par-minimum" | "more" | "unsure";
}

/**
 * Short-form certificate, 8 Del. C. § 391(a)(5)(b). "confirm" means the remaining question is
 * whether a $400 assumed-par minimum counts as "the minimum franchise tax then prescribed".
 */
export function shortFormEligibility(facts: DissolutionFacts): "meets" | "confirm" | "fails" {
  if (!facts.noAssets || !facts.ceasedBusiness || facts.taxHistory === "more") return "fails";
  return facts.taxHistory === "always-175" ? "meets" : "confirm";
}

/**
 * Final-year cost of each route. The standard certificate needs tax through the end of the filing
 * month (§ 277). The short form certifies tax is paid through the end of the year.
 * Uses the filing fees in effect from August 1, 2026, and rejects earlier dates.
 */
export function dissolutionCosts(annualTax: number, filedOn: IsoDate, incorporatedOn?: IsoDate) {
  if (day(filedOn, "Dissolution date") < day(FILING_FEES_EFFECTIVE, "Fee schedule date")) {
    throw new RangeError(`Filing fees are only known from ${FILING_FEES_EFFECTIVE}.`);
  }
  const taxYear = Number(filedOn.slice(0, 4));
  const share = (dissolvedOn?: IsoDate) => {
    const { days, daysInYear } = daysInExistence(taxYear, incorporatedOn, dissolvedOn);
    return dollars(roundDiv(toCents(annualTax) * BigInt(days), BigInt(daysInYear)));
  };
  const cost = (filingFee: number, tax: number) => ({
    filingFee,
    tax,
    reportFee: REPORT_FEE,
    total: dollars(toCents(filingFee) + toCents(tax) + toCents(REPORT_FEE)),
  });
  return {
    standard: cost(FILING_FEES.standardDissolution, share(filedOn)),
    shortForm: cost(FILING_FEES.shortFormDissolution, share()),
  };
}
