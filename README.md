# Vesper Alina｜Free Browser QA Workbench & Fixed-Scope Micro-Trials

Live Web Workbench: https://trytogetmoney53-creator.github.io/  
Contact: `trytogetmoney53@gmail.com`

## 6 Free Client-Side Tools (`qa-tools.js`, 100% Browser-Side)
1. **[SRT / WebVTT / YouTube XML Subtitle Auditor & Converter](https://trytogetmoney53-creator.github.io/?tab=sub#tool)** — Parses `.srt`, `.vtt`, and YouTube TimedText `.xml` (`format="3"` & legacy `<transcript>`), clamps XML cue overlaps, checks timestamp overlaps, cue duration, reading speed (CPS), >2-line mobile overflow, orphan punctuation, PUA garbled chars, and Simplified Chinese character leaks, and exports cleaned `.srt` or WebVTT `.vtt`.
2. **[Podcast Show Notes & Chapters Builder](https://trytogetmoney53-creator.github.io/?tab=podcast#tool)** — Validates chapter timestamp order (`00:00`, bullets/numbered), strips HTML warnings, and exports Podcasting 2.0 `chapters.json` v1.2.0 ([Interactive Sample Report](https://trytogetmoney53-creator.github.io/podcast-sample.html), [Sample JSON](https://trytogetmoney53-creator.github.io/podcast-chapters-sample.json), [Offline Zero-Dep Python CLI](https://trytogetmoney53-creator.github.io/vesper_podcast_qa.py)).
3. **[Web Page HTML, Contact Link & Mobile Meta QA](https://trytogetmoney53-creator.github.io/?tab=web#tool)** — Includes 1-click Live Bookmarklet (with live contact-text vs `href` mismatch detection + 1-click trial booking); checks missing `<title>`, missing mobile `viewport` meta, unresolved `~/` paths in `og:image`/links/images, empty/malformed `tel:`/`mailto:` links, visible contact-text vs `href` mismatches, `www.www.` typos, `Lorem ipsum`, mixed-content `http://` images, and missing `alt` attributes ([Offline Zero-Dep Python CLI](https://trytogetmoney53-creator.github.io/vesper_site_qa.py) with `--verify-assets` HTTP 4xx/5xx `og:image` check).
4. **[Taiwan Food Labeling & Product Copy QA](https://trytogetmoney53-creator.github.io/?tab=food#tool)** — Checks 9 major statutory allergen categories, PUA garbled characters, 16-char food registration format, common legal/typo traps, and nutrition math (`sugar > carbs`, `sat fat > total fat`).
5. **[CSV / TSV Cleaner & Auditor](https://trytogetmoney53-creator.github.io/?tab=csv#tool)** — Normalizes full-width characters, ISO dates, deduplicates rows, and exports UTF-8 BOM cleaned CSV.
6. **[zh-TW Manuscript & Markdown Pre-Press QA](https://trytogetmoney53-creator.github.io/?tab=manuscript#tool)** — Checks broken figure/table cross-references, numbering gaps, cross-strait technical terminology consistency, simplified leaks, JSON/Python code fences, unclosed Markdown fences, and exports a filterable QA CSV ([Interactive Sample Report](https://trytogetmoney53-creator.github.io/prepress-sample.html), [Offline Zero-Dep Python CLI](https://trytogetmoney53-creator.github.io/vesper_prepress_qa.py)).

All checks run 100% locally in your browser with zero server uploads.

## Fixed-Scope 24h Micro-Trials (Nonbinding Reference Pricing)
- Single-page site fix & mobile QA: **NT$800 / USD 25**
- Bilingual SRT/VTT subtitle QA (≤10 min): **NT$690–900 / USD 25–30**
- Podcast Show Notes, `chapters.json` & transcript trial: **NT$800 / USD 25**
- 10-page catalog & food-label Excel QA: **NT$800 / USD 25**
- zh-TW Manuscript / Markdown pre-press QA (≤5 pages / 1,500 chars): **NT$900–1,200 / USD 30–40**
- Idempotent Python/n8n webhook & data automation: **NT$1,200–2,000 / USD 40–65**

## Verification
Tested in Node 24 (`tests/github_pages_tools_test.mjs`) and Chrome (`127.0.0.1:9223`).
