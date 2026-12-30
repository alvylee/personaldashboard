import {
  invalidateSyncGistCache,
  isGitHubConnected,
  listWorkflowRuns,
  pullPrivateFrenchNotes,
  pullPrivateNewspaperState,
  savePrivateFrenchNotes,
  triggerWorkflow
} from "./github_api.js?v=47";

const FRENCH_STORAGE_KEY = "daily_hub_french_v1";
const KIOSQUE_VOCAB_KEY = "daily_hub_np_vocab_v1";

function loadKiosqueVocabLocal() {
  try {
    const raw = localStorage.getItem(KIOSQUE_VOCAB_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v) => v && v.fr && v.zh) : [];
  } catch {
    return [];
  }
}
const ACCENT_CHARS = ["é", "è", "ê", "ë", "à", "â", "ç", "ù", "û", "î", "ô", "œ", "'"];
const PRONOUNS_6 = ["je", "tu", "il / elle", "nous", "vous", "ils / elles"];
const SPEECH_PRONOUNS_6 = ["je", "tu", "il", "nous", "vous", "ils"];

const DEFAULT_PRACTICE = {
  masteredCards: [],
  weakCards: [],
  quizHistory: []
};

function normalizePractice(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    masteredCards: Array.isArray(src.masteredCards)
      ? Array.from(new Set(src.masteredCards.map((x) => String(x || "").trim()).filter(Boolean)))
      : [],
    weakCards: Array.isArray(src.weakCards)
      ? Array.from(new Set(src.weakCards.map((x) => String(x || "").trim()).filter(Boolean)))
      : [],
    quizHistory: Array.isArray(src.quizHistory)
      ? src.quizHistory
          .filter((h) => h && Number(h.total) > 0)
          .slice(0, 30)
      : []
  };
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hashStableId(prefix, raw) {
  let h = 2166136261;
  const s = String(raw || "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${prefix}_${(h >>> 0).toString(36)}`;
}

function stripInlineSyntax(raw) {
  return String(raw || "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\*\*/g, "")
    .trim();
}

function renderInlinePlain(escapedSegment) {
  let out = escapedSegment.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  return out.replace(/\*\*/g, "");
}

function renderInlineMd(rawText) {
  const escaped = escapeHtml(rawText);
  const codeTokens = [];
  const withPlaceholders = escaped.replace(/`([^`\n]+)`/g, (_, rawCode) => {
    const inner = rawCode
      .replace(/\*\*([^*]+)\*\*/g, '<strong class="fr-code-hl">$1</strong>')
      .replace(/\*\*/g, "");
    const token = `\u0000FRCODE${codeTokens.length}\u0000`;
    codeTokens.push(`<code>${inner}</code>`);
    return token;
  });

  const plainRendered = renderInlinePlain(withPlaceholders);
  return plainRendered.replace(/\u0000FRCODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || "");
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableAlignments(line) {
  return splitTableRow(line).map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
}

function renderMarkdownBlocks(mdText) {
  const lines = String(mdText || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(`<pre class="fr-pre"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push('<hr class="fr-hr" />');
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length));
      blocks.push(`<h${level}>${renderInlineMd(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thHtml = headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInlineMd(h)}</th>`)
        .join("");
      const trHtml = rows
        .map((row) => {
          const tds = headers
            .map(
              (_, idx) =>
                `<td style="text-align:${aligns[idx] || "left"}">${renderInlineMd(row[idx] || "")}</td>`
            )
            .join("");
          return `<tr>${tds}</tr>`;
        })
        .join("");
      blocks.push(
        `<div class="fr-table-wrap"><table class="fr-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`
      );
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const innerHtml = quoteLines.map((ql) => renderInlineMd(ql)).join("<br />");
      blocks.push(`<blockquote class="fr-callout">${innerHtml}</blockquote>`);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith(">") &&
      !lines[i].trim().startsWith("```") &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(`<p>${paraLines.map((pl) => renderInlineMd(pl)).join("<br />")}</p>`);
  }

  return blocks.join("\n");
}

function normalizeDetailsMarkup(rawMd) {
  return String(rawMd || "")
    .replace(/&lt;details&gt;/gi, "<details>")
    .replace(/&lt;\/details&gt;/gi, "</details>")
    .replace(/&lt;summary&gt;/gi, "<summary>")
    .replace(/&lt;\/summary&gt;/gi, "</summary>");
}

function renderMarkdownHtml(rawMd) {
  const normalized = normalizeDetailsMarkup(rawMd);
  const detailsRe = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  let out = "";
  let lastIdx = 0;
  let m;
  while ((m = detailsRe.exec(normalized)) !== null) {
    if (m.index > lastIdx) {
      out += renderMarkdownBlocks(normalized.slice(lastIdx, m.index));
    }
    const summaryText = renderInlineMd(m[1].trim());
    const bodyHtml = renderMarkdownBlocks(m[2].trim());
    out += `<details class="fr-quiz-details"><summary>${summaryText}</summary><div class="fr-quiz-answer">${bodyHtml}</div></details>`;
    lastIdx = detailsRe.lastIndex;
  }
  if (lastIdx < normalized.length) {
    out += renderMarkdownBlocks(normalized.slice(lastIdx));
  }
  return out;
}

function classifySkillStatus(statusText, pct) {
  const s = String(statusText || "").toLowerCase();
  if (s.includes("已通过") || s.includes("掌握") || s.includes("完成")) return "passed";
  if (s.includes("待巩固") || s.includes("复习") || s.includes("回炉")) return "review";
  if (s.includes("下一站") || s.includes("待开练") || s.includes("进行中")) return "next";
  if (pct >= 75) return "passed";
  if (pct >= 50) return "review";
  return "pending";
}

function normalizeSkillKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[（()）\s`'"·_/]+/g, "");
}

function cleanSectionLabel(sectionTitle) {
  return stripInlineSyntax(sectionTitle)
    .replace(/^\d+\.\s*/, "")
    .replace(/\s*[—–-]+\s*(?:已通过|待巩固|下一站|待开练|待系统).*$/, "")
    .trim();
}

function matchSectionToSkill(sectionTitle, skills) {
  const cleaned = cleanSectionLabel(sectionTitle);
  const normSec = normalizeSkillKey(cleaned);
  const secLower = stripInlineSyntax(sectionTitle).toLowerCase();

  let bestSkill = null;
  let bestScore = 0;

  for (const sk of skills || []) {
    const skKey = sk.key || normalizeSkillKey(sk.name);
    if (skKey && skKey === normSec) {
      return { key: skKey, label: sk.name };
    }
    const rawTokens = stripInlineSyntax(sk.name)
      .toLowerCase()
      .split(/[（()）\s/·,，]+/)
      .filter((t) => t.length >= 2);
    let score = 0;
    for (const tok of rawTokens) {
      if (secLower.includes(tok)) {
        score += tok.startsWith("-") ? 4 : 2;
      } else {
        // Also check Chinese sub-phrases (e.g. "否定" / "规则" / "动词")
        const zhParts = tok.match(/[\u4e00-\u9fff]{2,}/g) || [];
        for (const zp of zhParts) {
          if (secLower.includes(zp)) score += 1;
          else if (zp.length >= 4 && (secLower.includes(zp.slice(0, 2)) || secLower.includes(zp.slice(-2)))) {
            score += 1;
          }
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestSkill = sk;
    }
  }

  if (bestSkill && bestScore >= 2) {
    return { key: bestSkill.key || normalizeSkillKey(bestSkill.name), label: bestSkill.name };
  }
  return { key: normSec || "general", label: cleaned || "综合练习" };
}

function extractUrlFromInput(raw) {
  const m = String(raw || "").match(/https?:\/\/[^\s<>"'）)]+/i);
  if (!m) return "";
  return m[0].replace(/[.,;!?。，；！？]+$/, "");
}

function isGeminiShareUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    return (
      host === "share.gemini.google" ||
      (host === "gemini.google.com" && path.startsWith("/share/")) ||
      (host === "g.co" && path.startsWith("/gemini/share/"))
    );
  } catch {
    return false;
  }
}

function extractJinaMarkdownBody(rawText) {
  let text = String(rawText || "").replace(/\r\n/g, "\n");
  const marker = "Markdown Content:";
  const idx = text.indexOf(marker);
  if (idx >= 0) {
    text = text.slice(idx + marker.length);
  }
  const lines = text.split("\n");
  const cleaned = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      /^\[Sign in\]\(https:\/\/accounts\.google\.com/i.test(trimmed) ||
      /^\[\]\(https:\/\/www\.google\.com\/intl\//i.test(trimmed) ||
      /^Google apps$/i.test(trimmed) ||
      /^Opens in a new window$/i.test(trimmed) ||
      /^Gemini can make mistakes/i.test(trimmed) ||
      /^Try Gemini$/i.test(trimmed) ||
      /^Created with Gemini/i.test(trimmed)
    ) {
      continue;
    }
    cleaned.push(line);
  }
  return cleaned
    .join("\n")
    .replace(/^(\s*\d+\.)\s{2,}/gm, "$1 ")
    .replace(/^(\s*)[*+-]\s{2,}/gm, "$1- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchMarkdownFromShareUrl(rawUrl) {
  const cleanUrl = extractUrlFromInput(rawUrl);
  if (!cleanUrl) {
    throw new Error("未识别到有效链接，请粘贴包含 https:// 的 Gemini 分享链接或 .md 链接");
  }
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    throw new Error("请输入完整的链接（以 https:// 开头）");
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error("仅支持 http:// 或 https:// 链接");
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  const isRawTextUrl =
    host === "raw.githubusercontent.com" ||
    host === "gist.githubusercontent.com" ||
    /\.(md|markdown|txt)$/i.test(path);

  if (isRawTextUrl) {
    try {
      const resp = await fetch(cleanUrl);
      if (resp.ok) {
        const directText = (await resp.text()).replace(/\r\n/g, "\n").trim();
        if (directText.length >= 20) {
          return { markdown: directText, sourceUrl: cleanUrl };
        }
      }
    } catch {
      // fall through to Jina Reader proxy
    }
  }

  const gemini = isGeminiShareUrl(cleanUrl);
  const waitSelector =
    "message-content, .markdown-main-panel, .markdown, model-response, structured-content-container, response-container";

  const timeouts = gemini ? [40, 45] : [20];
  let lastErr = null;
  for (const timeoutSec of timeouts) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), (timeoutSec + 10) * 1000) : null;
    try {
      const headers = gemini
        ? {
            "X-Timeout": String(timeoutSec),
            "X-Wait-For-Selector": waitSelector
          }
        : { "X-Timeout": String(timeoutSec) };
      const resp = await fetch(`https://r.jina.ai/${cleanUrl}`, {
        headers,
        signal: controller?.signal
      });
      if (!resp.ok) {
        lastErr = new Error(`浏览器直连抓取返回 HTTP ${resp.status}`);
        continue;
      }
      const rawBody = await resp.text();
      const markdown = extractJinaMarkdownBody(rawBody);
      if (markdown.length >= 60) {
        return { markdown, sourceUrl: cleanUrl };
      }
      lastErr = new Error("页面内容尚未完全渲染（正文过短）");
    } catch (err) {
      lastErr = err?.name === "AbortError" ? new Error("浏览器直连抓取超时") : err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastErr || new Error("未能从该链接提取到有效 Markdown 正文");
}

function extractMetaFromMarkdown(markdown, fallbackDate = "") {
  const md = String(markdown || "");
  const h1Match = md.match(/^#{1,2}\s+(.+)$/m);
  const rawTitle = h1Match ? stripInlineSyntax(h1Match[1]) : "";
  const goalMatch = rawTitle.match(/[（(]([^）)]+)[）)]\s*$/);
  const goalBadge = goalMatch ? goalMatch[1].trim() : "";
  const title = goalMatch
    ? rawTitle.replace(/[（(][^）)]+[）)]\s*$/, "").trim()
    : rawTitle;

  const dateMatch = md.match(/(?:整理日期|日期|更新日期)\*{0,2}\s*[:：]\s*\*{0,2}(\d{4}-\d{2}-\d{2})/);
  const date = dateMatch ? dateMatch[1] : fallbackDate;

  const pctMatch = md.match(/(?:当前总进度|总进度)\*{0,2}\s*[:：]\s*\*{0,2}(\d{1,3})\s*%\*{0,2}/);
  const explicitPercent = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : null;

  return { title, goalBadge, date, explicitPercent };
}

function buildPronounVerbPhrase(pronounIndex, verbForm) {
  const subj = SPEECH_PRONOUNS_6[pronounIndex] || "";
  const form = String(verbForm || "").trim();
  if (!subj || !form) return form;
  if (subj === "je" && /^[aeiouhàâéèêëîïôöùûüœ]/i.test(form)) {
    return `j'${form}`;
  }
  return `${subj} ${form}`;
}

function stripLeadingFrenchPronoun(text) {
  return String(text || "")
    .replace(/^(?:je|tu|il|elle|on|nous|vous|ils|elles)\s+/i, "")
    .replace(/^j'\s*/i, "")
    .trim();
}

function extractCardsFromNote(note, skills) {
  const md = String(note?.markdown || "").replace(/\r\n/g, "\n");
  const lines = md.split("\n");
  const cards = [];
  let currentH2 = cleanSectionLabel(note.title || "法语总结");
  let currentSection = currentH2;
  let inPitfallList = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      currentH2 = stripInlineSyntax(h2[1]);
      currentSection = currentH2;
      inPitfallList = /避坑|易错点|注意/.test(currentSection);
      continue;
    }
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      currentSection = stripInlineSyntax(h3[1]);
      inPitfallList = /避坑|易错点|注意/.test(currentSection);
      continue;
    }

    if (/^\*{0,2}(?:个人避坑清单|避坑清单|易错点|容易错|高频词)/.test(trimmed)) {
      inPitfallList = true;
      continue;
    }
    if (inPitfallList && trimmed !== "" && !/^\s*[-*]\s+/.test(line)) {
      inPitfallList = false;
    }

    // 1. Parse tables into interactive flashcards
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line).map((h) => stripInlineSyntax(h));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      i -= 1;

      if (headers.some((h) => h.includes("技能") || h.includes("进度条"))) {
        continue;
      }

      const skillInfo = matchSectionToSkill(currentSection || currentH2, skills);
      const isConjugationTable = headers[0] && (headers[0].includes("人称") || headers[0].includes("主语"));

      if (isConjugationTable) {
        const endingIdx = headers.findIndex((h) => h.includes("词尾"));
        for (let colIdx = 1; colIdx < headers.length; colIdx += 1) {
          if (colIdx === endingIdx) continue;
          const verbHeader = headers[colIdx] || "";
          if (!verbHeader) continue;
          for (const row of rows) {
            const person = stripInlineSyntax(row[0] || "");
            const rawCell = row[colIdx] || "";
            const back = stripInlineSyntax(rawCell);
            if (!person || !back) continue;
            const ending = endingIdx >= 0 ? stripInlineSyntax(row[endingIdx] || "") : "";
            const front = `${verbHeader} · ${person}`;
            const bareVerb = stripLeadingFrenchPronoun(back);
            const accepted = Array.from(new Set([back, bareVerb].filter(Boolean)));
            cards.push({
              id: hashStableId("frcard", `${skillInfo.key}|conj|${front}|${back}`),
              noteId: note.id,
              skillKey: skillInfo.key,
              skillLabel: skillInfo.label,
              section: cleanSectionLabel(currentSection),
              kind: "conjugation",
              frontTitle: verbHeader,
              frontSub: `请变位（人称：${person}）`,
              quizPrompt: `动词变位：${verbHeader} — 人称 ${person}`,
              backAnswer: back,
              backNote: ending ? `词尾规律：${ending}` : "",
              acceptedAnswers: accepted
            });
          }
        }
      } else if (headers.length >= 3 && (headers.some((h) => h.includes("否定")) || headers.some((h) => h.includes("肯定")))) {
        const affirmIdx = headers.findIndex((h) => h.includes("肯定"));
        const negIdx = headers.findIndex((h) => h.includes("否定"));
        const leftIdx = affirmIdx >= 0 ? affirmIdx : 1;
        const rightIdx = negIdx >= 0 ? negIdx : 2;
        for (const row of rows) {
          const ctx = stripInlineSyntax(row[0] || "");
          const promptFr = stripInlineSyntax(row[leftIdx] || "");
          const ansFr = stripInlineSyntax(row[rightIdx] || "");
          if (!promptFr || !ansFr) continue;
          const ansParts = ansFr.split(/\s*\/\s*/).map((p) => p.trim()).filter(Boolean);
          cards.push({
            id: hashStableId("frcard", `${skillInfo.key}|neg|${ctx}|${promptFr}|${ansFr}`),
            noteId: note.id,
            skillKey: skillInfo.key,
            skillLabel: skillInfo.label,
            section: cleanSectionLabel(currentSection),
            kind: "transform",
            frontTitle: promptFr,
            frontSub: `${ctx ? `${ctx} · ` : ""}改为否定句`,
            quizPrompt: `改写为否定句（${ctx || "语法转换"}）：${promptFr}`,
            backAnswer: ansFr,
            backNote: `原句：${promptFr}`,
            acceptedAnswers: ansParts.length > 1 ? [ansFr, ...ansParts] : [ansFr]
          });
        }
      } else if (headers.length >= 2) {
        for (const row of rows) {
          const c0 = stripInlineSyntax(row[0] || "");
          const c1 = stripInlineSyntax(row[1] || "");
          if (!c0 || !c1) continue;
          cards.push({
            id: hashStableId("frcard", `${skillInfo.key}|tbl|${c0}|${c1}`),
            noteId: note.id,
            skillKey: skillInfo.key,
            skillLabel: skillInfo.label,
            section: cleanSectionLabel(currentSection),
            kind: "pair",
            frontTitle: c0,
            frontSub: `${headers[0]} → ${headers[1]}`,
            quizPrompt: `${headers[0]}「${c0}」对应的 ${headers[1]}`,
            backAnswer: c1,
            backNote: "",
            acceptedAnswers: [c1]
          });
        }
      }
      continue;
    }

    // 2. Parse 6-form slash-separated irregular verb bullets: e.g. - verb: form1 / ... / form6
    if (!inPitfallList && /^\s*[-*]\s+/.test(line) && line.includes("/")) {
      const bulletMd = line.replace(/^\s*[-*]\s+/, "").trim();
      if (/记忆锚点|锚点\s*[:：]/.test(bulletMd)) continue;
      const colonIdx = bulletMd.search(/[:：]/);
      if (colonIdx > 0) {
        const leftRaw = stripInlineSyntax(bulletMd.slice(0, colonIdx));
        const rightRaw = bulletMd.slice(colonIdx + 1).trim();
        const forms = rightRaw.split("/").map((f) => stripInlineSyntax(f)).filter(Boolean);
        if (leftRaw.length <= 28 && forms.length === 6) {
          const skillInfo = matchSectionToSkill(currentSection || currentH2, skills);
          for (let p = 0; p < 6; p += 1) {
            const pronoun = PRONOUNS_6[p];
            const form = forms[p];
            const phrase = buildPronounVerbPhrase(p, form);
            cards.push({
              id: hashStableId("frcard", `${skillInfo.key}|irr|${leftRaw}|${pronoun}|${form}`),
              noteId: note.id,
              skillKey: skillInfo.key,
              skillLabel: skillInfo.label,
              section: cleanSectionLabel(currentSection),
              kind: "conjugation",
              frontTitle: `${leftRaw} · ${pronoun}`,
              frontSub: `不规则动词变位（人称：${pronoun}）`,
              quizPrompt: `不规则动词变位：${leftRaw} — 人称 ${pronoun}`,
              backAnswer: form,
              backNote: `完整写法：${phrase}`,
              acceptedAnswers: [form, phrase]
            });
          }
        }
      }
    }
  }

  return cards;
}

