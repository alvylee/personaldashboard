import {
  isGitHubConnected,
  pullPrivateFrenchNotes,
  savePrivateFrenchNotes
} from "./github_api.js?v=28";

const FRENCH_STORAGE_KEY = "daily_hub_french_v1";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripInlineSyntax(raw) {
  return String(raw || "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

function renderInlinePlain(escapedSegment) {
  let out = escapedSegment.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  return out;
}

function renderInlineMd(rawText) {
  const escaped = escapeHtml(rawText);
  const parts = escaped.split(/(`[^`\n]+`)/g);
  return parts
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        const inner = part
          .slice(1, -1)
          .replace(/\*\*([^*]+)\*\*/g, '<strong class="fr-code-hl">$1</strong>');
        return `<code>${inner}</code>`;
      }
      return renderInlinePlain(part);
    })
    .join("");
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

    // Fenced code block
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

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push("<hr class=\"fr-hr\" />");
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length));
      blocks.push(`<h${level}>${renderInlineMd(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // Markdown table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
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

    // Blockquote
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

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (or bold section sub-label)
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

function renderMarkdownHtml(rawMd) {
  const normalized = String(rawMd || "")
    .replace(/&lt;details&gt;/gi, "<details>")
    .replace(/&lt;\/details&gt;/gi, "</details>")
    .replace(/&lt;summary&gt;/gi, "<summary>")
    .replace(/&lt;\/summary&gt;/gi, "</summary>");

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
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/[\s`'"·\-_/]/g, "");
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

    // Parse skills table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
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

    // Extract memory anchors in blockquotes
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

    // Bullet anchor (e.g. "- **锚点：...**")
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

    // Pitfall list marker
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

  return {
    id: note.id,
    title,
    goalBadge: meta.goalBadge,
    date,
    overallPercent: overallPercent ?? 0,
    skills,
    anchors,
    pitfalls,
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
  for (const note of sortedNewest) {
    for (const a of note.anchors) anchors.push(a);
    for (const p of note.pitfalls) pitfalls.push(p);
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
    pitfalls
  };
}

export function createFrenchModule({ showToast, onOpenSettings }) {
  let state = loadLocalState();
  let activeSubView = "highlights";
  let selectedNoteId = "";
  let searchQuery = "";
  let editingNoteId = "";
  let loadedFromCloud = false;

  const els = {
    overviewBody: document.getElementById("overview-french-body"),
    lockedCard: document.getElementById("french-locked-card"),
    unlockBtn: document.getElementById("btn-unlock-french"),
    mainContent: document.getElementById("french-main-content"),
    summaryCard: document.getElementById("french-summary-card"),
    subtabs: document.getElementById("french-subtabs"),
    searchInput: document.getElementById("french-search-input"),
    uploadBtn: document.getElementById("btn-french-open-import"),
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
      if (!raw) return { notes: [], updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        notes: Array.isArray(parsed.notes) ? parsed.notes.filter((n) => n && n.markdown) : [],
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { notes: [], updatedAt: 0 };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(FRENCH_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  async function persistNotesToGist(successMsg) {
    state.updatedAt = Date.now();
    saveLocalState();
    render();
    try {
      await savePrivateFrenchNotes(state);
      showToast(successMsg);
    } catch (err) {
      showToast(`已保存到本地，云端同步失败：${err.message}`, true);
    }
  }

  async function load() {
    if (!isGitHubConnected()) {
      loadedFromCloud = false;
      render();
      return;
    }
    try {
      const remote = await pullPrivateFrenchNotes();
      if (remote && Array.isArray(remote.notes)) {
        if (remote.updatedAt >= state.updatedAt || state.notes.length === 0) {
          state = {
            notes: remote.notes.filter((n) => n && n.markdown),
            updatedAt: Number(remote.updatedAt || Date.now())
          };
          saveLocalState();
        }
      }
      loadedFromCloud = true;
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
    const topAnchor = agg.anchors[0];
    els.overviewBody.innerHTML = `
      <div class="fr-ov-top">
        <div>
          <div class="fr-ov-title">${escapeHtml(agg.latest.title)}</div>
          <div class="muted-text" style="font-size:0.78rem;">
            ${agg.latest.goalBadge ? `${escapeHtml(agg.latest.goalBadge)} · ` : ""}已过 ${agg.passedCount} / ${agg.skills.length} 关 · 更新于 ${escapeHtml(agg.latest.date)}
          </div>
        </div>
        <div class="fr-ov-pct">${agg.overallPercent}%</div>
      </div>
      <div class="progress-bar-wrap" style="margin:8px 0 10px;">
        <div class="progress-bar-fill" style="width:${agg.overallPercent}%"></div>
      </div>
      <div class="fr-ov-chips">
        ${nextSkill ? `<span class="badge badge-warn">下一站：${escapeHtml(nextSkill.name)} (${escapeHtml(nextSkill.rawLevel)})</span>` : `<span class="badge badge-success">当前阶段技能已全通关</span>`}
        ${topAnchor ? `<span class="badge badge-neutral">${escapeHtml(topAnchor.headline)}</span>` : ""}
      </div>
    `;
  }

  function renderSummaryCard(agg) {
    if (!els.summaryCard) return;
    if (agg.notesNewest.length === 0) {
      els.summaryCard.innerHTML = `
        <div class="card-header" style="margin-bottom:0;">
          <div>
            <h2>🇫🇷 法语学习进度与总结归档</h2>
            <p class="muted-text">上传你的阶段总结 .md 文件后，将自动生成进度条、记忆锚点卡片与避坑清单。</p>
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
          <div class="fr-skill-card">
            <div class="fr-skill-top">
              <strong class="fr-skill-name">${escapeHtml(s.name)}</strong>
              <span class="badge ${badgeCls}">${escapeHtml(s.rawLevel)}</span>
            </div>
            <div class="fr-skill-track">
              <div class="fr-skill-fill ${barCls}" style="width:${s.percent}%"></div>
            </div>
            <div class="fr-skill-status">${escapeHtml(s.statusText || `${s.percent}%`)}</div>
          </div>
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
          <p class="muted-text">最近整理：${escapeHtml(agg.latest.date)} · 已归档 ${agg.notesNewest.length} 份总结 · 全部私密保存在 Private Gist</p>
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
          <span class="fr-kpi-label">记忆锚点</span>
          <strong class="fr-kpi-val">${agg.anchors.length} 条</strong>
        </div>
        <div class="fr-kpi-box">
          <span class="fr-kpi-label">避坑清单</span>
          <strong class="fr-kpi-val">${agg.pitfalls.length} 条</strong>
        </div>
      </div>

      <div class="progress-bar-wrap" style="margin:10px 0 14px;height:12px;">
        <div class="progress-bar-fill" style="width:${agg.overallPercent}%"></div>
      </div>

      ${skillsHtml ? `<div class="fr-skills-grid">${skillsHtml}</div>` : ""}
    `;
    document.getElementById("btn-fr-header-import")?.addEventListener("click", () => openEditor());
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
                <div class="fr-anchor-detail">${renderMarkdownBlocks(a.detailMd)}</div>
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
                <div class="fr-pitfall-text">${renderInlineMd(p.textMd)}</div>
              </div>
            `
          )
          .join("")
      : `<p class="muted-text">没有匹配的避坑条目。</p>`;

    const nextHtml = agg.nextSkills.length
      ? agg.nextSkills
          .map(
            (s) => `
              <div class="fr-next-pill">
                <strong>${escapeHtml(s.name)}</strong>
                <span class="badge ${s.statusKind === "review" ? "badge-warn" : "badge-p2"}">${escapeHtml(s.rawLevel)}</span>
                <span class="muted-text" style="font-size:0.8rem;">${escapeHtml(s.statusText)}</span>
              </div>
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
            <button class="btn btn-secondary btn-sm" data-fr-edit="${escapeHtml(activeNote.id)}" type="button">✏️ 编辑</button>
            <button class="btn btn-ghost btn-sm" data-fr-download="${escapeHtml(activeNote.id)}" type="button">⬇ 导出 .md</button>
            <button class="btn btn-danger-ghost btn-sm" data-fr-delete="${escapeHtml(activeNote.id)}" type="button">删除</button>
          </div>
        </div>
        <article class="fr-md-content">${renderMarkdownHtml(activeNote.markdown)}</article>
      </section>
    `;
  }

  function render() {
    const connected = isGitHubConnected();
    const agg = aggregateFrenchNotes(state.notes);

    renderOverviewCard(agg);

    if (!els.lockedCard || !els.mainContent) return;
    els.lockedCard.classList.toggle("hidden", connected);
    els.mainContent.classList.toggle("hidden", !connected);
    if (!connected) return;

    renderSummaryCard(agg);
    els.subtabs?.querySelectorAll("[data-fr-subtab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.frSubtab === activeSubView);
    });
    els.highlightsView?.classList.toggle("hidden", activeSubView !== "highlights");
    els.notesView?.classList.toggle("hidden", activeSubView !== "notes");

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

  els.unlockBtn?.addEventListener("click", () => onOpenSettings?.());
  els.uploadBtn?.addEventListener("click", () => openEditor());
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
      closeEditor();
      await persistNotesToGist("已更新法语学习总结并同步至 Private Gist");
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
    closeEditor();
    await persistNotesToGist("已保存新的法语学习总结并同步至 Private Gist");
  });

  els.subtabs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-fr-subtab]");
    if (!btn) return;
    activeSubView = btn.dataset.frSubtab;
    render();
  });

  els.searchInput?.addEventListener("input", () => {
    searchQuery = els.searchInput.value;
    render();
  });

  els.notesView?.addEventListener("click", async (e) => {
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
      await persistNotesToGist("已删除该条法语笔记并同步 Private Gist");
    }
  });

  return {
    load,
    render,
    openEditor
  };
}
