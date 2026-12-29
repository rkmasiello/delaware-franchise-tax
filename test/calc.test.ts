import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  alternativeEntityTax,
  calculateFranchiseTax,
  daysInExistence,
  dissolutionCosts,
  lateCharges,
  shortFormEligibility,
  type FranchiseTaxInput,
} from "../src/index.ts";

const corp = (authorized: number | string, issued: number | string, assets: number | string, more: Partial<FranchiseTaxInput> = {}) =>
  calculateFranchiseTax({
    taxYear: 2026,
    classes: [{ authorized, issued, parValue: "0.00001" }],
    grossAssets: assets,
    ...more,
  });

test("corp.delaware.gov: authorized shares examples and brackets", () => {
  for (const [shares, tax] of [
    [1, 175], [5_000, 175], [5_001, 250], [10_000, 250], [10_001, 335],
    [10_005, 335], // published example
    [100_000, 1_015], // published example
    [23_500_000, 199_915], [23_500_001, 200_000], [900_000_000, 200_000],
  ] as const) {
    assert.equal(corp(shares, 1, 1).authorizedShares.annualTax, tax, String(shares));
  }
});

test("corp.delaware.gov: assumed par value worked example is $1,600", () => {
  const r = calculateFranchiseTax({
    taxYear: 2026,
    classes: [
      { authorized: "1,000,000", issued: 485_000, parValue: 1 },
      { authorized: 250_000, issued: 0, parValue: "$5.00" },
    ],
    grossAssets: "$1,000,000.00",
  });
  assert.equal(r.assumedParValue?.assumedPar, "2.061856");
  assert.deepEqual(r.assumedParValue?.classes.map((c) => c.capital), [2_061_856, 1_250_000]);
  assert.equal(r.assumedParValue?.capital, 3_311_856);
  assert.equal(r.tax, 1_600);
  assert.equal(r.total, 1_650);
});

test("10M authorized, 8M issued, $50k assets: $85,165 becomes $400 plus the $50 report", () => {
  const r = corp(10_000_000, 8_000_000, 50_000);
  assert.equal(r.authorizedShares.tax, 85_165);
  assert.equal(r.authorizedShares.total, 85_215);
  assert.equal(r.assumedParValue?.assumedPar, "0.006250");
  assert.equal(r.assumedParValue?.capital, 62_500);
  assert.equal(r.method, "assumed-par-value");
  assert.equal(r.tax, 400);
  assert.equal(r.total, 450);
  assert.equal(r.savings, 84_765);
  assert.deepEqual(r.notices, []);
});

test("assumed par capital rounds up to the next million only above $1M", () => {
  assert.equal(corp(10_000_000, 10_000_000, 1_000_000).tax, 400);
  assert.equal(corp(10_000_000, 10_000_000, "1000010").tax, 800);
  assert.equal(corp(10_000_000, 5_000_000, 5_000_000).tax, 4_000);
});

test("matches Delaware's spreadsheet formulas across 20,000 cap tables", () => {
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return 1 + (seed % max);
  };
  for (let i = 0; i < 20_000; i++) {
    const e8 = random(30_000_000);
    const c18 = random(e8);
    const c17 = random(40_000_000);
    const par = random(300) / 100;
    const e10 =
      e8 < 5_001 ? 175 : e8 < 10_001 ? 250 : e8 >= 23_500_001 ? 200_000 : 250 + Math.ceil((e8 - 10_000) / 10_000) * 85;
    const d31 = e8 * Math.max(par, Number((c17 / c18).toFixed(6)));
    const d32 =
      d31 > 1_000_000 ? (d31 > 660_000_000 ? 200_000 : Math.ceil(d31 / 1_000_000) * 400) : Math.max(400, (d31 / 1_000_000) * 400);
    const r = calculateFranchiseTax({
      taxYear: 2026, grossAssets: c17, classes: [{ authorized: e8, issued: c18, parValue: par }],
    });
    assert.equal(r.authorizedShares.annualTax, e10);
    // Delaware's sheet jumps to the cap above $660M of capital; the statute's rate reaches it at $500M.
    assert.equal(r.assumedParValue?.annualTax, Math.min(200_000, d32), JSON.stringify({ e8, c18, c17, par }));
    assert.equal(r.tax, Math.min(e10, r.assumedParValue!.annualTax));
  }
});

