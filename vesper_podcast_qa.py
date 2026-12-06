#!/usr/bin/env python3
"""Vesper Alina Podcast Chapters, Show Notes & SRT/VTT QA CLI (Zero-Dependency).

MIT License — Vesper Alina (https://trytogetmoney53-creator.github.io/)
Contact: trytogetmoney53@gmail.com

Usage:
  python vesper_podcast_qa.py --notes notes.txt --srt ep01.srt --out-dir ./out
"""
from __future__ import annotations

import argparse
import csv
import html
import json
from pathlib import Path
import re
import sys

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
CHAPTER_LINE_RE = re.compile(
    r"^\s*(?:[-*•●▪]\s*|\d+[.)、]\s*)?[\[\(]?(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?)[\]\)]?(?:\s*[-–—|:]\s*|\s+)(.+?)\s*$"
)
HTML_TAG_RE = re.compile(r"<(?:/?[a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*)?>")
PLACEHOLDER_RE = re.compile(r"(?:\bTODO\b|\bTBD\b|\bFIXME\b|lorem\s+ipsum|待補|待填|暫定)", re.IGNORECASE)
SRT_TIME_RE = re.compile(
    r"^\s*(\d{1,2}:)?\d{2}:\d{2}[,.]\d{3}\s*-->\s*(\d{1,2}:)?\d{2}:\d{2}[,.]\d{3}"
)
ORPHAN_PUNCT_RE = re.compile(r"^[，。、？！；：,.?!;:\)\]）】」』]")
PUA_RE = re.compile(r"[\uE000-\uF8FF\uFFFD]")
ASCII_TERM_RE = re.compile(r"\b(?:[A-Z]{2,}[A-Za-z0-9\-]*|[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+|[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){1,3})\b")
CJK_QUOTED_RE = re.compile(r"[「『《]([^」』》]{2,24})[」』》]")
NUMBER_UNIT_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:%|ms\b|s\b|Hz\b|kHz\b|MB\b|GB\b|TB\b|USD\b|TWD\b|NT\$|元|萬|億|年|個月|天|小時|分鐘|秒)", re.IGNORECASE)


def safe_csv_cell(value: object) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text and text[0] in FORMULA_PREFIXES else text


