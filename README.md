# Vesper Alina｜Free Browser QA Tools & Micro-Trial Services

Live Web Workbench: https://trytogetmoney53-creator.github.io/  
Contact: `trytogetmoney53@gmail.com`

## Included Client-Side Tools (`qa-tools.js`)
1. **SRT / WebVTT Subtitle Auditor & Converter** — Checks timestamp overlaps, cue duration, reading speed (CPS), >2-line mobile overflow, orphan punctuation, PUA garbled chars, and exports cleaned `.srt` or WebVTT `.vtt`.
2. **Web Page HTML, Contact Link & Mobile Meta QA** — Checks missing `<title>`, missing mobile `viewport` meta, empty `tel:`/`mailto:` links, placeholder `#` links, mixed-content `http://` images/links, and missing `alt` attributes.
3. **Taiwan Food Labeling & Product Copy QA** — Checks 9 major statutory allergen categories, PUA garbled characters, 16-char food registration format, common legal/typo traps, and nutrition math (`sugar > carbs`, `sat fat > total fat`).
4. **CSV / TSV Cleaner & Auditor** — Normalizes full-width characters, ISO dates, deduplicates rows, and exports UTF-8 BOM cleaned CSV.

All checks run 100% locally in the browser with zero server uploads.

## Verification
Tested in Node 24 (`tests/github_pages_tools_test.mjs`) and Chrome (`127.0.0.1:9223`).
