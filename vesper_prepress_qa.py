#!/usr/bin/env python3
"""Vesper Alina zh-TW Manuscript & Markdown Pre-Press QA CLI (Zero-Dependency).

MIT License — Vesper Alina (https://trytogetmoney53-creator.github.io/?tab=manuscript)
Contact: trytogetmoney53@gmail.com

Usage:
  python vesper_prepress_qa.py --input chapter1.md --out-csv prepress_qa.csv --out-json prepress_qa.json
"""
from __future__ import annotations

import argparse
import ast
import csv
import json
from pathlib import Path
import re

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
TW_GLOSSARY = [
    ("軟件", "軟體"), ("硬件", "硬體"), ("內存", "記憶體"), ("顯存", "顯示記憶體"),
    ("信息", "資訊"), ("默認", "預設"), ("代碼", "程式碼"), ("源碼", "原始碼"),
    ("函數", "函式"), ("數據庫", "資料庫"), ("服務器", "伺服器"), ("對象", "物件"),
    ("變量", "變數"), ("常量", "常數"), ("循環", "迴圈"), ("調用", "呼叫"),
    ("線程", "執行緒"), ("算法", "演算法"), ("數組", "陣列"), ("接口", "介面"),
    ("網絡", "網路"), ("硬盤", "硬碟"), ("鼠標", "滑鼠"), ("光標", "游標"),
    ("打印", "列印"), ("視頻", "影片"), ("音頻", "音訊"), ("文件夾", "資料夾"),
    ("緩存", "快取"), ("空指針", "空指標"), ("回調", "回呼"), ("編程", "程式設計"),
    ("交互", "互動"),
]
CONSISTENCY_PAIRS = [
    ("使用者", "用戶"),
    ("檔案", "文件"),
    ("專案", "項目"),
    ("範例", "示例"),
    ("例外", "異常"),
    ("套件", "函式庫"),
]
CANONICAL_CASING = {
    "github": "GitHub", "javascript": "JavaScript", "typescript": "TypeScript",
    "python": "Python", "postgresql": "PostgreSQL", "mysql": "MySQL",
    "mongodb": "MongoDB", "fastapi": "FastAPI", "pytorch": "PyTorch",
    "tensorflow": "TensorFlow", "docker": "Docker", "kubernetes": "Kubernetes",
    "cloudflare": "Cloudflare", "json": "JSON", "yaml": "YAML",
    "html": "HTML", "css": "CSS", "http": "HTTP", "https": "HTTPS",
    "sql": "SQL", "api": "API",
}
SIMPLIFIED_ONLY = set(
    "软数网发为这们来时进运动电脑语译码错误图页节库务据变环调线组盘标频夹异缓针实显录写读输链验证测试设闭开关问题处单双选项应该经过还没对与给从让将并获创删复执结构类别参总计统检报导载传权限隐私备份档"
) - set("件表例示行查制份私限")
FENCE_RE = re.compile(r"^\s*```([A-Za-z0-9_+-]*)\s*$")
CAPTION_RE = re.compile(r"^\s*(?:!\[[^\]]*\]|(?:\*\*|__)?(圖|表|程式|範例|Figure|Table|Listing)\s*(\d+(?:[-.]\d+)*)\b)")
REF_RE = re.compile(r"(圖|表|程式|範例|Figure|Table|Listing)\s*(\d+(?:[-.]\d+)*)")
PLACEHOLDER_RE = re.compile(r"(?:\b(?:TODO|FIXME|TBD|XXX)\b|待補|待確認|（補圖）|\[補圖\]|圖\s*[Xx?]-[Xx?]|表\s*[Xx?]-[Xx?]|Lorem\s+ipsum)", re.I)


def safe_csv_cell(value: object) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text and text[0] in FORMULA_PREFIXES else text


def norm_entity_key(kind: str, num: str) -> str:
    mapping = {"Figure": "圖", "Table": "表", "Listing": "程式"}
    return f"{mapping.get(kind, kind)} {num.replace('.', '-')}"


