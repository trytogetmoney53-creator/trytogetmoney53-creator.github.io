#!/usr/bin/env python3
"""Vesper Alina HTML Link, Contact Mismatch & Mobile Meta QA CLI (Zero-Dependency).

MIT License — Vesper Alina (https://trytogetmoney53-creator.github.io/?tab=web)
Contact: trytogetmoney53@gmail.com

Usage:
  python vesper_site_qa.py --path ./site --out-csv site_qa.csv
  python vesper_site_qa.py --url https://example.com --max-pages 5 --out-json site_qa.json
"""
from __future__ import annotations

import argparse
from collections import deque
import csv
import html as html_lib
import json
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
NON_DOM_RE = re.compile(
    r"<!--.*?(?:--!?>|$)|<(?:script|style|template)\b[^>]*>.*?</(?:script|style|template)>",
    re.I | re.S,
)
HTML_LANG_RE = re.compile(r"""<html\b[^>]*\blang\s*=\s*["'][^"']+["']""", re.I)
TITLE_RE = re.compile(r"<title\b[^>]*>(.*?)</title>", re.I | re.S)
VIEWPORT_RE = re.compile(r"""<meta\b[^>]*\bname\s*=\s*["']viewport["'][^>]*>""", re.I)
META_DESC_RE = re.compile(
    r"""<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*>|<meta\b[^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*\bname\s*=\s*["']description["'][^>]*>""",
    re.I,
)
META_SOCIAL_IMG_RE = re.compile(
    r"""<meta\b[^>]*\b(?:property|name)\s*=\s*["'](og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*>|<meta\b[^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*\b(?:property|name)\s*=\s*["'](og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>""",
    re.I,
)
ANCHOR_RE = re.compile(r"""<a\b([^>]*)>((?:(?!</?a\b)[\s\S])*?)</a>|<a\b([^>]*)>""", re.I)
ATTR_HREF_RE = re.compile(r"""\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""", re.I)
IMG_RE = re.compile(r"<img\b([^>]*)>", re.I)
ATTR_SRC_RE = re.compile(r"""\bsrc\s*=\s*["']([^"']*)["']""", re.I)
ATTR_ALT_RE = re.compile(r"""\balt\s*=\s*["'][^"']*["']""", re.I)
TAG_STRIP_RE = re.compile(r"<[^>]+>")
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PHONE_CANDIDATE_RE = re.compile(r"\+?\d[\d\s().-]{6,}\d")
DATE_RE = re.compile(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}$")
MAILTO_TYPO_DOMAINS = ("@gamil.com", "@gnail.com", "@gmai.com", "@gmial.com", "@yaho.com")
PLACEHOLDER_TEL_DIGITS = {"0912345678", "0212345678", "0000000000", "12345678", "1234567890"}
PLACEHOLDER_EMAILS_RE = re.compile(
    r"\b(?:example@email\.com|user@domain\.com|abc123@gmail\.com|test@test\.com|your@email\.com)\b",
    re.I,
)


def safe_csv_cell(value: object) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text and text[0] in FORMULA_PREFIXES else text


