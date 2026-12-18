import {
  isGitHubConnected,
  pullPrivateFrenchNotes,
  savePrivateFrenchNotes
} from "./github_api.js?v=30";

const FRENCH_STORAGE_KEY = "daily_hub_french_v1";
const ACCENT_CHARS = ["é", "è", "ê", "ë", "à", "â", "ç", "ù", "û", "î", "ô", "œ", "'"];
const PRONOUNS_6 = ["je", "tu", "il / elle", "nous", "vous", "ils / elles"];
const SPEECH_PRONOUNS_6 = ["je", "tu", "il", "nous", "vous", "ils"];

const DEFAULT_PRACTICE = {
  masteredCards: [],
  weakCards: [],
  quizHistory: [],
  ttsLang: "fr-FR",
  ttsRate: 1.0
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
      : [],
    ttsLang: src.ttsLang === "fr-CA" ? "fr-CA" : "fr-FR",
    ttsRate: Number(src.ttsRate) === 0.75 ? 0.75 : 1.0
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

function cleanFrenchForSpeech(raw) {
  return stripInlineSyntax(raw)
    .replace(/[（(][^）)]*[\u4e00-\u9fff][^）)]*[）)]/g, " ")
    .replace(/_{2,}/g, " ")
    .replace(/\s*\/\s*/g, "，")
    .replace(/[^\S\r\n]+/g, " ")
    .replace(/^[-–—\s]+|[-–—\s]+$/g, "")
    .trim();
}