function extractQuizFromNote(note, skills) {
  const normalized = normalizeDetailsMarkup(note?.markdown || "").replace(/\r\n/g, "\n");
  const detailsRe = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  const items = [];
  let match;

  while ((match = detailsRe.exec(normalized)) !== null) {
    const blockStart = match.index;
    const before = normalized.slice(0, blockStart);
    const headingMatches = [...before.matchAll(/^(#{1,4})\s+(.+)$/gm)];
    const lastHeading = headingMatches[headingMatches.length - 1];
    const sectionStart = lastHeading ? lastHeading.index : 0;
    const sectionTitle = lastHeading ? stripInlineSyntax(lastHeading[2]) : "自检练习";
    const skillInfo = matchSectionToSkill(sectionTitle, skills);

    const questionSlice = before.slice(sectionStart);
    const answerSlice = match[2] || "";

    const qMap = new Map();
    for (const line of questionSlice.split("\n")) {
      const qm = line.match(/^\s*(\d+)\.\s+(.+)$/);
      if (!qm) continue;
      qMap.set(qm[1], qm[2].trim());
    }

    const aMap = new Map();
    for (const line of answerSlice.split("\n")) {
      const am = line.match(/^\s*(\d+)\.\s+(.+)$/);
      if (!am) continue;
      aMap.set(am[1], am[2].trim());
    }

    for (const [num, qRaw] of qMap.entries()) {
      const aRaw = aMap.get(num);
      if (!aRaw) continue;

      // Extract answer preferring code span(s) if present
      const codeSpans = [...aRaw.matchAll(/`([^`]+)`/g)]
        .map((m) => stripInlineSyntax(m[1]))
        .filter(Boolean);
      const primaryAnswer =
        codeSpans.length === 1 ? codeSpans[0] : stripInlineSyntax(aRaw);
      if (!primaryAnswer) continue;

      // Parse optional question prefix before colon and trailing Chinese hint in parentheses
      let badge = "自检";
      let bodyMd = qRaw;
      const prefixMatch = qRaw.match(/^([^`：:]{2,10})[:：]\s*(.+)$/);
      if (prefixMatch) {
        badge = stripInlineSyntax(prefixMatch[1]);
        bodyMd = prefixMatch[2].trim();
      }

      const hintMatches = bodyMd.match(/[（(]([^）)]*[\u4e00-\u9fff][^）)]*)[）)]\s*$/);
      const hintText = hintMatches ? hintMatches[1].trim() : "";
      const promptMd = hintMatches ? bodyMd.slice(0, hintMatches.index).trim() : bodyMd;
      const promptPlain = stripInlineSyntax(promptMd);

      const expectedAnswers = [primaryAnswer];
      if (codeSpans.length > 1) {
        for (const sep of [" / ", ", ", " "]) {
          const joined = codeSpans.join(sep);
          if (joined && !expectedAnswers.includes(joined)) {
            expectedAnswers.push(joined);
          }
        }
      }
      if (/_{3,}/.test(promptPlain)) {
        const filled = promptPlain
          .replace(/_{3,}\s*(?:[（(][^）)]*[）)])?/, primaryAnswer)
          .replace(/\s+/g, " ")
          .trim();
        if (filled && filled !== primaryAnswer) {
          expectedAnswers.push(filled);
        }
      }

      items.push({
        id: hashStableId("frquiz", `${note.id}|${num}|${promptPlain}|${primaryAnswer}`),
        noteId: note.id,
        section: cleanSectionLabel(sectionTitle),
        skillKey: skillInfo.key,
        num: Number(num),
        badge,
        promptText: promptPlain,
        hintText,
        expectedAnswers,
        displayAnswer: primaryAnswer
      });
    }
  }

  return items;
}