def normalize_phone_digits(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if digits.startswith("886") and len(digits) >= 11:
        digits = "0" + digits[3:]
    return digits


def extract_phone_tokens(text: str) -> list[str]:
    out = []
    for cand in PHONE_CANDIDATE_RE.findall(text or ""):
        t = cand.strip()
        if DATE_RE.match(t):
            continue
        digits = re.sub(r"\D", "", t)
        if not (7 <= len(digits) <= 15):
            continue
        if digits.startswith("0") or t.startswith("+") or any(ch in t for ch in "-() "):
            out.append(t)
    return out


def is_valid_email(addr: str) -> bool:
    return bool(re.match(r"^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$", addr)) and not any(
        addr.lower().endswith(dom) for dom in MAILTO_TYPO_DOMAINS
    )


def audit_html(raw_html: str, source_label: str = "input.html") -> dict:
    raw = (raw_html or "").strip()
    findings: list[dict] = []
    if not raw:
        return {"source": source_label, "link_count": 0, "error_count": 0, "warning_count": 0, "findings": []}

    no_comments = re.sub(r"<!--[\s\S]*?-->", "", raw)
    body_html = NON_DOM_RE.sub("", raw)

    def add(severity: str, rule: str, excerpt: str, msg: str) -> None:
        findings.append({
            "source": source_label,
            "severity": severity,
            "rule": rule,
            "excerpt": excerpt[:80],
            "msg": msg,
        })

    if not HTML_LANG_RE.search(no_comments):
        add("WARN", "HTML_MISSING_LANG", "<html>", "<html> 缺少 lang 屬性。")
    tm = TITLE_RE.search(no_comments)
    title_txt = TAG_STRIP_RE.sub("", tm.group(1)).strip() if tm else ""
    if not title_txt:
        add("ERROR", "HTML_MISSING_TITLE", "<title>", "缺少非空白 <title> 頁面標題。")
    if not VIEWPORT_RE.search(no_comments):
        add("ERROR", "HTML_MISSING_VIEWPORT", "viewport", '缺少 <meta name="viewport"> 手機版宣告。')
    dm = META_DESC_RE.search(no_comments)
    desc_val = ((dm.group(1) or dm.group(2) or "") if dm else "").strip()
    if not desc_val:
        add("WARN", "HTML_MISSING_META_DESC", "description", '缺少有效 <meta name="description"> 摘要。')

    social_img_urls: list[tuple[str, str]] = []
    for sm in META_SOCIAL_IMG_RE.finditer(no_comments):
        prop_name = (sm.group(1) or sm.group(4) or "og:image").strip()
        content = (sm.group(2) if sm.group(2) is not None else (sm.group(3) or "")).strip()
        if content:
            social_img_urls.append((prop_name, content))
        if content.startswith("~/"):
            add(
                "ERROR",
                "META_OG_IMAGE_UNRESOLVED_TILDE",
                f"{prop_name}={content}",
                f"社群分享圖標籤 {prop_name} 殘留未解析之「~/」相對路徑（{content}），LINE/FB 抓取將會 404 破圖。",
            )
        elif re.match(r"^http://", content, re.I) and not re.match(r"^http://(?:localhost|127\.0\.0\.1|example\.com)\b", content, re.I):
            add(
                "WARN",
                "META_OG_IMAGE_MIXED_CONTENT",
                f"{prop_name}={content}",
                f"社群分享圖標籤 {prop_name} 使用未加密 http://（{content[:70]}），部分通訊軟體可能阻擋縮圖預覽。",
            )

    link_count = 0
    internal_hrefs: list[str] = []
    for m in ANCHOR_RE.finditer(body_html):
        link_count += 1
        attrs = m.group(1) if m.group(1) is not None else (m.group(3) or "")
        inner_html = m.group(2) or ""
        vis_text = re.sub(r"\s+", " ", html_lib.unescape(TAG_STRIP_RE.sub(" ", inner_html))).strip()
        hm = ATTR_HREF_RE.search(attrs)
        href = next((g for g in hm.groups() if g is not None), "").strip() if hm else None

        if href is None:
            colon_m = re.search(r"\bhref\s*:\s*([^\s>]+)", attrs, re.I)
            if colon_m:
                add("ERROR", "LINK_ATTR_COLON_TYPO", colon_m.group(0), f"第 {link_count} 個 <a> 將 href= 誤植為冒號語法（{colon_m.group(0)[:70]}），點擊將無反應。")
                continue
        if href is None or href == "":
            add("ERROR", "LINK_EMPTY_HREF", vis_text or f"a#{link_count}", f"第 {link_count} 個 <a> 缺少有效 href。")
            continue
        if href == "#" or href.lower().startswith("javascript:"):
            add("WARN", "LINK_PLACEHOLDER_HREF", href, f'第 {link_count} 個 <a> 使用占位目標 "{href}"。')
            continue
        if re.match(r"^(?:tel|mailto):\s*$", href, re.I):
            add("ERROR", "LINK_EMPTY_CONTACT_URI", href, f'第 {link_count} 個聯絡連結為空白 "{href}"。')
            continue

        vis_mail = EMAIL_RE.search(vis_text)
        vis_phones = extract_phone_tokens(vis_text)

        if href.lower().startswith("tel:"):
            tel_target = urllib.parse.unquote(href[4:].split("?")[0].split(";")[0]).strip()
            tel_digits = re.sub(r"\D", "", tel_target)
            if vis_mail and not vis_phones:
                add("ERROR", "LINK_CONTACT_MISMATCH", f"{vis_mail.group(0)} -> {href}", f'顯示信箱 "{vis_mail.group(0)}" 但目標為撥號 "{href}"。')
            elif not tel_digits or tel_digits in PLACEHOLDER_TEL_DIGITS or re.search(r"[A-Za-z]{2,}", tel_target) or tel_target.startswith("@"):
                add("ERROR", "BROKEN_TEL", href, f'無效或範例電話連結 "{href}"。')
            elif len(vis_phones) == 1 and normalize_phone_digits(vis_phones[0]) != normalize_phone_digits(tel_target):
                add("ERROR", "LINK_CONTACT_MISMATCH", f"{vis_phones[0]} -> {tel_target}", f'顯示電話 "{vis_phones[0]}" 與撥號目標 "{tel_target}" 不一致。')
        elif href.lower().startswith("mailto:"):
            raw_after = href[7:].strip()
            mail_target = raw_after.split("?")[0].strip()
            is_share_intent = (not mail_target) and raw_after.startswith("?")
            if not is_share_intent:
                parts = [p.strip() for p in mail_target.split(",")] if mail_target else []
                valid_parts = bool(parts) and all(is_valid_email(p) for p in parts)
                if vis_phones and not vis_mail and not valid_parts:
                    add("ERROR", "LINK_CONTACT_MISMATCH", f"{vis_phones[0]} -> {mail_target}", f'顯示電話 "{vis_phones[0]}" 但指向無效 mailto: "{mail_target}"。')
                elif not mail_target or ";" in mail_target or " " in mail_target or "%20" in mail_target.lower() or not valid_parts:
                    add("ERROR", "BROKEN_MAILTO", mail_target or href, f'郵件連結格式異常 "{mail_target}"。')
                elif vis_phones and not vis_mail:
                    add("ERROR", "LINK_CONTACT_MISMATCH", f"{vis_phones[0]} -> {href}", f'顯示電話 "{vis_phones[0]}" 但目標為郵件 "{href}"。')
                elif vis_mail and not any(p.lower() == vis_mail.group(0).lower() for p in parts):
                    add("ERROR", "LINK_CONTACT_MISMATCH", f"{vis_mail.group(0)} -> {mail_target}", f'顯示信箱 "{vis_mail.group(0)}" 與目標 "{mail_target}" 不一致。')
        elif re.match(r"^https?://www\.www\.", href, re.I):
            add("ERROR", "URL_DOUBLE_WWW_TYPO", href, f"網址誤植重複 www.www.：{href}")
        elif re.match(r"^https?:/[^/]", href, re.I):
            add("ERROR", "MALFORMED_URL_SCHEME", href, f"網址協定缺少雙斜線 //：{href}")
        elif href.startswith("~/"):
            add("ERROR", "UNRESOLVED_APP_TILDE_PATH", href, f"第 {link_count} 個連結殘留未解析「~/」路徑：{href}")
        elif re.match(r"^http://", href, re.I) and not re.match(r"^http://(?:localhost|127\.0\.0\.1|example\.com)\b", href, re.I):
            add("WARN", "LINK_INSECURE_HTTP", href, f"外部連結使用未加密 http://：{href}")
        else:
            internal_hrefs.append(href)

    for idx, im in enumerate(IMG_RE.finditer(body_html), start=1):
        attrs = im.group(1)
        if not ATTR_ALT_RE.search(attrs):
            add("WARN", "IMG_MISSING_ALT", f"img#{idx}", f"第 {idx} 張 <img> 缺少 alt 替代文字。")
        sm = ATTR_SRC_RE.search(attrs)
        if not sm:
            src_colon = re.search(r"\bsrc\s*:\s*([^\s>]+)", attrs, re.I)
            if src_colon:
                add("ERROR", "IMG_ATTR_COLON_TYPO", src_colon.group(0), f"第 {idx} 張 <img> 將 src= 誤植為冒號語法（{src_colon.group(0)[:70]}），將導致破圖。")
        if sm:
            src = sm.group(1).strip()
            if re.match(r"^https?://www\.www\.", src, re.I):
                add("ERROR", "URL_DOUBLE_WWW_TYPO", src, f"第 {idx} 張圖片誤植 www.www.：{src}")
            elif re.match(r"^https?:/[^/]", src, re.I):
                add("ERROR", "MALFORMED_URL_SCHEME", src, f"第 {idx} 張圖片協定缺少 //：{src}")
            elif src.startswith("~/"):
                add("ERROR", "UNRESOLVED_APP_TILDE_PATH", src, f"第 {idx} 張圖片殘留未解析「~/」路徑：{src}")
            elif re.match(r"^http://", src, re.I) and not re.match(r"^http://(?:localhost|127\.0\.0\.1|example\.com)\b", src, re.I):
                add("ERROR", "IMG_MIXED_CONTENT", src, f"第 {idx} 張圖片使用 http:// 混合內容：{src}")

    vis_body = re.sub(r"\s+", " ", html_lib.unescape(TAG_STRIP_RE.sub(" ", body_html))).strip()
    if re.search(r"\bLorem\s+ipsum\b", vis_body, re.I):
        add("ERROR", "LOREM_IPSUM", "Lorem ipsum", "頁面內文殘留 Lorem ipsum 預設假文。")
    ph_mail = PLACEHOLDER_EMAILS_RE.search(vis_body)
    if ph_mail:
        add("ERROR", "PLACEHOLDER_CONTACT_COPY", ph_mail.group(0), f"內文殘留預設範例信箱：{ph_mail.group(0)}")
    if re.search(r"Just another WordPress site|另一個\s*WordPress\s*網站", vis_body, re.I):
        add("WARN", "WP_DEFAULT_TAGLINE", "WP tagline", "頁面殘留 WordPress 預設副標題。")

    return {
        "source": source_label,
        "link_count": link_count,
        "error_count": sum(1 for f in findings if f["severity"] == "ERROR"),
        "warning_count": sum(1 for f in findings if f["severity"] == "WARN"),
        "findings": findings,
        "_hrefs": internal_hrefs,
        "_social_imgs": social_img_urls,
    }


def _check_asset_status(url: str, timeout: float = 6.0) -> int | None:
    for method in ("HEAD", "GET"):
        req = urllib.request.Request(url, headers={"User-Agent": "VesperSiteQACLI/1.0"}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return int(getattr(resp, "status", 200))
        except urllib.error.HTTPError as err:
            if method == "HEAD" and err.code in (403, 405, 501):
                continue
            return int(err.code)
        except Exception:
            return None
    return None


def crawl_url(start_url: str, max_pages: int = 5, timeout: float = 8.0, verify_assets: bool = False) -> list[dict]:
    parsed_root = urllib.parse.urlparse(start_url)
    queue: deque[str] = deque([start_url])
    seen: set[str] = set()
    asset_cache: dict[str, int | None] = {}
    reports: list[dict] = []
    while queue and len(reports) < max_pages:
        cur = queue.popleft()
        if cur in seen:
            continue
        seen.add(cur)
        req = urllib.request.Request(cur, headers={"User-Agent": "VesperSiteQACLI/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ctype = resp.headers.get("Content-Type", "")
            if "html" not in ctype.lower() and ctype:
                continue
            raw = resp.read().decode("utf-8", errors="replace")
        res = audit_html(raw, cur)
        hrefs = res.pop("_hrefs", [])
        social_imgs = res.pop("_social_imgs", [])
        if verify_assets:
            for prop_name, raw_asset in social_imgs:
                resolved = urllib.parse.urljoin(cur, raw_asset)
                if resolved not in asset_cache:
                    asset_cache[resolved] = _check_asset_status(resolved, timeout=min(timeout, 6.0))
                code = asset_cache[resolved]
                if code is not None and code >= 400:
                    res["findings"].append({
                        "source": cur,
                        "severity": "ERROR",
                        "rule": "META_SOCIAL_IMAGE_HTTP_ERROR",
                        "excerpt": f"{prop_name}={resolved}"[:80],
                        "msg": f"社群分享圖 {prop_name} 實測回傳 HTTP {code}（{resolved}）。",
                    })
                    res["error_count"] += 1
        reports.append(res)
        for h in hrefs:
            absu = urllib.parse.urljoin(cur, h).split("#")[0]
            p = urllib.parse.urlparse(absu)
            if p.scheme in ("http", "https") and p.netloc == parsed_root.netloc and absu not in seen:
                queue.append(absu)
    return reports


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Vesper Alina HTML Link, Contact Mismatch & Mobile Meta QA CLI")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--path", type=Path, help="Local HTML file or directory to audit")
    group.add_argument("--url", help="Public HTTP(S) URL to audit")
    parser.add_argument("--max-pages", type=int, default=5, help="Max same-origin pages when using --url")
    parser.add_argument("--verify-assets", action="store_true", help="Check HTTP status of og:image/twitter:image when using --url")
    parser.add_argument("--out-json", type=Path, help="Optional JSON report path")
    parser.add_argument("--out-csv", type=Path, help="Optional CSV findings path (formula-injection safe)")
    parser.add_argument("--fail-on-error", action="store_true", help="Exit 1 if any ERROR finding is detected")
    args = parser.parse_args(argv)

    reports: list[dict] = []
    if args.path:
        target: Path = args.path
        files = [target] if target.is_file() else sorted(p for p in target.rglob("*") if p.suffix.lower() in (".html", ".htm"))
        for fp in files:
            res = audit_html(fp.read_text(encoding="utf-8", errors="replace"), str(fp))
            res.pop("_hrefs", None)
            res.pop("_social_imgs", None)
            reports.append(res)
    else:
        reports = crawl_url(args.url, max_pages=max(1, args.max_pages), verify_assets=args.verify_assets)

    all_findings = [f for rep in reports for f in rep["findings"]]
    total_err = sum(r["error_count"] for r in reports)
    total_warn = sum(r["warning_count"] for r in reports)
    summary = {"pages_scanned": len(reports), "error_count": total_err, "warning_count": total_warn, "reports": reports}

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.out_csv:
        args.out_csv.parent.mkdir(parents=True, exist_ok=True)
        with args.out_csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["source", "severity", "rule", "excerpt", "msg"])
            for row in all_findings:
                writer.writerow([safe_csv_cell(row.get(k, "")) for k in ("source", "severity", "rule", "excerpt", "msg")])

    print(json.dumps({"pages_scanned": len(reports), "error_count": total_err, "warning_count": total_warn}, ensure_ascii=False))
    if args.fail_on_error and total_err > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