def parse_ts(ts: str) -> float:
    parts = ts.strip().replace(",", ".").split(":")
    if len(parts) == 2:
        return int(parts[0]) * 60 + float(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    raise ValueError(f"Unsupported timestamp: {ts}")


def fmt_chapter_ts(sec: float, force_hours: bool = False) -> str:
    total = max(0, int(round(sec)))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if (h > 0 or force_hours) else f"{m:02d}:{s:02d}"


def fmt_sub_ts(sec: float, vtt: bool = False) -> str:
    ms_total = max(0, int(round(sec * 1000)))
    h, rem = divmod(ms_total, 3_600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    sep = "." if vtt else ","
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def audit_notes(text: str, duration_sec: float | None = None) -> dict:
    norm = text.replace("\r\n", "\n").lstrip("\ufeff")
    chapters, body, findings = [], [], []
    for idx, line in enumerate(norm.split("\n"), start=1):
        m = CHAPTER_LINE_RE.match(line)
        if m:
            title = re.sub(r"\s+", " ", html.unescape(HTML_TAG_RE.sub("", m.group(2)))).strip()
            chapters.append({"line": idx, "raw_ts": m.group(1), "startTime": round(parse_ts(m.group(1)), 3), "title": title})
        else:
            body.append(line)

    if not chapters:
        findings.append({"severity": "HIGH", "rule": "NO_TIMESTAMPS", "location": "Show Notes", "excerpt": "No chapter timestamps found"})
    else:
        if chapters[0]["startTime"] > 0:
            findings.append({"severity": "HIGH", "rule": "MISSING_ZERO_START", "location": f"L{chapters[0]['line']}", "excerpt": chapters[0]["raw_ts"]})
        prev = -1.0
        for i, ch in enumerate(chapters):
            if ch["startTime"] <= prev:
                findings.append({"severity": "HIGH", "rule": "OUT_OF_ORDER_CHAPTER", "location": f"L{ch['line']}", "excerpt": f"{ch['raw_ts']} {ch['title']}"})
            if duration_sec is not None and ch["startTime"] >= duration_sec:
                findings.append({"severity": "HIGH", "rule": "CHAPTER_EXCEEDS_DURATION", "location": f"L{ch['line']}", "excerpt": f"{ch['startTime']}s >= {duration_sec}s"})
            nxt = chapters[i + 1]["startTime"] if i + 1 < len(chapters) else duration_sec
            if nxt is not None and 0 < (nxt - ch["startTime"]) < 10.0:
                findings.append({"severity": "MEDIUM", "rule": "YOUTUBE_SHORT_CHAPTER", "location": f"L{ch['line']}", "excerpt": ch["title"]})
            prev = ch["startTime"]
        if len(chapters) < 3:
            findings.append({"severity": "MEDIUM", "rule": "YOUTUBE_MIN_3_CHAPTERS", "location": "Chapters", "excerpt": f"Count={len(chapters)}"})

    if HTML_TAG_RE.search(norm):
        findings.append({"severity": "MEDIUM", "rule": "RAW_HTML_TAGS", "location": "Show Notes", "excerpt": ", ".join(HTML_TAG_RE.findall(norm)[:3])})
    for m in PLACEHOLDER_RE.finditer(norm):
        findings.append({"severity": "HIGH", "rule": "PLACEHOLDER_LEFTOVER", "location": "Show Notes", "excerpt": m.group(0)})

    force_hours = bool(chapters and chapters[-1]["startTime"] >= 3600)
    yt_lines = [f"{fmt_chapter_ts(c['startTime'], force_hours)} {c['title']}" for c in chapters]
    clean_body = "\n".join(
        re.sub(r"\s+", " ", html.unescape(HTML_TAG_RE.sub(" ", ln))).strip()
        for ln in body
    ).strip()
    return {
        "chapters": chapters,
        "findings": findings,
        "chapters_json": {"version": "1.2.0", "chapters": [{"startTime": c["startTime"], "title": c["title"]} for c in chapters]},
        "youtube_chapters_txt": "\n".join(yt_lines),
        "show_notes_clean_txt": (clean_body + ("\n\n" + "\n".join(yt_lines) if yt_lines else "")).strip(),
    }


def parse_subs(text: str) -> list[dict]:
    cues = []
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n").lstrip("\ufeff").strip()):
        lines = [ln.rstrip() for ln in block.split("\n") if ln.strip()]
        if not lines or lines[0].strip().upper().startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
            continue
        t_idx = next((i for i, ln in enumerate(lines) if SRT_TIME_RE.match(ln)), None)
        if t_idx is None:
            continue
        parts = lines[t_idx].split("-->")
        st, en = parts[0].strip(), parts[1].strip().split()[0]
        if st.count(":") == 1:
            st = "00:" + st
        if en.count(":") == 1:
            en = "00:" + en
        txt_lines = [HTML_TAG_RE.sub("", ln).strip() for ln in lines[t_idx + 1:]]
        cues.append({"index": len(cues) + 1, "start": parse_ts(st), "end": parse_ts(en), "lines": [ln for ln in txt_lines if ln]})
    return cues


def audit_subs(cues: list[dict]) -> tuple[list[dict], list[dict]]:
    findings, terms = [], []
    seen_terms: set[tuple[str, str]] = set()
    prev_end = -1.0
    for c in cues:
        ts = fmt_chapter_ts(c["start"], c["start"] >= 3600)
        dur = c["end"] - c["start"]
        joined = " ".join(c["lines"])
        if dur <= 0:
            findings.append({"severity": "HIGH", "rule": "INVALID_TIMESTAMP_ORDER", "location": f"#{c['index']}", "excerpt": ts})
        if prev_end > c["start"] + 1e-6:
            findings.append({"severity": "HIGH", "rule": "NEGATIVE_GAP_OVERLAP", "location": f"#{c['index']}", "excerpt": ts})
        if len(c["lines"]) > 2:
            findings.append({"severity": "MEDIUM", "rule": "LINE_OVERFLOW", "location": f"#{c['index']}", "excerpt": f"{len(c['lines'])} lines"})
        if dur > 0 and (len(re.sub(r"\s+", "", joined)) / dur) > 20.0:
            findings.append({"severity": "MEDIUM", "rule": "HIGH_READING_SPEED", "location": f"#{c['index']}", "excerpt": joined[:36]})
        if any(ORPHAN_PUNCT_RE.match(ln) for ln in c["lines"]):
            findings.append({"severity": "LOW", "rule": "ORPHAN_LEADING_PUNCT", "location": f"#{c['index']}", "excerpt": joined[:36]})
        if PUA_RE.search(joined):
            findings.append({"severity": "HIGH", "rule": "PUA_OR_REPLACEMENT_CHAR", "location": f"#{c['index']}", "excerpt": joined[:36]})
        prev_end = max(prev_end, c["end"])

        for pat, kind in ((ASCII_TERM_RE, "ASCII/Acronym"), (CJK_QUOTED_RE, "Quoted"), (NUMBER_UNIT_RE, "Number/Unit")):
            for m in pat.finditer(joined):
                term = (m.group(1) if pat is CJK_QUOTED_RE else m.group(0)).strip()
                key = (term.lower(), ts)
                if key not in seen_terms:
                    seen_terms.add(key)
                    terms.append({"timestamp": ts, "cue": c["index"], "term": term, "kind": kind, "context": joined[:90]})
    return findings, terms


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--notes", type=Path, help="Show Notes / chapter timestamps file (.txt/.md)")
    ap.add_argument("--srt", type=Path, help="Subtitle file (.srt or .vtt)")
    ap.add_argument("--duration", type=float, default=None, help="Optional episode duration in seconds")
    ap.add_argument("--out-dir", type=Path, required=True, help="Output directory")
    args = ap.parse_args(argv)
    if not args.notes and not args.srt:
        ap.error("Provide --notes and/or --srt")

    out = args.out_dir
    out.mkdir(parents=True, exist_ok=True)
    summary: dict = {"tool": "vesper_podcast_qa.py v1.0", "notes_findings": [], "subtitle_findings": [], "proper_nouns": 0}

    if args.notes:
        nr = audit_notes(args.notes.read_text(encoding="utf-8", errors="replace"), args.duration)
        (out / "chapters.json").write_text(json.dumps(nr["chapters_json"], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (out / "youtube_chapters.txt").write_text(nr["youtube_chapters_txt"] + "\n", encoding="utf-8")
        (out / "show_notes_clean.txt").write_text(nr["show_notes_clean_txt"] + "\n", encoding="utf-8")
        summary["chapter_count"] = len(nr["chapters"])
        summary["notes_findings"] = nr["findings"]

    if args.srt:
        cues = parse_subs(args.srt.read_text(encoding="utf-8", errors="replace"))
        sf, terms = audit_subs(cues)
        srt_txt = "\n\n".join(f"{c['index']}\n{fmt_sub_ts(c['start'], False)} --> {fmt_sub_ts(c['end'], False)}\n" + "\n".join(c["lines"]) for c in cues) + "\n"
        vtt_txt = "WEBVTT\n\n" + "\n\n".join(f"{c['index']}\n{fmt_sub_ts(c['start'], True)} --> {fmt_sub_ts(c['end'], True)}\n" + "\n".join(c["lines"]) for c in cues) + "\n"
        (out / "subtitles_clean.srt").write_text(srt_txt, encoding="utf-8")
        (out / "subtitles_clean.vtt").write_text(vtt_txt, encoding="utf-8")
        with (out / "proper_noun_review.csv").open("w", encoding="utf-8-sig", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["timestamp", "cue", "term", "kind", "context"])
            for t in terms:
                w.writerow([safe_csv_cell(t[k]) for k in ("timestamp", "cue", "term", "kind", "context")])
        summary["cue_count"] = len(cues)
        summary["subtitle_findings"] = sf
        summary["proper_nouns"] = len(terms)

    (out / "qa_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
