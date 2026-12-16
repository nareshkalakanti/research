/**
 *   npx tsx test/screener-company-industry.test.ts
 */
import assert from "node:assert/strict";
import { parseCompanyIndustryPath } from "../src/lib/screener-industries";

// Peer comparison card on Gujarat Victory Forgings' Screener page (listed Dec 2026).
const page = `
  <a href="/company/1135/" target="_blank">BSE IPO</a>
  <p class="sub margin-0 line-height-14">
    <a href="/market/IN07/IN0702/IN070205/"
       target="_blank"
       title="Broad Industry">Industrial Products</a>
    <i class="icon-right ink-600"></i>
    <a href="/market/IN07/IN0702/IN070205/IN070205014/"
       target="_blank"
       title="Industry">Aluminium, Copper &amp; Zinc Products</a>
  </p>`;

assert.equal(parseCompanyIndustryPath(page), "/market/IN07/IN0702/IN070205/IN070205014/");

// The Broad Industry link alone is not the leaf.
assert.equal(
  parseCompanyIndustryPath(`<a href="/market/IN07/IN0702/IN070205/" title="Broad Industry">Industrial Products</a>`),
  null,
);

// No peer card (some SME pages).
assert.equal(parseCompanyIndustryPath(`<section id="peers"></section>`), null);

console.log("screener-company-industry: ok");