def audit_manuscript(raw_text: str, source_label: str = "manuscript.md") -> dict:
    text = (raw_text or "").lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip()
    findings: list[dict] = []
    if not text:
        return {"source": source_label, "char_count": 0, "error_count": 0, "warning_count": 0, "xref_count": 0, "findings": []}

    blocks: list[dict] = []
    in_fence = False
    fence_lang = ""
    fence_start = 0
    code_buf: list[str] = []

    for idx, line in enumerate(text.split("\n"), start=1):
        fm = FENCE_RE.match(line)
        if fm:
            if not in_fence:
                in_fence = True
                fence_lang = (fm.group(1) or "").lower()
                fence_start = idx
                code_buf = []
            else:
                blocks.append({"kind": "code", "lang": fence_lang, "location": f"L{fence_start}-L{idx}", "text": "\n".join(code_buf)})
                in_fence = False
                fence_lang = ""
                code_buf = []
            continue
        if in_fence:
            code_buf.append(line)
        elif line.strip():
            kind = "caption" if CAPTION_RE.match(line) else "prose"
            blocks.append({"kind": kind, "location": f"L{idx}", "text": line})

    def add(severity: str, category: str, rule: str, location: str, excerpt: str, msg: str) -> None:
        findings.append({
            "source": source_label,
            "severity": severity,
            "category": category,
            "rule": rule,
            "location": location,
            "excerpt": excerpt[:80],
            "msg": msg,
        })

    if in_fence:
        add("HIGH", "檔案結構", "UNCLOSED_CODE_FENCE", f"L{fence_start}", f"```{fence_lang}", f"L{fence_start}: Markdown 程式碼區塊未正確閉合。")

    captions_seen: dict[str, list[str]] = {}
    refs_seen: list[dict] = []
    pair_locs: dict[str, list[str]] = {}
    code_count = 0

    for blk in blocks:
        if "\ufffd" in blk["text"]:
            add("HIGH", "編碼異常", "MOJIBAKE_REPLACEMENT_CHAR", blk["location"], blk["text"][:40], f"{blk['location']}: 偵測到亂碼替代字元 (U+FFFD)。")
        if re.search(r"[\uE000-\uF8FF]", blk["text"]):
            add("MEDIUM", "編碼異常", "PUA_PRIVATE_GLYPH", blk["location"], blk["text"][:40], f"{blk['location']}: 偵測到造字區 (PUA) 字元。")
        ph = PLACEHOLDER_RE.search(blk["text"])
        if ph:
            add("HIGH", "未完成標記", "PLACEHOLDER_LEFTOVER", blk["location"], ph.group(0), f"{blk['location']}: 殘留未完成標記「{ph.group(0)}」。")

        if blk["kind"] == "code":
            code_count += 1
            if re.search(r"[“”‘’]", blk["text"]):
                add("MEDIUM", "程式碼品檢", "CODE_SMART_QUOTES", blk["location"], blk["text"][:40], f"{blk['location']}: 程式碼內出現彎引號（“”‘’）。")
            clines = blk["text"].split("\n")
            has_tab = any(ln.startswith("\t") for ln in clines)
            has_space = any(ln.startswith("  ") for ln in clines)
            for ci, cl in enumerate(clines, start=1):
                stripped = re.sub(r"""(["'])(?:\\.|(?!\1).)*\1""", "", cl.split("#")[0].split("//")[0])
                fw = re.search(r"[；，（）＝：！]", stripped)
                if fw:
                    add("HIGH", "程式碼品檢", "CODE_FULLWIDTH_PUNCT", f"{blk['location']} (code L{ci})", cl.strip()[:50], f"{blk['location']} (code L{ci}): 程式碼語法區出現全形符號「{fw.group(0)}」。")
                if len(cl) > 78:
                    add("LOW", "版面斷行", "CODE_LINE_OVERFLOW", f"{blk['location']} (code L{ci})", cl.strip()[:50], f"{blk['location']} (code L{ci}): 單行 {len(cl)} 字元超過 78 字元印前建議寬度。")
            if has_tab and has_space:
                add("MEDIUM", "程式碼品檢", "CODE_MIXED_INDENT", blk["location"], "Tab + Space", f"{blk['location']}: 程式碼區塊混用 Tab 與空白縮排。")
            if blk["lang"] == "json":
                try:
                    json.loads(blk["text"])
                except json.JSONDecodeError as exc:
                    add("HIGH", "程式碼品檢", "CODE_JSON_SYNTAX_ERROR", blk["location"], clines[0][:50] if clines else "", f"{blk['location']}: JSON 語法解析失敗（{exc.msg}）。")
            elif blk["lang"] in ("py", "python"):
                try:
                    ast.parse(blk["text"])
                except SyntaxError as exc:
                    add("HIGH", "程式碼品檢", "CODE_PYTHON_SYNTAX_ERROR", blk["location"], (exc.text or "").strip()[:50], f"{blk['location']}: Python 語法解析失敗（{exc.msg}）。")
            continue

        if blk["kind"] == "caption":
            cm = CAPTION_RE.match(blk["text"])
            if cm and cm.group(1) and cm.group(2):
                k = norm_entity_key(cm.group(1), cm.group(2))
                captions_seen.setdefault(k, []).append(blk["location"])
        else:
            for rm in REF_RE.finditer(blk["text"]):
                refs_seen.append({"key": norm_entity_key(rm.group(1), rm.group(2)), "location": blk["location"], "excerpt": rm.group(0)})

        prose = re.sub(r"https?://[^\s)\]>」』，。；：]+", " ", re.sub(r"`[^`\n]+`", " ", blk["text"]))
        for src, tw in TW_GLOSSARY:
            if src in prose:
                add("MEDIUM", "台灣術語一致", "TERM_CROSS_STRAIT", blk["location"], src, f"{blk['location']}: 「{src}」建議改為台灣常用譯名「{tw}」。")
        for a, b in CONSISTENCY_PAIRS:
            if a in prose:
                pair_locs.setdefault(a, []).append(blk["location"])
            if b in prose:
                pair_locs.setdefault(b, []).append(blk["location"])
        simp_hits = sorted({ch for ch in prose if ch in SIMPLIFIED_ONLY})
        if simp_hits:
            add("HIGH", "簡繁混雜", "SIMPLIFIED_CHAR_LEAK", blk["location"], "、".join(simp_hits[:6]), f"{blk['location']}: 偵測到簡體字元（{'、'.join(simp_hits[:6])}）。")
        if re.search(r"[\u4E00-\u9FFF][,;:!?()]|[,;:!?()][\u4E00-\u9FFF]", prose):
            add("LOW", "標點排版", "PUNCT_HALFWIDTH_IN_CJK", blk["location"], blk["text"][:36], f"{blk['location']}: 中文內文夾雜半形標點符號。")
        if re.search(r"([，。；：！？])\1+", prose):
            add("MEDIUM", "標點排版", "PUNCT_DUPLICATE", blk["location"], blk["text"][:36], f"{blk['location']}: 出現重複標點符號。")
        for wm in re.finditer(r"\b([A-Za-z][A-Za-z0-9]{1,20})\b", prose):
            tok = wm.group(1)
            canon = CANONICAL_CASING.get(tok.lower())
            if canon and tok != canon:
                add("LOW", "專有名詞大小寫", "TECH_PROPER_NOUN_CASING", blk["location"], tok, f"{blk['location']}: 專有名詞「{tok}」建議統一為「{canon}」。")

    for k, locs in captions_seen.items():
        if len(locs) > 1:
            add("HIGH", "圖表編號", "XREF_DUPLICATE_CAPTION", ", ".join(locs), k, f"{', '.join(locs)}: 標題「{k}」重複出現 {len(locs)} 次。")

    chap_nums: dict[tuple[str, str], list[int]] = {}
    for k in captions_seen:
        m = re.match(r"^(\S+)\s+(\d+)-(\d+)$", k)
        if m:
            chap_nums.setdefault((m.group(1), m.group(2)), []).append(int(m.group(3)))
    for (kind, chap), nums in chap_nums.items():
        uniq = sorted(set(nums))
        if len(uniq) >= 2:
            missing = [f"{kind} {chap}-{n}" for n in range(uniq[0], uniq[-1] + 1) if n not in uniq]
            if missing:
                add("HIGH", "圖表編號", "XREF_NUMBERING_GAP", f"第 {chap} 章", ", ".join(missing), f"第 {chap} 章圖表編號跳號：缺少 {'、'.join(missing)}。")

    for ref in refs_seen:
        if ref["key"] not in captions_seen:
            add("HIGH", "交叉參照", "XREF_BROKEN_REFERENCE", ref["location"], ref["excerpt"], f"{ref['location']}: 內文參照「{ref['key']}」，但稿件中找不到對應標題。")

    for a, b in CONSISTENCY_PAIRS:
        la, lb = pair_locs.get(a, []), pair_locs.get(b, [])
        if la and lb:
            add("MEDIUM", "全書術語統一", "TERM_MIXED_VARIANT", f"{la[0]} vs {lb[0]}", f"{a} / {b}", f"全稿混用「{a}」（{len(la)} 處）與「{b}」（{len(lb)} 處）。")

    sev_rank = {"HIGH": 0, "MEDIUM": 1, "LOW": 2}
    findings.sort(key=lambda f: sev_rank.get(f["severity"], 9))
    for i, f in enumerate(findings, start=1):
        f["defect_id"] = f"QA-{i:04d}"

    return {
        "source": source_label,
        "char_count": len(re.sub(r"\s+", "", text)),
        "error_count": sum(1 for f in findings if f["severity"] == "HIGH"),
        "warning_count": sum(1 for f in findings if f["severity"] != "HIGH"),
        "xref_count": len(refs_seen),
        "code_block_count": code_count,
        "findings": findings,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Vesper Alina zh-TW Manuscript & Markdown Pre-Press QA CLI")
    parser.add_argument("--input", required=True, type=Path, help="Input .md/.txt file or directory")
    parser.add_argument("--out-csv", type=Path, help="Optional QA defects CSV path (formula-injection safe)")
    parser.add_argument("--out-json", type=Path, help="Optional JSON report path")
    parser.add_argument("--fail-on-high", action="store_true", help="Exit 1 if any HIGH severity defect is found")
    args = parser.parse_args(argv)

    files = [args.input] if args.input.is_file() else sorted(p for p in args.input.rglob("*") if p.suffix.lower() in (".md", ".markdown", ".txt"))
    reports = [audit_manuscript(fp.read_text(encoding="utf-8", errors="replace"), str(fp)) for fp in files]
    all_findings = [f for r in reports for f in r["findings"]]
    high_total = sum(r["error_count"] for r in reports)
    warn_total = sum(r["warning_count"] for r in reports)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps({"files_scanned": len(reports), "high_count": high_total, "warning_count": warn_total, "reports": reports}, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.out_csv:
        args.out_csv.parent.mkdir(parents=True, exist_ok=True)
        with args.out_csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["defect_id", "source", "severity", "category", "rule", "location", "excerpt", "msg"])
            for row in all_findings:
                writer.writerow([safe_csv_cell(row.get(k, "")) for k in ("defect_id", "source", "severity", "category", "rule", "location", "excerpt", "msg")])

    print(json.dumps({"files_scanned": len(reports), "high_count": high_total, "warning_count": warn_total}, ensure_ascii=False))
    if args.fail_on_high and high_total > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
