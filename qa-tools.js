(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.VesperQATools = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function toHalfWidth(str) {
    return String(str ?? "")
      .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, " ");
  }

  function csvEscape(v) {
    const s = String(v ?? "");
    return /[",\t\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // ---------- 1. CSV / TSV Auditor ----------
  function parseDelimited(text, lang) {
    const zh = lang !== "en";
    const lines = String(text ?? "")
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(({ line }) => line !== "");
    if (!lines.length) return { headers: [], rows: [], sep: "," };
    let quoted = false, commas = 0, tabs = 0;
    for (const ch of lines[0].line) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch === ",") commas++;
      else if (!quoted && ch === "\t") tabs++;
    }
    const sep = tabs > commas ? "\t" : ",";
    const parseLine = ({ line, number }) => {
      const out = [];
      let cur = "", inQ = false, closedQuote = false;
      const invalidQuote = () =>
        new Error(zh
          ? `第 ${number} 行引號格式異常。請確認引號位置與結尾。`
          : `Line ${number} has invalid quoting. Check the quote placement and closing quote.`);
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQ) {
          if (ch !== '"') cur += ch;
          else if (line[i + 1] === '"') { cur += '"'; i++; }
          else { inQ = false; closedQuote = true; }
        } else if (ch === sep) {
          out.push(cur); cur = ""; closedQuote = false;
        } else if (closedQuote) {
          throw invalidQuote();
        } else if (ch === '"') {
          if (cur.length) throw invalidQuote();
          inQ = true;
        } else {
          cur += ch;
        }
      }
      if (inQ) {
        throw new Error(zh
          ? `第 ${number} 行的引號未閉合。此工具不支援欄位內換行。`
          : `Line ${number} has an unclosed quote. Line breaks inside quoted fields are unsupported.`);
      }
      out.push(cur);
      return out;
    };
    const headers = parseLine(lines[0]).map((h) => h.trim());
    const rows = lines.slice(1).map((entry) => {
      const fields = parseLine(entry);
      if (fields.length !== headers.length) {
        throw new Error(zh
          ? `第 ${entry.number} 行欄位數不符（預期 ${headers.length}，實得 ${fields.length}）。`
          : `Line ${entry.number} has ${fields.length} fields. Expected ${headers.length}.`);
      }
      return { fields, number: entry.number };
    });
    return { headers, rows, sep };
  }

  function auditCsv(raw, lang) {
    const parsed = parseDelimited(raw, lang);
    const { headers, rows } = parsed;
    const findings = [];
    const seen = new Set();
    const cleaned = [];
    let dups = 0;

    rows.forEach(({ fields: rawRow, number: lineNo }) => {
      const normRow = headers.map((h, ci) => {
        let val = rawRow[ci] ?? "";
        const original = val;
        val = toHalfWidth(val).trim();
        if (val !== original) {
          findings.push({ type: "warn", msg: `Row ${lineNo} [${h}]: 已自動清除多餘／全形空白或全形字元` });
        }
        if (!val) {
          findings.push({ type: "err", msg: `Row ${lineNo} [${h}]: 欄位缺漏` });
        } else {
          const hl = h.toLowerCase();
          if (hl.includes("email") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
            findings.push({ type: "err", msg: `Row ${lineNo} [${h}]: Email 格式異常 ("${val}")` });
          }
          if (hl.includes("date")) {
            const m = val.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
            if (m) {
              const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
              const date = new Date(`${iso}T00:00:00Z`);
              if (m[1] === "0000" || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
                findings.push({ type: "err", msg: `Row ${lineNo} [${h}]: 日期無效 ("${val}")` });
              } else if (iso !== val) {
                findings.push({ type: "warn", msg: `Row ${lineNo} [${h}]: 日期已統一為 ISO 格式 (${val} → ${iso})` });
                val = iso;
              }
            } else {
              findings.push({ type: "err", msg: `Row ${lineNo} [${h}]: 無法識別的日期格式 ("${val}")` });
            }
          }
          if ((hl.includes("amount") || hl.includes("price") || hl.includes("qty")) && /^-[\d,.]+$/.test(val)) {
            findings.push({ type: "review", msg: `Row ${lineNo} [${h}]: 偵測到負數值 (${val})，請人工確認是否為退款或誤植` });
          }
        }
        return val;
      });
      const key = JSON.stringify(normRow);
      if (seen.has(key)) {
        dups++;
        findings.push({ type: "warn", msg: `Row ${lineNo}: 與先前資料完全重複，已在清洗結果中移除` });
      } else {
        seen.add(key);
        cleaned.push(normRow);
      }
    });

    const cleanedCsv = [
      headers.map(csvEscape).join(","),
      ...cleaned.map((r) => r.map(csvEscape).join(",")),
    ].join("\n");

    return {
      inputRows: rows.length,
      cleanedRows: cleaned.length,
      duplicates: dups,
      findings,
      cleanedCsv,
    };
  }

  // ---------- 2. SRT / WebVTT Subtitle QA & Converter ----------
  function parseTimestampMs(ts) {
    const s = String(ts ?? "").trim();
    let m = s.match(/^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/);
    if (m) {
      const h = Number(m[1]), min = Number(m[2]), sec = Number(m[3]), ms = Number(m[4]);
      if (min > 59 || sec > 59) return null;
      return ((h * 3600) + (min * 60) + sec) * 1000 + ms;
    }
    m = s.match(/^(\d{2}):(\d{2})\.(\d{3})$/);
    if (m) {
      const min = Number(m[1]), sec = Number(m[2]), ms = Number(m[3]);
      if (min > 59 || sec > 59) return null;
      return (min * 60 + sec) * 1000 + ms;
    }
    return null;
  }

  function formatMs(ms, sep) {
    const safe = Math.max(0, Math.round(ms));
    const h = Math.floor(safe / 3600000);
    const min = Math.floor((safe % 3600000) / 60000);
    const sec = Math.floor((safe % 60000) / 1000);
    const rem = safe % 1000;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}${sep}${String(rem).padStart(3, "0")}`;
  }

  function isCjk(text) {
    return /[\u4E00-\u9FFF]/.test(text);
  }

  function countReadableChars(text) {
    const clean = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    return clean.length;
  }

  const SIMPLIFIED_ONLY_CHARS = new Set(
    "软数网发为这们来时进运动电脑语译码错误图页节库务据变环调线组盘标频夹异缓针实显录写读输链验证测试设闭开关问题处单双选项应该经过还没对与给从让将并获创删复执结构类别参总计统检报导载传权限隐私备份档"
      .split("")
      .filter((ch) => !"件表例示行查制份私限".includes(ch))
  );

  function decodeXmlEntities(text) {
    return String(text ?? "")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  function parseTimedtextXmlCues(xmlText) {
    const items = [];
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = pRe.exec(xmlText)) !== null) {
      const attrs = m[1];
      const tMatch = attrs.match(/\bt=["'](\d+)["']/i);
      if (!tMatch) continue;
      const dMatch = attrs.match(/\bd=["'](\d+)["']/i);
      const startMs = Math.max(0, Number(tMatch[1]));
      const durMs = Math.max(200, dMatch ? Number(dMatch[1]) : 2000);
      const inner = m[2].replace(/<[^>]+>/g, "");
      const text = decodeXmlEntities(inner).replace(/\s+/g, " ").trim();
      if (text) items.push({ startMs, endMs: startMs + durMs, text });
    }
    if (!items.length) {
      const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
      while ((m = textRe.exec(xmlText)) !== null) {
        const attrs = m[1];
        const sMatch = attrs.match(/\bstart=["']([0-9.]+)["']/i);
        if (!sMatch) continue;
        const dMatch = attrs.match(/\bdur=["']([0-9.]+)["']/i);
        const startMs = Math.max(0, Math.round(Number(sMatch[1]) * 1000));
        const durMs = Math.max(200, Math.round((dMatch ? Number(dMatch[1]) : 2.0) * 1000));
        const inner = m[2].replace(/<[^>]+>/g, "");
        const text = decodeXmlEntities(inner).replace(/\s+/g, " ").trim();
        if (text) items.push({ startMs, endMs: startMs + durMs, text });
      }
    }
    return items.map((item, idx) => {
      let endMs = item.endMs;
      if (idx + 1 < items.length) {
        const nextStart = items[idx + 1].startMs;
        if (nextStart > item.startMs + 150 && endMs > nextStart) {
          endMs = nextStart;
        }
      }
      return {
        index: idx + 1,
        startMs: item.startMs,
        endMs: Math.max(item.startMs + 150, endMs),
        text: item.text,
        textLines: item.text.split("\n"),
      };
    });
  }

  function auditSubtitles(rawText) {
    const normalized = String(rawText ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    if (!normalized) {
      return { cueCount: 0, errorCount: 0, warningCount: 0, maxCps: 0, findings: [], cleanSrt: "", cleanVtt: "" };
    }

    const cues = [];
    const findings = [];
    let maxCps = 0;

    const isXmlInput = /^<(?:timedtext|transcript|\?xml)\b/i.test(normalized)
      && (/<p\b[^>]*\bt=/i.test(normalized) || /<text\b[^>]*\bstart=/i.test(normalized));
    const isVttInput = !isXmlInput && /^WEBVTT(?:\s|$)/i.test(normalized);
    const inputFormat = isXmlInput ? "timedtext_xml" : (isVttInput ? "vtt" : "srt");

    const parsedEntries = [];
    if (isXmlInput) {
      parseTimedtextXmlCues(normalized).forEach((xc) => {
        parsedEntries.push({
          cueNum: xc.index,
          startMs: xc.startMs,
          endMs: xc.endMs,
          startStr: formatMs(xc.startMs, ","),
          endStr: formatMs(xc.endMs, ","),
          textLines: xc.textLines,
          text: xc.text,
        });
      });
    } else {
      const body = isVttInput ? normalized.replace(/^WEBVTT[^\n]*\n+/, "") : normalized;
      const blocks = body.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
      blocks.forEach((block, idx) => {
        const lines = block.split("\n");
        if (/^(NOTE|STYLE|REGION)\b/i.test(lines[0])) return;
        const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
        if (timeLineIdx === -1) {
          findings.push({ type: "err", rule: "SUB_MISSING_TIMECODE", cue: idx + 1, msg: `區塊 #${idx + 1} 找不到時間碼行 (-->)` });
          return;
        }
        const timeRaw = lines[timeLineIdx].trim();
        const arrowParts = timeRaw.split("-->");
        if (arrowParts.length !== 2) {
          findings.push({ type: "err", rule: "SUB_MALFORMED_TIMECODE", cue: idx + 1, msg: `區塊 #${idx + 1} 時間碼格式異常: "${timeRaw}"` });
          return;
        }
        const startStr = arrowParts[0].trim();
        const endStr = arrowParts[1].trim().split(/\s+/)[0];
        const startMs = parseTimestampMs(startStr);
        const endMs = parseTimestampMs(endStr);
        if (startMs === null || endMs === null) {
          findings.push({ type: "err", rule: "SUB_INVALID_TIMESTAMP", cue: idx + 1, msg: `區塊 #${idx + 1} 無法解析時間戳: "${timeRaw}"` });
          return;
        }
        const textLines = lines.slice(timeLineIdx + 1).map((l) => l.replace(/[ \t]+$/g, ""));
        parsedEntries.push({
          cueNum: parsedEntries.length + 1,
          startMs,
          endMs,
          startStr,
          endStr,
          textLines,
          text: textLines.join("\n").trim(),
        });
      });
    }

    parsedEntries.forEach(({ cueNum, startMs, endMs, startStr, endStr, textLines, text }) => {
      if (endMs <= startMs) {
        findings.push({ type: "err", rule: "SUB_NON_POSITIVE_DURATION", cue: cueNum, msg: `Cue #${cueNum}: 結束時間 (${endStr}) 早於或等於開始時間 (${startStr})` });
      } else {
        const durSec = (endMs - startMs) / 1000;
        if (durSec < 0.7) {
          findings.push({ type: "warn", rule: "SUB_TOO_SHORT", cue: cueNum, msg: `Cue #${cueNum}: 停留時間過短 (${durSec.toFixed(2)}s < 0.70s)` });
        }
        if (durSec > 7.5) {
          findings.push({ type: "warn", rule: "SUB_TOO_LONG", cue: cueNum, msg: `Cue #${cueNum}: 單卡停留過久 (${durSec.toFixed(2)}s > 7.50s)` });
        }
        const chars = countReadableChars(text);
        const cps = durSec > 0 ? chars / durSec : 0;
        if (cps > maxCps) maxCps = cps;
        const limit = isCjk(text) ? 4.8 : 18.0;
        if (cps > limit) {
          findings.push({
            type: "warn",
            rule: "SUB_FAST_READING_SPEED",
            cue: cueNum,
            msg: `Cue #${cueNum}: 語速／閱讀負荷偏高 (${cps.toFixed(2)} 字/秒 > ${limit}) — 「${text.slice(0, 20)}」`,
          });
        }
      }

      if (!text) {
        findings.push({ type: "err", rule: "SUB_EMPTY_TEXT", cue: cueNum, msg: `Cue #${cueNum}: 字幕內容空白` });
      }
      if (textLines.length > 2) {
        findings.push({ type: "warn", rule: "SUB_LINE_COUNT", cue: cueNum, msg: `Cue #${cueNum}: 超過 2 行（目前 ${textLines.length} 行），手機易遮擋畫面` });
      }
      textLines.forEach((line, li) => {
        const plain = line.replace(/<[^>]+>/g, "");
        const maxLen = isCjk(plain) ? 18 : 42;
        if (plain.length > maxLen) {
          findings.push({ type: "warn", rule: "SUB_LINE_WIDTH", cue: cueNum, msg: `Cue #${cueNum} L${li + 1}: 單行過長 (${plain.length} > ${maxLen} 字)` });
        }
        if (/^[，。、！？；：,.!?;:]/.test(plain.trim())) {
          findings.push({ type: "warn", rule: "SUB_ORPHAN_PUNCTUATION", cue: cueNum, msg: `Cue #${cueNum} L${li + 1}: 行首出現孤立標點符號` });
        }
      });

      if (/[\uE000-\uF8FF]/.test(text)) {
        findings.push({ type: "err", rule: "SUB_PUA_GARBLED", cue: cueNum, msg: `Cue #${cueNum}: 偵測到造字區／亂碼字元` });
      }
      const simpHits = [...new Set([...text].filter((ch) => SIMPLIFIED_ONLY_CHARS.has(ch)))];
      if (simpHits.length) {
        findings.push({
          type: "warn",
          rule: "SUB_SIMPLIFIED_LEAK",
          cue: cueNum,
          msg: `Cue #${cueNum}: 偵測到簡體字元（${simpHits.slice(0, 5).join("、")}），台灣繁中字幕建議統一轉繁並校對慣用語`,
        });
      }

      cues.push({ index: cueNum, startMs, endMs, text });
    });

    for (let i = 1; i < cues.length; i++) {
      const prev = cues[i - 1];
      const cur = cues[i];
      if (cur.startMs < prev.endMs) {
        findings.push({
          type: "err",
          rule: "SUB_TIMECODE_OVERLAP",
          cue: cur.index,
          msg: `Cue #${cur.index} (${formatMs(cur.startMs, ",")}) 與上一句結束時間 (${formatMs(prev.endMs, ",")}) 重疊 ${(prev.endMs - cur.startMs)} ms`,
        });
      }
    }

    const cleanSrt = cues
      .map((c, idx) => `${idx + 1}\n${formatMs(c.startMs, ",")} --> ${formatMs(c.endMs, ",")}\n${c.text}`)
      .join("\n\n");
    const cleanVtt = cues.length
      ? "WEBVTT\n\n" + cues.map((c, idx) => `${idx + 1}\n${formatMs(c.startMs, ".")} --> ${formatMs(c.endMs, ".")}\n${c.text}`).join("\n\n")
      : "";

    const errorCount = findings.filter((f) => f.type === "err").length;
    const warningCount = findings.filter((f) => f.type === "warn").length;
    return {
      inputFormat,
      cueCount: cues.length,
      errorCount,
      warningCount,
      maxCps: Number(maxCps.toFixed(2)),
      findings,
      cleanSrt,
      cleanVtt,
    };
  }

  // ---------- 3. Taiwan Food Labeling & Product Copy QA ----------
  const ALLERGEN_GROUPS = [
    { group: "牛奶/羊奶/乳製品", triggers: ["牛奶", "牛乳", "羊奶", "奶粉", "鮮奶", "起司", "乳酪", "奶油", "煉乳", "乳清"], acks: ["牛奶", "乳製品", "乳類", "奶類", "羊奶"] },
    { group: "蛋類", triggers: ["雞蛋", "鴨蛋", "蛋黃", "全蛋", "蛋液"], acks: ["蛋", "蛋類"] },
    { group: "花生", triggers: ["花生"], acks: ["花生"] },
    { group: "堅果類", triggers: ["核桃", "腰果", "杏仁", "夏威夷豆", "榛果", "胡桃", "開心果", "松子", "堅果"], acks: ["堅果"] },
    { group: "芝麻", triggers: ["芝麻", "黑芝麻", "白芝麻"], acks: ["芝麻"] },
    { group: "含麩質之穀物", triggers: ["小麥", "麵粉", "高筋麵粉", "低筋麵粉", "中筋麵粉", "大麥", "燕麥"], acks: ["麩質", "小麥"] },
    { group: "大豆", triggers: ["黃豆", "大豆", "黑豆", "豆腐", "豆漿", "醬油"], acks: ["大豆", "黃豆"] },
    { group: "甲殼類/魚類", triggers: ["蝦米", "蝦仁", "蝦", "螃蟹", "干貝", "鮭魚", "鮪魚", "柴魚", "魚露"], acks: ["甲殼", "蝦", "蟹", "魚"] },
    { group: "芒果", triggers: ["芒果"], acks: ["芒果"] },
  ];

  function extractNutritionNumber(text, pattern) {
    const m = text.match(pattern);
    if (!m) return null;
    const val = Number(m[1]);
    return Number.isFinite(val) ? val : null;
  }

  function auditFoodCopy(rawText) {
    const text = String(rawText ?? "").trim();
    const findings = [];
    if (!text) {
      return { issueCount: 0, highCount: 0, medCount: 0, detectedAllergens: [], findings: [] };
    }

    const allergenSectionMatch = text.match(/(?:過敏原(?:資訊|醒語|警語|標示)?|本產品含(?:有)?)[^\n。]{0,160}/g);
    const allergenNotice = allergenSectionMatch ? allergenSectionMatch.join(" ") : "";
    const ingredientMatch = text.match(/(?:成分|成份|原料|內容物)[^\n]{0,400}/g);
    const ingredientText = ingredientMatch ? ingredientMatch.join(" ") : text;

    const detectedAllergens = [];
    ALLERGEN_GROUPS.forEach(({ group, triggers, acks }) => {
      const hitTrigger = triggers.find((t) => ingredientText.includes(t));
      if (hitTrigger) {
        detectedAllergens.push(group);
        const acknowledged = acks.some((a) => allergenNotice.includes(a));
        if (!acknowledged) {
          findings.push({
            type: "err",
            rule: "FOOD_MISSING_ALLERGEN_WARNING",
            msg: `成分含「${hitTrigger}」（${group}），但未見對應之過敏原醒語（例如「本產品含有${group}及其製品」）。`,
          });
        }
      }
    });

    if (/[\uE000-\uF8FF]/.test(text)) {
      findings.push({ type: "err", rule: "COPY_PUA_GARBLED", msg: "內文偵測到造字區亂碼字元（常見於化學成分如「苷」變成亂碼），建議替換為標準 UTF-8 中文。" });
    }
    if (/食品業登錄字號/.test(text)) {
      findings.push({ type: "warn", rule: "FOOD_REG_WORDING", msg: "法規標準用詞應為「食品業者登錄字號」（缺「者」字）。" });
    }
    const regNums = text.match(/[A-Z]-\d{8,10}-\d{4,6}-\d|[A-Z]-\d{12,16}-\d/g) || [];
    regNums.forEach((code) => {
      if (!/^[A-Z]-\d{9}-\d{5}-\d$/.test(code)) {
        findings.push({ type: "err", rule: "FOOD_REG_FORMAT", msg: `食品業者登錄字號格式異常「${code}」（標準應為 1 英文-9 碼-5 碼-1 碼）。` });
      }
    });
    if (/責任意外險/.test(text)) {
      findings.push({ type: "err", rule: "FOOD_INSURANCE_TYPO", msg: "疑誤植「責任意外險」：食品電商依法規揭露應為「產品責任險」。" });
    }
    if (/長茅/.test(text)) {
      findings.push({ type: "err", rule: "FOOD_TYPO_LEMONGRASS", msg: "成分疑錯字：「長茅」請確認是否為「香茅」。" });
    }
    if (/(?:保存其限|有效其間|有效其限)/.test(text)) {
      findings.push({ type: "err", rule: "FOOD_TYPO_EXPIRY", msg: "用詞錯字：「保存其限／有效其間」應為「保存期限／有效期間」。" });
    }
    if (/(?:Lorem\s+ipsum|測試商品|待補中|\[待補\])/i.test(text)) {
      findings.push({ type: "err", rule: "COPY_PLACEHOLDER_LEFTOVER", msg: "頁面殘留未替換的測試或「待補」占位文字。" });
    }

    const carb = extractNutritionNumber(text, /碳水化合物[^\d\n]{0,10}(\d+(?:\.\d+)?)\s*(?:g|公克)/i);
    const sugar = extractNutritionNumber(text, /(?:^|[\s\n])糖[^\d\n]{0,10}(\d+(?:\.\d+)?)\s*(?:g|公克)/im);
    if (carb !== null && sugar !== null && sugar > carb) {
      findings.push({ type: "err", rule: "NUTRITION_SUGAR_GT_CARB", msg: `營養標示數學異常：糖 (${sugar}g) 大於碳水化合物 (${carb}g)。` });
    }
    const fat = extractNutritionNumber(text, /(?:^|[\s\n])脂肪[^\d\n]{0,10}(\d+(?:\.\d+)?)\s*(?:g|公克)/im);
    const satFat = extractNutritionNumber(text, /飽和脂肪[^\d\n]{0,10}(\d+(?:\.\d+)?)\s*(?:g|公克)/i);
    if (fat !== null && satFat !== null && satFat > fat) {
      findings.push({ type: "err", rule: "NUTRITION_SATFAT_GT_FAT", msg: `營養標示數學異常：飽和脂肪 (${satFat}g) 大於總脂肪 (${fat}g)。` });
    }

    const highCount = findings.filter((f) => f.type === "err").length;
    const medCount = findings.filter((f) => f.type === "warn").length;
    return {
      issueCount: findings.length,
      highCount,
      medCount,
      detectedAllergens,
      findings,
    };
  }

  // ---------- 4. Web Page HTML, Contact Links & Mobile Meta QA ----------
  function normalizePhoneDigits(s) {
    let d = String(s ?? "").replace(/\D/g, "");
    if (d.startsWith("886") && d.length >= 11) {
      d = "0" + d.slice(3);
    }
    return d;
  }

  function extractPhoneTokens(text) {
    const matches = String(text ?? "").match(/(?:\+?\d[\d\s().-]{6,}\d)/g) || [];
    return matches.filter((cand) => {
      const t = cand.trim();
      if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(t)) return false;
      const digits = t.replace(/\D/g, "");
      if (digits.length < 7 || digits.length > 15) return false;
      return /^0\d/.test(digits) || t.startsWith("+") || /[-()\s]/.test(t);
    });
  }

  function auditWebHtml(rawHtml) {
    const raw = String(rawHtml ?? "").trim();
    const findings = [];
    if (!raw) {
      return { linkCount: 0, errorCount: 0, warningCount: 0, findings: [] };
    }
    const html = raw.replace(/<!--[\s\S]*?-->/g, "");
    const bodyScanHtml = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

    const hasLang = /<html\b[^>]*\blang\s*=\s*["'][^"']+["']/i.test(html);
    if (!hasLang) {
      findings.push({ type: "warn", rule: "HTML_MISSING_LANG", msg: "<html> 缺少 lang 屬性（影響無障礙閱讀與搜尋引擎語系判定）。" });
    }

    const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const titleText = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : "";
    if (!titleText) {
      findings.push({ type: "err", rule: "HTML_MISSING_TITLE", msg: "缺少非空白之 <title> 頁面標題。" });
    }

    const hasViewport = /<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*>/i.test(html);
    if (!hasViewport) {
      findings.push({ type: "err", rule: "HTML_MISSING_VIEWPORT", msg: "缺少 <meta name=\"viewport\">，手機瀏覽器將以桌面版縮放導致字體過小或橫向溢出。" });
    }

    const descMatch = html.match(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']*)["'][^>]*>/i)
      || html.match(/<meta\b[^>]*content\s*=\s*["']([^"']*)["'][^>]*name\s*=\s*["']description["'][^>]*>/i);
    if (!descMatch || !descMatch[1].trim()) {
      findings.push({ type: "warn", rule: "HTML_MISSING_META_DESC", msg: "缺少有效 <meta name=\"description\"> 摘要說明。" });
    }

    const socialImgRegex = /<meta\b[^>]*\b(?:property|name)\s*=\s*["'](og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*>|<meta\b[^>]*\bcontent\s*=\s*["']([^"']*)["'][^>]*\b(?:property|name)\s*=\s*["'](og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/gi;
    let sm;
    while ((sm = socialImgRegex.exec(html)) !== null) {
      const propName = (sm[1] || sm[4] || "og:image").trim();
      const content = (sm[2] ?? sm[3] ?? "").trim();
      if (/^~\//.test(content)) {
        findings.push({ type: "err", rule: "META_OG_IMAGE_UNRESOLVED_TILDE", msg: `社群分享圖標籤 ${propName} 殘留未解析之「~/」相對路徑（${content}），LINE/FB 抓取將會 404 破圖。` });
      } else if (/^http:\/\//i.test(content) && !/^http:\/\/(?:localhost|127\.0\.0\.1|example\.com)/i.test(content)) {
        findings.push({ type: "warn", rule: "META_OG_IMAGE_MIXED_CONTENT", msg: `社群分享圖標籤 ${propName} 使用未加密 http://（${content.slice(0, 70)}），部分通訊軟體可能阻擋縮圖預覽。` });
      }
    }

    const anchorRegex = /<a\b([^>]*)>((?:(?!<\/?a\b)[\s\S])*?)<\/a>|<a\b([^>]*)>/gi;
    let linkCount = 0;
    let m;
    while ((m = anchorRegex.exec(bodyScanHtml)) !== null) {
      linkCount++;
      const attrs = m[1] ?? m[3] ?? "";
      const innerHtml = m[2] ?? "";
      const visibleText = innerHtml.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const hrefColonMatch = !hrefMatch ? attrs.match(/\bhref\s*:\s*([^\s>]+)/i) : null;
      const href = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "").trim() : null;
      if (hrefColonMatch) {
        findings.push({ type: "err", rule: "LINK_ATTR_COLON_TYPO", msg: `第 ${linkCount} 個 <a> 將 href= 誤植為冒號語法「${hrefColonMatch[0].slice(0, 70)}」，訪客點擊將無反應。` });
      } else if (href === null || href === "") {
        findings.push({ type: "err", rule: "LINK_EMPTY_HREF", msg: `第 ${linkCount} 個 <a> 連結缺少有效 href 目標（空連結）。` });
      } else if (href === "#" || /^javascript:/i.test(href)) {
        findings.push({ type: "warn", rule: "LINK_PLACEHOLDER_HREF", msg: `第 ${linkCount} 個 <a> 連結使用占位目標 "${href}"，點擊無實質跳轉。` });
      } else if (/^(?:tel|mailto):\s*$/i.test(href)) {
        findings.push({ type: "err", rule: "LINK_EMPTY_CONTACT_URI", msg: `第 ${linkCount} 個聯絡連結為空白 "${href}"，訪客點擊無法撥號或寄信。` });
      } else if (/^tel:/i.test(href)) {
        let telTarget = href.slice(4).split(/[?;]/)[0].trim();
        try {
          telTarget = decodeURIComponent(telTarget).trim();
        } catch {}
        const telDigitsOnly = telTarget.replace(/\D/g, "");
        const placeholderDigits = new Set(["0912345678", "0212345678", "0000000000", "12345678", "1234567890"]);
        const emailInText = visibleText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        const phonesInText = extractPhoneTokens(visibleText);
        if (emailInText && !phonesInText.length) {
          findings.push({ type: "err", rule: "LINK_CONTACT_MISMATCH", msg: `第 ${linkCount} 個聯絡連結顯示信箱 "${emailInText[0]}"，但實際目標為撥號 "${href}"。` });
        } else if (!telDigitsOnly || placeholderDigits.has(telDigitsOnly) || /[A-Za-z]{2,}/.test(telTarget) || /^@/.test(telTarget)) {
          findings.push({
            type: "err",
            rule: "BROKEN_TEL",
            msg: `第 ${linkCount} 個電話連結無效或為範例假號 "${href}"，訪客點擊無法正確撥號。`,
          });
        } else if (phonesInText.length === 1) {
          const textDigits = normalizePhoneDigits(phonesInText[0]);
          const hrefDigits = normalizePhoneDigits(telTarget);
          if (textDigits && hrefDigits && textDigits !== hrefDigits) {
            findings.push({ type: "err", rule: "LINK_CONTACT_MISMATCH", msg: `第 ${linkCount} 個電話連結顯示 "${phonesInText[0].trim()}"，但實際撥號目標為 "${telTarget}"。` });
          }
        }
      } else if (/^mailto:/i.test(href)) {
        const rawAfter = href.slice(7).trim();
        const mailTarget = rawAfter.split("?")[0].trim();
        const isShareIntent = !mailTarget && rawAfter.startsWith("?");
        const mailParts = mailTarget ? mailTarget.split(",").map((p) => p.trim()) : [];
        const emailInText = visibleText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        const phonesInText = extractPhoneTokens(visibleText);
        if (isShareIntent) {
          // mailto:?subject=... share button intentionally leaves recipient empty
        } else if (phonesInText.length && !emailInText && !mailParts.every((p) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(p))) {
          findings.push({
            type: "err",
            rule: "LINK_CONTACT_MISMATCH",
            msg: `第 ${linkCount} 個郵件連結 mailto: 指向無效目標 "${mailTarget}"（顯示文字為電話 "${phonesInText[0].trim()}"）。`,
          });
        } else if (
          !mailTarget
          || mailTarget.includes(";")
          || mailTarget.includes(" ")
          || /%20/i.test(mailTarget)
          || !mailParts.every((p) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(p))
        ) {
          findings.push({
            type: "err",
            rule: "BROKEN_MAILTO",
            msg: `第 ${linkCount} 個郵件連結 mailto: 目標格式異常 "${mailTarget}"（例如含分號、空白或無效信箱），點擊將無法寄信。`,
          });
        } else if (phonesInText.length && !emailInText) {
          findings.push({ type: "err", rule: "LINK_CONTACT_MISMATCH", msg: `第 ${linkCount} 個聯絡連結顯示電話 "${phonesInText[0].trim()}"，但實際目標為郵件 "${href}"。` });
        } else if (emailInText && !mailParts.some((p) => p.toLowerCase() === emailInText[0].toLowerCase())) {
          findings.push({ type: "err", rule: "LINK_CONTACT_MISMATCH", msg: `第 ${linkCount} 個郵件連結顯示信箱 "${emailInText[0]}"，但實際寄信目標為 "${mailTarget}"。` });
        }
      } else if (/^https?:\/\/www\.www\./i.test(href)) {
        findings.push({ type: "err", rule: "URL_DOUBLE_WWW_TYPO", msg: `第 ${linkCount} 個連結網址誤植重複「www.www.」子網域，點擊將無法連線：${href.slice(0, 70)}` });
      } else if (/^https?:\/[^/]/i.test(href)) {
        findings.push({ type: "err", rule: "MALFORMED_URL_SCHEME", msg: `第 ${linkCount} 個連結網址缺少雙斜線「//」協定格式，點擊將無法連線：${href.slice(0, 70)}` });
      } else if (/^~\//.test(href)) {
        findings.push({ type: "err", rule: "UNRESOLVED_APP_TILDE_PATH", msg: `第 ${linkCount} 個連結殘留未解析之「~/」應用路徑：${href.slice(0, 70)}` });
      } else if (/^http:\/\//i.test(href) && !/^http:\/\/(?:localhost|127\.0\.0\.1|example\.com)/i.test(href)) {
        findings.push({ type: "warn", rule: "LINK_INSECURE_HTTP", msg: `第 ${linkCount} 個外部連結使用未加密 http://（建議確認是否支援 https://）：${href.slice(0, 60)}` });
      }
    }

    const visibleBodyText = bodyScanHtml.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
    if (/\bLorem\s+ipsum\b/i.test(visibleBodyText)) {
      findings.push({ type: "err", rule: "LOREM_IPSUM", msg: "頁面內文殘留「Lorem ipsum」佈景預設假文，影響專業度與搜尋信任。" });
    }
    if (/\b(?:example@email\.com|user@domain\.com|abc123@gmail\.com|test@test\.com|your@email\.com)\b/i.test(visibleBodyText)) {
      findings.push({ type: "err", rule: "PLACEHOLDER_CONTACT_COPY", msg: "頁面內文殘留預設範例信箱（如 example@email.com）。" });
    }
    if (/(?:Just another WordPress site|另一個\s*WordPress\s*網站)/i.test(visibleBodyText)) {
      findings.push({ type: "warn", rule: "WP_DEFAULT_TAGLINE", msg: "頁面殘留 WordPress 預設副標題「另一個 WordPress 網站 / Just another WordPress site」。" });
    }

    const imgRegex = /<img\b([^>]*)>/gi;
    let imgIdx = 0;
    while ((m = imgRegex.exec(bodyScanHtml)) !== null) {
      imgIdx++;
      const attrs = m[1];
      if (!/\balt\s*=\s*["'][^"']*["']/i.test(attrs)) {
        findings.push({ type: "warn", rule: "IMG_MISSING_ALT", msg: `第 ${imgIdx} 張 <img> 缺少 alt 替代文字（影響 SEO 與無障礙讀取）。` });
      }
      const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']*)["']/i);
      const srcColonMatch = !srcMatch ? attrs.match(/\bsrc\s*:\s*([^\s>]+)/i) : null;
      if (srcColonMatch) {
        findings.push({ type: "err", rule: "IMG_ATTR_COLON_TYPO", msg: `第 ${imgIdx} 張 <img> 將 src= 誤植為冒號語法「${srcColonMatch[0].slice(0, 70)}」，將導致破圖。` });
      } else if (srcMatch && /^https?:\/\/www\.www\./i.test(srcMatch[1])) {
        findings.push({ type: "err", rule: "URL_DOUBLE_WWW_TYPO", msg: `第 ${imgIdx} 張圖片網址誤植重複「www.www.」子網域，將導致破圖：${srcMatch[1].slice(0, 70)}` });
      } else if (srcMatch && /^https?:\/[^/]/i.test(srcMatch[1])) {
        findings.push({ type: "err", rule: "MALFORMED_URL_SCHEME", msg: `第 ${imgIdx} 張圖片網址協定缺少「//」，將導致破圖：${srcMatch[1].slice(0, 70)}` });
      } else if (srcMatch && /^~\//.test(srcMatch[1])) {
        findings.push({ type: "err", rule: "UNRESOLVED_APP_TILDE_PATH", msg: `第 ${imgIdx} 張圖片殘留未解析之「~/」應用路徑，將導致破圖：${srcMatch[1].slice(0, 70)}` });
      } else if (srcMatch && /^http:\/\//i.test(srcMatch[1]) && !/^http:\/\/(?:localhost|127\.0\.0\.1|example\.com)/i.test(srcMatch[1])) {
        findings.push({ type: "err", rule: "IMG_MIXED_CONTENT", msg: `第 ${imgIdx} 張圖片使用 http:// 混合內容，HTTPS 網站可能無法顯示。` });
      }
    }

    const errorCount = findings.filter((f) => f.type === "err").length;
    const warningCount = findings.filter((f) => f.type === "warn").length;
    return {
      linkCount,
      errorCount,
      warningCount,
      findings,
    };
  }

  // ---------- 5. Podcast Show Notes & Chapter Timestamp QA ----------
  function parseChapterTimeSec(token) {
    const parts = String(token || "").trim().split(":").map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
    if (parts.length === 2) {
      const [m, s] = parts;
      return s < 60 ? m * 60 + s : null;
    }
    if (parts.length === 3) {
      const [h, m, s] = parts;
      return m < 60 && s < 60 ? h * 3600 + m * 60 + s : null;
    }
    return null;
  }

  function formatChapterTime(totalSec, useHours) {
    const sec = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 || useHours ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function auditPodcastNotes(rawText) {
    const text = String(rawText ?? "").replace(/\r\n?/g, "\n").trim();
    const findings = [];
    if (!text) {
      return {
        charCount: 0,
        chapterCount: 0,
        linkCount: 0,
        errorCount: 0,
        warningCount: 0,
        findings,
        cleanShowNotes: "",
        chaptersJson: "",
      };
    }

    const lines = text.split("\n");
    const chapters = [];
    const tsLineRe = /^\s*(?:[-*•·]|\d+[.)、])?\s*(?:\[|\()?(?<ts>\d{1,2}:\d{2}(?::\d{2})?)(?:\]|\))?\s*[-–—|｜:：\s]*\s*(?<title>.*?)\s*$/;
    lines.forEach((line, idx) => {
      const m = line.match(tsLineRe);
      if (!m) return;
      const startSec = parseChapterTimeSec(m.groups.ts);
      if (startSec === null) {
        findings.push({ type: "err", rule: "PODCAST_INVALID_TIMESTAMP", msg: `第 ${idx + 1} 行時間碼格式無效 "${m.groups.ts}"（分／秒須小於 60）。` });
        return;
      }
      const title = (m.groups.title || "").trim();
      if (!title) {
        findings.push({ type: "warn", rule: "PODCAST_EMPTY_CHAPTER_TITLE", msg: `第 ${idx + 1} 行時間碼 ${m.groups.ts} 缺少章節標題文字。` });
      }
      chapters.push({ lineNo: idx + 1, startSec, title: title || `Chapter ${chapters.length + 1}` });
    });

    if (!chapters.length) {
      findings.push({ type: "err", rule: "PODCAST_MISSING_TIMESTAMPS", msg: "未偵測到章節時間軸（如 00:00 開場），聽眾與 Apple/Spotify 較難快速跳轉重點。" });
    } else {
      if (chapters[0].startSec > 0) {
        findings.push({ type: "warn", rule: "PODCAST_NO_ZERO_CHAPTER", msg: `首個時間軸從 ${formatChapterTime(chapters[0].startSec, false)} 開始，建議補上 00:00 開場以符合 YouTube / Podcast 章節規範。` });
      }
      if (chapters.length < 3) {
        findings.push({ type: "warn", rule: "PODCAST_FEW_CHAPTERS", msg: `僅偵測到 ${chapters.length} 個章節，建議至少切分 3 段方便試聽與搜尋索引。` });
      }
      for (let i = 1; i < chapters.length; i++) {
        if (chapters[i].startSec <= chapters[i - 1].startSec) {
          findings.push({
            type: "err",
            rule: "PODCAST_TIMESTAMP_ORDER",
            msg: `第 ${chapters[i].lineNo} 行時間碼 (${formatChapterTime(chapters[i].startSec, false)}) 未遞增（前一段為 ${formatChapterTime(chapters[i - 1].startSec, false)}）。`,
          });
        }
      }
    }

    const plainText = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const charCount = plainText.length;
    if (charCount < 150) {
      findings.push({ type: "warn", rule: "PODCAST_SHORT_SHOW_NOTES", msg: `單集簡介僅 ${charCount} 字，建議擴充重點摘要與來賓／延伸閱讀以提升搜尋曝光。` });
    }

    const urls = text.match(/https?:\/\/[^\s<>"')]+/gi) || [];
    if (!urls.length) {
      findings.push({ type: "warn", rule: "PODCAST_MISSING_CTA_LINK", msg: "簡介中未發現 https:// 外部連結，建議補上訂閱、社群或合作聯絡入口。" });
    }
    if (/<(?:p|br|div|span|strong|a)\b[^>]*>/i.test(text)) {
      findings.push({ type: "warn", rule: "PODCAST_RAW_HTML_TAGS", msg: "偵測到未轉換的 HTML 標籤，貼往純文字平台（Spotify / YouTube）前建議先清理。" });
    }
    if (/(?:待補|TODO|TBD|Lorem\s+ipsum)/i.test(plainText)) {
      findings.push({ type: "err", rule: "PODCAST_PLACEHOLDER_TEXT", msg: "簡介中殘留「待補 / TODO / TBD / Lorem ipsum」未完成字樣。" });
    }

    const useHours = chapters.some((c) => c.startSec >= 3600);
    const cleanShowNotes = chapters.length
      ? chapters.map((c) => `${formatChapterTime(c.startSec, useHours)} ${c.title}`).join("\n")
      : "";
    const chaptersJson = chapters.length
      ? JSON.stringify({
        version: "1.2.0",
        chapters: chapters.map((c) => ({ startTime: c.startSec, title: c.title })),
      }, null, 2)
      : "";

    const errorCount = findings.filter((f) => f.type === "err").length;
    const warningCount = findings.filter((f) => f.type === "warn").length;
    return {
      charCount,
      chapterCount: chapters.length,
      linkCount: urls.length,
      errorCount,
      warningCount,
      findings,
      cleanShowNotes,
      chaptersJson,
    };
  }

  // ---------- 6. Manuscript & Markdown Pre-Press QA ----------
  const TW_GLOSSARY = [
    ["軟件", "軟體"], ["硬件", "硬體"], ["內存", "記憶體"], ["顯存", "顯示記憶體"],
    ["信息", "資訊"], ["默認", "預設"], ["代碼", "程式碼"], ["源碼", "原始碼"],
    ["函數", "函式"], ["數據庫", "資料庫"], ["服務器", "伺服器"], ["對象", "物件"],
    ["變量", "變數"], ["常量", "常數"], ["循環", "迴圈"], ["調用", "呼叫"],
    ["線程", "執行緒"], ["算法", "演算法"], ["數組", "陣列"], ["接口", "介面"],
    ["網絡", "網路"], ["硬盤", "硬碟"], ["鼠標", "滑鼠"], ["光標", "游標"],
    ["打印", "列印"], ["視頻", "影片"], ["音頻", "音訊"], ["文件夾", "資料夾"],
    ["緩存", "快取"], ["空指針", "空指標"], ["回調", "回呼"], ["編程", "程式設計"],
    ["交互", "互動"],
  ];

  const CONSISTENCY_PAIRS = [
    ["使用者", "用戶"],
    ["檔案", "文件"],
    ["專案", "項目"],
    ["範例", "示例"],
    ["例外", "異常"],
    ["套件", "函式庫"],
  ];

  const CANONICAL_TECH_CASING = {
    github: "GitHub", javascript: "JavaScript", typescript: "TypeScript",
    python: "Python", postgresql: "PostgreSQL", mysql: "MySQL",
    mongodb: "MongoDB", fastapi: "FastAPI", pytorch: "PyTorch",
    tensorflow: "TensorFlow", docker: "Docker", kubernetes: "Kubernetes",
    cloudflare: "Cloudflare", json: "JSON", yaml: "YAML",
    html: "HTML", css: "CSS", http: "HTTP", https: "HTTPS",
    sql: "SQL", api: "API",
  };

  function normEntityKey(kind, num) {
    const map = { Figure: "圖", Table: "表", Listing: "程式" };
    return `${map[kind] || kind} ${String(num).replace(/\./g, "-")}`;
  }

  function auditManuscript(rawText) {
    const text = String(rawText ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    const findings = [];
    if (!text) {
      return {
        charCount: 0,
        errorCount: 0,
        warningCount: 0,
        xrefCount: 0,
        codeBlockCount: 0,
        findings,
        defectsCsv: "",
      };
    }

    const lines = text.split("\n");
    const blocks = [];
    let inFence = false;
    let fenceLang = "";
    let fenceStart = 0;
    let codeBuf = [];

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      const fenceMatch = line.match(/^\s*```([A-Za-z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        if (!inFence) {
          inFence = true;
          fenceLang = (fenceMatch[1] || "").toLowerCase();
          fenceStart = lineNo;
          codeBuf = [];
        } else {
          blocks.push({ kind: "code", lang: fenceLang, location: `L${fenceStart}-L${lineNo}`, text: codeBuf.join("\n") });
          inFence = false;
          fenceLang = "";
          codeBuf = [];
        }
        return;
      }
      if (inFence) {
        codeBuf.push(line);
      } else if (line.trim()) {
        const isCaption = /^\s*(?:!\[[^\]]*\]|(?:\*\*|__)?(?:圖|表|程式|範例|Figure|Table|Listing)\s*\d+(?:[-.]\d+)*\b)/.test(line);
        blocks.push({ kind: isCaption ? "caption" : "prose", location: `L${lineNo}`, text: line });
      }
    });

    if (inFence) {
      findings.push({
        type: "err",
        severity: "HIGH",
        category: "檔案結構",
        rule: "UNCLOSED_CODE_FENCE",
        location: `L${fenceStart}`,
        excerpt: `\`\`\`${fenceLang}`,
        msg: `L${fenceStart}: Markdown 程式碼區塊 ( \`\`\` ) 未正確閉合，會導致後續整章排版錯亂。`,
      });
    }

    const captionsSeen = new Map();
    const refsSeen = [];
    const pairLocations = new Map();
    let codeBlockCount = 0;

    blocks.forEach((blk) => {
      if (/\uFFFD/.test(blk.text)) {
        findings.push({
          type: "err", severity: "HIGH", category: "編碼異常", rule: "MOJIBAKE_REPLACEMENT_CHAR",
          location: blk.location, excerpt: blk.text.slice(0, 40),
          msg: `${blk.location}: 偵測到亂碼替代字元 (U+FFFD)，請回查原始稿件編碼。`,
        });
      }
      if (/[\uE000-\uF8FF]/.test(blk.text)) {
        findings.push({
          type: "warn", severity: "MEDIUM", category: "編碼異常", rule: "PUA_PRIVATE_GLYPH",
          location: blk.location, excerpt: blk.text.slice(0, 40),
          msg: `${blk.location}: 偵測到造字區 (PUA) 字元，PDF 轉檔或換字型時極易變豆腐字。`,
        });
      }
      const phMatch = blk.text.match(/(?:\b(?:TODO|FIXME|TBD|XXX)\b|待補|待確認|（補圖）|\[補圖\]|圖\s*[Xx?]-[Xx?]|表\s*[Xx?]-[Xx?]|Lorem\s+ipsum)/i);
      if (phMatch) {
        findings.push({
          type: "err", severity: "HIGH", category: "未完成標記", rule: "PLACEHOLDER_LEFTOVER",
          location: blk.location, excerpt: phMatch[0],
          msg: `${blk.location}: 稿件殘留未完成標記「${phMatch[0]}」，發排前必須補齊或刪除。`,
        });
      }

      if (blk.kind === "code") {
        codeBlockCount++;
        if (/[“”‘’]/.test(blk.text)) {
          findings.push({
            type: "warn", severity: "MEDIUM", category: "程式碼品檢", rule: "CODE_SMART_QUOTES",
            location: blk.location, excerpt: blk.text.slice(0, 40),
            msg: `${blk.location}: 程式碼內出現彎引號（“”‘’），作為語法分隔符時須改為直引號。`,
          });
        }
        const cLines = blk.text.split("\n");
        let hasTab = false;
        let hasSpace = false;
        cLines.forEach((cl, ci) => {
          if (/^\t/.test(cl)) hasTab = true;
          if (/^  /.test(cl)) hasSpace = true;
          const codePart = cl.split("#")[0].split("//")[0].replace(/(["'])(?:\\.|(?!\1).)*\1/g, "");
          const fw = codePart.match(/[；，（）＝：！]/);
          if (fw) {
            findings.push({
              type: "err", severity: "HIGH", category: "程式碼品檢", rule: "CODE_FULLWIDTH_PUNCT",
              location: `${blk.location} (code L${ci + 1})`, excerpt: cl.trim().slice(0, 50),
              msg: `${blk.location} (code L${ci + 1}): 程式碼語法區出現全形符號「${fw[0]}」。`,
            });
          }
          if (cl.length > 78) {
            findings.push({
              type: "warn", severity: "LOW", category: "版面斷行", rule: "CODE_LINE_OVERFLOW",
              location: `${blk.location} (code L${ci + 1})`, excerpt: cl.trim().slice(0, 50),
              msg: `${blk.location} (code L${ci + 1}): 單行 ${cl.length} 字元超過印前建議寬度 78 字元，書本排版易折行。`,
            });
          }
        });
        if (hasTab && hasSpace) {
          findings.push({
            type: "warn", severity: "MEDIUM", category: "程式碼品檢", rule: "CODE_MIXED_INDENT",
            location: blk.location, excerpt: "Tab + 空白混用",
            msg: `${blk.location}: 程式碼區塊混用 Tab 與空白縮排，建議全書統一空白縮排。`,
          });
        }
        if (blk.lang === "json") {
          try {
            JSON.parse(blk.text);
          } catch (e) {
            findings.push({
              type: "err", severity: "HIGH", category: "程式碼品檢", rule: "CODE_JSON_SYNTAX_ERROR",
              location: blk.location, excerpt: blk.text.split("\n")[0].slice(0, 50),
              msg: `${blk.location}: JSON 語法解析失敗（${e.message}）。`,
            });
          }
        }
        return;
      }

      if (blk.kind === "caption") {
        const capM = blk.text.match(/^\s*(?:\*\*|__)?(圖|表|程式|範例|Figure|Table|Listing)\s*(\d+(?:[-.]\d+)*)\b/);
        if (capM) {
          const key = normEntityKey(capM[1], capM[2]);
          if (!captionsSeen.has(key)) captionsSeen.set(key, []);
          captionsSeen.get(key).push(blk.location);
        }
      } else {
        const refRe = /(圖|表|程式|範例|Figure|Table|Listing)\s*(\d+(?:[-.]\d+)*)/g;
        let rm;
        while ((rm = refRe.exec(blk.text)) !== null) {
          refsSeen.push({ key: normEntityKey(rm[1], rm[2]), location: blk.location, excerpt: rm[0] });
        }
      }

      const prose = blk.text
        .replace(/`[^`\n]+`/g, " ")
        .replace(/https?:\/\/[^\s)\]>」』，。；：]+/g, " ");

      TW_GLOSSARY.forEach(([src, tw]) => {
        if (prose.includes(src)) {
          findings.push({
            type: "warn", severity: "MEDIUM", category: "台灣術語一致", rule: "TERM_CROSS_STRAIT",
            location: blk.location, excerpt: src,
            msg: `${blk.location}: 「${src}」建議改為台灣技術書常用譯名「${tw}」。`,
          });
        }
      });

      CONSISTENCY_PAIRS.forEach(([a, b]) => {
        if (prose.includes(a)) {
          if (!pairLocations.has(a)) pairLocations.set(a, []);
          pairLocations.get(a).push(blk.location);
        }
        if (prose.includes(b)) {
          if (!pairLocations.has(b)) pairLocations.set(b, []);
          pairLocations.get(b).push(blk.location);
        }
      });

      const simpHits = [...new Set([...prose].filter((ch) => SIMPLIFIED_ONLY_CHARS.has(ch)))];
      if (simpHits.length) {
        findings.push({
          type: "err", severity: "HIGH", category: "簡繁混雜", rule: "SIMPLIFIED_CHAR_LEAK",
          location: blk.location, excerpt: simpHits.slice(0, 6).join("、"),
          msg: `${blk.location}: 偵測到簡體字元（${simpHits.slice(0, 6).join("、")}），請轉為標準台灣繁體用字。`,
        });
      }

      if (/[\u4E00-\u9FFF][,;:!?()]|[,;:!?()][\u4E00-\u9FFF]/.test(prose)) {
        findings.push({
          type: "warn", severity: "LOW", category: "標點排版", rule: "PUNCT_HALFWIDTH_IN_CJK",
          location: blk.location, excerpt: blk.text.slice(0, 36),
          msg: `${blk.location}: 中文內文夾雜半形標點符號，建議統一全形標點（，；：！？（））。`,
        });
      }
      if (/([，。；：！？])\1+/.test(prose)) {
        findings.push({
          type: "warn", severity: "MEDIUM", category: "標點排版", rule: "PUNCT_DUPLICATE",
          location: blk.location, excerpt: blk.text.slice(0, 36),
          msg: `${blk.location}: 出現重複標點符號，請確認是否誤植。`,
        });
      }

      const wordRe = /\b([A-Za-z][A-Za-z0-9]{1,20})\b/g;
      let wm;
      while ((wm = wordRe.exec(prose)) !== null) {
        const tok = wm[1];
        const canon = CANONICAL_TECH_CASING[tok.toLowerCase()];
        if (canon && tok !== canon) {
          findings.push({
            type: "warn", severity: "LOW", category: "專有名詞大小寫", rule: "TECH_PROPER_NOUN_CASING",
            location: blk.location, excerpt: tok,
            msg: `${blk.location}: 專有名詞「${tok}」建議統一官方大小寫「${canon}」。`,
          });
        }
      }
    });

    captionsSeen.forEach((locs, key) => {
      if (locs.length > 1) {
        findings.push({
          type: "err", severity: "HIGH", category: "圖表編號", rule: "XREF_DUPLICATE_CAPTION",
          location: locs.join(", "), excerpt: key,
          msg: `${locs.join(", ")}: 圖表／程式編號「${key}」重複出現 ${locs.length} 次。`,
        });
      }
    });

    const chapterNums = new Map();
    captionsSeen.forEach((_, key) => {
      const m = key.match(/^(\S+)\s+(\d+)-(\d+)$/);
      if (m) {
        const ck = `${m[1]}|${m[2]}`;
        if (!chapterNums.has(ck)) chapterNums.set(ck, []);
        chapterNums.get(ck).push(Number(m[3]));
      }
    });
    chapterNums.forEach((nums, ck) => {
      const [kind, chap] = ck.split("|");
      const uniq = [...new Set(nums)].sort((a, b) => a - b);
      if (uniq.length >= 2) {
        const missing = [];
        for (let n = uniq[0]; n <= uniq[uniq.length - 1]; n++) {
          if (!uniq.includes(n)) missing.push(`${kind} ${chap}-${n}`);
        }
        if (missing.length) {
          findings.push({
            type: "err", severity: "HIGH", category: "圖表編號", rule: "XREF_NUMBERING_GAP",
            location: `第 ${chap} 章`, excerpt: missing.join(", "),
            msg: `第 ${chap} 章圖表編號跳號：缺少 ${missing.join("、")}。`,
          });
        }
      }
    });

    refsSeen.forEach((ref) => {
      if (!captionsSeen.has(ref.key)) {
        findings.push({
          type: "err", severity: "HIGH", category: "交叉參照", rule: "XREF_BROKEN_REFERENCE",
          location: ref.location, excerpt: ref.excerpt,
          msg: `${ref.location}: 內文參照「${ref.key}」，但稿件中找不到對應標題。`,
        });
      }
    });

    CONSISTENCY_PAIRS.forEach(([a, b]) => {
      const la = pairLocations.get(a) || [];
      const lb = pairLocations.get(b) || [];
      if (la.length && lb.length) {
        findings.push({
          type: "warn", severity: "MEDIUM", category: "全書術語統一", rule: "TERM_MIXED_VARIANT",
          location: `${la[0]} vs ${lb[0]}`, excerpt: `${a} / ${b}`,
          msg: `全稿混用「${a}」（${la.length} 處）與「${b}」（${lb.length} 處），建議依全書體例統一。`,
        });
      }
    });

    const sevRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    findings.sort((a, b) => (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9));

    const csvRows = [
      ["defect_id", "severity", "category", "rule", "location", "excerpt", "suggestion"].map(csvEscape).join(","),
      ...findings.map((f, i) => [
        `QA-${String(i + 1).padStart(4, "0")}`,
        f.severity || (f.type === "err" ? "HIGH" : "MEDIUM"),
        f.category || "",
        f.rule || "",
        f.location || "",
        f.excerpt || "",
        f.msg || "",
      ].map(csvEscape).join(",")),
    ];

    return {
      charCount: text.replace(/\s+/g, "").length,
      errorCount: findings.filter((f) => f.type === "err").length,
      warningCount: findings.filter((f) => f.type === "warn").length,
      xrefCount: refsSeen.length,
      codeBlockCount,
      findings,
      defectsCsv: findings.length ? csvRows.join("\n") : "",
    };
  }

  function formatAuditReport(toolKey, result, lang) {
    if (!result || !Array.isArray(result.findings)) return "";
    const en = lang === "en";
    const titles = en
      ? {
          sub: "SRT / WebVTT Subtitle QA",
          web: "HTML Link & Mobile Meta QA",
          food: "Taiwan Food Label & Copy QA",
          csv: "CSV / TSV Table Cleaner",
          podcast: "Podcast Chapters & Show Notes QA",
          manuscript: "zh-TW Manuscript & Pre-Press QA",
        }
      : {
          sub: "SRT / WebVTT 字幕體檢",
          web: "網頁 HTML 與聯絡連結快檢",
          food: "台灣食品標示與文案快檢",
          csv: "CSV / TSV 表格品質檢查",
          podcast: "Podcast 時間軸與 Show Notes 快檢",
          manuscript: "繁中書稿／Markdown 印前品檢",
        };
    const label = titles[toolKey] || (en ? "Client-Side QA Result" : "線上品檢結果");
    const lines = [en ? `[Vesper Alina | ${label} Report]` : `【Vesper Alina｜${label}報告】`];
    if (toolKey === "sub") {
      lines.push(en
        ? `Summary: ${result.cueCount} cues | Errors ${result.errorCount} | Warnings ${result.warningCount} | Peak ${result.maxCps} CPS`
        : `統計：共 ${result.cueCount} 段｜錯誤 ${result.errorCount}｜提醒 ${result.warningCount}｜最高字速 ${result.maxCps} 字/秒`);
    } else if (toolKey === "web") {
      lines.push(en
        ? `Summary: ${result.linkCount} links scanned | Errors ${result.errorCount} | Warnings ${result.warningCount}`
        : `統計：掃描 ${result.linkCount} 個連結｜致命/空白 ${result.errorCount}｜SEO/提醒 ${result.warningCount}`);
    } else if (toolKey === "food") {
      lines.push(en
        ? `Summary: ${result.detectedAllergens.length} allergens detected | High ${result.highCount} | Medium ${result.medCount}`
        : `統計：偵測過敏原 ${result.detectedAllergens.length} 類｜高風險 ${result.highCount}｜待確認 ${result.medCount}`);
    } else if (toolKey === "csv") {
      lines.push(en
        ? `Summary: ${result.inputRows} input rows -> ${result.cleanedRows} kept | Duplicates ${result.duplicates} | Flagged ${result.findings.length}`
        : `統計：輸入 ${result.inputRows} 列 → 清洗保留 ${result.cleanedRows} 列｜重複 ${result.duplicates}｜標記項 ${result.findings.length}`);
    } else if (toolKey === "podcast") {
      lines.push(en
        ? `Summary: ${result.charCount} chars | ${result.chapterCount} chapters | ${result.linkCount} links | Errors ${result.errorCount} | Warnings ${result.warningCount}`
        : `統計：字數 ${result.charCount}｜章節時間軸 ${result.chapterCount} 段｜連結 ${result.linkCount}｜錯誤 ${result.errorCount}｜提醒 ${result.warningCount}`);
    } else if (toolKey === "manuscript") {
      lines.push(en
        ? `Summary: ${result.charCount} chars | High ${result.errorCount} | Style/Term ${result.warningCount} | Cross-refs ${result.xrefCount}`
        : `統計：非空白字數 ${result.charCount}｜高優先 ${result.errorCount}｜術語／排版提醒 ${result.warningCount}｜參照檢查 ${result.xrefCount} 處`);
    }
    if (!result.findings.length) {
      lines.push(en ? "Result: PASS (no common issues detected)" : "結果：PASS（未偵測到常見異常項）");
    } else {
      lines.push(en ? "Top findings (up to 10):" : "待確認／待修明細（前 10 項）：");
      result.findings.slice(0, 10).forEach((f, idx) => {
        lines.push(`${idx + 1}. [${f.type === "err" ? "ERROR" : "CHECK"}] ${f.msg}`);
      });
      if (result.findings.length > 10) {
        lines.push(en ? `...and ${result.findings.length - 10} more` : `...尚有 ${result.findings.length - 10} 項`);
      }
    }
    lines.push(en
      ? "Workbench: https://trytogetmoney53-creator.github.io/?lang=en | Inquiries: trytogetmoney53@gmail.com"
      : "工具入口：https://trytogetmoney53-creator.github.io/ ｜試單洽詢：trytogetmoney53@gmail.com");
    return lines.join("\n");
  }

  function buildInquiryUrls(toolKey, result, lang) {
    const zh = lang !== "en";
    const labels = {
      sub: zh ? "SRT / WebVTT 字幕校對試單" : "SRT / WebVTT Subtitle QA Trial",
      podcast: zh ? "Podcast 時間軸與 Show Notes 試單" : "Podcast Show Notes & Chapters Trial",
      web: zh ? "官網單頁連結與手機版修復試單" : "Single-Page Website Fix Trial",
      food: zh ? "台灣食品標示與商品頁品檢試單" : "Catalog & Food Label QA Trial",
      csv: zh ? "CSV 表格清洗與自動化整理試單" : "CSV Cleaning & Automation Trial",
      manuscript: zh ? "繁中書稿／技術文件印前品檢試單" : "zh-TW Manuscript & Docs Pre-Press QA Trial",
    };
    const label = labels[toolKey] || (zh ? "小範圍固定試單" : "Fixed-Scope Trial");
    const subject = zh
      ? `Vesper Alina 24h 試單詢問｜${label}`
      : `Vesper Alina 24h Trial Inquiry | ${label}`;
    const findings = result && Array.isArray(result.findings) ? result.findings : [];
    const topLines = findings.slice(0, 3).map((f, i) => `${i + 1}. ${String(f.msg || "").slice(0, 90)}`);
    const bodyLines = zh
      ? [
          "您好 Vesper Alina：",
          `我剛在免費線上工作台執行「${label}」，偵測到 ${findings.length} 項提醒/異常：`,
          ...(topLines.length ? topLines : ["（無明顯異常，想洽詢整批處理）"]),
          "",
          "1. 公開網址／檔案說明：",
          "2. 期望交期與驗收後付款日（參考試單 NT$690–800 起）：",
        ]
      : [
          "Hello Vesper Alina,",
          `I just ran the free ${label} checker and saw ${findings.length} finding(s):`,
          ...(topLines.length ? topLines : ["(Looking for batch QA / custom fix)"]),
          "",
          "1. Public URL / sample summary:",
          "2. Target deadline & preferred settlement date (trial from USD 25):",
        ];
    const body = bodyLines.join("\n").slice(0, 900);
    const email = "trytogetmoney53@gmail.com";
    return {
      subject,
      body,
      gmailUrl: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
      mailtoUrl: `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    };
  }

  function buildBookmarkletCode() {
    const fn = function () {
      var id = "vesper-qa-overlay";
      var old = document.getElementById(id);
      if (old) old.remove();
      var errs = [];
      var warns = [];
      function normTel(s) {
        var d = String(s || "").replace(/\D/g, "");
        if (d.indexOf("886") === 0 && d.length >= 11) d = "0" + d.slice(3);
        return d;
      }
      function phonesIn(t) {
        return (String(t || "").match(/(?:\+?\d[\d\s().-]{6,}\d)/g) || []).filter(function (c) {
          var s = c.trim();
          if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(s)) return false;
          var d = s.replace(/\D/g, "");
          return d.length >= 7 && d.length <= 15 && (/^0\d/.test(d) || s.charAt(0) === "+" || /[-()\s]/.test(s));
        });
      }
      var placeholderTel = { "0912345678": 1, "0212345678": 1, "0000000000": 1, "12345678": 1, "1234567890": 1 };
      if (!document.querySelector('meta[name="viewport"]')) errs.push("缺少 mobile viewport meta");
      if (!document.title || !document.title.trim()) errs.push("缺少非空白 <title>");
      var links = document.querySelectorAll("a");
      links.forEach(function (a, i) {
        if (a.id === "bookmarkletLink" || a.closest("#" + id)) return;
        var h = (a.getAttribute("href") || "").trim();
        var vis = (a.innerText || a.textContent || "").replace(/\s+/g, " ").trim();
        var visMail = vis.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        var visPhones = phonesIn(vis);
        var n = i + 1;
        if (!h) errs.push("第" + n + "個<a>空白href");
        else if (/^(?:tel|mailto):\s*$/i.test(h)) errs.push("第" + n + "個聯絡連結空白: " + h);
        else if (/^tel:/i.test(h)) {
          var tv = h.slice(4).split(/[?;]/)[0].trim();
          try { tv = decodeURIComponent(tv).trim(); } catch (e) {}
          var td = tv.replace(/\D/g, "");
          if (visMail && !visPhones.length) errs.push("聯絡錯配：顯示信箱 " + visMail[0] + " 卻指向 " + h);
          else if (!td || placeholderTel[td] || /[A-Za-z]{2,}|^@/.test(tv)) errs.push("無效tel連結: " + h);
          else if (visPhones.length === 1 && normTel(visPhones[0]) !== normTel(tv)) {
            errs.push("電話不一致：顯示 " + visPhones[0].trim() + " 卻撥往 " + tv);
          }
        } else if (/^mailto:/i.test(h)) {
          var ra = h.slice(7).trim();
          var ma = ra.split("?")[0].trim();
          var isShare = !ma && ra.charAt(0) === "?";
          if (!isShare) {
            var parts = ma ? ma.split(",").map(function (p) { return p.trim(); }) : [];
            var validParts = parts.length && parts.every(function (p) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(p); });
            if (visPhones.length && !visMail && !validParts) {
              errs.push("聯絡錯配：顯示電話 " + visPhones[0].trim() + " 卻指向無效 mailto: " + ma);
            } else if (!ma || /[;\s]|%20/i.test(ma) || !validParts) {
              errs.push("異常mailto連結: " + ma);
            } else if (visPhones.length && !visMail) {
              errs.push("聯絡錯配：顯示電話 " + visPhones[0].trim() + " 卻指向 " + h);
            } else if (visMail && !parts.some(function (p) { return p.toLowerCase() === visMail[0].toLowerCase(); })) {
              errs.push("信箱不一致：顯示 " + visMail[0] + " 卻寄往 " + ma);
            }
          }
        } else if (/^https?:\/\/www\.www\.|^https?:\/[^/]/i.test(h)) {
          errs.push("網址誤植: " + h.slice(0, 60));
        } else if (h === "#" || /^javascript:/i.test(h)) {
          warns.push("占位連結#" + n + ": " + h.slice(0, 24));
        }
      });
      var imgs = document.querySelectorAll("img");
      var noAlt = 0;
      imgs.forEach(function (img) {
        var s = img.getAttribute("src") || "";
        if (!img.hasAttribute("alt")) noAlt++;
        if (/^https?:\/\/www\.www\.|^https?:\/[^/]/i.test(s)) errs.push("破圖網址誤植: " + s.slice(0, 50));
        if (location.protocol === "https:" && /^http:\/\//i.test(s)) errs.push("HTTPS混合內容圖片: " + s.slice(0, 50));
      });
      if (noAlt > 0) warns.push(noAlt + " 張<img>缺alt文字");
      var txt = (document.body && document.body.innerText) || "";
      if (/\bLorem\s+ipsum\b/i.test(txt)) errs.push("內文殘留 Lorem ipsum 假文");
      if (/\b(?:example@email\.com|user@domain\.com|abc123@gmail\.com|test@test\.com|your@email\.com)\b/i.test(txt)) errs.push("內文殘留範例信箱");
      var box = document.createElement("div");
      box.id = id;
      box.style.cssText = "position:fixed;top:16px;right:16px;z-index:2147483647;width:360px;max-width:calc(100vw - 32px);max-height:78vh;overflow:auto;background:#0b0f17;color:#e8eef8;border:2px solid #4fd1c5;border-radius:12px;padding:14px;font:13px/1.55 sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.55)";
      var items = errs.map(function (x) { return '<li style="color:#fc8181">[ERROR] ' + x + "</li>"; })
        .concat(warns.slice(0, 8).map(function (x) { return '<li style="color:#f6ad55">[WARN] ' + x + "</li>"; }));
      var summary = "網頁快檢結果 (" + location.href + ")：錯誤 " + errs.length + "、提醒 " + warns.length + "\n" + errs.slice(0, 3).join("\n");
      var gmailHref = "https://mail.google.com/mail/?view=cm&fs=1&to=trytogetmoney53%40gmail.com&su=" + encodeURIComponent("Vesper Alina 單頁小修試單詢問") + "&body=" + encodeURIComponent("您好 Vesper Alina：\n" + summary + "\n\n期望交期與驗收後台幣匯款日（參考 NT$800 起）：");
      box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><strong style="color:#4fd1c5">Vesper Alina 網頁快檢</strong><button id="vqa-close" style="background:#182235;color:#e8eef8;border:1px solid #26344d;border-radius:6px;padding:2px 8px;cursor:pointer">✕</button></div>'
        + '<div style="font-size:12px;color:#9aa9c2;margin-bottom:8px">掃描 ' + links.length + " 連結 / " + imgs.length + " 圖片｜錯誤 " + errs.length + "｜提醒 " + warns.length + "</div>"
        + (items.length ? '<ul style="margin:0 0 10px;padding-left:18px">' + items.join("") + "</ul>" : '<div style="color:#68d391;margin-bottom:10px">PASS：未檢出常見聯絡／錯配／假文／Meta 異常</div>')
        + '<div style="display:flex;gap:10px;flex-wrap:wrap">'
        + '<a href="' + gmailHref + '" target="_blank" rel="noopener" style="color:#06131a;background:#4fd1c5;padding:4px 10px;border-radius:6px;font-weight:700;font-size:12px;text-decoration:none">帶入結果預約 NT$800 修復 →</a>'
        + '<a href="https://trytogetmoney53-creator.github.io/?tab=web" target="_blank" rel="noopener" style="color:#4fd1c5;font-size:12px;align-self:center">開啟完整工作台</a>'
        + "</div>";
      document.body.appendChild(box);
      var closeBtn = document.getElementById("vqa-close");
      if (closeBtn) closeBtn.onclick = function () { box.remove(); };
    };
    return "javascript:(" + fn.toString().replace(/\s+/g, " ") + ")();";
  }

  return {
    toHalfWidth,
    csvEscape,
    parseDelimited,
    auditCsv,
    parseTimestampMs,
    formatMs,
    auditSubtitles,
    auditFoodCopy,
    auditWebHtml,
    auditPodcastNotes,
    auditManuscript,
    formatAuditReport,
    buildInquiryUrls,
    buildBookmarkletCode,
  };
});