function looksLikeFrenchSpeechCandidate(raw) {
  const stripped = stripInlineSyntax(raw).trim();
  const parts = stripped.split(/\s*\/\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 0 && parts.every((p) => /^-[a-zàâéèêëîïôöùûüœ-]+$/i.test(p))) {
    return false;
  }
  const cleaned = cleanFrenchForSpeech(raw);
  if (!cleaned || /[█░]/.test(cleaned)) return false;
  if (/^https?:\/\//i.test(cleaned)) return false;
  if (/^[a-zA-Z0-9_-]+\.(md|js|css|json|html)$/i.test(cleaned)) return false;
  if (/^-[a-z]{1,6}$/i.test(cleaned)) return false;
  return /[a-zA-Zàâäéèêëîïôöùûüÿçœæ]{2,}/.test(cleaned);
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

function renderInlineMd(rawText, { withTts = false } = {}) {
  const escaped = escapeHtml(rawText);
  const codeTokens = [];
  const withPlaceholders = escaped.replace(/`([^`\n]+)`/g, (_, rawCode) => {
    const inner = rawCode
      .replace(/\*\*([^*]+)\*\*/g, '<strong class="fr-code-hl">$1</strong>')
      .replace(/\*\*/g, "");
    let rendered = `<code>${inner}</code>`;
    if (withTts && looksLikeFrenchSpeechCandidate(rawCode)) {
      const speakText = cleanFrenchForSpeech(rawCode);
      rendered = `<span class="fr-code-wrap"><code>${inner}</code><button class="fr-inline-speak" type="button" data-fr-speak="${escapeHtml(speakText)}" title="朗读法语">🔊</button></span>`;
    }
    const token = `\u0000FRCODE${codeTokens.length}\u0000`;
    codeTokens.push(rendered);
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

function renderMarkdownBlocks(mdText, opts = { withTts: false }) {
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
      blocks.push(`<h${level}>${renderInlineMd(headingMatch[2].trim(), { withTts: false })}</h${level}>`);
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
      const isProgressTable = headers.some((h) => h.includes("技能") || h.includes("进度条"));
      const thHtml = headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInlineMd(h)}</th>`)
        .join("");
      const trHtml = rows
        .map((row) => {
          const tds = headers
            .map(
              (_, idx) =>
                `<td style="text-align:${aligns[idx] || "left"}">${renderInlineMd(row[idx] || "", {
                  withTts: Boolean(opts.withTts && !isProgressTable)
                })}</td>`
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
      const innerHtml = quoteLines.map((ql) => renderInlineMd(ql, opts)).join("<br />");
      blocks.push(`<blockquote class="fr-callout">${innerHtml}</blockquote>`);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*[-*]\s+/, ""), opts)}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""), opts)}</li>`);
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
    blocks.push(`<p>${paraLines.map((pl) => renderInlineMd(pl, opts)).join("<br />")}</p>`);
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

function renderMarkdownHtml(rawMd, opts = { withTts: true }) {
  const normalized = normalizeDetailsMarkup(rawMd);
  const detailsRe = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  let out = "";
  let lastIdx = 0;
  let m;
  while ((m = detailsRe.exec(normalized)) !== null) {
    if (m.index > lastIdx) {
      out += renderMarkdownBlocks(normalized.slice(lastIdx, m.index), opts);
    }
    const summaryText = renderInlineMd(m[1].trim(), { withTts: false });
    const bodyHtml = renderMarkdownBlocks(m[2].trim(), opts);
    out += `<details class="fr-quiz-details"><summary>${summaryText}</summary><div class="fr-quiz-answer">${bodyHtml}</div></details>`;
    lastIdx = detailsRe.lastIndex;
  }
  if (lastIdx < normalized.length) {
    out += renderMarkdownBlocks(normalized.slice(lastIdx), opts);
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

function extractMetaFromMarkdown(markdown, fallbackDate = "") {
  const md = String(markdown || "");
  const h1Match = md.match(/^#\s+(.+)$/m);
  const rawTitle = h1Match ? stripInlineSyntax(h1Match[1]) : "";
  const goalMatch = rawTitle.match(/[（(]([^）)]+)[）)]\s*$/);
  const goalBadge = goalMatch ? goalMatch[1].trim() : "";
  const title = goalMatch
    ? rawTitle.replace(/[（(][^）)]+[）)]\s*$/, "").trim()
    : rawTitle;

  const dateMatch = md.match(/(?:整理日期|日期|更新日期)\s*[:：]\s*(\d{4}-\d{2}-\d{2})/);
  const date = dateMatch ? dateMatch[1] : fallbackDate;

  const pctMatch = md.match(/(?:当前总进度|总进度)\s*[:：]\s*\*?\*?(\d{1,3})\s*%\*?\*?/);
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
            const speakText = cleanFrenchForSpeech(rawCell);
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
              frontSpeak: "",
              quizPrompt: `动词变位：${verbHeader} — 人称 ${person}`,
              backAnswer: back,
              backNote: ending ? `词尾规律：${ending}` : "",
              speakText,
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
            frontSpeak: cleanFrenchForSpeech(row[leftIdx] || ""),
            quizPrompt: `改写为否定句（${ctx || "语法转换"}）：${promptFr}`,
            backAnswer: ansFr,
            backNote: `原句：${promptFr}`,
            speakText: cleanFrenchForSpeech(ansParts[0] || row[rightIdx] || ""),
            acceptedAnswers: ansParts.length > 1 ? [ansFr, ...ansParts] : [ansFr]
          });
        }
      } else if (headers.length >= 2) {
        for (const row of rows) {
          const c0 = stripInlineSyntax(row[0] || "");
          const c1 = stripInlineSyntax(row[1] || "");
          if (!c0 || !c1) continue;
          const c1Fr = looksLikeFrenchSpeechCandidate(c1);
          const c0Fr = looksLikeFrenchSpeechCandidate(c0);
          const speakText = c1Fr ? cleanFrenchForSpeech(c1) : c0Fr ? cleanFrenchForSpeech(c0) : "";
          cards.push({
            id: hashStableId("frcard", `${skillInfo.key}|tbl|${c0}|${c1}`),
            noteId: note.id,
            skillKey: skillInfo.key,
            skillLabel: skillInfo.label,
            section: cleanSectionLabel(currentSection),
            kind: "pair",
            frontTitle: c0,
            frontSub: `${headers[0]} → ${headers[1]}`,
            frontSpeak: c0Fr ? cleanFrenchForSpeech(c0) : "",
            quizPrompt: `${headers[0]}「${c0}」对应的 ${headers[1]}`,
            backAnswer: c1,
            backNote: "",
            speakText,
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
              frontSpeak: "",
              quizPrompt: `不规则动词变位：${leftRaw} — 人称 ${pronoun}`,
              backAnswer: form,
              backNote: `完整读法：${phrase}`,
              speakText: phrase,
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

      // Extract answer preferring code span if present
      const codeAnsMatch = aRaw.match(/`([^`]+)`/);
      const primaryAnswer = codeAnsMatch
        ? stripInlineSyntax(codeAnsMatch[1])
        : stripInlineSyntax(aRaw);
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
      if (/_{3,}/.test(promptPlain)) {
        const filled = promptPlain
          .replace(/_{3,}\s*(?:[（(][^）)]*[）)])?/, primaryAnswer)
          .replace(/\s+/g, " ")
          .trim();
        if (filled && filled !== primaryAnswer) {
          expectedAnswers.push(filled);
        }
      }

      const speakCue = !/_{3,}/.test(promptPlain) && looksLikeFrenchSpeechCandidate(promptPlain)
        ? cleanFrenchForSpeech(promptPlain)
        : "";
      const speakAnswer = /_{3,}/.test(promptPlain)
        ? cleanFrenchForSpeech(expectedAnswers[1] || primaryAnswer)
        : cleanFrenchForSpeech(primaryAnswer);

      items.push({
        id: hashStableId("frquiz", `${note.id}|${num}|${promptPlain}|${primaryAnswer}`),
        noteId: note.id,
        section: cleanSectionLabel(sectionTitle),
        skillKey: skillInfo.key,
        num: Number(num),
        badge,
        promptText: promptPlain,
        hintText,
        speakCue,
        expectedAnswers,
        displayAnswer: primaryAnswer,
        speakAnswer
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
      speakCue: card.frontSpeak || "",
      expectedAnswers: card.acceptedAnswers?.length ? card.acceptedAnswers : [card.backAnswer],
      displayAnswer: card.backAnswer,
      speakAnswer: card.speakText || card.backAnswer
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

function aggregateFrenchNotes(notes) {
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
    pasteBtn: document.getElementById("btn-french-open-paste"),
    subtabs: document.getElementById("french-subtabs"),
    ttsLangBtn: document.getElementById("btn-fr-tts-lang"),
    ttsRateBtn: document.getElementById("btn-fr-tts-rate"),
    searchInput: document.getElementById("french-search-input"),
    uploadBtn: document.getElementById("btn-french-open-import"),
    practiceView: document.getElementById("french-practice-view"),
    cardsView: document.getElementById("french-cards-view"),
    highlightsView: document.getElementById("french-highlights-view"),
    notesView: document.getElementById("french-notes-view"),
    modal: document.getElementById("french-modal"),
    modalTitleHeader: document.getElementById("french-modal-title"),
    modalCloseBtn: document.getElementById("btn-close-french-modal"),
    modalCancelBtn: document.getElementById("btn-french-cancel"),
    modalSaveBtn: document.getElementById("btn-french-save"),
    dropzone: document.getElementById("fr-dropzone"),
    fileInput: document.getElementById("fr-file-input"),
    chooseFileBtn: document.getElementById("btn-fr-choose-file"),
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

  function speakFrench(rawText) {
    if (!("speechSynthesis" in window)) {
      showToast("当前浏览器不支持语音合成", true);
      return;
    }
    const text = cleanFrenchForSpeech(rawText);
    if (!text) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const lang = state.practice?.ttsLang || "fr-FR";
    utter.lang = lang;
    utter.rate = Number(state.practice?.ttsRate || 1.0);
    const voices = window.speechSynthesis.getVoices?.() || [];
    const exactVoice = voices.find((v) => v.lang && v.lang.toLowerCase() === lang.toLowerCase());
    const frVoice = exactVoice || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("fr"));
    if (frVoice) utter.voice = frVoice;
    window.speechSynthesis.speak(utter);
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
      const agg = aggregateFrenchNotes(state.notes);
      quizMode = "random";
      randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      quizAnswers = {};
      quizResults = {};
    }
    render();
  }

  async function load() {
    if (!isGitHubConnected()) {
      render();
      return;
    }
    try {
      const remote = await pullPrivateFrenchNotes();
      if (remote && Array.isArray(remote.notes)) {
        if (remote.updatedAt >= state.updatedAt || state.notes.length === 0) {
          state = {
            notes: remote.notes.filter((n) => n && n.markdown),
            practice: normalizePractice(remote.practice),
            updatedAt: Number(remote.updatedAt || Date.now())
          };
          saveLocalState();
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

    const nextSkill = agg.nextSkills[0];
    const masteredCount = agg.cards.filter((c) => state.practice.masteredCards.includes(c.id)).length;
    els.overviewBody.innerHTML = `
      <div class="fr-ov-top">
        <div>
          <div class="fr-ov-title">${escapeHtml(agg.latest.title)}</div>
          <div class="muted-text" style="font-size:0.78rem;">
            ${agg.latest.goalBadge ? `${escapeHtml(agg.latest.goalBadge)} · ` : ""}已过 ${agg.passedCount} / ${agg.skills.length} 关 · 翻翻卡掌握 ${masteredCount}/${agg.cards.length}
          </div>
        </div>
        <div class="fr-ov-pct">${agg.overallPercent}%</div>
      </div>
      <div class="progress-bar-wrap" style="margin:8px 0 10px;">
        <div class="progress-bar-fill" style="width:${agg.overallPercent}%"></div>
      </div>
      <div class="fr-ov-actions">
        <div class="fr-ov-chips">
          ${nextSkill ? `<span class="badge badge-warn">下一站：${escapeHtml(nextSkill.name)} (${escapeHtml(nextSkill.rawLevel)})</span>` : `<span class="badge badge-success">当前阶段技能已全通关</span>`}
        </div>
        <button id="btn-overview-french-drill" class="btn btn-secondary btn-sm" type="button">✍️ 抽 5 题速练</button>
      </div>
    `;
    document.getElementById("btn-overview-french-drill")?.addEventListener("click", () => {
      jumpToFrenchSubtab("practice", { startRandomQuiz: true });
    });
  }

  function renderSummaryCard(agg) {
    if (!els.summaryCard) return;
    if (agg.notesNewest.length === 0) {
      els.summaryCard.innerHTML = `
        <div class="card-header" style="margin-bottom:0;">
          <div>
            <h2>🇫🇷 法语学习进度与互动复习室</h2>
            <p class="muted-text">上传你的阶段总结 .md 文件后，将自动生成互动刷题、3D 翻翻卡、语音朗读与记忆锚点。</p>
          </div>
          <button id="btn-empty-import-french" class="btn btn-primary" type="button">+ 上传 / 粘贴 .md 总结</button>
        </div>
      `;
      document.getElementById("btn-empty-import-french")?.addEventListener("click", () => openEditor());
      return;
    }

    const deltaHtml =
      agg.deltaPercent !== null && agg.deltaPercent !== 0
        ? `<span class="badge ${agg.deltaPercent > 0 ? "badge-success" : "badge-warn"}">${
            agg.deltaPercent > 0 ? `+${agg.deltaPercent}%` : `${agg.deltaPercent}%`
          } 较上份</span>`
        : "";

    const masteredCount = agg.cards.filter((c) => state.practice.masteredCards.includes(c.id)).length;

    const skillsHtml = agg.skills
      .map((s) => {
        const badgeCls =
          s.statusKind === "passed"
            ? "badge-success"
            : s.statusKind === "review"
              ? "badge-warn"
              : s.statusKind === "next"
                ? "badge-p2"
                : "badge-neutral";
        const barCls =
          s.statusKind === "passed"
            ? "is-passed"
            : s.statusKind === "review"
              ? "is-review"
              : s.statusKind === "next"
                ? "is-next"
                : "";
        return `
          <button class="fr-skill-card is-interactive" type="button" data-fr-jump-skill="${escapeHtml(s.key || "")}" data-fr-skill-name="${escapeHtml(s.name)}" title="点击进入该子技能翻翻卡">
            <div class="fr-skill-top">
              <strong class="fr-skill-name">${escapeHtml(s.name)}</strong>
              <span class="badge ${badgeCls}">${escapeHtml(s.rawLevel)}</span>
            </div>
            <div class="fr-skill-track">
              <div class="fr-skill-fill ${barCls}" style="width:${s.percent}%"></div>
            </div>
            <div class="fr-skill-status">${escapeHtml(s.statusText || `${s.percent}%`)}</div>
          </button>
        `;
      })
      .join("");

    els.summaryCard.innerHTML = `
      <div class="card-header">
        <div>
          <div class="fr-title-row">
            <h2>${escapeHtml(agg.latest.title)}</h2>
            ${agg.latest.goalBadge ? `<span class="badge badge-p2">${escapeHtml(agg.latest.goalBadge)}</span>` : ""}
            ${deltaHtml}
          </div>
          <p class="muted-text">最近整理：${escapeHtml(agg.latest.date)} · 已归档 ${agg.notesNewest.length} 份总结 · 点击下方技能卡直达专项翻翻卡</p>
        </div>
        <div class="toolbar-actions">
          <button id="btn-fr-header-import" class="btn btn-primary btn-sm" type="button">+ 上传新 .md 总结</button>
        </div>
      </div>

      <div class="fr-kpi-row">
        <div class="fr-kpi-box">
          <span class="fr-kpi-label">当前总进度</span>
          <strong class="fr-kpi-val">${agg.overallPercent}%</strong>
        </div>
        <div class="fr-kpi-box">
          <span class="fr-kpi-label">已通过子技能</span>
          <strong class="fr-kpi-val">${agg.passedCount} / ${agg.skills.length}</strong>
        </div>
        <div class="fr-kpi-box">
          <span class="fr-kpi-label">翻翻卡已掌握</span>
          <strong class="fr-kpi-val">${masteredCount} / ${agg.cards.length}</strong>
        </div>
        <div class="fr-kpi-box">
          <span class="fr-kpi-label">自检题目</span>
          <strong class="fr-kpi-val">${agg.quizItems.length} 题</strong>
        </div>
      </div>

      <div class="progress-bar-wrap" style="margin:10px 0 14px;height:12px;">
        <div class="progress-bar-fill" style="width:${agg.overallPercent}%"></div>
      </div>

      ${skillsHtml ? `<div class="fr-skills-grid">${skillsHtml}</div>` : ""}
    `;
    document.getElementById("btn-fr-header-import")?.addEventListener("click", () => openEditor());
    els.summaryCard.querySelectorAll("[data-fr-jump-skill]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.frJumpSkill || "";
        const skillName = btn.dataset.frSkillName || "";
        const hasMatch = agg.cards.some((c) => c.skillKey === key);
        if (!hasMatch) {
          cardSkillFilter = "all";
          showToast(`「${skillName}」暂未提取到表格卡片，已显示全部卡片`);
        } else {
          cardSkillFilter = key;
        }
        activeSubView = "cards";
        cardIndex = 0;
        isCardFlipped = false;
        render();
        els.cardsView?.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
                    ${item.speakAnswer ? `<button class="fr-inline-speak" type="button" data-fr-speak="${escapeHtml(item.speakAnswer)}" title="朗读标准发音">🔊 听发音</button>` : ""}
                  </div>
                `;
              } else if (res.status === "accent_hint") {
                rowCls = "is-warn";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-warn">
                    <span>⚠️ 拼写基本正确，注意法语重音/连字：<code>${escapeHtml(res.matched || item.displayAnswer)}</code></span>
                    ${item.speakAnswer ? `<button class="fr-inline-speak" type="button" data-fr-speak="${escapeHtml(item.speakAnswer)}" title="朗读标准发音">🔊 听发音</button>` : ""}
                  </div>
                `;
              } else if (res.status === "empty") {
                rowCls = "is-wrong";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-wrong">
                    <span>请先作答，或点击查看参考答案：<code>${escapeHtml(item.displayAnswer)}</code></span>
                    ${item.speakAnswer ? `<button class="fr-inline-speak" type="button" data-fr-speak="${escapeHtml(item.speakAnswer)}" title="朗读标准发音">🔊</button>` : ""}
                  </div>
                `;
              } else {
                rowCls = "is-wrong";
                feedbackHtml = `
                  <div class="fr-quiz-feedback is-wrong">
                    <span>❌ 参考答案：<code>${escapeHtml(item.displayAnswer)}</code></span>
                    ${item.speakAnswer ? `<button class="fr-inline-speak" type="button" data-fr-speak="${escapeHtml(item.speakAnswer)}" title="朗读标准发音">🔊 听发音</button>` : ""}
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
                  ${item.speakCue ? `<button class="btn btn-ghost btn-sm" type="button" data-fr-speak="${escapeHtml(item.speakCue)}" title="朗读题干法语">🔊 读原句</button>` : ""}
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
                  ${current.frontSpeak ? `<button class="btn btn-ghost btn-sm" type="button" data-fr-speak="${escapeHtml(current.frontSpeak)}" data-fr-stop-flip="1">🔊 读提示</button>` : ""}
                </div>
                <div class="fr-fc-main-text">${escapeHtml(current.frontTitle)}</div>
                <div class="fr-fc-sub-text">${escapeHtml(current.frontSub)}</div>
                <div class="fr-fc-hint">点击卡片或按 Space 翻面查看法语答案</div>
              </div>

              <div class="fr-flashcard-face fr-flashcard-back">
                <div class="fr-fc-badge-row">
                  <span class="badge badge-p2">参考答案</span>
                  ${current.speakText ? `<button class="btn btn-secondary btn-sm" type="button" data-fr-speak="${escapeHtml(current.speakText)}" data-fr-stop-flip="1">🔊 朗读法语</button>` : ""}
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

  function renderHighlightsView(agg) {
    if (!els.highlightsView) return;
    if (agg.notesNewest.length === 0) {
      els.highlightsView.innerHTML = "";
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const filteredAnchors = q
      ? agg.anchors.filter((a) =>
          `${a.section} ${a.headline} ${a.detailMd}`.toLowerCase().includes(q)
        )
      : agg.anchors;
    const filteredPitfalls = q
      ? agg.pitfalls.filter((p) => `${p.section} ${p.textMd}`.toLowerCase().includes(q))
      : agg.pitfalls;

    const anchorsHtml = filteredAnchors.length
      ? filteredAnchors
          .map(
            (a) => `
              <article class="fr-anchor-card">
                <div class="fr-item-head">
                  <span class="feed-source-tag">${escapeHtml(a.section)}</span>
                  <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(a.date)}</span>
                </div>
                <div class="fr-anchor-detail">${renderMarkdownBlocks(a.detailMd, { withTts: true })}</div>
              </article>
            `
          )
          .join("")
      : `<p class="muted-text">没有匹配的记忆锚点。</p>`;

    const pitfallsHtml = filteredPitfalls.length
      ? filteredPitfalls
          .map(
            (p) => `
              <div class="fr-pitfall-item">
                <div class="fr-item-head">
                  <span class="badge badge-warn">${escapeHtml(p.section)}</span>
                  <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(p.date)}</span>
                </div>
                <div class="fr-pitfall-text">${renderInlineMd(p.textMd, { withTts: true })}</div>
              </div>
            `
          )
          .join("")
      : `<p class="muted-text">没有匹配的避坑条目。</p>`;

    const nextHtml = agg.nextSkills.length
      ? agg.nextSkills
          .map(
            (s) => `
              <button class="fr-next-pill is-interactive" type="button" data-fr-next-jump="${escapeHtml(s.key || "")}" data-fr-skill-name="${escapeHtml(s.name)}" title="点击进入该技能翻翻卡">
                <strong>${escapeHtml(s.name)}</strong>
                <span class="badge ${s.statusKind === "review" ? "badge-warn" : "badge-p2"}">${escapeHtml(s.rawLevel)}</span>
                <span class="muted-text" style="font-size:0.8rem;">${escapeHtml(s.statusText)}</span>
              </button>
            `
          )
          .join("")
      : `<p class="muted-text">当前所有子技能均已通关！</p>`;

    els.highlightsView.innerHTML = `
      <div class="fr-highlights-grid">
        <section class="card" style="margin-bottom:0;">
          <div class="card-header">
            <h3>💡 记忆锚点速记卡 (${filteredAnchors.length})</h3>
          </div>
          <div class="fr-cards-stack">${anchorsHtml}</div>
        </section>

        <section class="card" style="margin-bottom:0;">
          <div class="card-header">
            <h3>⚠️ 个人避坑清单汇总 (${filteredPitfalls.length})</h3>
          </div>
          <div class="fr-cards-stack">${pitfallsHtml}</div>
        </section>
      </div>

      <section class="card" style="margin-top:16px;margin-bottom:0;">
        <div class="card-header">
          <h3>🎯 待巩固 & 下一站训练</h3>
        </div>
        <div class="fr-next-grid">${nextHtml}</div>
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

    if (!activeNote) {
      els.notesView.innerHTML = `<section class="card"><p class="muted-text">没有匹配的学习总结。</p></section>`;
      return;
    }

    els.notesView.innerHTML = `
      <section class="card" style="margin-bottom:0;">
        <div class="toolbar">
          <div class="chip-group">${chipsHtml}</div>
          <div class="toolbar-actions">
            <button id="btn-fr-cloze-toggle" class="btn ${clozeMode ? "btn-primary" : "btn-secondary"} btn-sm" type="button">${clozeMode ? "👁️ 退出遮挡" : "🙈 遮挡背诵模式"}</button>
            <button class="btn btn-secondary btn-sm" data-fr-edit="${escapeHtml(activeNote.id)}" type="button">✏️ 编辑</button>
            <button class="btn btn-ghost btn-sm" data-fr-download="${escapeHtml(activeNote.id)}" type="button">⬇ 导出 .md</button>
            <button class="btn btn-danger-ghost btn-sm" data-fr-delete="${escapeHtml(activeNote.id)}" type="button">删除</button>
          </div>
        </div>
        ${clozeMode ? `<div class="notice-banner" style="margin-bottom:12px;">🙈 已开启遮挡背诵模式：表格关键格与高频词尾已模糊遮挡，<strong>点击任意模糊色块即可揭晓并朗读</strong>。</div>` : ""}
        <article class="fr-md-content ${clozeMode ? "is-cloze-active" : ""}">${renderMarkdownHtml(activeNote.markdown, { withTts: true })}</article>
      </section>
    `;
  }

  function renderTtsControls() {
    if (els.ttsLangBtn) {
      els.ttsLangBtn.textContent = `🔊 ${state.practice.ttsLang}`;
    }
    if (els.ttsRateBtn) {
      els.ttsRateBtn.textContent = `${state.practice.ttsRate}x`;
    }
  }

  function render() {
    const connected = isGitHubConnected();
    const agg = aggregateFrenchNotes(state.notes);

    renderOverviewCard(agg);
    renderTtsControls();

    if (!els.lockedCard || !els.mainContent) return;
    els.lockedCard.classList.toggle("hidden", connected);
    els.mainContent.classList.toggle("hidden", !connected);
    if (!connected) return;

    renderSummaryCard(agg);
    els.subtabs?.querySelectorAll("[data-fr-subtab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.frSubtab === activeSubView);
    });
    els.practiceView?.classList.toggle("hidden", activeSubView !== "practice");
    els.cardsView?.classList.toggle("hidden", activeSubView !== "cards");
    els.highlightsView?.classList.toggle("hidden", activeSubView !== "highlights");
    els.notesView?.classList.toggle("hidden", activeSubView !== "notes");

    renderPracticeView(agg);
    renderCardsView(agg);
    renderHighlightsView(agg);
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

  els.unlockBtn?.addEventListener("click", () => onOpenSettings?.());
  els.uploadBtn?.addEventListener("click", () => openEditor());
  els.pasteBtn?.addEventListener("click", () => openEditor());
  els.quickUploadBtn?.addEventListener("click", () => els.quickFileInput?.click());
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

  els.ttsLangBtn?.addEventListener("click", async () => {
    state.practice.ttsLang = state.practice.ttsLang === "fr-FR" ? "fr-CA" : "fr-FR";
    showToast(`法语朗读口音已切换为 ${state.practice.ttsLang}`);
    await persistFrenchState("", { silent: true });
  });

  els.ttsRateBtn?.addEventListener("click", async () => {
    state.practice.ttsRate = Number(state.practice.ttsRate) === 1.0 ? 0.75 : 1.0;
    showToast(`法语朗读语速已切换为 ${state.practice.ttsRate}x`);
    await persistFrenchState("", { silent: true });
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
    const markdown = (els.markdownInput?.value || "").trim();
    if (!markdown) {
      showToast("请先上传 .md 文件或粘贴 Markdown 笔记内容", true);
      els.markdownInput?.focus();
      return;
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

  // Global delegated TTS button inside mainContent
  els.mainContent?.addEventListener("click", (e) => {
    const speakBtn = e.target.closest("[data-fr-speak]");
    if (speakBtn) {
      if (speakBtn.dataset.frStopFlip) {
        e.stopPropagation();
      }
      speakFrench(speakBtn.dataset.frSpeak || "");
    }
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
    const agg = aggregateFrenchNotes(state.notes);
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
      const agg = aggregateFrenchNotes(state.notes);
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
      const agg = aggregateFrenchNotes(state.notes);
      randomQuizQuestions = buildRandomTableQuiz(agg.cards, state.practice, 5);
      quizAnswers = {};
      quizResults = {};
      renderPracticeView(agg);
      return;
    }

    if (e.target.closest("#btn-fr-reset-quiz")) {
      quizAnswers = {};
      quizResults = {};
      const agg = aggregateFrenchNotes(state.notes);
      renderPracticeView(agg);
      return;
    }

    const checkBtn = e.target.closest("[data-quiz-check]");
    if (checkBtn) {
      const qId = checkBtn.dataset.quizCheck;
      const agg = aggregateFrenchNotes(state.notes);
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
      const agg = aggregateFrenchNotes(state.notes);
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
    if (e.target.closest("[data-fr-stop-flip]")) return;

    const skillBtn = e.target.closest("[data-fr-card-skill]");
    if (skillBtn) {
      cardSkillFilter = skillBtn.dataset.frCardSkill || "all";
      cardIndex = 0;
      isCardFlipped = false;
      renderCardsView(aggregateFrenchNotes(state.notes));
      return;
    }

    if (e.target.closest("#btn-fr-weak-only")) {
      cardWeakOnly = !cardWeakOnly;
      cardIndex = 0;
      isCardFlipped = false;
      renderCardsView(aggregateFrenchNotes(state.notes));
      return;
    }

    const navBtn = e.target.closest("[data-fr-card-nav]");
    if (navBtn) {
      const delta = Number(navBtn.dataset.frCardNav || 0);
      const agg = aggregateFrenchNotes(state.notes);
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

  // Highlights next-skill jump
  els.highlightsView?.addEventListener("click", (e) => {
    const nextBtn = e.target.closest("[data-fr-next-jump]");
    if (!nextBtn) return;
    const agg = aggregateFrenchNotes(state.notes);
    const key = nextBtn.dataset.frNextJump || "";
    const skillName = nextBtn.dataset.frSkillName || "";
    const hasMatch = agg.cards.some((c) => c.skillKey === key);
    cardSkillFilter = hasMatch ? key : "all";
    if (!hasMatch) {
      showToast(`「${skillName}」暂未提取到表格卡片，已显示全部卡片`);
    }
    activeSubView = "cards";
    cardIndex = 0;
    isCardFlipped = false;
    render();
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
    if (e.target.closest("#btn-fr-cloze-toggle")) {
      clozeMode = !clozeMode;
      renderNotesView(aggregateFrenchNotes(state.notes));
      return;
    }

    // Cloze blur click-to-reveal + speak
    if (clozeMode) {
      const revealTarget = e.target.closest(".fr-table td:not(:first-child), .fr-code-hl, .fr-quiz-answer code");
      if (revealTarget && !e.target.closest("[data-fr-speak]")) {
        revealTarget.classList.toggle("is-revealed");
        if (revealTarget.classList.contains("is-revealed")) {
          const text = (revealTarget.textContent || "").replace(/🔊/g, "").trim();
          if (looksLikeFrenchSpeechCandidate(text)) {
            speakFrench(text);
          }
        }
        return;
      }
    }

    const sel = e.target.closest("[data-fr-select]");
    if (sel) {
      selectedNoteId = sel.dataset.frSelect;
      render();
      return;
    }
    const editBtn = e.target.closest("[data-fr-edit]");
    if (editBtn) {
      openEditor(editBtn.dataset.frEdit);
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

  return {
    load,
    render,
    openEditor
  };
}
