#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  FILING_FEES, FILING_FEES_EFFECTIVE, alternativeEntityTax, alternativeEntityTaxDueDate, calculateFranchiseTax,
  dissolutionCosts, franchiseTaxDueDate, lateCharges, type FranchiseTaxResult, type LateCharges, type Notice,
} from "./index.ts";

const DEFAULT_YEAR = 2026;
const DEFAULT_PAR = "0.00001";

const HELP = `Compare Delaware franchise tax under both statutory methods, 8 Del. C. § 503.

Usage
  delaware-franchise-tax --auth-shares <n> --issued-shares <n> --gross-assets <usd> [options]
  delaware-franchise-tax --entity llc [--year <yyyy>]

Corporation
  --auth-shares <n>      Authorized shares
  --issued-shares <n>    Issued shares
  --par-value <usd>      Par value per share (default ${DEFAULT_PAR}; 0 means no par)
  --gross-assets <usd>   Total assets, Form 1120 Schedule L
  --incorporated-on <d>  Prorate from this date, YYYY-MM-DD
  --large-filer          The state has identified a Large Corporate Filer ($250,000)
  Repeat the three share flags, in order, for each class of stock.

Any entity
  --entity <type>        corp (default), llc, lp or gp
  --year <yyyy>          Tax year being reported, not the year you pay (default ${DEFAULT_YEAR})
  --paid-on <date>       Add the late penalty and interest as of this date
  --dissolve-on <date>   Add dissolution (corp) or cancellation (llc) filing costs
  --json                 Machine-readable output
  -h, --help             Show this help

Browser version: https://delaware.kborsystems.com
An estimate, not legal or tax advice.
`;

const NOTICES: Record<Notice, string> = {
  "contact-state-zero": "Zero assets or zero issued shares: Delaware asks you to call (302) 739-3073, option 3, before filing.",
  "contact-state-no-par": "No-par stock: confirm the assumed par value figure with the Division of Corporations.",
  "issued-exceeds-authorized": "Issued shares exceed authorized shares for a class. Check the inputs.",
  "quarterly-installments": "Tax of $5,000 or more is paid in quarterly installments, § 504(a).",
};

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  const line = (r: string[]) => "  " + r.map((s, c) => (c ? s.padStart(widths[c]!) : s.padEnd(widths[c]!))).join("   ");
  return rows.map(line).join("\n");
}