test("small authorized counts keep the cheaper authorized shares method", () => {
  const r = corp(5_000, 1_000, 20_000);
  assert.equal(r.method, "authorized-shares");
  assert.equal(r.total, 225);
  assert.equal(r.savings, 0);
});

test("caps at $200,000, or $250,000 for a Large Corporate Filer", () => {
  assert.equal(corp(500_000_000, 100_000_000, 5_000_000_000).tax, 200_000);
  assert.equal(corp(500_000_000, 100_000_000, 5_000_000_000, { largeCorporateFiler: true }).tax, 250_000);
});

test("no-par stock is valued at $100 a share, so authorized shares wins", () => {
  const r = calculateFranchiseTax({
    taxYear: 2026, grossAssets: 1_000, classes: [{ authorized: 100_000, issued: 1_000, parValue: 0 }],
  });
  assert.equal(r.assumedParValue?.annualTax, 250 + 85 * 9);
  assert.equal(r.method, "authorized-shares");
  assert.ok(r.notices.includes("contact-state-no-par"));
});

test("zero assets fall back to stated par; zero issued shares leave assumed par undefined", () => {
  const abandoned = corp(10_000_000, 1_000_000, 0);
  assert.equal(abandoned.assumedParValue?.capital, 100);
  assert.equal(abandoned.total, 450);
  assert.ok(abandoned.notices.includes("contact-state-zero"));
  assert.equal(corp(10_000_000, 0, 0).assumedParValue, null);
  assert.equal(corp(10_000_000, 0, 0).tax, 85_165);
});

test("prorates tax, but not the report fee, by days over 365 or 366", () => {
  const r = corp(10_000_000, 8_000_000, 50_000, { incorporatedOn: "2026-07-01" });
  assert.equal(r.days, 184);
  assert.equal(r.tax, 201.64); // 400 x 184 / 365
  assert.equal(r.total, 251.64);
  assert.deepEqual(daysInExistence(2024, "2024-02-29"), { days: 307, daysInYear: 366 });
  assert.deepEqual(daysInExistence(2026, "2019-05-05"), { days: 365, daysInYear: 365 });
});

test("dissolution is taxed through the end of the filing month", () => {
  assert.equal(daysInExistence(2027, undefined, "2027-02-03").days, 59);
  assert.equal(daysInExistence(2027, undefined, "2027-12-31").days, 365);
  assert.equal(daysInExistence(2028, undefined, "2028-02-03").days, 60);
  const costs = dissolutionCosts(400, "2027-02-03");
  assert.deepEqual(costs.standard, { filingFee: 224, tax: 64.66, reportFee: 50, total: 338.66 });
  assert.deepEqual(costs.shortForm, { filingFee: 50, tax: 400, reportFee: 50, total: 500 });
  assert.throws(() => dissolutionCosts(400, "2026-07-31"), RangeError);
});

test("late filing: $200 plus 1.5% per month or part, on tax and penalty", () => {
  assert.equal(lateCharges(400, "2027-03-01", "2027-03-01").total, 0);
  assert.deepEqual(lateCharges(400, "2027-03-01", "2027-03-02"), { months: 1, penalty: 200, interest: 9, total: 209 });
  assert.equal(lateCharges(400, "2027-03-01", "2027-04-01").months, 1);
  assert.equal(lateCharges(400, "2027-03-01", "2027-04-02").months, 2);
  assert.equal(lateCharges(400, "2025-03-01", "2027-01-15").months, 23);
});

test("LLC, LP and GP tax is $300 through 2025 and $400 from 2026", () => {
  assert.equal(alternativeEntityTax(2025), 300);
  assert.equal(alternativeEntityTax(2026), 400);
  assert.equal(alternativeEntityTax(2027), 400);
  assert.deepEqual(lateCharges(400, "2027-06-01", "2027-06-15"), { months: 1, penalty: 200, interest: 9, total: 209 });
});

test("short form needs no assets, no business and only minimum tax every year", () => {
  const ok = { noAssets: true, ceasedBusiness: true } as const;
  assert.equal(shortFormEligibility({ ...ok, taxHistory: "always-175" }), "meets");
  assert.equal(shortFormEligibility({ ...ok, taxHistory: "assumed-par-minimum" }), "confirm");
  assert.equal(shortFormEligibility({ ...ok, taxHistory: "more" }), "fails");
  assert.equal(shortFormEligibility({ ...ok, noAssets: false, taxHistory: "always-175" }), "fails");
});

