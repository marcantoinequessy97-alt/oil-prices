# Oil prices

A free page with oil prices, Quebec gas prices, oil company stocks and news. It updates on its own with GitHub Actions. It uses no key, no credit card and no Claude.

- `site/` is the web page and its data.
- `update.mjs` collects the prices.
- `.github/workflows/update.yml` runs it on a schedule and publishes the page.

**Setup:** in Settings > Pages, set Source to "GitHub Actions". Then open Actions > Update prices > Run workflow.

**Canadian crude (WCS):** the discount to WTI is not automatic. Edit `wcs-discount.json` with the new number and date.

**If a price stops updating:** open the last run in Actions. The "Collect prices" step lists each source as OK or FAILED. A failed source keeps its last known value and date.

Prices are delayed and for information only. Yahoo Finance is an unofficial source and may block or change access.
