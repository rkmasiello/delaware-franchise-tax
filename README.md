# delaware-franchise-tax

[![npm](https://img.shields.io/npm/v/delaware-franchise-tax)](https://www.npmjs.com/package/delaware-franchise-tax)
[![CI](https://github.com/rkmasiello/delaware-franchise-tax/actions/workflows/ci.yml/badge.svg)](https://github.com/rkmasiello/delaware-franchise-tax/actions/workflows/ci.yml)
![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Delaware's franchise tax notice may say your startup owes $85,165 when the legal amount is $400. The notice uses the authorized shares method by default, but [8 Del. C. § 503](https://delcode.delaware.gov/title8/c005/index.html) makes the tax the lesser of two methods. This package calculates both.

```console
$ npx delaware-franchise-tax --auth-shares 10000000 --issued-shares 8000000 --gross-assets 250000 --par-value 0.00001

Delaware franchise tax, tax year 2026 (due March 1, 2027)

  10,000,000 authorized, 8,000,000 issued, $0.00001 par
  $250,000 total gross assets

                      Authorized Shares   Assumed Par Value
  Franchise tax              $85,165.00             $400.00
  Annual report fee              $50.00              $50.00
  Total due                  $85,215.00             $450.00

You owe $450.00. Assumed par value saves $84,765.00.
```

It runs offline with exact integer arithmetic. Prefer a form? The [free browser calculator](https://delaware.kborsystems.com) does the same math locally, and has paid document kits for filing or shutting down a company.

## What changed for 2026 and 2027

- **LLC, LP and GP annual tax: $400 from tax year 2026** under HB 400, up from $300 through tax year 2025. The first $400 payment is due June 1, 2027.
- **Filing fees from August 1, 2026:** $224 for a standard one-page corporate dissolution, $50 for the short form and $220 to cancel an LLC.

`--year` is the tax year you are reporting, not the year you pay. Corporations pay by March 1 of the following year; LLCs, LPs and GPs pay by June 1.

## CLI

```bash
# LLC, LP or GP: flat tax
npx delaware-franchise-tax --entity llc --year 2027

# Several share classes: repeat the flags in order
npx delaware-franchise-tax --gross-assets 1000000 \
  --auth-shares 1000000 --issued-shares 485000 --par-value 1 \
  --auth-shares 250000  --issued-shares 0      --par-value 5

# Incorporated midyear, and paying late
npx delaware-franchise-tax --auth-shares 10000000 --issued-shares 8000000 --gross-assets 50000 \
  --incorporated-on 2026-07-01 --paid-on 2027-04-15

# Cost of shutting down, standard and short form
npx delaware-franchise-tax --auth-shares 10000000 --issued-shares 8000000 --gross-assets 0 \
  --year 2027 --dissolve-on 2027-02-03
```

Add `--json` for scripts. Bad input exits with code 2. `--help` lists every flag.

- **Gross assets** is "total assets" on Form 1120, Schedule L, for the fiscal year ending in the tax year.
- **Par value** defaults to $0.00001, common in startup charters. Check yours.

## Library

```bash
npm install delaware-franchise-tax
```

```ts
import { alternativeEntityTax, calculateFranchiseTax } from "delaware-franchise-tax";

const result = calculateFranchiseTax({
  taxYear: 2026,
  classes: [{ authorized: 10_000_000, issued: 8_000_000, parValue: "0.00001" }],
  grossAssets: 250_000,
});

result.method;                // "assumed-par-value"
result.authorizedShares.tax;  // 85165
result.tax;                   // 400
result.total;                 // 450, with the $50 annual report fee
result.savings;               // 84765

alternativeEntityTax(2025);   // 300
alternativeEntityTax(2026);   // 400
```

It also exports `lateCharges`, `dissolutionCosts`, `shortFormEligibility`, `daysInExistence`, the due dates and the fee constants. It is ESM with bundled types, and works in Node 20+ and browsers.

## How the tax is calculated

- **Authorized shares:** $175 up to 5,000 shares, $250 up to 10,000, then $85 for each additional 10,000 or part. Maximum $200,000.
- **Assumed par value capital:** divide gross assets by issued shares. For each class, multiply authorized shares by the greater of that figure and the stated par. The tax is $400 per $1,000,000, rounded up to the next million above $1,000,000. Minimum $400, maximum $200,000.
- **Large Corporate Filers:** $250,000.
- **Late:** $200 plus 1.5% a month on the tax and penalty.

The tests cover Delaware's [published examples](https://corp.delaware.gov/frtaxcalc/) ($335 for 10,005 shares, $1,015 for 100,000 shares, $1,600 under assumed par value). They also compare 20,000 generated cap tables with the state's spreadsheet formulas.

**Not covered:** share or par changes midyear, interest on missed quarterly installments, and the reduced rate for inactive corporations under § 503(f).

Rules were checked on December 28, 2026 against Delaware's [tax](https://corp.delaware.gov/paytaxes/), [LLC](https://corp.delaware.gov/alt-entitytaxinstructions/) and [filing fee](https://corpfiles.delaware.gov/Fee_Schedule/AugustFee2026.pdf) pages. Later years use the same rates until the package is updated.

## Contributing

`npm install && npm test` needs Node 22.18 or later. For a rate change, please link the state source.

## License

[MIT](LICENSE) © KBOR Systems LLC. Not affiliated with the State of Delaware. This is an estimate, not legal or tax advice, and Delaware's own figure controls.