test("rejects bad input and accepts tiny numeric par values", () => {
  for (const bad of ["", "abc", "-1", "1.5", NaN, Infinity, -3]) assert.throws(() => corp(bad, 1, 1), RangeError);
  assert.throws(() => corp(10, 1, "1.234"), RangeError);
  assert.throws(() => corp(10, 1, 1, { incorporatedOn: "2027-01-01" }), RangeError);
  assert.throws(() => corp(10, 1, 1, { incorporatedOn: "2026-02-30" }), RangeError);
  assert.throws(() => corp(10, 1, 1, { dissolvedOn: "2025-12-31" }), RangeError);
  assert.throws(() => corp(10, 1, 1, { taxYear: 2017 }), RangeError);
  const tiny = calculateFranchiseTax({ taxYear: 2026, grossAssets: 0, classes: [{ authorized: 10, issued: 1, parValue: 1e-7 }] });
  assert.equal(tiny.assumedParValue?.classes[0]?.parValue, "0.0000001");
  assert.ok(corp(100, 200, 1).notices.includes("issued-exceeds-authorized"));
});

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const cli = (args: string) => spawnSync(process.execPath, [CLI, ...args.split(" ")], { encoding: "utf8" });
const ATLAS = "--auth-shares 10000000 --issued-shares 8000000 --gross-assets 250000 --par-value 0.00001";

test("CLI: table shows both methods, the total and the savings", () => {
  const { status, stdout } = cli(ATLAS);
  assert.equal(status, 0);
  assert.match(stdout, /Franchise tax +\$85,165\.00 +\$400\.00/);
  assert.match(stdout, /Total due +\$85,215\.00 +\$450\.00/);
  assert.match(stdout, /saves \$84,765\.00/);
});

test("CLI: --json matches the library", () => {
  const { stdout } = cli(`${ATLAS} --json`);
  const out = JSON.parse(stdout);
  assert.equal(out.taxYear, 2026);
  assert.equal(out.dueDate, "2027-03-01");
  assert.deepEqual(out.result, JSON.parse(JSON.stringify(corp(10_000_000, 8_000_000, 250_000))));
});

test("CLI: share classes pair up by position", () => {
  const out = JSON.parse(cli("--auth-shares 1000000 --issued-shares 485000 --par-value 1 --auth-shares 250000 --issued-shares 0 --par-value 5 --gross-assets 1000000 --json").stdout);
  assert.equal(out.result.tax, 1_600);
  assert.match(cli("--auth-shares 10 --auth-shares 20 --issued-shares 5 --gross-assets 1").stderr, /once per share class/);
});

test("CLI: LLC tax by year", () => {
  for (const [year, tax] of [[2025, 300], [2026, 400], [2027, 400]]) {
    assert.equal(JSON.parse(cli(`--entity llc --year ${year} --json`).stdout).total, tax);
  }
  assert.match(cli("--entity llc --year 2027").stdout, /Total due +\$400\.00/);
});

test("CLI: late payment and dissolution add-ons", () => {
  const late = JSON.parse(cli(`${ATLAS} --paid-on 2027-03-02 --json`).stdout);
  assert.equal(late.late.total, 209);
  assert.equal(late.total, 659);
  const closing = JSON.parse(cli(`${ATLAS} --year 2027 --dissolve-on 2027-02-03 --json`).stdout);
  assert.equal(closing.result.tax, 64.66);
  assert.equal(closing.dissolution.standard.total, 338.66);
  assert.equal(closing.dissolution.shortForm.total, 500);
  assert.equal(JSON.parse(cli("--entity llc --year 2026 --dissolve-on 2026-12-01 --json").stdout).total, 620);
});

test("CLI: usage errors exit 2 with one line on stderr", () => {
  for (const bad of [
    "--auth-shares 10", "--nope", "--entity llc --auth-shares 5", "--entity trust", "--entity lp --dissolve-on 2026-12-01",
    `${ATLAS} --year 2026.5`, `${ATLAS} --year`, `${ATLAS} --dissolve-on 2026-07-01`, `${ATLAS} --dissolve-on 2027-02-01`, `${ATLAS} extra`,
  ]) {
    const { status, stdout, stderr } = cli(bad);
    assert.equal(status, 2, bad);
    assert.equal(stdout, "", bad);
    assert.match(stderr, /^error: .+/, bad);
  }
  assert.equal(cli("--help").status, 0);
});