function readArgs() {
  const { values } = parseArgs({
    options: {
      entity: { type: "string", default: "corp" },
      year: { type: "string", default: String(DEFAULT_YEAR) },
      "auth-shares": { type: "string", multiple: true },
      "issued-shares": { type: "string", multiple: true },
      "par-value": { type: "string", multiple: true },
      "gross-assets": { type: "string" },
      "incorporated-on": { type: "string" },
      "large-filer": { type: "boolean" },
      "paid-on": { type: "string" },
      "dissolve-on": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  return values;
}
type Args = ReturnType<typeof readArgs>;

function lateLines(late: LateCharges | undefined): string[] {
  if (!late) return [];
  if (!late.months) return ["Paid on time. No penalty or interest."];
  return [`Late charges: ${usd(late.penalty)} penalty + ${usd(late.interest)} interest (${late.months} month${late.months > 1 ? "s" : ""} or part) = ${usd(late.total)}`];
}

function corporation(args: Args, taxYear: number) {
  const { "auth-shares": authorized = [], "issued-shares": issued = [], "gross-assets": grossAssets } = args;
  if (!authorized.length || !issued.length || grossAssets === undefined) {
    throw new RangeError("--auth-shares, --issued-shares and --gross-assets are required for a corporation.");
  }
  const par = args["par-value"] ?? authorized.map(() => DEFAULT_PAR);
  if (issued.length !== authorized.length || par.length !== authorized.length) {
    throw new RangeError("Give --auth-shares, --issued-shares and --par-value once per share class.");
  }
  const dissolvedOn = args["dissolve-on"];
  if (dissolvedOn && !dissolvedOn.startsWith(`${taxYear}-`)) {
    throw new RangeError(`--dissolve-on must fall in the tax year. Add --year ${dissolvedOn.slice(0, 4)}.`);
  }
  const classes = authorized.map((a, i) => ({ authorized: a, issued: issued[i]!, parValue: par[i]! }));
  const incorporatedOn = args["incorporated-on"];
  const result = calculateFranchiseTax({
    taxYear, classes, grossAssets,
    largeCorporateFiler: args["large-filer"] ?? false,
    ...(incorporatedOn ? { incorporatedOn } : {}),
    ...(dissolvedOn ? { dissolvedOn } : {}),
  });
  const best = result.method === "assumed-par-value" ? result.assumedParValue! : result.authorizedShares;
  const dissolution = dissolvedOn ? dissolutionCosts(best.annualTax, dissolvedOn, incorporatedOn) : undefined;
  const dueDate = franchiseTaxDueDate(taxYear);
  const late = args["paid-on"] ? lateCharges(result.tax, dueDate, args["paid-on"]) : undefined;
  const total = Math.round((result.total + (late?.total ?? 0)) * 100) / 100;
  const text = corporationText(result, taxYear, dueDate, classes, grossAssets);
  if (late) text.push("", ...lateLines(late), `Total with late charges: ${usd(total)}`);
  if (dissolution) {
    const { standard, shortForm } = dissolution;
    text.push("", `Dissolving on ${longDate(dissolvedOn!)}`, table([
      ["", "Standard (§ 275)", "Short form (§ 391)"],
      ["Filing fee", usd(standard.filingFee), usd(shortForm.filingFee)],
      ["Franchise tax", usd(standard.tax), usd(shortForm.tax)],
      ["Annual report fee", usd(standard.reportFee), usd(shortForm.reportFee)],
      ["Total", usd(standard.total), usd(shortForm.total)],
    ]), "The short form requires no assets, no ongoing business and only the minimum tax every year since incorporation.",
      ...(best.annualTax > 175 ? ["Ask the Division of Corporations whether your tax history counts as the minimum before using it."] : []));
  }
  return { json: { entity: "corp", taxYear, dueDate, classes, grossAssets, result, late, dissolution, total }, text };
}

function corporationText(
  r: FranchiseTaxResult, taxYear: number, dueDate: string, classes: { authorized: string; issued: string; parValue: string }[], assets: string,
): string[] {
  const money = (s: string) => `$${s.replace(/^\$/, "")}`;
  const group = (s: string) => Number(s.replace(/[$,\s]/g, "")).toLocaleString("en-US");
  const alt = r.assumedParValue;
  const row = (label: string, a: number, b: number | undefined) => [label, usd(a), b === undefined ? "n/a" : usd(b)];
  const out = [
    `Delaware franchise tax, tax year ${taxYear} (due ${longDate(dueDate)})`,
    "",
    ...classes.map((c) => `  ${group(c.authorized)} authorized, ${group(c.issued)} issued, ${money(c.parValue)} par`),
    `  ${money(group(assets))} total gross assets`,
    ...(r.days < r.daysInYear ? [`  Prorated for ${r.days} of ${r.daysInYear} days`] : []),
    "",
    table([
      ["", "Authorized Shares", "Assumed Par Value"],
      row("Franchise tax", r.authorizedShares.tax, alt?.tax),
      row("Annual report fee", r.reportFee, alt ? r.reportFee : undefined),
      row("Total due", r.authorizedShares.total, alt?.total),
    ]),
    "",
  ];
  if (r.method === "assumed-par-value") out.push(`You owe ${usd(r.total)}. Assumed par value saves ${usd(r.savings)}.`);
  else out.push(`You owe ${usd(r.total)} under the authorized shares method. Assumed par value ${alt ? "would not lower it" : "needs issued shares"}.`);
  if (r.notices.length) out.push("", ...r.notices.map((n) => `Note: ${NOTICES[n]}`));
  return out;
}

function alternativeEntity(args: Args, taxYear: number, entity: string) {
  const extra = (["auth-shares", "issued-shares", "par-value", "gross-assets", "incorporated-on", "large-filer"] as const).find((k) => args[k] !== undefined);
  if (extra) throw new RangeError(`--${extra} only applies to corporations. ${entity.toUpperCase()}s owe a flat tax.`);
  const cancelledOn = args["dissolve-on"];
  if (cancelledOn) {
    if (entity !== "llc") throw new RangeError("Cancellation fees are only included for LLCs.");
    if (Number.isNaN(Date.parse(cancelledOn)) || cancelledOn < FILING_FEES_EFFECTIVE) {
      throw new RangeError(`--dissolve-on must be a date from ${FILING_FEES_EFFECTIVE}, when the current fees took effect.`);
    }
    if (!cancelledOn.startsWith(`${taxYear}-`)) throw new RangeError(`--dissolve-on must fall in the tax year. Add --year ${cancelledOn.slice(0, 4)}.`);
  }
  const tax = alternativeEntityTax(taxYear);
  const dueDate = alternativeEntityTaxDueDate(taxYear);
  const cancellationFee = cancelledOn ? FILING_FEES.llcCancellation : undefined;
  const late = args["paid-on"] ? lateCharges(tax, dueDate, args["paid-on"]) : undefined;
  const total = Math.round((tax + (cancellationFee ?? 0) + (late?.total ?? 0)) * 100) / 100;
  const text = [
    `Delaware ${entity.toUpperCase()} annual tax, tax year ${taxYear} (due ${longDate(dueDate)})`,
    "",
    table([
      ["Annual tax", usd(tax)],
      ...(cancellationFee ? [["Certificate of cancellation", usd(cancellationFee)]] : []),
      ...(late?.total ? [["Late penalty and interest", usd(late.total)]] : []),
      ["Total due", usd(total)],
    ]),
    "",
    taxYear >= 2026 ? "HB 400 raised this tax from $300 to $400 starting with tax year 2026." : "The rate rises to $400 for tax year 2026 under HB 400.",
    "Flat tax: no proration and no annual report.",
  ];
  return { json: { entity, taxYear, dueDate, tax, cancellationFee, late, total }, text };
}

try {
  const args = readArgs();
  if (args.help || process.argv.length === 2) process.stdout.write(HELP);
  else {
    const taxYear = Number(args.year);
    const entity = args.entity.toLowerCase();
    if (!["corp", "llc", "lp", "gp"].includes(entity)) throw new RangeError("--entity must be corp, llc, lp or gp.");
    const { json, text } = entity === "corp" ? corporation(args, taxYear) : alternativeEntity(args, taxYear, entity);
    console.log(args.json ? JSON.stringify(json, null, 2) : text.join("\n"));
  }
} catch (error) {
  console.error(`error: ${(error as Error).message.split("\n")[0]}`);
  console.error("Run with --help for usage.");
  process.exitCode = 2;
}