function normalizeForFrenchCompare(str) {
  return String(str || "")
    .replace(/[’‘`´]/g, "'")
    .replace(/\u00a0/g, " ")
    .replace(/\s*([?!.:;,])\s*/g, "$1 ")
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/g, "")
    .trim()
    .toLowerCase();
}

function stripFrenchDiacritics(str) {
  return normalizeForFrenchCompare(str)
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function gradeFrenchAnswer(userInput, expectedAnswers) {
  const raw = String(userInput || "").trim();
  if (!raw) return { status: "empty", matched: "" };
  const normUser = normalizeForFrenchCompare(raw);
  const plainUser = stripFrenchDiacritics(raw);
  const candidates = (Array.isArray(expectedAnswers) ? expectedAnswers : [expectedAnswers]).filter(Boolean);

  for (const exp of candidates) {
    if (normalizeForFrenchCompare(exp) === normUser) {
      return { status: "exact", matched: exp };
    }
  }
  for (const exp of candidates) {
    if (stripFrenchDiacritics(exp) === plainUser) {
      return { status: "accent_hint", matched: exp };
    }
  }
  return { status: "wrong", matched: candidates[0] || "" };
}

function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildRandomTableQuiz(cards, practice, count = 5) {
  if (!cards || cards.length === 0) return [];
  const weakSet = new Set(practice?.weakCards || []);
  const masteredSet = new Set(practice?.masteredCards || []);

  const weakPool = shuffleArray(cards.filter((c) => weakSet.has(c.id)));
  const unseenPool = shuffleArray(cards.filter((c) => !weakSet.has(c.id) && !masteredSet.has(c.id)));
  const masteredPool = shuffleArray(cards.filter((c) => !weakSet.has(c.id) && masteredSet.has(c.id)));

  const ordered = [...weakPool, ...unseenPool, ...masteredPool];
  const picked = [];
  const seenPrompts = new Set();

  for (const card of ordered) {
    if (picked.length >= count) break;
    if (seenPrompts.has(card.quizPrompt)) continue;
    seenPrompts.add(card.quizPrompt);
    picked.push({
      id: `rand_${card.id}`,
      cardId: card.id,
      section: card.skillLabel,
      skillKey: card.skillKey,
      num: picked.length + 1,
      badge: card.kind === "conjugation" ? "变位" : card.kind === "transform" ? "句型" : "速记",
      promptText: card.quizPrompt,
      hintText: card.frontSub && card.kind === "transform" ? "" : "",
      expectedAnswers: card.acceptedAnswers?.length ? card.acceptedAnswers : [card.backAnswer],
      displayAnswer: card.backAnswer
    });
  }
  return picked;
}

function parseFrenchNote(note) {
  const md = String(note?.markdown || "").replace(/\r\n/g, "\n");
  const meta = extractMetaFromMarkdown(md, note?.date || "");
  const title = String(note?.title || "").trim() || meta.title || "法语学习总结";
  const date = String(note?.date || "").trim() || meta.date || new Date().toISOString().slice(0, 10);

  const lines = md.split("\n");
  const skills = [];
  const anchors = [];
  const pitfalls = [];

  let currentSection = title;
  let inPitfallList = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    const hMatch = line.match(/^#{2,3}\s+(.+)$/);
    if (hMatch) {
      currentSection = stripInlineSyntax(hMatch[1]);
      inPitfallList = /避坑|易错点|注意/.test(currentSection);
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line).map((h) => stripInlineSyntax(h));
      const skillIdx = headers.findIndex((h) => h.includes("技能"));
      const levelIdx = headers.findIndex((h) => h.includes("等级") || h.includes("得分"));
      const statusIdx = headers.findIndex((h) => h.includes("状态"));
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        if (skillIdx >= 0) {
          const cols = splitTableRow(lines[i]);
          const skillName = stripInlineSyntax(cols[skillIdx] || "");
          const rawLevel = levelIdx >= 0 ? stripInlineSyntax(cols[levelIdx] || "") : "";
          const statusText = statusIdx >= 0 ? stripInlineSyntax(cols[statusIdx] || "") : "";
          const scoreMatch = rawLevel.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
          const pctDirect = rawLevel.match(/(\d{1,3})\s*%/);
          let score = 0;
          let maxScore = 5;
          let percent = 0;
          if (scoreMatch) {
            score = Number(scoreMatch[1]);
            maxScore = Math.max(1, Number(scoreMatch[2]));
            percent = Math.min(100, Math.round((score / maxScore) * 100));
          } else if (pctDirect) {
            percent = Math.min(100, Number(pctDirect[1]));
            score = Math.round((percent / 100) * 5);
          }
          if (skillName) {
            skills.push({
              name: skillName,
              key: normalizeSkillKey(skillName),
              rawLevel: rawLevel || `${percent}%`,
              score,
              maxScore,
              percent,
              statusText,
              statusKind: classifySkillStatus(statusText, percent),
              date
            });
          }
        }
        i += 1;
      }
      i -= 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, "").trim());
        i += 1;
      }
      i -= 1;
      const joined = quoteLines.join("\n");
      if (/记忆锚点|锚点/.test(joined)) {
        const headlineMatch = quoteLines[0].match(/(?:记忆锚点|锚点)\s*[:：]\s*(.+)$/);
        const headline = headlineMatch ? stripInlineSyntax(headlineMatch[1]) : stripInlineSyntax(quoteLines[0]);
        const detail = quoteLines.slice(1).join("\n").trim();
        anchors.push({
          section: currentSection,
          headline,
          detailMd: detail || joined,
          date
        });
      }
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) && /记忆锚点|锚点\s*[:：]/.test(line)) {
      const bulletMd = line.replace(/^\s*[-*]\s+/, "").trim();
      const plain = stripInlineSyntax(bulletMd).replace(/^(?:记忆锚点|锚点)\s*[:：]\s*/, "");
      anchors.push({
        section: currentSection,
        headline: plain,
        detailMd: bulletMd,
        date
      });
      continue;
    }

    if (/^\*{0,2}(?:个人避坑清单|避坑清单|易错点|容易错)/.test(trimmed)) {
      inPitfallList = true;
      continue;
    }

    if (inPitfallList && /^\s*[-*]\s+/.test(line)) {
      pitfalls.push({
        section: currentSection,
        textMd: line.replace(/^\s*[-*]\s+/, "").trim(),
        date
      });
      continue;
    }

    if (inPitfallList && trimmed !== "" && !/^\s*[-*]\s+/.test(line)) {
      inPitfallList = false;
    }
  }

  let overallPercent = meta.explicitPercent;
  if (overallPercent === null && skills.length > 0) {
    overallPercent = Math.round(skills.reduce((acc, s) => acc + s.percent, 0) / skills.length);
  }

  const cards = extractCardsFromNote({ id: note.id, title, date, markdown: md }, skills);
  const quizItems = extractQuizFromNote({ id: note.id, title, date, markdown: md }, skills);

  return {
    id: note.id,
    title,
    goalBadge: meta.goalBadge,
    date,
    overallPercent: overallPercent ?? 0,
    skills,
    anchors,
    pitfalls,
    cards,
    quizItems,
    markdown: md,
    updatedAt: Number(note.updatedAt || 0)
  };
}

function aggregateFrenchNotes(notes, extraVocab = []) {
  const parsedChrono = [...(notes || [])]
    .sort((a, b) => {
      const da = String(a.date || "");
      const db = String(b.date || "");
      if (da !== db) return da.localeCompare(db);
      return Number(a.updatedAt || 0) - Number(b.updatedAt || 0);
    })
    .map(parseFrenchNote);

  const skillMap = new Map();
  for (const note of parsedChrono) {
    for (const sk of note.skills) {
      skillMap.set(sk.key || sk.name, sk);
    }
  }

  const sortedNewest = [...parsedChrono].reverse();
  const latest = sortedNewest[0] || null;
  const prev = sortedNewest[1] || null;
  const mergedSkills = Array.from(skillMap.values());

  let overallPercent = latest ? latest.overallPercent : 0;
  if (latest && latest.overallPercent === 0 && mergedSkills.length > 0) {
    overallPercent = Math.round(
      mergedSkills.reduce((acc, s) => acc + s.percent, 0) / mergedSkills.length
    );
  }
  const deltaPercent =
    latest && prev ? Number(latest.overallPercent || 0) - Number(prev.overallPercent || 0) : null;

  const anchors = [];
  const pitfalls = [];
  const cardsMap = new Map();
  const quizItems = [];

  for (const note of sortedNewest) {
    for (const a of note.anchors) anchors.push(a);
    for (const p of note.pitfalls) pitfalls.push(p);
    for (const c of note.cards) {
      if (!cardsMap.has(c.id)) cardsMap.set(c.id, c);
    }
    for (const q of note.quizItems) quizItems.push(q);
  }

  // Bridge saved French Kiosque newspaper vocab straight into Flashcards
  for (const v of Array.isArray(extraVocab) ? extraVocab : []) {
    const fr = String(v?.fr || "").trim();
    const zh = String(v?.zh || "").trim();
    if (!fr || !zh) continue;
    const cid = hashStableId("frkiosque", fr.toLowerCase());
    if (!cardsMap.has(cid)) {
      cardsMap.set(cid, {
        id: cid,
        noteId: "kiosque_vocab",
        skillKey: "kiosque_vocab",
        skillLabel: "📰 报刊生词",
        section: v.region === "CA" ? "🇨🇦 魁北克法语 · 报刊亭" : "🇫🇷 法国法语 · 报刊亭",
        kind: "vocab",
        frontTitle: fr,
        frontSub: `来自《全球日报》· ${v.source || "Le Kiosque"}`,
        quizPrompt: `报刊亭生词「${fr}」的中文释义`,
        backAnswer: zh,
        backNote: v.region === "CA" ? "魁北克/加拿大法语新闻高频词" : "法国法语新闻高频词",
        acceptedAnswers: [zh]
      });
    }
  }

  const passedCount = mergedSkills.filter((s) => s.statusKind === "passed").length;
  const nextSkills = mergedSkills.filter((s) => s.statusKind === "next" || s.statusKind === "review");

  return {
    notesNewest: sortedNewest,
    latest,
    overallPercent,
    deltaPercent,
    skills: mergedSkills,
    passedCount,
    nextSkills,
    anchors,
    pitfalls,
    cards: Array.from(cardsMap.values()),
    quizItems
  };
}

export function createFrenchModule({ showToast, onOpenSettings }) {
  let state = loadLocalState();
  let kiosqueVocab = loadKiosqueVocabLocal();
  let activeSubView = "practice";
  let selectedNoteId = "";
  let searchQuery = "";
  let editingNoteId = "";
  let clozeMode = false;

  // Interactive Quiz session state
  let quizMode = "md"; // "md" | "random" | "retry"
  let randomQuizQuestions = [];
  let retryQuizQuestions = [];
  let quizAnswers = {}; // { [id]: string }
  let quizResults = {}; // { [id]: { status, matched } }
  let activeQuizInput = null;

  // Flashcards session state
  let cardSkillFilter = "all";
  let cardWeakOnly = false;
  let cardIndex = 0;
  let isCardFlipped = false;

  const els = {
    overviewBody: document.getElementById("overview-french-body"),
    lockedCard: document.getElementById("french-locked-card"),
    unlockBtn: document.getElementById("btn-unlock-french"),
    mainContent: document.getElementById("french-main-content"),
    summaryCard: document.getElementById("french-summary-card"),
    quickDropzone: document.getElementById("fr-quick-dropzone"),
    quickFileInput: document.getElementById("fr-quick-file-input"),
    quickUploadBtn: document.getElementById("btn-fr-quick-upload"),
    quickUrlInput: document.getElementById("fr-quick-url-input"),
    quickUrlBtn: document.getElementById("btn-fr-quick-url-import"),
    urlStatus: document.getElementById("fr-url-status"),
    pasteBtn: document.getElementById("btn-french-open-paste"),
    subtabs: document.getElementById("french-subtabs"),
    searchInput: document.getElementById("french-search-input"),
    uploadBtn: document.getElementById("btn-french-open-import"),
    practiceView: document.getElementById("french-practice-view"),
    cardsView: document.getElementById("french-cards-view"),
    notesView: document.getElementById("french-notes-view"),
    modal: document.getElementById("french-modal"),
    modalTitleHeader: document.getElementById("french-modal-title"),
    modalCloseBtn: document.getElementById("btn-close-french-modal"),
    modalCancelBtn: document.getElementById("btn-french-cancel"),
    modalSaveBtn: document.getElementById("btn-french-save"),
    dropzone: document.getElementById("fr-dropzone"),
    fileInput: document.getElementById("fr-file-input"),
    chooseFileBtn: document.getElementById("btn-fr-choose-file"),
    modalUrlInput: document.getElementById("fr-modal-url-input"),
    modalUrlBtn: document.getElementById("btn-fr-modal-url-fetch"),
    titleInput: document.getElementById("fr-note-title"),
    dateInput: document.getElementById("fr-note-date"),
    markdownInput: document.getElementById("fr-note-markdown")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(FRENCH_STORAGE_KEY);
      if (!raw) return { notes: [], practice: normalizePractice({}), updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        notes: Array.isArray(parsed.notes) ? parsed.notes.filter((n) => n && n.markdown) : [],
        practice: normalizePractice(parsed.practice),
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { notes: [], practice: normalizePractice({}), updatedAt: 0 };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(FRENCH_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  async function persistFrenchState(successMsg = "", { silent = false } = {}) {
    state.updatedAt = Date.now();
    saveLocalState();
    render();
    if (!isGitHubConnected()) return;
    try {
      await savePrivateFrenchNotes(state);
      if (!silent && successMsg) showToast(successMsg);
    } catch (err) {
      showToast(`已保存到本地，云端同步失败：${err.message}`, true);
    }
  }

  function jumpToFrenchSubtab(subtab, { skillKey = "", startRandomQuiz = false } = {}) {
    document.querySelector('.nav-btn[data-view="french"]')?.click();
    activeSubView = subtab;
    if (skillKey) {
      cardSkillFilter = skillKey;
      cardIndex = 0;
      isCardFlipped = false;
    }
    if (startRandomQuiz) {
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      quizMode = "random";
      randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      quizAnswers = {};
      quizResults = {};
    }
    render();
  }

  async function load() {
    kiosqueVocab = loadKiosqueVocabLocal();
    if (!isGitHubConnected()) {
      render();
      return;
    }
    try {
      const [remote, remoteNp] = await Promise.all([
        pullPrivateFrenchNotes(),
        pullPrivateNewspaperState().catch(() => null)
      ]);
      if (remote && Array.isArray(remote.notes)) {
        if (remote.updatedAt >= state.updatedAt || state.notes.length === 0) {
          state = {
            notes: remote.notes.filter((n) => n && n.markdown),
            practice: normalizePractice(remote.practice),
            cefrProgress: normalizeCefrProgress(remote.cefrProgress),
            updatedAt: Number(remote.updatedAt || Date.now())
          };
          saveLocalState();
        }
      }
      if (remoteNp && Array.isArray(remoteNp.frVocab)) {
        const seen = new Set(kiosqueVocab.map((v) => String(v.fr || "").trim().toLowerCase()));
        let merged = false;
        for (const v of remoteNp.frVocab) {
          const k = String(v?.fr || "").trim().toLowerCase();
          if (k && v.zh && !seen.has(k)) {
            kiosqueVocab.push(v);
            seen.add(k);
            merged = true;
          }
        }
        if (merged) {
          try {
            localStorage.setItem(KIOSQUE_VOCAB_KEY, JSON.stringify(kiosqueVocab));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // Keep local cache on transient errors
    }
    render();
  }

  function renderOverviewCard(agg) {
    if (!els.overviewBody) return;
    if (!isGitHubConnected()) {
      els.overviewBody.innerHTML = `
        <div class="weather-inline-notice">
          <span>🔒 连接右上角 GitHub Token 后查看私密法语进度与复习要点</span>
          <button id="btn-unlock-french-overview" class="btn btn-secondary btn-sm" type="button">连接解锁</button>
        </div>
      `;
      document.getElementById("btn-unlock-french-overview")?.addEventListener("click", () => {
        onOpenSettings?.();
      });
      return;
    }

    if (agg.notesNewest.length === 0) {
      els.overviewBody.innerHTML = `
        <div class="weather-inline-notice">
          <span>尚未导入法语学习总结 .md 笔记</span>
          <button id="btn-overview-import-french" class="btn btn-primary btn-sm" type="button">+ 上传 .md 总结</button>
        </div>
      `;
      document.getElementById("btn-overview-import-french")?.addEventListener("click", () => {
        openEditor();
      });
      return;
    }

    const cefr = getEffectiveCefrProgress(agg);
    const globalPct = computeGlobalB2Percent(cefr);
    els.overviewBody.innerHTML = `
      <div class="fr-ov-top">
        <div>
          <div class="fr-ov-title">${escapeHtml(agg.latest.title)}</div>
          <div class="muted-text" style="font-size:0.78rem;">
            目标 CEFR B2 · 全局进度 ${globalPct}% · 已归档 ${agg.notesNewest.length} 份笔记
          </div>
        </div>
        <div class="fr-ov-pct">${globalPct}%</div>
      </div>
      <div class="progress-bar-wrap" style="margin:8px 0 10px;">
        <div class="progress-bar-fill" style="width:${globalPct}%"></div>
      </div>
      <div class="fr-ov-cefr-pills">
        ${CEFR_LEVELS.map((lvl) => `<span class="fr-ov-cefr-pill"><strong>${lvl.key}</strong> ${cefr[lvl.key]}%</span>`).join("")}
      </div>
    `;
  }

  const CEFR_LEVELS = [
    { key: "A1", label: "入门骨架" },
    { key: "A2", label: "基础沟通" },
    { key: "B1", label: "独立运用" },
    { key: "B2", label: "流畅冲刺" }
  ];
  let editingCefr = false;
  let draftCefr = null;
  let notesViewMode = "topics"; // "topics" | "pitfalls" | "raw"
  let selectedTopicCat = "all"; // "all" | "verbs" | "grammar" | "expression" | "other"
  let selectedCefrFilter = "ALL"; // "ALL" | "A1" | "A2" | "B1" | "B2"
  const collapsedTopicKeys = new Set();

  const TOPIC_CATEGORIES = {
    verbs: { key: "verbs", label: "📘 动词与时态" },
    grammar: { key: "grammar", label: "📐 句法与词性" },
    expression: { key: "expression", label: "🗣️ 表达与场景" },
    other: { key: "other", label: "📌 综合要点" }
  };

  function classifyTopicCategory(title, bodyMd) {
    const blob = `${title} ${String(bodyMd || "").slice(0, 200)}`.toLowerCase();
    if (/动词|变位|时态|现在时|过去时|将来时|虚拟式|条件式|命令式|-er|-ir|-re|être|avoir|faire|aller/.test(blob)) {
      return "verbs";
    }
    if (/否定|冠词|缩合|形容词|代词|介词|性数|配合|从句|比较|最高级|语序|句法|疑问/.test(blob)) {
      return "grammar";
    }
    if (/表达|句型|口语|写作|连接词|寒暄|场景|模板|对话|词汇|高频词/.test(blob)) {
      return "expression";
    }
    return "other";
  }

  function inferSectionCefrLevel(title, bodyMd, noteTitle) {
    const headBlob = `${title} ${noteTitle || ""}`;
    if (!/a1\s*[→\-–]\s*b2/i.test(headBlob)) {
      const explicit = headBlob.match(/(?:\[|\(|（|\b)(A1|A2|B1|B2)(?:\]|\)|）|\b)/i);
      if (explicit) return explicit[1].toUpperCase();
    }
    const blob = `${title} ${String(bodyMd || "").slice(0, 400)}`.toLowerCase();
    if (/subjonctif|虚拟式|被动语态|条件式过去|愈过去时|\bdont\b|\blequel\b/.test(blob)) {
      return "B2";
    }
    if (/条件式|conditionnel|关系代词|间接引语|现在分词|副动词|连词/.test(blob)) {
      return "B1";
    }
    if (/复合过去时|passé composé|未完成过去时|imparfait|简单将来时|futur simple|宾语代词|\bcod\b|\bcoi\b|比较级|最高级/.test(blob)) {
      return "A2";
    }
    return "A1";
  }

  function canonicalTopicKey(rawTitle) {
    const cleaned = stripInlineSyntax(String(rawTitle || ""))
      .replace(/^\s*(?:\d+[.、)）]|[一二三四五六七八九十]+[、.．])\s*/, "")
      .replace(/\s*[—–-]\s*(?:已通过|待巩固|待开练|下一站|进行中|待系统训练).*$/, "")
      .replace(/\s*[（(]\s*(?:已通过|待巩固|A1|A2|B1|B2)[^)）]*[)）]\s*$/i, "")
      .trim();
    const low = cleaned.toLowerCase();
    if (/否定|ne\s*\.{0,3}\s*pas/.test(low)) return "topic_negation";
    if (/规则.*-re|-re\s*动词/.test(low)) return "topic_verb_re";
    if (/规则.*-ir|-ir\s*动词/.test(low)) return "topic_verb_ir";
    if (/规则.*-er|-er\s*动词/.test(low)) return "topic_verb_er";
    if (/不规则动词|être.*faire|avoir.*être/.test(low)) return "topic_verb_irregular";
    if (/冠词|le\s*\/\s*du\s*\/\s*de/.test(low)) return "topic_articles";
    if (/形容词/.test(low)) return "topic_adjectives";
    if (/复合过去时|passé composé/.test(low)) return "topic_passe_compose";
    if (/未完成过去时|imparfait/.test(low)) return "topic_imparfait";
    if (/简单将来时|futur simple/.test(low)) return "topic_futur_simple";
    if (/虚拟式|subjonctif/.test(low)) return "topic_subjonctif";
    if (/条件式|conditionnel/.test(low)) return "topic_conditionnel";
    if (/宾语代词|直接宾语|间接宾语|\bcod\b|\bcoi\b/.test(low)) return "topic_pronouns";
    return `topic_${hashStableId("t", low.replace(/\s+/g, ""))}`;
  }

  function cleanSectionTitle(rawTitle) {
    return stripInlineSyntax(String(rawTitle || ""))
      .replace(/^\s*(?:\d+[.、)）]|[一二三四五六七八九十]+[、.．])\s*/, "")
      .replace(/\s*[—–-]\s*(?:已通过|待巩固|待开练|下一站|进行中|待系统训练).*$/, "")
      .trim();
  }

  function buildOrganizedTopics(notesNewest) {
    const groups = new Map();
    for (const note of notesNewest || []) {
      const md = String(note?.markdown || "").replace(/\r\n/g, "\n");
      const lines = md.split("\n");
      const sections = [];
      let curTitle = "";
      let curLines = [];

      for (const line of lines) {
        const m = line.match(/^##\s+(.+)$/);
        if (m) {
          if (curTitle) {
            sections.push({ rawTitle: curTitle, bodyMd: curLines.join("\n").trim() });
          }
          curTitle = m[1].trim();
          curLines = [];
        } else if (curTitle) {
          curLines.push(line);
        }
      }
      if (curTitle) {
        sections.push({ rawTitle: curTitle, bodyMd: curLines.join("\n").trim() });
      }

      for (const sec of sections) {
        const cleanTitle = cleanSectionTitle(sec.rawTitle);
        if (!cleanTitle || /^(?:进度总览|学习进度|考前自检|自检题|自测题|总览)/.test(cleanTitle)) {
          continue;
        }
        if (!sec.bodyMd) continue;
        const key = canonicalTopicKey(cleanTitle);
        const entry = {
          title: cleanTitle,
          markdown: sec.bodyMd,
          date: note.date || "",
          noteId: note.id,
          noteTitle: note.title || "",
          category: classifyTopicCategory(cleanTitle, sec.bodyMd),
          cefrLevel: inferSectionCefrLevel(cleanTitle, sec.bodyMd, note.title)
        };
        if (!groups.has(key)) {
          groups.set(key, { key, latest: entry, history: [] });
        } else {
          groups.get(key).history.push(entry);
        }
      }
    }
    return Array.from(groups.values());
  }

  function dedupePitfalls(pitfalls) {
    const seen = new Set();
    const out = [];
    for (const p of pitfalls || []) {
      const norm = stripInlineSyntax(p?.textMd || "").toLowerCase().replace(/\s+/g, "");
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(p);
    }
    return out;
  }

  function dedupeAnchors(anchors) {
    const seen = new Set();
    const out = [];
    for (const a of anchors || []) {
      const norm = stripInlineSyntax(a?.headline || "").toLowerCase().replace(/\s+/g, "");
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(a);
    }
    return out;
  }

  function normalizeCefrProgress(raw) {
    if (!raw || typeof raw !== "object") return null;
    const out = {};
    let hasAny = false;
    for (const lvl of CEFR_LEVELS) {
      const n = Number(raw[lvl.key]);
      if (Number.isFinite(n)) {
        out[lvl.key] = Math.max(0, Math.min(100, Math.round(n)));
        hasAny = true;
      } else {
        out[lvl.key] = 0;
      }
    }
    return hasAny ? out : null;
  }

  function inferCefrFromNotes(agg) {
    const out = { A1: 0, A2: 0, B1: 0, B2: 0 };
    let matched = false;
    for (const note of agg.notesNewest || []) {
      const md = String(note?.markdown || "");
      for (const lvl of CEFR_LEVELS) {
        if (out[lvl.key] > 0) continue;
        const m = md.match(new RegExp(`\\b${lvl.key}\\b[^\\n]{0,18}?(\\d{1,3})\\s*%`, "i"));
        if (m) {
          out[lvl.key] = Math.max(0, Math.min(100, Number(m[1])));
          matched = true;
        }
      }
    }
    if (!matched) {
      out.A1 = Math.max(0, Math.min(100, Math.round(Number(agg.overallPercent || 0))));
    }
    return out;
  }

  function getEffectiveCefrProgress(agg) {
    return normalizeCefrProgress(state.cefrProgress) || inferCefrFromNotes(agg);
  }

  function computeGlobalB2Percent(cefr) {
    const total = CEFR_LEVELS.reduce((sum, l) => sum + Number(cefr[l.key] || 0), 0);
    return Math.round(total / CEFR_LEVELS.length);
  }

  function detectCurrentStageLabel(cefr) {
    if (cefr.B2 >= 100) return "🎉 已达目标 B2";
    if (cefr.B1 >= 100 || cefr.B2 > 0) return "当前阶段：B2 冲刺";
    if (cefr.A2 >= 100 || cefr.B1 > 0) return "当前阶段：B1 进阶";
    if (cefr.A1 >= 100 || cefr.A2 > 0) return "当前阶段：A2 巩固";
    return "当前阶段：A1 入门";
  }

  function renderSummaryCard(agg) {
    if (!els.summaryCard) return;
    if (agg.notesNewest.length === 0) {
      els.summaryCard.innerHTML = `
        <div class="card-header" style="margin-bottom:0;">
          <div>
            <h2>🇫🇷 法语学习进度 · 目标 B2</h2>
            <p class="muted-text">上传你的阶段总结 .md 文件后，即可追踪 CEFR A1 → B2 进度并归档笔记。</p>
          </div>
          <button id="btn-empty-import-french" class="btn btn-primary" type="button">+ 上传 / 粘贴 .md 总结</button>
        </div>
      `;
      document.getElementById("btn-empty-import-french")?.addEventListener("click", () => openEditor());
      return;
    }

    const cefr = editingCefr && draftCefr ? draftCefr : getEffectiveCefrProgress(agg);
    const globalPct = computeGlobalB2Percent(cefr);
    const stageLabel = detectCurrentStageLabel(cefr);

    const levelsHtml = CEFR_LEVELS.map((lvl) => {
      const pct = cefr[lvl.key];
      const isFiltered = !editingCefr && selectedCefrFilter === lvl.key;
      const sliderHtml = editingCefr
        ? `<input type="range" class="fr-cefr-slider" min="0" max="100" step="1" value="${pct}" data-cefr-slider="${lvl.key}" aria-label="${lvl.key} 进度" />`
        : "";
      return `
        <div class="fr-cefr-card ${editingCefr ? "" : "is-clickable"} ${isFiltered ? "is-filter-active" : ""}" ${editingCefr ? "" : `data-fr-cefr-filter="${lvl.key}" title="点击筛选 ${lvl.key} 相关笔记"`}>
          <div class="fr-cefr-top">
            <div>
              <strong class="fr-cefr-key">${lvl.key}</strong>
              <span class="fr-cefr-label">${lvl.label}</span>
            </div>
            <strong class="fr-cefr-pct" data-cefr-val="${lvl.key}">${pct}%</strong>
          </div>
          <div class="fr-cefr-track">
            <div class="fr-cefr-fill" data-cefr-bar="${lvl.key}" style="width:${pct}%"></div>
          </div>
          ${sliderHtml}
        </div>
      `;
    }).join("");

    const editActionsHtml = editingCefr
      ? `
        <div class="fr-cefr-edit-actions">
          <button id="btn-fr-reset-cefr" class="btn btn-ghost btn-sm" type="button">按笔记自动估算</button>
          <button id="btn-fr-cancel-cefr" class="btn btn-ghost btn-sm" type="button">取消</button>
          <button id="btn-fr-save-cefr" class="btn btn-primary btn-sm" type="button">保存进度</button>
        </div>
      `
      : "";

    els.summaryCard.innerHTML = `
      <div class="card-header">
        <div>
          <div class="fr-title-row">
            <h2>🇫🇷 法语学习进度 · 目标 B2</h2>
            <span class="badge badge-p2">${escapeHtml(stageLabel)}</span>
          </div>
          <p class="muted-text">最近整理：${escapeHtml(agg.latest.date)} · 已归档 ${agg.notesNewest.length} 份总结</p>
        </div>
        <div class="toolbar-actions">
          <button id="btn-fr-edit-cefr" class="btn btn-secondary btn-sm" type="button">${editingCefr ? "收起调整" : "✏️ 调整进度"}</button>
          <button id="btn-fr-header-import" class="btn btn-primary btn-sm" type="button">+ 上传新 .md</button>
        </div>
      </div>

      <div class="fr-b2-global">
        <div class="fr-b2-head">
          <span class="fr-b2-title">🎯 全局进度（以 CEFR B2 为大目标）</span>
          <strong class="fr-b2-pct" id="fr-b2-global-pct">${globalPct}%</strong>
        </div>
        <div class="fr-b2-track">
          <div class="fr-b2-fill" id="fr-b2-global-bar" style="width:${globalPct}%"></div>
        </div>
        <div class="fr-b2-milestones">
          <span>A1 (25%)</span>
          <span>A2 (50%)</span>
          <span>B1 (75%)</span>
          <span>B2 (100%)</span>
        </div>
      </div>

      <div class="fr-cefr-grid">${levelsHtml}</div>
      ${editActionsHtml}
    `;

    document.getElementById("btn-fr-header-import")?.addEventListener("click", () => openEditor());
    document.getElementById("btn-fr-edit-cefr")?.addEventListener("click", () => {
      editingCefr = !editingCefr;
      draftCefr = editingCefr ? { ...getEffectiveCefrProgress(agg) } : null;
      renderSummaryCard(agg);
    });
    document.getElementById("btn-fr-cancel-cefr")?.addEventListener("click", () => {
      editingCefr = false;
      draftCefr = null;
      renderSummaryCard(agg);
    });
    document.getElementById("btn-fr-reset-cefr")?.addEventListener("click", async () => {
      state.cefrProgress = null;
      editingCefr = false;
      draftCefr = null;
      await persistFrenchState("已恢复按笔记自动估算 CEFR 进度");
    });
    document.getElementById("btn-fr-save-cefr")?.addEventListener("click", async () => {
      if (draftCefr) state.cefrProgress = { ...draftCefr };
      editingCefr = false;
      draftCefr = null;
      await persistFrenchState("已保存 CEFR 进度并同步 Private Gist");
    });
    els.summaryCard.querySelectorAll("[data-fr-cefr-filter]").forEach((card) => {
      card.addEventListener("click", () => {
        const key = card.dataset.frCefrFilter;
        selectedCefrFilter = selectedCefrFilter === key ? "ALL" : key;
        notesViewMode = "topics";
        renderSummaryCard(agg);
        renderNotesView(agg);
        if (selectedCefrFilter !== "ALL") {
          els.notesView?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    });
    els.summaryCard.querySelectorAll("[data-cefr-slider]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const key = slider.dataset.cefrSlider;
        const val = Math.max(0, Math.min(100, Number(slider.value) || 0));
        if (!draftCefr) draftCefr = { ...getEffectiveCefrProgress(agg) };
        draftCefr[key] = val;
        const valEl = els.summaryCard.querySelector(`[data-cefr-val="${key}"]`);
        const barEl = els.summaryCard.querySelector(`[data-cefr-bar="${key}"]`);
        if (valEl) valEl.textContent = `${val}%`;
        if (barEl) barEl.style.width = `${val}%`;
        const gPct = computeGlobalB2Percent(draftCefr);
        const gPctEl = document.getElementById("fr-b2-global-pct");
        const gBarEl = document.getElementById("fr-b2-global-bar");
        if (gPctEl) gPctEl.textContent = `${gPct}%`;
        if (gBarEl) gBarEl.style.width = `${gPct}%`;
      });
    });
  }

  function getActiveQuizQuestions(agg) {
    if (quizMode === "random") {
      if (randomQuizQuestions.length === 0 && agg.cards.length > 0) {
        randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      }
      return randomQuizQuestions;
    }
    if (quizMode === "retry") {
      return retryQuizQuestions;
    }
    return agg.quizItems;
  }

  function renderPracticeView(agg) {
    if (!els.practiceView) return;
    if (agg.notesNewest.length === 0) {
      els.practiceView.innerHTML = "";
      return;
    }

    const qSearch = searchQuery.trim().toLowerCase();
    const baseQuestions = getActiveQuizQuestions(agg);
    const questions = qSearch
      ? baseQuestions.filter((item) =>
          `${item.section} ${item.promptText} ${item.hintText} ${item.displayAnswer}`.toLowerCase().includes(qSearch)
        )
      : baseQuestions;

    const checkedIds = Object.keys(quizResults);
    const correctCount = checkedIds.filter((id) => quizResults[id]?.status === "exact").length;
    const wrongItems = baseQuestions.filter((q) => {
      const st = quizResults[q.id]?.status;
      return st === "wrong" || st === "accent_hint";
    });
    const lastHist = state.practice.quizHistory[0];

    const accentButtonsHtml = ACCENT_CHARS.map(
      (ch) => `<button class="fr-accent-key" type="button" data-fr-accent="${escapeHtml(ch)}" title="插入 ${escapeHtml(ch)}">${escapeHtml(ch)}</button>`
    ).join("");

    const questionsHtml = questions.length
      ? questions
          .map((item, idx) => {
            const val = quizAnswers[item.id] ?? "";
            const res = quizResults[item.id];
            let feedbackHtml = "";
            let rowCls = "";
            if (res) {
              if (res.status === "exact") {
                rowCls = "is-correct";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-correct">
                    <span>✅ 完全正确！参考：<code>${escapeHtml(item.displayAnswer)}</code></span>
                  </div>
                `;
              } else if (res.status === "accent_hint") {
                rowCls = "is-warn";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-warn">
                    <span>⚠️ 拼写基本正确，注意法语重音/连字：<code>${escapeHtml(res.matched || item.displayAnswer)}</code></span>
                  </div>
                `;
              } else if (res.status === "empty") {
                rowCls = "is-wrong";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-wrong">
                    <span>请先作答，或点击查看参考答案：<code>${escapeHtml(item.displayAnswer)}</code></span>
                  </div>
                `;
              } else {
                rowCls = "is-wrong";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-wrong">
                    <span>❌ 参考答案：<code>${escapeHtml(item.displayAnswer)}</code></span>
                  </div>
                `;
              }
            }

            return `
              <div class="fr-quiz-card ${rowCls}" data-quiz-card="${escapeHtml(item.id)}">
                <div class="fr-quiz-q-head">
                  <div class="fr-quiz-q-tags">
                    <span class="fr-quiz-num">#${idx + 1}</span>
                    <span class="badge badge-p2">${escapeHtml(item.badge)}</span>
                    <span class="feed-source-tag">${escapeHtml(item.section)}</span>
                  </div>
                </div>
                <div class="fr-quiz-prompt">
                  <strong>${escapeHtml(item.promptText)}</strong>
                  ${item.hintText ? `<span class="muted-text" style="margin-left:6px;">（${escapeHtml(item.hintText)}）</span>` : ""}
                </div>
                <div class="fr-quiz-input-row">
                  <input
                    class="input fr-quiz-input"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    data-quiz-input="${escapeHtml(item.id)}"
                    value="${escapeHtml(val)}"
                    placeholder="输入法语答案（可用上方字母栏插入重音符号）..."
                  />
                  <button class="btn btn-secondary btn-sm" type="button" data-quiz-check="${escapeHtml(item.id)}">检查</button>
                </div>
                ${feedbackHtml}
              </div>
            `;
          })
          .join("")
      : `<div class="notice-banner" style="margin-bottom:0;">当前模式下暂无题目，可在完整笔记中添加自检题目或语法表格。</div>`;

    els.practiceView.innerHTML = `
      <section class="card" style="margin-bottom:0;">
        <div class="card-header" style="margin-bottom:10px;">
          <div>
            <h3>✍️ 互动自检刷题（自动提取自 .md 笔记）</h3>
            <p class="muted-text">支持重音符号一键输入、智能忽略大小写与撇号格式，并提示重音遗漏。</p>
          </div>
          <div class="toolbar-actions">
            ${lastHist ? `<span class="badge badge-neutral">最近：${escapeHtml(lastHist.date)} · ${lastHist.correct}/${lastHist.total}</span>` : ""}
            ${checkedIds.length > 0 ? `<span class="badge ${correctCount === baseQuestions.length ? "badge-success" : "badge-p2"}">当前得分 ${correctCount} / ${baseQuestions.length}</span>` : ""}
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:12px;">
          <div class="chip-group">
            <button class="chip ${quizMode === "md" ? "active" : ""}" type="button" data-fr-qmode="md">📝 考前自检 (${agg.quizItems.length} 题)</button>
            <button class="chip ${quizMode === "random" ? "active" : ""}" type="button" data-fr-qmode="random">🎲 表格随机抽考 (5 题)</button>
            ${wrongItems.length > 0 || quizMode === "retry" ? `<button class="chip ${quizMode === "retry" ? "active" : ""}" type="button" data-fr-qmode="retry">🔁 重练错题 (${quizMode === "retry" ? retryQuizQuestions.length : wrongItems.length})</button>` : ""}
          </div>
          <div class="toolbar-actions">
            ${quizMode === "random" ? `<button id="btn-fr-reroll-quiz" class="btn btn-secondary btn-sm" type="button">换一批 5 题</button>` : ""}
            <button id="btn-fr-reset-quiz" class="btn btn-ghost btn-sm" type="button">清空重填</button>
            <button id="btn-fr-grade-all" class="btn btn-primary btn-sm" type="button">提交全部批改</button>
          </div>
        </div>

        <div class="fr-accent-bar" id="fr-accent-bar">
          <span class="fr-accent-label">快捷重音：</span>
          ${accentButtonsHtml}
        </div>

        <div class="fr-quiz-list">
          ${questionsHtml}
        </div>
      </section>
    `;
  }

  function renderCardsView(agg) {
    if (!els.cardsView) return;
    if (agg.notesNewest.length === 0) {
      els.cardsView.innerHTML = "";
      return;
    }

    const skillGroups = new Map();
    for (const c of agg.cards) {
      if (!skillGroups.has(c.skillKey)) {
        skillGroups.set(c.skillKey, { key: c.skillKey, label: c.skillLabel, count: 0 });
      }
      skillGroups.get(c.skillKey).count += 1;
    }

    const weakSet = new Set(state.practice.weakCards);
    const masteredSet = new Set(state.practice.masteredCards);
    const q = searchQuery.trim().toLowerCase();

    const filteredCards = agg.cards.filter((c) => {
      if (cardSkillFilter !== "all" && c.skillKey !== cardSkillFilter) return false;
      if (cardWeakOnly && masteredSet.has(c.id)) return false;
      if (q && !`${c.skillLabel} ${c.section} ${c.frontTitle} ${c.backAnswer}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (cardIndex >= filteredCards.length) cardIndex = 0;
    if (cardIndex < 0) cardIndex = 0;
    const current = filteredCards[cardIndex] || null;
    const masteredTotal = agg.cards.filter((c) => masteredSet.has(c.id)).length;
    const weakTotal = agg.cards.filter((c) => weakSet.has(c.id)).length;
    const pendingTotal = agg.cards.length - masteredTotal;

    const filterChips = [
      `<button class="chip ${cardSkillFilter === "all" ? "active" : ""}" type="button" data-fr-card-skill="all">全部 (${agg.cards.length})</button>`,
      ...Array.from(skillGroups.values()).map(
        (g) =>
          `<button class="chip ${cardSkillFilter === g.key ? "active" : ""}" type="button" data-fr-card-skill="${escapeHtml(g.key)}">${escapeHtml(g.label)} (${g.count})</button>`
      )
    ].join("");

    let stageHtml = "";
    if (!current) {
      stageHtml = `
        <div class="notice-banner" style="margin-bottom:0;">
          ${cardWeakOnly ? "🎉 当前筛选范围内所有卡片都已掌握！可以取消「只看未掌握 / 薄弱」继续全量复习。" : "没有匹配的翻翻卡。"}
        </div>
      `;
    } else {
      const isMastered = masteredSet.has(current.id);
      const isWeak = weakSet.has(current.id);
      const statusBadge = isMastered
        ? `<span class="badge badge-success">✅ 已掌握</span>`
        : isWeak
          ? `<span class="badge badge-warn">🔁 薄弱强化中</span>`
          : `<span class="badge badge-neutral">🆕 待复习</span>`;

      stageHtml = `
        <div class="fr-card-stage">
          <div class="fr-card-meta-bar">
            <span class="muted-text">第 ${cardIndex + 1} / ${filteredCards.length} 张 · ${escapeHtml(current.skillLabel)}</span>
            ${statusBadge}
          </div>

          <div class="fr-flashcard ${isCardFlipped ? "is-flipped" : ""}" id="fr-flashcard" tabindex="0" role="button" aria-label="点击翻面查看答案">
            <div class="fr-flashcard-inner">
              <div class="fr-flashcard-face fr-flashcard-front">
                <div class="fr-fc-badge-row">
                  <span class="feed-source-tag">${escapeHtml(current.section)}</span>
                </div>
                <div class="fr-fc-main-text">${escapeHtml(current.frontTitle)}</div>
                <div class="fr-fc-sub-text">${escapeHtml(current.frontSub)}</div>
                <div class="fr-fc-hint">点击卡片或按 Space 翻面查看法语答案</div>
              </div>

              <div class="fr-flashcard-face fr-flashcard-back">
                <div class="fr-fc-badge-row">
                  <span class="badge badge-p2">参考答案</span>
                </div>
                <div class="fr-fc-answer-text">${escapeHtml(current.backAnswer)}</div>
                ${current.backNote ? `<div class="fr-fc-sub-text">${escapeHtml(current.backNote)}</div>` : ""}
                <div class="fr-fc-hint">再次点击可翻回正面</div>
              </div>
            </div>
          </div>

          <div class="fr-card-controls">
            <button class="btn btn-secondary" type="button" data-fr-card-nav="-1">← 上一张</button>
            <div class="fr-card-mastery-btns">
              <button class="btn btn-secondary" type="button" data-fr-card-mark="weak" data-fr-card-id="${escapeHtml(current.id)}">🔁 再练一次</button>
              <button class="btn btn-primary" type="button" data-fr-card-mark="mastered" data-fr-card-id="${escapeHtml(current.id)}">✅ 已掌握</button>
            </div>
            <button class="btn btn-secondary" type="button" data-fr-card-nav="1">下一张 →</button>
          </div>
        </div>
      `;
    }

    els.cardsView.innerHTML = `
      <section class="card" style="margin-bottom:0;">
        <div class="card-header" style="margin-bottom:10px;">
          <div>
            <h3>🃏 主动回忆翻翻卡（从 .md 变位表与对比表自动生成）</h3>
            <p class="muted-text">已掌握 ${masteredTotal} / ${agg.cards.length} 张 · 薄弱标记 ${weakTotal} 张 · 快捷键：Space 翻面，←/→ 切卡</p>
          </div>
          <div class="toolbar-actions">
            <button class="chip ${cardWeakOnly ? "active" : ""}" type="button" id="btn-fr-weak-only">🔥 只看未掌握 / 薄弱 (${pendingTotal})</button>
          </div>
        </div>

        <div class="chip-group" style="margin-bottom:14px;">
          ${filterChips}
        </div>

        ${stageHtml}
      </section>
    `;
  }

  function renderNotesView(agg) {
    if (!els.notesView) return;
    if (agg.notesNewest.length === 0) {
      els.notesView.innerHTML = "";
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const allTopics = buildOrganizedTopics(agg.notesNewest);
    const dedupedPitfalls = dedupePitfalls(agg.pitfalls);
    const dedupedAnchors = dedupeAnchors(agg.anchors);

    const modeBarHtml = `
      <div class="fr-notes-mode-bar">
        <div class="fr-notes-segmented" role="tablist" aria-label="笔记整理视图">
          <button type="button" class="chip ${notesViewMode === "topics" ? "active" : ""}" data-fr-notes-mode="topics">🧭 专题速查 (${allTopics.length})</button>
          <button type="button" class="chip ${notesViewMode === "pitfalls" ? "active" : ""}" data-fr-notes-mode="pitfalls">⚠️ 避坑总表 (${dedupedPitfalls.length})</button>
          <button type="button" class="chip ${notesViewMode === "raw" ? "active" : ""}" data-fr-notes-mode="raw">📂 原始文档 (${agg.notesNewest.length})</button>
        </div>
        <button id="btn-fr-cloze-toggle" class="btn ${clozeMode ? "btn-primary" : "btn-secondary"} btn-sm" type="button">${clozeMode ? "👁️ 退出遮挡" : "🙈 遮挡背诵"}</button>
      </div>
      ${clozeMode ? `<div class="notice-banner" style="margin-bottom:12px;">🙈 已开启遮挡背诵模式：表格关键格与高频词尾已模糊遮挡，<strong>点击任意模糊色块即可揭晓</strong>。</div>` : ""}
    `;

    let bodyHtml = "";

    if (notesViewMode === "topics") {
      const catCounts = {};
      for (const t of allTopics) {
        if (selectedCefrFilter !== "ALL" && t.latest.cefrLevel !== selectedCefrFilter) continue;
        catCounts[t.latest.category] = (catCounts[t.latest.category] || 0) + 1;
      }
      const filteredTopics = allTopics.filter((t) => {
        if (selectedCefrFilter !== "ALL" && t.latest.cefrLevel !== selectedCefrFilter) return false;
        if (selectedTopicCat !== "all" && t.latest.category !== selectedTopicCat) return false;
        if (q) {
          const hay = `${t.latest.title} ${t.latest.markdown} ${t.latest.cefrLevel} ${t.history.map((h) => h.markdown).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const catChips = [
        `<button type="button" class="chip ${selectedTopicCat === "all" ? "active" : ""}" data-fr-topic-cat="all">全部 (${Object.values(catCounts).reduce((a, b) => a + b, 0)})</button>`,
        ...Object.values(TOPIC_CATEGORIES)
          .filter((c) => catCounts[c.key] > 0)
          .map(
            (c) =>
              `<button type="button" class="chip ${selectedTopicCat === c.key ? "active" : ""}" data-fr-topic-cat="${c.key}">${c.label} (${catCounts[c.key]})</button>`
          )
      ].join("");

      const cefrBadge = selectedCefrFilter !== "ALL"
        ? `<button type="button" class="chip active" id="btn-fr-clear-cefr-filter">${selectedCefrFilter} 等级 ×</button>`
        : "";

      const allCollapsed = filteredTopics.length > 0 && filteredTopics.every((t) => collapsedTopicKeys.has(t.key));
      const topicsListHtml = filteredTopics.length
        ? filteredTopics.map((t) => {
            const isCol = collapsedTopicKeys.has(t.key);
            const catMeta = TOPIC_CATEGORIES[t.latest.category] || TOPIC_CATEGORIES.other;
            const mergedCount = 1 + t.history.length;
            const historyHtml = t.history.length
              ? `
                <details class="fr-topic-history">
                  <summary>📜 展开 ${t.history.length} 条历史复习版本</summary>
                  ${t.history.map((h) => `
                    <div class="fr-topic-hist-item">
                      <div class="fr-topic-hist-meta">
                        <strong>${escapeHtml(h.date)}</strong> · <span>${escapeHtml(h.noteTitle)}</span>
                      </div>
                      <article class="fr-md-content ${clozeMode ? "is-cloze-active" : ""}">${renderMarkdownHtml(h.markdown)}</article>
                    </div>
                  `).join("")}
                </details>
              `
              : "";
            return `
              <div class="fr-topic-card ${isCol ? "is-collapsed" : ""}">
                <div class="fr-topic-head" data-fr-topic-toggle="${escapeHtml(t.key)}" role="button" tabindex="0">
                  <div class="fr-topic-title-wrap">
                    <span class="fr-topic-caret">${isCol ? "▸" : "▾"}</span>
                    <strong class="fr-topic-title">${escapeHtml(t.latest.title)}</strong>
                    <div class="fr-topic-badges">
                      <span class="badge badge-p2">${escapeHtml(t.latest.cefrLevel)}</span>
                      <span class="badge badge-neutral">${escapeHtml(catMeta.label)}</span>
                      ${mergedCount > 1 ? `<span class="badge badge-success">合并 ${mergedCount} 次复习</span>` : ""}
                      <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(t.latest.date)}</span>
                    </div>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" data-fr-edit="${escapeHtml(t.latest.noteId)}" title="编辑原笔记">✏️</button>
                </div>
                ${isCol ? "" : `<div class="fr-topic-body"><article class="fr-md-content ${clozeMode ? "is-cloze-active" : ""}">${renderMarkdownHtml(t.latest.markdown)}</article>${historyHtml}</div>`}
              </div>
            `;
          }).join("")
        : `<p class="muted-text" style="margin:12px 0;">当前筛选条件下暂无专题笔记，可点击上方「全部等级」或切换「📂 原始文档」。</p>`;

      bodyHtml = `
        <div class="toolbar" style="margin-bottom:10px;">
          <div class="chip-group">${catChips}${cefrBadge}</div>
          ${filteredTopics.length ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-fr-toggle-all-topics">${allCollapsed ? "全部展开" : "全部收起"}</button>` : ""}
        </div>
        <div class="fr-topic-list">${topicsListHtml}</div>
      `;
    } else if (notesViewMode === "pitfalls") {
      const pfFiltered = q
        ? dedupedPitfalls.filter((p) => `${p.section} ${p.textMd}`.toLowerCase().includes(q))
        : dedupedPitfalls;
      const anFiltered = q
        ? dedupedAnchors.filter((a) => `${a.section} ${a.headline} ${a.detailMd}`.toLowerCase().includes(q))
        : dedupedAnchors;

      const pfHtml = pfFiltered.length
        ? pfFiltered.map((p) => `
            <div class="fr-pitfall-item">
              <div class="fr-pitfall-meta">
                <span class="badge badge-warn">${escapeHtml(cleanSectionTitle(p.section) || "易错点")}</span>
                <span class="muted-text" style="font-size:0.72rem;">${escapeHtml(p.date || "")}</span>
              </div>
              <div class="fr-md-content ${clozeMode ? "is-cloze-active" : ""}">${renderInlineMd(p.textMd)}</div>
            </div>
          `).join("")
        : `<p class="muted-text">暂未从笔记中提取到避坑清单。</p>`;

      const anHtml = anFiltered.length
        ? `
          <h3 class="fr-sheet-subtitle">💡 核心记忆锚点速查（${anFiltered.length} 条）</h3>
          <div class="fr-pitfall-sheet">
            ${anFiltered.map((a) => `
              <div class="fr-anchor-item">
                <div class="fr-pitfall-meta">
                  <span class="badge badge-p2">${escapeHtml(cleanSectionTitle(a.section) || "记忆锚点")}</span>
                  <span class="muted-text" style="font-size:0.72rem;">${escapeHtml(a.date || "")}</span>
                </div>
                <strong style="display:block;margin-bottom:3px;font-size:0.9rem;">${escapeHtml(a.headline)}</strong>
                ${a.detailMd && a.detailMd !== a.headline ? `<div class="fr-md-content muted-text ${clozeMode ? "is-cloze-active" : ""}">${renderMarkdownHtml(a.detailMd)}</div>` : ""}
              </div>
            `).join("")}
          </div>
        `
        : "";

      const savedVocabHtml = kiosqueVocab.length
        ? `
          <h3 class="fr-sheet-subtitle">⭐ 收藏的听力 / 报刊生词（${kiosqueVocab.length}）</h3>
          <div class="fr-saved-vocab-grid">
            ${kiosqueVocab.map((v) => `
              <span class="fr-saved-vocab-chip">
                <strong>${escapeHtml(v.fr)}</strong>
                <span class="muted-text">${escapeHtml(v.zh)}</span>
                <button type="button" class="fr-vocab-del-btn" data-fr-remove-vocab="${escapeHtml(v.fr)}" title="移除">×</button>
              </span>
            `).join("")}
          </div>
        `
        : "";

      bodyHtml = `
        <h3 class="fr-sheet-subtitle">⚠️ 个人避坑总表（自动去重汇总，考前必看）</h3>
        <div class="fr-pitfall-sheet">${pfHtml}</div>
        ${anHtml}
        ${savedVocabHtml}
      `;
    } else {
      const visibleNotes = q
        ? agg.notesNewest.filter((n) => `${n.title} ${n.markdown} ${n.date}`.toLowerCase().includes(q))
        : agg.notesNewest;
      if (!visibleNotes.some((n) => n.id === selectedNoteId)) {
        selectedNoteId = visibleNotes[0]?.id || "";
      }
      const activeNote = visibleNotes.find((n) => n.id === selectedNoteId) || visibleNotes[0];
      const chipsHtml = visibleNotes
        .map(
          (n) =>
            `<button class="chip ${activeNote?.id === n.id ? "active" : ""}" data-fr-select="${escapeHtml(n.id)}" type="button">${escapeHtml(n.date)} · ${escapeHtml(n.title)}</button>`
        )
        .join("");

      bodyHtml = activeNote
        ? `
          <div class="toolbar">
            <div class="chip-group">${chipsHtml}</div>
            <div class="toolbar-actions">
              <button class="btn btn-secondary btn-sm" data-fr-edit="${escapeHtml(activeNote.id)}" type="button">✏️ 编辑</button>
              <button class="btn btn-ghost btn-sm" data-fr-download="${escapeHtml(activeNote.id)}" type="button">⬇ 导出 .md</button>
              <button class="btn btn-danger-ghost btn-sm" data-fr-delete="${escapeHtml(activeNote.id)}" type="button">删除</button>
            </div>
          </div>
          <article class="fr-md-content ${clozeMode ? "is-cloze-active" : ""}">${renderMarkdownHtml(activeNote.markdown)}</article>
        `
        : `<p class="muted-text">没有匹配的学习总结。</p>`;
    }

    els.notesView.innerHTML = `<section class="card" style="margin-bottom:0;">${modeBarHtml}${bodyHtml}</section>`;
  }

  function render() {
    const connected = isGitHubConnected();
    const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);

    renderOverviewCard(agg);

    if (!els.lockedCard || !els.mainContent) return;
    els.lockedCard.classList.toggle("hidden", connected);
    els.mainContent.classList.toggle("hidden", !connected);
    if (!connected) return;

    renderSummaryCard(agg);
    renderNotesView(agg);
  }

  function openEditor(noteId = "") {
    if (!isGitHubConnected()) {
      showToast("请先连接右上角 GitHub Token，法语笔记将私密保存于 Private Gist", true);
      onOpenSettings?.();
      return;
    }
    const existing = noteId ? state.notes.find((n) => n.id === noteId) : null;
    editingNoteId = existing ? existing.id : "";
    if (els.modalTitleHeader) {
      els.modalTitleHeader.textContent = existing ? "编辑法语学习总结" : "导入 / 新增法语总结（.md）";
    }
    if (els.titleInput) els.titleInput.value = existing?.title || "";
    if (els.dateInput) els.dateInput.value = existing?.date || new Date().toISOString().slice(0, 10);
    if (els.markdownInput) els.markdownInput.value = existing?.markdown || "";
    if (els.fileInput) els.fileInput.value = "";
    if (els.modalUrlInput) els.modalUrlInput.value = "";
    els.modal?.classList.remove("hidden");
  }

  function closeEditor() {
    els.modal?.classList.add("hidden");
    editingNoteId = "";
  }

  async function ingestMarkdownFile(file) {
    if (!file) return;
    const text = await file.text();
    const meta = extractMetaFromMarkdown(text);
    const baseName = file.name.replace(/\.(md|markdown|txt)$/i, "");
    if (els.markdownInput) els.markdownInput.value = text;
    if (els.titleInput && !els.titleInput.value.trim()) {
      els.titleInput.value = meta.title || baseName;
    }
    if (els.dateInput && meta.date) {
      els.dateInput.value = meta.date;
    }
    showToast(`已读取文件「${file.name}」，点击保存即可同步到云端`);
  }

  async function quickUploadMarkdownFiles(fileList) {
    if (!isGitHubConnected()) {
      showToast("请先连接右上角 GitHub Token，上传的 .md 笔记将私密同步至 Private Gist", true);
      onOpenSettings?.();
      return;
    }
    const files = Array.from(fileList || []).filter((f) => f && f.size >= 0);
    if (files.length === 0) return;

    let addedCount = 0;
    let updatedCount = 0;
    let lastNote = null;

    for (const file of files) {
      const markdown = (await file.text()).trim();
      if (!markdown) continue;
      const meta = extractMetaFromMarkdown(markdown);
      const baseName = file.name.replace(/\.(md|markdown|txt)$/i, "");
      const title = meta.title || baseName || "法语阶段学习总结";
      const date = meta.date || new Date().toISOString().slice(0, 10);
      const fileName = file.name;

      const existing = state.notes.find(
        (n) => n && n.date === date && (n.title === title || (n.fileName && n.fileName === fileName))
      );
      if (existing) {
        existing.title = title;
        existing.date = date;
        existing.fileName = fileName;
        existing.markdown = markdown;
        existing.updatedAt = Date.now();
        updatedCount += 1;
        lastNote = existing;
      } else {
        const newNote = {
          id: `fr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          date,
          fileName,
          markdown,
          updatedAt: Date.now()
        };
        state.notes.unshift(newNote);
        addedCount += 1;
        lastNote = newNote;
      }
    }

    if (!lastNote) {
      showToast("所选 .md 文件内容为空", true);
      return;
    }

    selectedNoteId = lastNote.id;
    randomQuizQuestions = [];
    const parsed = parseFrenchNote(lastNote);
    const summaryAction = [
      addedCount ? `新增 ${addedCount} 份` : "",
      updatedCount ? `覆盖更新 ${updatedCount} 份` : ""
    ]
      .filter(Boolean)
      .join("、");
    await persistFrenchState(
      `已${summaryAction}并同步 GitHub Private Gist（解析 ${parsed.skills.length} 项技能 · ${parsed.cards.length} 张翻翻卡 · ${parsed.quizItems.length} 道自检题）`
    );
  }

  function setUrlStatus(msg = "", type = "") {
    if (!els.urlStatus) return;
    if (!msg) {
      els.urlStatus.classList.add("hidden");
      els.urlStatus.textContent = "";
      return;
    }
    els.urlStatus.textContent = msg;
    els.urlStatus.classList.remove("hidden", "warn", "err");
    if (type) els.urlStatus.classList.add(type);
  }

  async function importUrlViaCloudFallback(cleanUrl) {
    setUrlStatus("☁️ 浏览器直连超时或未完整渲染，已自动切换 GitHub Actions 私密云端抓取（约 25~60 秒）…");
    state.updatedAt = Date.now();
    await savePrivateFrenchNotes({
      ...state,
      pendingImportUrl: cleanUrl,
      lastImportStatus: null
    });
    const triggeredAt = Date.now() - 10000;
    await triggerWorkflow("import-french-link.yml");

    for (let i = 0; i < 36; i += 1) {
      await new Promise((r) => setTimeout(r, 5000));
      const runs = await listWorkflowRuns("import-french-link.yml");
      const latest = runs[0];
      if (!latest) continue;
      const createdMs = Date.parse(latest.created_at || "");
      if (Number.isFinite(createdMs) && createdMs < triggeredAt) continue;

      if (latest.status === "completed") {
        invalidateSyncGistCache();
        const remote = await pullPrivateFrenchNotes({ force: true });
        if (remote) {
          state = {
            notes: Array.isArray(remote.notes) ? remote.notes.filter((n) => n && n.markdown) : state.notes,
            practice: normalizePractice(remote.practice || state.practice),
            updatedAt: Number(remote.updatedAt || Date.now())
          };
          saveLocalState();
          const st = remote.lastImportStatus;
          if (st && st.ok) {
            selectedNoteId = st.noteId || state.notes[0]?.id || "";
            randomQuizQuestions = [];
            render();
            const targetNote = state.notes.find((n) => n.id === selectedNoteId) || state.notes[0];
            const parsed = targetNote ? parseFrenchNote(targetNote) : { skills: [], cards: [], quizItems: [] };
            setUrlStatus("");
            showToast(
              `☁️ 云端抓取成功并已同步（解析 ${parsed.skills.length} 项技能 · ${parsed.cards.length} 张翻翻卡 · ${parsed.quizItems.length} 道自检题）`
            );
            return true;
          }
          const errMsg = st?.message || "云端未能提取到有效正文，请确认该分享链接可公开访问。";
          setUrlStatus(errMsg, "err");
          showToast(errMsg, true);
          return false;
        }
        break;
      }
      const elapsed = (i + 1) * 5;
      setUrlStatus(`☁️ GitHub 云端正在抓取渲染 Gemini 分享页（已等待 ${elapsed}s）…`);
    }
    setUrlStatus("云端抓取耗时较长，请稍后刷新页面查看结果。", "warn");
    showToast("云端仍在处理，请稍后刷新页面查看", true);
    return false;
  }

  async function quickImportFromUrl(rawInput) {
    if (!isGitHubConnected()) {
      showToast("请先连接右上角 GitHub Token，导入的笔记将私密同步至 Private Gist", true);
      onOpenSettings?.();
      return;
    }
    const cleanUrl = extractUrlFromInput(rawInput);
    if (!cleanUrl) {
      showToast("请粘贴包含 https:// 的 Gemini 分享链接或 .md 链接", true);
      els.quickUrlInput?.focus();
      return;
    }
    const origText = els.quickUrlBtn?.textContent || "🔗 抓取链接导入";
    if (els.quickUrlBtn) {
      els.quickUrlBtn.disabled = true;
      els.quickUrlBtn.textContent = "⏳ 抓取中…";
    }
    setUrlStatus("⏳ 正在解析 Gemini 分享链接（页面渲染通常需要 15~30 秒，请勿关闭页面）…");
    try {
      const { markdown, sourceUrl } = await fetchMarkdownFromShareUrl(cleanUrl);
      const meta = extractMetaFromMarkdown(markdown);
      const title = meta.title || "法语阶段学习总结";
      const date = meta.date || new Date().toISOString().slice(0, 10);
      const existing = state.notes.find(
        (n) => n && ((n.sourceUrl && n.sourceUrl === sourceUrl) || (n.date === date && n.title === title))
      );
      let targetNote;
      let actionLabel = "新增";
      if (existing) {
        existing.title = title;
        existing.date = date;
        existing.markdown = markdown;
        existing.sourceUrl = sourceUrl;
        existing.updatedAt = Date.now();
        targetNote = existing;
        actionLabel = "更新";
      } else {
        targetNote = {
          id: `fr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          date,
          sourceUrl,
          markdown,
          updatedAt: Date.now()
        };
        state.notes.unshift(targetNote);
      }
      selectedNoteId = targetNote.id;
      randomQuizQuestions = [];
      const parsed = parseFrenchNote(targetNote);
      if (els.quickUrlInput) els.quickUrlInput.value = "";
      setUrlStatus("");
      await persistFrenchState(
        `已从链接${actionLabel}并同步 Private Gist（解析 ${parsed.skills.length} 项技能 · ${parsed.cards.length} 张翻翻卡 · ${parsed.quizItems.length} 道自检题）`
      );
    } catch {
      try {
        const ok = await importUrlViaCloudFallback(cleanUrl);
        if (ok && els.quickUrlInput) els.quickUrlInput.value = "";
      } catch (cloudErr) {
        const msg = cloudErr?.message || "云端抓取触发失败，请改用「粘贴 Markdown / 上传 .md」导入";
        setUrlStatus(msg, "err");
        showToast(msg, true);
      }
    } finally {
      if (els.quickUrlBtn) {
        els.quickUrlBtn.disabled = false;
        els.quickUrlBtn.textContent = origText;
      }
    }
  }

  async function modalImportFromUrl(rawUrl) {
    const cleanUrl = String(rawUrl || "").trim();
    if (!cleanUrl) {
      showToast("请先粘贴 Gemini 分享链接或 .md 链接", true);
      els.modalUrlInput?.focus();
      return;
    }
    const origText = els.modalUrlBtn?.textContent || "🔗 从链接抓取";
    if (els.modalUrlBtn) {
      els.modalUrlBtn.disabled = true;
      els.modalUrlBtn.textContent = "⏳ 抓取中…";
    }
    try {
      const { markdown } = await fetchMarkdownFromShareUrl(cleanUrl);
      const meta = extractMetaFromMarkdown(markdown);
      if (els.markdownInput) els.markdownInput.value = markdown;
      if (els.titleInput && !els.titleInput.value.trim() && meta.title) {
        els.titleInput.value = meta.title;
      }
      if (els.dateInput && meta.date) {
        els.dateInput.value = meta.date;
      }
      showToast("已从链接抓取 Markdown 正文，确认后点击保存即可同步");
    } catch (err) {
      showToast(err.message || "抓取链接失败", true);
    } finally {
      if (els.modalUrlBtn) {
        els.modalUrlBtn.disabled = false;
        els.modalUrlBtn.textContent = origText;
      }
    }
  }

  els.unlockBtn?.addEventListener("click", () => onOpenSettings?.());
  els.uploadBtn?.addEventListener("click", () => openEditor());
  els.pasteBtn?.addEventListener("click", () => openEditor());
  els.quickUploadBtn?.addEventListener("click", () => els.quickFileInput?.click());
  els.quickUrlBtn?.addEventListener("click", () => quickImportFromUrl(els.quickUrlInput?.value));
  els.quickUrlInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      quickImportFromUrl(els.quickUrlInput?.value);
    }
  });
  els.modalUrlBtn?.addEventListener("click", () => modalImportFromUrl(els.modalUrlInput?.value));
  els.modalUrlInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      modalImportFromUrl(els.modalUrlInput?.value);
    }
  });
  els.quickFileInput?.addEventListener("change", async (e) => {
    const files = e.target.files;
    if (files?.length) {
      await quickUploadMarkdownFiles(files);
    }
    e.target.value = "";
  });
  els.quickDropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.quickDropzone.classList.add("is-dragover");
  });
  els.quickDropzone?.addEventListener("dragleave", () => {
    els.quickDropzone.classList.remove("is-dragover");
  });
  els.quickDropzone?.addEventListener("drop", async (e) => {
    e.preventDefault();
    els.quickDropzone.classList.remove("is-dragover");
    const files = e.dataTransfer?.files;
    if (files?.length) {
      await quickUploadMarkdownFiles(files);
    }
  });
  els.modalCloseBtn?.addEventListener("click", closeEditor);
  els.modalCancelBtn?.addEventListener("click", closeEditor);
  els.modal?.addEventListener("click", (e) => {
    if (e.target === els.modal) closeEditor();
  });

  els.chooseFileBtn?.addEventListener("click", () => els.fileInput?.click());
  els.fileInput?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) ingestMarkdownFile(file);
  });

  els.dropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.dropzone.classList.add("is-dragover");
  });
  els.dropzone?.addEventListener("dragleave", () => {
    els.dropzone.classList.remove("is-dragover");
  });
  els.dropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) ingestMarkdownFile(file);
  });

  els.modalSaveBtn?.addEventListener("click", async () => {
    let markdown = (els.markdownInput?.value || "").trim();
    if (!markdown) {
      showToast("请先上传 .md 文件或粘贴 Markdown 笔记内容", true);
      els.markdownInput?.focus();
      return;
    }
    const onlyUrl = extractUrlFromInput(markdown);
    if (onlyUrl && markdown.length <= onlyUrl.length + 12 && /^https?:\/\//i.test(onlyUrl)) {
      const origSave = els.modalSaveBtn.textContent;
      els.modalSaveBtn.disabled = true;
      els.modalSaveBtn.textContent = "⏳ 正在抓取链接…";
      try {
        const fetched = await fetchMarkdownFromShareUrl(onlyUrl);
        markdown = fetched.markdown;
        if (els.markdownInput) els.markdownInput.value = markdown;
      } catch (err) {
        showToast(err.message || "未能从该链接抓取正文，可改用主页「🔗 抓取链接导入」走云端通道", true);
        return;
      } finally {
        els.modalSaveBtn.disabled = false;
        els.modalSaveBtn.textContent = origSave;
      }
    }
    const meta = extractMetaFromMarkdown(markdown);
    const title = (els.titleInput?.value || "").trim() || meta.title || "法语阶段学习总结";
    const date = (els.dateInput?.value || "").trim() || meta.date || new Date().toISOString().slice(0, 10);

    if (editingNoteId) {
      const target = state.notes.find((n) => n.id === editingNoteId);
      if (target) {
        target.title = title;
        target.date = date;
        target.markdown = markdown;
        target.updatedAt = Date.now();
        selectedNoteId = target.id;
      }
      randomQuizQuestions = [];
      closeEditor();
      await persistFrenchState("已更新法语学习总结并同步至 Private Gist");
      return;
    }

    const newNote = {
      id: `fr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      date,
      markdown,
      updatedAt: Date.now()
    };
    state.notes.unshift(newNote);
    selectedNoteId = newNote.id;
    randomQuizQuestions = [];
    closeEditor();
    await persistFrenchState("已保存新的法语学习总结并同步至 Private Gist");
  });

  els.subtabs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-fr-subtab]");
    if (!btn) return;
    activeSubView = btn.dataset.frSubtab;
    render();
  });

  els.searchInput?.addEventListener("input", () => {
    searchQuery = els.searchInput.value;
    cardIndex = 0;
    render();
  });

  // Interactive Quiz event handlers
  els.practiceView?.addEventListener("focusin", (e) => {
    const input = e.target.closest("[data-quiz-input]");
    if (input) activeQuizInput = input;
  });

  els.practiceView?.addEventListener("input", (e) => {
    const input = e.target.closest("[data-quiz-input]");
    if (!input) return;
    quizAnswers[input.dataset.quizInput] = input.value;
  });

  els.practiceView?.addEventListener("keydown", (e) => {
    const input = e.target.closest("[data-quiz-input]");
    if (!input || e.key !== "Enter") return;
    e.preventDefault();
    const qId = input.dataset.quizInput;
    const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
    const questions = getActiveQuizQuestions(agg);
    const item = questions.find((q) => q.id === qId);
    if (!item) return;
    quizAnswers[qId] = input.value;
    quizResults[qId] = gradeFrenchAnswer(input.value, item.expectedAnswers);
    renderPracticeView(agg);
    const allInputs = Array.from(els.practiceView.querySelectorAll("[data-quiz-input]"));
    const curPos = allInputs.findIndex((el) => el.dataset.quizInput === qId);
    const nextInput = allInputs[curPos + 1] || allInputs[curPos];
    if (nextInput) {
      nextInput.focus();
      activeQuizInput = nextInput;
    }
  });

  els.practiceView?.addEventListener("mousedown", (e) => {
    const accBtn = e.target.closest("[data-fr-accent]");
    if (accBtn) {
      e.preventDefault();
    }
  });

  els.practiceView?.addEventListener("click", async (e) => {
    const accBtn = e.target.closest("[data-fr-accent]");
    if (accBtn) {
      const ch = accBtn.dataset.frAccent || "";
      const targetInput =
        activeQuizInput && document.body.contains(activeQuizInput)
          ? activeQuizInput
          : els.practiceView.querySelector("[data-quiz-input]");
      if (!targetInput) return;
      const start = targetInput.selectionStart ?? targetInput.value.length;
      const end = targetInput.selectionEnd ?? targetInput.value.length;
      const val = targetInput.value;
      targetInput.value = val.slice(0, start) + ch + val.slice(end);
      targetInput.focus();
      const pos = start + ch.length;
      targetInput.setSelectionRange(pos, pos);
      quizAnswers[targetInput.dataset.quizInput] = targetInput.value;
      activeQuizInput = targetInput;
      return;
    }

    const modeBtn = e.target.closest("[data-fr-qmode]");
    if (modeBtn) {
      const nextMode = modeBtn.dataset.frQmode;
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      if (nextMode === "retry") {
        const current = getActiveQuizQuestions(agg);
        retryQuizQuestions = current.filter((q) => {
          const st = quizResults[q.id]?.status;
          return st === "wrong" || st === "accent_hint";
        });
        if (retryQuizQuestions.length === 0) {
          showToast("当前没有需要重练的错题");
          return;
        }
        quizAnswers = {};
        quizResults = {};
      }
      quizMode = nextMode;
      if (quizMode === "random" && randomQuizQuestions.length === 0) {
        randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      }
      renderPracticeView(agg);
      return;
    }

    if (e.target.closest("#btn-fr-reroll-quiz")) {
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      quizAnswers = {};
      quizResults = {};
      renderPracticeView(agg);
      return;
    }

    if (e.target.closest("#btn-fr-reset-quiz")) {
      quizAnswers = {};
      quizResults = {};
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      renderPracticeView(agg);
      return;
    }

    const checkBtn = e.target.closest("[data-quiz-check]");
    if (checkBtn) {
      const qId = checkBtn.dataset.quizCheck;
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      const item = getActiveQuizQuestions(agg).find((q) => q.id === qId);
      if (!item) return;
      const inputEl = els.practiceView.querySelector(`[data-quiz-input="${CSS.escape(qId)}"]`);
      const val = inputEl ? inputEl.value : quizAnswers[qId] || "";
      quizAnswers[qId] = val;
      quizResults[qId] = gradeFrenchAnswer(val, item.expectedAnswers);
      renderPracticeView(agg);
      return;
    }

    if (e.target.closest("#btn-fr-grade-all")) {
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      const questions = getActiveQuizQuestions(agg);
      if (questions.length === 0) return;

      let exactCount = 0;
      const weakSet = new Set(state.practice.weakCards);
      const masteredSet = new Set(state.practice.masteredCards);

      for (const q of questions) {
        const inputEl = els.practiceView.querySelector(`[data-quiz-input="${CSS.escape(q.id)}"]`);
        const val = inputEl ? inputEl.value : quizAnswers[q.id] || "";
        quizAnswers[q.id] = val;
        const res = gradeFrenchAnswer(val, q.expectedAnswers);
        quizResults[q.id] = res;
        if (res.status === "exact") {
          exactCount += 1;
        } else if (q.cardId) {
          weakSet.add(q.cardId);
          masteredSet.delete(q.cardId);
        }
      }

      state.practice.weakCards = Array.from(weakSet);
      state.practice.masteredCards = Array.from(masteredSet);
      state.practice.quizHistory.unshift({
        date: new Date().toISOString().slice(0, 10),
        mode: quizMode,
        correct: exactCount,
        total: questions.length,
        ts: Date.now()
      });
      state.practice.quizHistory = state.practice.quizHistory.slice(0, 30);

      await persistFrenchState(
        `本次批改完成：${exactCount} / ${questions.length} 正确${
          exactCount === questions.length ? "，太棒了！" : "，可点击「重练错题」巩固"
        }`
      );
    }
  });

  // Flashcards event handlers
  els.cardsView?.addEventListener("click", async (e) => {
    const skillBtn = e.target.closest("[data-fr-card-skill]");
    if (skillBtn) {
      cardSkillFilter = skillBtn.dataset.frCardSkill || "all";
      cardIndex = 0;
      isCardFlipped = false;
      renderCardsView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }

    if (e.target.closest("#btn-fr-weak-only")) {
      cardWeakOnly = !cardWeakOnly;
      cardIndex = 0;
      isCardFlipped = false;
      renderCardsView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }

    const navBtn = e.target.closest("[data-fr-card-nav]");
    if (navBtn) {
      const delta = Number(navBtn.dataset.frCardNav || 0);
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      const masteredSet = new Set(state.practice.masteredCards);
      const q = searchQuery.trim().toLowerCase();
      const total = agg.cards.filter((c) => {
        if (cardSkillFilter !== "all" && c.skillKey !== cardSkillFilter) return false;
        if (cardWeakOnly && masteredSet.has(c.id)) return false;
        if (q && !`${c.skillLabel} ${c.section} ${c.frontTitle} ${c.backAnswer}`.toLowerCase().includes(q)) return false;
        return true;
      }).length;
      if (total > 0) {
        cardIndex = (cardIndex + delta + total) % total;
        isCardFlipped = false;
      }
      renderCardsView(agg);
      return;
    }

    const markBtn = e.target.closest("[data-fr-card-mark]");
    if (markBtn) {
      const cardId = markBtn.dataset.frCardId;
      const mode = markBtn.dataset.frCardMark;
      const weakSet = new Set(state.practice.weakCards);
      const masteredSet = new Set(state.practice.masteredCards);
      if (mode === "mastered") {
        masteredSet.add(cardId);
        weakSet.delete(cardId);
      } else {
        weakSet.add(cardId);
        masteredSet.delete(cardId);
      }
      state.practice.weakCards = Array.from(weakSet);
      state.practice.masteredCards = Array.from(masteredSet);
      cardIndex += 1;
      isCardFlipped = false;
      await persistFrenchState(mode === "mastered" ? "✅ 已标记掌握" : "🔁 已加入薄弱强化");
      return;
    }

    const flashcard = e.target.closest("#fr-flashcard");
    if (flashcard) {
      isCardFlipped = !isCardFlipped;
      flashcard.classList.toggle("is-flipped", isCardFlipped);
    }
  });

  // Keyboard shortcuts for Flashcards view
  document.addEventListener("keydown", (e) => {
    const viewPanel = document.getElementById("view-french");
    if (!viewPanel || !viewPanel.classList.contains("active")) return;
    if (activeSubView !== "cards") return;
    if (els.modal && !els.modal.classList.contains("hidden")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (e.code === "Space") {
      const cardEl = document.getElementById("fr-flashcard");
      if (!cardEl) return;
      e.preventDefault();
      isCardFlipped = !isCardFlipped;
      cardEl.classList.toggle("is-flipped", isCardFlipped);
    } else if (e.key === "ArrowRight") {
      els.cardsView?.querySelector('[data-fr-card-nav="1"]')?.click();
    } else if (e.key === "ArrowLeft") {
      els.cardsView?.querySelector('[data-fr-card-nav="-1"]')?.click();
    }
  });

  els.notesView?.addEventListener("click", async (e) => {
    const rmVocab = e.target.closest("[data-fr-remove-vocab]");
    if (rmVocab) {
      const targetFr = String(rmVocab.dataset.frRemoveVocab || "").toLowerCase();
      kiosqueVocab = kiosqueVocab.filter((v) => String(v.fr || "").toLowerCase() !== targetFr);
      try {
        localStorage.setItem(KIOSQUE_VOCAB_KEY, JSON.stringify(kiosqueVocab));
      } catch {
        // ignore
      }
      renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      const ep = getActiveListeningEpisode();
      if (ep) updateListeningVocabRow(ep, activeCueIndex);
      return;
    }

    const modeBtn = e.target.closest("[data-fr-notes-mode]");
    if (modeBtn) {
      notesViewMode = modeBtn.dataset.frNotesMode || "topics";
      renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }
    const catBtn = e.target.closest("[data-fr-topic-cat]");
    if (catBtn) {
      selectedTopicCat = catBtn.dataset.frTopicCat || "all";
      renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }
    if (e.target.closest("#btn-fr-clear-cefr-filter")) {
      selectedCefrFilter = "ALL";
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      renderSummaryCard(agg);
      renderNotesView(agg);
      return;
    }
    if (e.target.closest("#btn-fr-toggle-all-topics")) {
      const agg = aggregateFrenchNotes(state.notes, kiosqueVocab);
      const topics = buildOrganizedTopics(agg.notesNewest).filter((t) => {
        if (selectedCefrFilter !== "ALL" && t.latest.cefrLevel !== selectedCefrFilter) return false;
        if (selectedTopicCat !== "all" && t.latest.category !== selectedTopicCat) return false;
        return true;
      });
      const allCol = topics.length > 0 && topics.every((t) => collapsedTopicKeys.has(t.key));
      for (const t of topics) {
        if (allCol) collapsedTopicKeys.delete(t.key);
        else collapsedTopicKeys.add(t.key);
      }
      renderNotesView(agg);
      return;
    }
    if (e.target.closest("#btn-fr-cloze-toggle")) {
      clozeMode = !clozeMode;
      renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }

    // Cloze blur click-to-reveal
    if (clozeMode) {
      const revealTarget = e.target.closest(".fr-table td:not(:first-child), .fr-code-hl, .fr-quiz-answer code");
      if (revealTarget) {
        revealTarget.classList.toggle("is-revealed");
        return;
      }
    }

    const editBtn = e.target.closest("[data-fr-edit]");
    if (editBtn) {
      e.stopPropagation();
      openEditor(editBtn.dataset.frEdit);
      return;
    }

    const toggleTopic = e.target.closest("[data-fr-topic-toggle]");
    if (toggleTopic) {
      const key = toggleTopic.dataset.frTopicToggle;
      if (collapsedTopicKeys.has(key)) collapsedTopicKeys.delete(key);
      else collapsedTopicKeys.add(key);
      renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
      return;
    }

    const sel = e.target.closest("[data-fr-select]");
    if (sel) {
      selectedNoteId = sel.dataset.frSelect;
      render();
      return;
    }
    const dlBtn = e.target.closest("[data-fr-download]");
    if (dlBtn) {
      const note = state.notes.find((n) => n.id === dlBtn.dataset.frDownload);
      if (!note) return;
      const blob = new Blob([note.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${note.date || "french"}-${note.title.slice(0, 24)}.md`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    const delBtn = e.target.closest("[data-fr-delete]");
    if (delBtn) {
      const id = delBtn.dataset.frDelete;
      const note = state.notes.find((n) => n.id === id);
      if (!note) return;
      if (!window.confirm(`确定删除法语总结「${note.title}」吗？`)) return;
      state.notes = state.notes.filter((n) => n.id !== id);
      if (selectedNoteId === id) selectedNoteId = "";
      randomQuizQuestions = [];
      await persistFrenchState("已删除该条法语笔记并同步 Private Gist");
    }
  });

  // ---------- Daily Slow French News Listening ----------
  let listeningEpisodes = [];
  let listeningFilter = "all"; // "all" | "FR" | "CA"
  let activeListenId = "";
  let listenAudio = null;
  const LISTEN_COLLAPSED_KEY = "daily_hub_fr_listen_collapsed_v1";
  const BEGINNER_MODE_KEY = "daily_hub_fr_beginner_v1";
  let beginnerMode = (() => {
    try {
      return localStorage.getItem(BEGINNER_MODE_KEY) !== "0";
    } catch {
      return true;
    }
  })();
  let listenSpeed = beginnerMode ? 0.85 : 1.0;
  let shadowPauseTimer = null;
  let isShadowPausing = false;
  let lastShadowPausedCueIdx = -1;
  let transcriptMode = "bilingual"; // "bilingual" | "fr" | "hidden"
  let lastTextMode = "bilingual";
  let autoFollowTranscript = true;
  let transcriptOffsetSec = 0;
  let revealedZhIndices = new Set();
  let activeCueIndex = -1;
  let userScrollPauseUntil = 0;
  let loopActiveCue = false;

  function clearShadowPause() {
    if (shadowPauseTimer) {
      clearTimeout(shadowPauseTimer);
      shadowPauseTimer = null;
    }
    isShadowPausing = false;
    document.querySelectorAll(".fr-cue.is-shadow-pausing").forEach((el) => el.classList.remove("is-shadow-pausing"));
  }

  function buildVocabRowHtml(ep, cueIdx) {
    const cues = Array.isArray(ep?.transcript) ? ep.transcript : [];
    const hasPerCue = cues.some((c) => Array.isArray(c?.vocab) && c.vocab.length > 0);
    let label = "📖 本期核心词";
    let items = [];
    const seen = new Set();

    const TRIVIAL_VOCAB = new Set(["sommes", "etaient", "avaient", "serait", "aurait", "pouvait", "devait", "faisait", "americaines", "americains", "americain", "americaine"]);
    const addUnique = (arr, limit) => {
      for (const v of arr || []) {
        if (items.length >= limit) break;
        const k = String(v?.fr || "").toLowerCase();
        const norm = k.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (!k || seen.has(norm) || TRIVIAL_VOCAB.has(norm) || !v?.zh) continue;
        seen.add(norm);
        items.push(v);
      }
    };

    if (hasPerCue && cueIdx >= 0) {
      label = "✨ 本句生词";
      addUnique(cues[cueIdx]?.vocab, 6);
      if (items.length < 4) addUnique(cues[cueIdx + 1]?.vocab, 6);
      if (items.length < 4) addUnique(cues[cueIdx - 1]?.vocab, 6);
    }
    if (!items.length) {
      label = "📖 本期核心词";
      addUnique(ep?.vocab, 10);
      if (items.length < 10 && hasPerCue) {
        for (const c of cues) {
          if (items.length >= 10) break;
          addUnique(c?.vocab, 10);
        }
      }
    }
    if (!items.length) return "";

    const vocabSet = new Set(kiosqueVocab.map((v) => String(v.fr || "").toLowerCase()));
    const pills = items
      .map((v) => {
        const saved = vocabSet.has(String(v.fr || "").toLowerCase());
        return `<button type="button" class="fr-listen-vocab-pill ${saved ? "saved" : ""}" data-fr-listen-vocab-fr="${escapeHtml(v.fr)}" data-fr-listen-vocab-zh="${escapeHtml(v.zh)}" title="点击收藏生词">${saved ? "✓ " : "+ "}<strong>${escapeHtml(v.fr)}</strong> <span>${escapeHtml(v.zh)}</span></button>`;
      })
      .join("");
    return `<span class="fr-vocab-label">${label}</span>${pills}`;
  }

  function updateListeningVocabRow(ep, cueIdx) {
    const row = document.getElementById("fr-listen-vocab-row");
    if (!row || !ep) return;
    row.innerHTML = buildVocabRowHtml(ep, cueIdx);
  }
  let listenCollapsed = (() => {
    try {
      return localStorage.getItem(LISTEN_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  })();

  function setListenCollapsed(val) {
    listenCollapsed = Boolean(val);
    try {
      localStorage.setItem(LISTEN_COLLAPSED_KEY, listenCollapsed ? "1" : "0");
    } catch {
      // ignore
    }
    activeCueIndex = -1;
    renderListeningCard();
    if (listenAudio) {
      syncActiveTranscriptCue(listenAudio.currentTime || 0, { forceScroll: true });
    }
  }

  function updateCollapsedTicker(cue, isPlaying) {
    const viewport = document.getElementById("fr-listen-ticker-viewport");
    const textEl = document.getElementById("fr-listen-ticker-text");
    if (!viewport || !textEl) return;

    if (transcriptMode === "hidden") {
      textEl.classList.remove("is-scrolling", "is-paused");
      textEl.style.removeProperty("--ticker-shift");
      textEl.innerHTML = `<span class="fr-ticker-zh">🙈 盲听模式（点击右侧切换字幕）</span>`;
      return;
    }
    if (!cue || !cue.fr) {
      textEl.classList.remove("is-scrolling", "is-paused");
      textEl.style.removeProperty("--ticker-shift");
      const ep = getActiveListeningEpisode();
      textEl.innerHTML = `<span class="fr-ticker-fr">${escapeHtml(ep?.title_zh || ep?.title || "点击播放开始收听")}</span>`;
      return;
    }

    const showZh = transcriptMode === "bilingual" && cue.zh;
    textEl.innerHTML = showZh
      ? `<span class="fr-ticker-fr">${escapeHtml(cue.fr)}</span> <span class="fr-ticker-sep">·</span> <span class="fr-ticker-zh">${escapeHtml(cue.zh)}</span>`
      : `<span class="fr-ticker-fr">${escapeHtml(cue.fr)}</span>`;

    textEl.classList.remove("is-scrolling", "is-paused");
    textEl.style.removeProperty("--ticker-shift");

    requestAnimationFrame(() => {
      if (!document.body.contains(textEl) || !document.body.contains(viewport)) return;
      const overflow = textEl.scrollWidth - viewport.clientWidth;
      if (overflow > 8) {
        const cueDur = Math.max(3, (Number(cue.end || 0) - Number(cue.start || 0)) / (listenSpeed || 1));
        textEl.style.setProperty("--ticker-shift", `-${overflow + 16}px`);
        textEl.style.setProperty("--ticker-dur", `${Math.max(3.5, Math.min(16, cueDur * 0.85)).toFixed(1)}s`);
        void textEl.offsetWidth;
        textEl.classList.add("is-scrolling");
        if (!isPlaying) textEl.classList.add("is-paused");
      }
    });
  }

  function fmtAudioTime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return "00:00";
    const m = Math.floor(n / 60);
    const s = Math.floor(n % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function getActiveListeningEpisode() {
    if (!listeningEpisodes.length) return null;
    return listeningEpisodes.find((x) => x.id === activeListenId) || listeningEpisodes[0];
  }

  function syncActiveTranscriptCue(currentSec, { forceScroll = false } = {}) {
    const ep = getActiveListeningEpisode();
    const cues = Array.isArray(ep?.transcript) ? ep.transcript : [];
    const body = document.getElementById("fr-transcript-body");
    const tickerText = document.getElementById("fr-listen-ticker-text");
    if (!cues.length || (!body && !tickerText)) return;
    if (!forceScroll && listenAudio && listenAudio.dataset.epId !== ep.id) return;

    const adj = Number(currentSec || 0) + transcriptOffsetSec;
    let found = -1;
    for (let i = 0; i < cues.length; i += 1) {
      const c = cues[i];
      if (adj >= Number(c.start || 0) && adj < Number(c.end || 0)) {
        found = i;
        break;
      }
      if (adj >= Number(c.start || 0)) found = i;
    }
    if (!forceScroll && found === activeCueIndex) return;
    activeCueIndex = found;

    if (body && transcriptMode !== "hidden") {
      const rows = body.querySelectorAll(".fr-cue");
      rows.forEach((row, idx) => row.classList.toggle("is-active", idx === found));
      const canScroll = autoFollowTranscript && (forceScroll || Date.now() >= userScrollPauseUntil);
      if (canScroll && found >= 0 && rows[found]) {
        const target = rows[found];
        const bodyRect = body.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const relTop = targetRect.top - bodyRect.top + body.scrollTop;
        const nextTop = Math.max(0, relTop - body.clientHeight * 0.32);
        body.scrollTo({ top: nextTop, behavior: forceScroll ? "auto" : "smooth" });
      }
    }
    if (tickerText) {
      updateCollapsedTicker(cues[Math.max(0, found)], Boolean(listenAudio && !listenAudio.paused));
    }
    updateListeningVocabRow(ep, found);
  }

  function saveKiosqueVocabItem(fr, zh) {
    if (!fr || !zh) return false;
    const cleanFr = String(fr).trim();
    const cleanZh = String(zh).trim();
    if (!cleanFr || !cleanZh) return false;
    const list = loadKiosqueVocabLocal();
    if (list.some((v) => String(v.fr || "").toLowerCase() === cleanFr.toLowerCase())) {
      showToast(`「${cleanFr}」已在你的法语生词卡中`);
      return false;
    }
    list.unshift({ fr: cleanFr, zh: cleanZh, source: "听力", savedAt: Date.now() });
    try {
      localStorage.setItem(KIOSQUE_VOCAB_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
    kiosqueVocab = list;
    const activeEp = getActiveListeningEpisode();
    if (activeEp) updateListeningVocabRow(activeEp, activeCueIndex);
    renderNotesView(aggregateFrenchNotes(state.notes, kiosqueVocab));
    showToast(`⭐ 已收藏生词：${cleanFr} — ${cleanZh}`);
    return true;
  }

  function renderListeningCard() {
    const host = document.getElementById("french-listening-card");
    if (!host) return;
    if (!listeningEpisodes.length) {
      host.innerHTML = `
        <div class="card-header" style="margin-bottom:0;">
          <div>
            <h2>🎧 每日法语慢速听力 · RFI & Radio-Canada</h2>
            <p class="muted-text">每日早晚自动拉取最新一期 10 分钟慢速法语新闻，下次日报更新后即可直接收听。</p>
          </div>
        </div>
      `;
      return;
    }

    const filtered = listeningFilter === "all"
      ? listeningEpisodes
      : listeningEpisodes.filter((ep) => ep.region === listeningFilter);
    const pool = filtered.length ? filtered : listeningEpisodes;
    if (!pool.some((ep) => ep.id === activeListenId)) {
      activeListenId = pool[0].id;
    }
    const active = pool.find((ep) => ep.id === activeListenId) || pool[0];
    const isPlaying = Boolean(listenAudio && !listenAudio.paused && listenAudio.dataset.epId === active.id);
    const curSec = listenAudio && listenAudio.dataset.epId === active.id ? listenAudio.currentTime || 0 : 0;
    const durSec = listenAudio && listenAudio.dataset.epId === active.id && Number.isFinite(listenAudio.duration) ? listenAudio.duration : 0;
    const pct = durSec > 0 ? Math.min(100, (curSec / durSec) * 100) : 0;

    host.classList.toggle("is-collapsed", listenCollapsed);
    if (listenCollapsed) {
      const cues = Array.isArray(active.transcript) ? active.transcript : [];
      const modeLabel = transcriptMode === "bilingual" ? "双语" : transcriptMode === "fr" ? "法语" : "盲听";
      host.innerHTML = `
        <div class="fr-listen-mini-top">
          <div class="fr-listen-mini-info">
            <span class="fr-listen-mini-badge">🎧</span>
            <span class="fr-listen-mini-title" title="${escapeHtml(active.title)}">${escapeHtml(active.title_zh || active.title)}</span>
            <span class="fr-listen-mini-time">
              <span id="fr-listen-time-cur">${fmtAudioTime(curSec)}</span> / <span id="fr-listen-time-dur">${durSec > 0 ? fmtAudioTime(durSec) : active.duration || "00:00"}</span>
            </span>
          </div>
          <div class="fr-listen-mini-controls">
            <button type="button" class="btn btn-ghost btn-sm" data-fr-listen-skip="-10" title="后退 10 秒">-10s</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-fr-listen-toggle" aria-label="播放或暂停">${isPlaying ? "⏸" : "▶"}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-fr-listen-skip="10" title="前进 10 秒">+10s</button>
            <button type="button" class="btn btn-ghost btn-sm" data-fr-listen-speed-cycle="1" title="切换倍速">${listenSpeed}x</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-fr-listen-expand" title="展开完整听力板块">▾ 展开</button>
          </div>
        </div>
        <div class="fr-listen-ticker ${isPlaying ? "is-playing" : ""}">
          <span class="fr-ticker-dot" aria-hidden="true"></span>
          <div id="fr-listen-ticker-viewport" class="fr-listen-ticker-viewport">
            <span id="fr-listen-ticker-text" class="fr-listen-ticker-text"></span>
          </div>
          <button type="button" class="fr-cue-peek-btn" data-fr-tr-mode-cycle="1" title="切换字幕模式">${modeLabel}</button>
        </div>
      `;
      const initialCue = cues.length > 0 ? cues[Math.max(0, activeCueIndex)] : null;
      updateCollapsedTicker(initialCue, isPlaying);
      return;
    }

    const vocabRowInner = buildVocabRowHtml(active, activeCueIndex);

    const cues = Array.isArray(active.transcript) ? active.transcript : [];
    let transcriptHtml = "";
    if (cues.length > 0) {
      const cuesListHtml = transcriptMode === "hidden"
        ? `<div class="muted-text fr-tr-hidden-note">已开启盲听模式，点击上方「仅法语」或「双语」展开实时文本。</div>`
        : `<div id="fr-transcript-body" class="fr-transcript-body ${beginnerMode ? "is-beginner" : ""}">${cues.map((c, idx) => {
            const showZh = transcriptMode === "bilingual" || revealedZhIndices.has(idx);
            const isAct = idx === activeCueIndex;
            const peekBtn = transcriptMode === "fr" && c.zh
              ? `<button type="button" class="fr-cue-peek-btn" data-fr-cue-peek="${idx}" title="查看 / 隐藏本句译文">${revealedZhIndices.has(idx) ? "隐" : "译"}</button>`
              : "";
            return `
              <div class="fr-cue ${isAct ? "is-active" : ""}" data-fr-cue-idx="${idx}" data-fr-cue-start="${c.start}">
                <span class="fr-cue-time">${fmtAudioTime(c.start)}</span>
                <div class="fr-cue-content">
                  <div class="fr-cue-fr-row">
                    <span class="fr-cue-fr">${escapeHtml(c.fr)}</span>
                    ${peekBtn}
                  </div>
                  ${showZh && c.zh ? `<div class="fr-cue-zh">${escapeHtml(c.zh)}</div>` : ""}
                </div>
              </div>
            `;
          }).join("")}</div>`;

      transcriptHtml = `
        <div class="fr-transcript-panel">
          <div class="fr-transcript-head">
            <div class="fr-tr-title-group">
              <strong>📜 实时同步文本</strong>
              <span class="muted-text">共 ${cues.length} 段${active.transcript_aligned ? " · 🎯 音频对齐" : ""} · 点击任意句子跳转</span>
            </div>
            <div class="fr-tr-controls">
              <div class="chip-group">
                <button type="button" class="chip ${transcriptMode !== "hidden" ? "active" : ""}" id="btn-fr-tr-lang" title="点击在双语 / 仅法语之间切换">${(transcriptMode === "hidden" ? lastTextMode : transcriptMode) === "bilingual" ? "双语" : "仅法语"}</button>
                <button type="button" class="chip ${transcriptMode === "hidden" ? "active" : ""}" id="btn-fr-tr-blind" title="开启 / 关闭盲听模式">盲听</button>
              </div>
              <div class="fr-tr-util-btns">
                <button type="button" class="btn btn-ghost btn-sm ${beginnerMode ? "is-on" : ""}" id="btn-fr-tr-beginner" title="初学者模式：更宽松的短句换行、0.85x 慢速与句末停顿 1s 跟读">🐣 初学者</button>
                <button type="button" class="btn btn-ghost btn-sm ${loopActiveCue ? "is-on" : ""}" id="btn-fr-tr-loop" title="单句循环复读当前短句">🔁 复读</button>
                <button type="button" class="btn btn-ghost btn-sm ${autoFollowTranscript ? "is-on" : ""}" id="btn-fr-tr-follow" title="播放时自动滚动跟随">${autoFollowTranscript ? "🎯 跟随中" : "🎯 跟随关"}</button>
              </div>
            </div>
          </div>
          ${cuesListHtml}
        </div>
      `;
    } else if (active.page_url) {
      transcriptHtml = `<div class="fr-tr-empty-note muted-text">本期暂无站内同步文本，可点击右上角「📖 原文与练习 ↗」查看官方逐字稿（下期更新将自动抓取）。</div>`;
    }

    const epListHtml = pool
      .slice(0, 6)
      .map((ep) => {
        const isAct = ep.id === active.id;
        return `
          <button type="button" class="fr-listen-ep-item ${isAct ? "active" : ""}" data-fr-listen-ep="${escapeHtml(ep.id)}">
            <span class="fr-listen-ep-region">${ep.region === "CA" ? "🇨🇦" : "🇫🇷"}</span>
            <span class="fr-listen-ep-main">
              <strong>${escapeHtml(ep.title_zh || ep.title)}</strong>
              <span class="muted-text">${escapeHtml(ep.show)} · ${escapeHtml(ep.published_label || "")}${ep.duration ? ` · ${escapeHtml(ep.duration)}` : ""}${ep.transcript?.length ? " · 含字幕" : ""}</span>
            </span>
          </button>
        `;
      })
      .join("");

    const speedBtns = [0.75, 0.85, 1, 1.15]
      .map((sp) => `<button type="button" class="speed-btn ${listenSpeed === sp ? "active" : ""}" data-fr-listen-speed="${sp}">${sp}x</button>`)
      .join("");

    host.innerHTML = `
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <h2>🎧 每日法语慢速听力</h2>
          <p class="muted-text">RFI <em>Journal en français facile</em>（慢速 10 分钟 · 实时双语文本） · Radio-Canada 魁北克原声</p>
        </div>
        <div class="chip-group">
          <button type="button" class="chip ${listeningFilter === "all" ? "active" : ""}" data-fr-listen-filter="all">全部</button>
          <button type="button" class="chip ${listeningFilter === "FR" ? "active" : ""}" data-fr-listen-filter="FR">🇫🇷 法国慢速</button>
          <button type="button" class="chip ${listeningFilter === "CA" ? "active" : ""}" data-fr-listen-filter="CA">🇨🇦 魁北克原声</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-fr-listen-collapse" title="收起为单行滚动字幕条">▴ 收起</button>
        </div>
      </div>

      <div class="fr-listen-player">
        <div class="fr-listen-meta-row">
          <span class="feed-source-tag">${escapeHtml(active.show)}</span>
          ${active.level ? `<span class="muted-text">${escapeHtml(active.level)}</span>` : ""}
          ${active.duration ? `<span class="muted-text">· ${escapeHtml(active.duration)}</span>` : ""}
          ${active.page_url ? `<a href="${escapeHtml(active.page_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-link btn-sm" style="margin-left:auto;">📖 原文与练习 ↗</a>` : ""}
        </div>
        <h3 class="fr-listen-title">${escapeHtml(active.title)}</h3>
        ${active.title_zh && active.title_zh !== active.title ? `<p class="fr-listen-title-zh">${escapeHtml(active.title_zh)}</p>` : ""}
        ${active.summary ? `<p class="muted-text fr-listen-summary">${escapeHtml(active.summary)}</p>` : ""}

        <div class="fr-listen-seek-row">
          <span id="fr-listen-time-cur" class="time-label">${fmtAudioTime(curSec)}</span>
          <input id="fr-listen-seek" class="seek-slider" type="range" min="0" max="100" value="${pct.toFixed(1)}" aria-label="法语听力进度" />
          <span id="fr-listen-time-dur" class="time-label">${durSec > 0 ? fmtAudioTime(durSec) : active.duration || "00:00"}</span>
        </div>

        <div class="fr-listen-controls">
          <div class="toolbar-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-fr-listen-skip="-10">⏪ -10s</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-fr-listen-toggle">${isPlaying ? "⏸ 暂停" : "▶ 播放听力"}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-fr-listen-skip="10">⏩ +10s</button>
          </div>
          <div class="speed-group">${speedBtns}</div>
        </div>
        <div id="fr-listen-vocab-row" class="fr-listen-vocab-row">${vocabRowInner}</div>
        ${transcriptHtml}
      </div>

      <div class="fr-listen-ep-list">${epListHtml}</div>
    `;
  }

  function bindListeningAudio() {
    listenAudio = document.getElementById("fr-listen-audio");
    if (!listenAudio) return;

    const podAudio = document.getElementById("podcast-audio");
    podAudio?.addEventListener("play", () => {
      if (listenAudio && !listenAudio.paused) listenAudio.pause();
    });

    listenAudio.addEventListener("play", () => {
      if (podAudio && !podAudio.paused) podAudio.pause();
      const btn = document.getElementById("btn-fr-listen-toggle");
      if (btn) btn.textContent = listenCollapsed ? "⏸" : "⏸ 暂停";
      document.querySelector(".fr-listen-ticker")?.classList.add("is-playing");
      document.getElementById("fr-listen-ticker-text")?.classList.remove("is-paused");
    });
    listenAudio.addEventListener("pause", () => {
      const btn = document.getElementById("btn-fr-listen-toggle");
      if (isShadowPausing) {
        if (btn) btn.textContent = listenCollapsed ? "🗣" : "🗣 停顿跟读…";
        return;
      }
      if (btn) btn.textContent = listenCollapsed ? "▶" : "▶ 播放听力";
      document.querySelector(".fr-listen-ticker")?.classList.remove("is-playing");
      document.getElementById("fr-listen-ticker-text")?.classList.add("is-paused");
    });
    listenAudio.addEventListener("ended", () => {
      clearShadowPause();
      lastShadowPausedCueIdx = -1;
    });
    listenAudio.addEventListener("timeupdate", () => {
      const curEl = document.getElementById("fr-listen-time-cur");
      const durEl = document.getElementById("fr-listen-time-dur");
      const seekEl = document.getElementById("fr-listen-seek");
      if (curEl) curEl.textContent = fmtAudioTime(listenAudio.currentTime);
      if (durEl && Number.isFinite(listenAudio.duration)) durEl.textContent = fmtAudioTime(listenAudio.duration);
      if (seekEl && Number.isFinite(listenAudio.duration) && listenAudio.duration > 0) {
        seekEl.value = String((listenAudio.currentTime / listenAudio.duration) * 100);
      }
      if (loopActiveCue && !listenAudio.paused && activeCueIndex >= 0) {
        const ep = getActiveListeningEpisode();
        const cue = ep?.transcript?.[activeCueIndex];
        if (cue) {
          const cueStart = Math.max(0, Number(cue.start || 0) - transcriptOffsetSec);
          const cueEnd = Number(cue.end || 0) - transcriptOffsetSec;
          if (cueEnd > cueStart + 0.4 && listenAudio.currentTime >= cueEnd - 0.15) {
            listenAudio.currentTime = cueStart;
            return;
          }
        }
      }
      if (beginnerMode && !loopActiveCue && !listenAudio.paused && !isShadowPausing && activeCueIndex >= 0) {
        const ep = getActiveListeningEpisode();
        const cues = Array.isArray(ep?.transcript) ? ep.transcript : [];
        const cue = cues[activeCueIndex];
        if (cue && activeCueIndex < cues.length - 1 && lastShadowPausedCueIdx !== activeCueIndex) {
          const cueEnd = Number(cue.end || 0) - transcriptOffsetSec;
          if (cueEnd > 0.5 && listenAudio.currentTime >= cueEnd - 0.08) {
            lastShadowPausedCueIdx = activeCueIndex;
            isShadowPausing = true;
            const curRow = document.querySelector(`.fr-cue[data-fr-cue-idx="${activeCueIndex}"]`);
            curRow?.classList.add("is-shadow-pausing");
            listenAudio.pause();
            shadowPauseTimer = setTimeout(() => {
              if (!isShadowPausing) return;
              isShadowPausing = false;
              shadowPauseTimer = null;
              curRow?.classList.remove("is-shadow-pausing");
              listenAudio?.play().catch(() => {});
            }, 1000);
            return;
          }
        }
      }
      syncActiveTranscriptCue(listenAudio.currentTime);
    });

    const host = document.getElementById("french-listening-card");
    host?.addEventListener(
      "wheel",
      (e) => {
        if (e.target.closest("#fr-transcript-body")) {
          userScrollPauseUntil = Date.now() + 4500;
        }
      },
      { passive: true }
    );
    host?.addEventListener(
      "touchstart",
      (e) => {
        if (e.target.closest("#fr-transcript-body")) {
          userScrollPauseUntil = Date.now() + 4500;
        }
      },
      { passive: true }
    );
    host?.addEventListener("input", (e) => {
      if (e.target.id === "fr-listen-seek" && listenAudio && Number.isFinite(listenAudio.duration)) {
        listenAudio.currentTime = (Number(e.target.value) / 100) * listenAudio.duration;
        syncActiveTranscriptCue(listenAudio.currentTime);
      }
    });
    host?.addEventListener("click", (e) => {
      if (e.target.closest("#btn-fr-listen-collapse")) {
        setListenCollapsed(true);
        return;
      }
      if (e.target.closest("#btn-fr-listen-expand")) {
        setListenCollapsed(false);
        return;
      }
      if (e.target.closest("[data-fr-listen-speed-cycle]")) {
        const speeds = [0.75, 0.85, 1, 1.15];
        const idx = speeds.indexOf(listenSpeed);
        listenSpeed = speeds[(idx + 1) % speeds.length];
        if (listenAudio) listenAudio.playbackRate = listenSpeed;
        renderListeningCard();
        return;
      }
      if (e.target.closest("[data-fr-tr-mode-cycle]")) {
        const modes = ["bilingual", "fr", "hidden"];
        const idx = modes.indexOf(transcriptMode);
        transcriptMode = modes[(idx + 1) % modes.length];
        activeCueIndex = -1;
        renderListeningCard();
        if (listenAudio) syncActiveTranscriptCue(listenAudio.currentTime, { forceScroll: true });
        return;
      }
      const peekBtn = e.target.closest("[data-fr-cue-peek]");
      if (peekBtn) {
        const idx = Number(peekBtn.dataset.frCuePeek);
        if (revealedZhIndices.has(idx)) revealedZhIndices.delete(idx);
        else revealedZhIndices.add(idx);
        renderListeningCard();
        return;
      }
      if (e.target.closest("#btn-fr-tr-lang")) {
        if (transcriptMode === "hidden") {
          transcriptMode = lastTextMode;
        } else {
          transcriptMode = transcriptMode === "bilingual" ? "fr" : "bilingual";
          lastTextMode = transcriptMode;
        }
        renderListeningCard();
        return;
      }
      if (e.target.closest("#btn-fr-tr-blind")) {
        if (transcriptMode === "hidden") {
          transcriptMode = lastTextMode;
        } else {
          lastTextMode = transcriptMode;
          transcriptMode = "hidden";
        }
        renderListeningCard();
        return;
      }
      const modeBtn = e.target.closest("[data-fr-tr-mode]");
      if (modeBtn) {
        transcriptMode = modeBtn.dataset.frTrMode || "bilingual";
        renderListeningCard();
        return;
      }
      const offsetBtn = e.target.closest("[data-fr-tr-offset]");
      if (offsetBtn) {
        const delta = Number(offsetBtn.dataset.frTrOffset || 0);
        transcriptOffsetSec = Math.max(-30, Math.min(30, transcriptOffsetSec + delta));
        activeCueIndex = -1;
        renderListeningCard();
        if (listenAudio) syncActiveTranscriptCue(listenAudio.currentTime);
        return;
      }
      if (e.target.closest("#btn-fr-tr-beginner")) {
        beginnerMode = !beginnerMode;
        clearShadowPause();
        lastShadowPausedCueIdx = -1;
        listenSpeed = beginnerMode ? 0.85 : 1.0;
        if (listenAudio) listenAudio.playbackRate = listenSpeed;
        try {
          localStorage.setItem(BEGINNER_MODE_KEY, beginnerMode ? "1" : "0");
        } catch {
          // ignore
        }
        activeCueIndex = -1;
        renderListeningCard();
        if (listenAudio) syncActiveTranscriptCue(listenAudio.currentTime, { forceScroll: true });
        showToast(beginnerMode ? "🐣 初学者模式：已切 0.85x + 句末停顿 1s 跟读" : "已切换标准模式：1.0x 原速连播");
        return;
      }
      if (e.target.closest("#btn-fr-tr-loop")) {
        loopActiveCue = !loopActiveCue;
        if (loopActiveCue) showToast("🔁 已开启单句循环复读，点击其他句子可切换");
        renderListeningCard();
        return;
      }
      if (e.target.closest("#btn-fr-tr-follow")) {
        autoFollowTranscript = !autoFollowTranscript;
        renderListeningCard();
        return;
      }
      const cueRow = e.target.closest("[data-fr-cue-start]");
      if (cueRow && listenAudio) {
        const ep = getActiveListeningEpisode();
        if (!ep) return;
        const startSec = Math.max(0, Number(cueRow.dataset.frCueStart || 0) - transcriptOffsetSec);
        if (listenAudio.dataset.epId !== ep.id) {
          listenAudio.src = ep.audio_url;
          listenAudio.dataset.epId = ep.id;
          listenAudio.playbackRate = listenSpeed;
        }
        listenAudio.currentTime = startSec;
        listenAudio.play().catch(() => {});
        syncActiveTranscriptCue(startSec, { forceScroll: true });
        return;
      }
      const filterBtn = e.target.closest("[data-fr-listen-filter]");
      if (filterBtn) {
        listeningFilter = filterBtn.dataset.frListenFilter || "all";
        renderListeningCard();
        return;
      }
      const epBtn = e.target.closest("[data-fr-listen-ep]");
      if (epBtn) {
        activeListenId = epBtn.dataset.frListenEp;
        activeCueIndex = -1;
        transcriptOffsetSec = 0;
        loopActiveCue = false;
        revealedZhIndices.clear();
        const ep = listeningEpisodes.find((x) => x.id === activeListenId);
        if (ep && listenAudio) {
          listenAudio.src = ep.audio_url;
          listenAudio.dataset.epId = ep.id;
          listenAudio.playbackRate = listenSpeed;
          listenAudio.play().catch(() => {});
        }
        renderListeningCard();
        return;
      }
      if (e.target.closest("#btn-fr-listen-toggle")) {
        const ep = getActiveListeningEpisode();
        if (!ep || !listenAudio) return;
        if (listenAudio.dataset.epId !== ep.id) {
          listenAudio.src = ep.audio_url;
          listenAudio.dataset.epId = ep.id;
          listenAudio.playbackRate = listenSpeed;
        }
        if (listenAudio.paused) {
          listenAudio.play().catch(() => showToast("音频加载失败，请点击原文链接收听", true));
        } else {
          listenAudio.pause();
        }
        return;
      }
      const skipBtn = e.target.closest("[data-fr-listen-skip]");
      if (skipBtn && listenAudio) {
        const delta = Number(skipBtn.dataset.frListenSkip || 0);
        listenAudio.currentTime = Math.max(0, (listenAudio.currentTime || 0) + delta);
        syncActiveTranscriptCue(listenAudio.currentTime);
        return;
      }
      const spBtn = e.target.closest("[data-fr-listen-speed]");
      if (spBtn) {
        listenSpeed = Number(spBtn.dataset.frListenSpeed || 1);
        if (listenAudio) listenAudio.playbackRate = listenSpeed;
        renderListeningCard();
        return;
      }
      const vocabBtn = e.target.closest("[data-fr-listen-vocab-fr]");
      if (vocabBtn) {
        saveKiosqueVocabItem(vocabBtn.dataset.frListenVocabFr, vocabBtn.dataset.frListenVocabZh);
        const ep = getActiveListeningEpisode();
        if (ep) updateListeningVocabRow(ep, activeCueIndex);
      }
    });
  }

  function sanitizeTranscriptCues(rawCues) {
    const out = [];
    for (const c of Array.isArray(rawCues) ? rawCues : []) {
      const fr = String(c?.fr || "").trim();
      if (!fr) continue;
      if (!/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/.test(fr)) {
        if (out.length) {
          out[out.length - 1].fr = `${out[out.length - 1].fr} ${fr}`;
          if (Number(c.end) > Number(out[out.length - 1].end)) {
            out[out.length - 1].end = c.end;
          }
        }
        continue;
      }
      out.push({ ...c });
    }
    return out;
  }

  function loadListeningEpisodes() {
    bindListeningAudio();
    fetch(`./data/newspaper.json?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.french_listening)) {
          listeningEpisodes = data.french_listening
            .filter((x) => x && x.audio_url)
            .map((x) => ({
              ...x,
              transcript: Array.isArray(x.transcript) ? sanitizeTranscriptCues(x.transcript) : []
            }));
        }
        renderListeningCard();
      })
      .catch(() => renderListeningCard());
  }

  loadListeningEpisodes();

  return {
    load,
    render,
    openEditor
  };
}
