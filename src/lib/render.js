(function (root) {
  'use strict';

  let cachedMath = null;

  function getMath() {
    if (root && root.PG_Math) return root.PG_Math;
    if (cachedMath) return cachedMath;
    if (typeof require === 'function') {
      try {
        const mod = require('./math.js');
        if (mod) {
          cachedMath = mod;
          return mod;
        }
      } catch {
        // PG_Math not available yet; use built-in safe fallback.
      }
    }
    return null;
  }

  function str(x) {
    return typeof x === 'string' && x.trim().length > 0;
  }

  function fallbackEsc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function esc(v) {
    const m = getMath();
    if (m && typeof m.esc === 'function') return m.esc(v);
    return fallbackEsc(v);
  }

  const EVIDENCE_BADGES = {
    '作者主张': '<span style="display:inline-block;background-color:#f5f0e6;color:#6e5220;padding:0 5px;border-radius:3px;font-size:12px;">〔作者主张〕</span>',
    '实验观测': '<span style="display:inline-block;background-color:#e6f4ee;color:#1b5e43;padding:0 5px;border-radius:3px;font-size:12px;">〔实验观测〕</span>',
    'AI推断': '<span style="display:inline-block;background-color:#efeaf8;color:#513975;padding:0 5px;border-radius:3px;font-size:12px;">〔AI 推断〕</span>'
  };

  function resolveEvidenceBadge(label) {
    const key = String(label || '').replace(/\s+/g, '');
    return EVIDENCE_BADGES[key] || '';
  }

  function applyBoldSafe(html) {
    if (!html || (!html.includes('**') && !html.includes('<strong>'))) return html;
    let out = html;
    if (out.includes('**')) {
      // Only replace **...** outside HTML tags and outside native math nodes.
      const parts = out.split(/(<span\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/span>|<pre\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/pre>|<[^>]+>)/gi);
      for (let i = 0; i < parts.length; i += 2) {
        if (!parts[i] || !parts[i].includes('**')) continue;
        parts[i] = parts[i].replace(/(?<![\\*])\*\*([^\s*](?:[^*\n]*?[^\s*])?)\*\*(?!\*)/g, (_, inner) => {
          const m = inner.match(/^([\s\S]*?[^\s])([：:])$/);
          if (m && m[1].trim()) return '<strong>' + m[1] + '</strong>' + m[2];
          return '<strong>' + inner + '</strong>';
        });
      }
      out = parts.join('');
    }
    if (out.includes('<strong>')) {
      const chunks = out.split(/(<span\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/span>|<pre\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/pre>)/gi);
      for (let i = 0; i < chunks.length; i += 2) {
        if (!chunks[i] || !chunks[i].includes('<strong>')) continue;
        // Move trailing full/half-width colon outside <strong> to avoid CommonMark §6.2 right-flanking entity escapes.
        chunks[i] = chunks[i].replace(/<strong>([^<]*?[^\s<])([：:])<\/strong>/g, '<strong>$1</strong>$2');
        // Insert a space when </strong> ends with closing punctuation followed directly by CJK/alphanumeric.
        chunks[i] = chunks[i].replace(/(<strong>[^<]*[)\]】〕»”’]<\/strong>)(?=[\u4e00-\u9fffA-Za-z0-9])/g, '$1 ');
      }
      out = chunks.join('');
    }
    return out;
  }

  function applyEvidenceBadges(html) {
    if (!html || !html.includes('[')) return html;
    let out = html;
    if (out.includes('<strong>')) {
      const chunks = out.split(/(<span\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/span>|<pre\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/pre>)/gi);
      for (let i = 0; i < chunks.length; i += 2) {
        if (!chunks[i] || !chunks[i].includes('<strong>')) continue;
        chunks[i] = chunks[i].replace(/<strong>\s*\[(作者主张|实验观测|AI\s*推断)\]\s*<\/strong>/g, (full, lbl) => resolveEvidenceBadge(lbl) || full);
      }
      out = chunks.join('');
    }
    const parts = out.split(/(<span\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/span>|<pre\b[^>]*\bclass="math"[^>]*>[\s\S]*?<\/pre>|<[^>]+>)/gi);
    for (let i = 0; i < parts.length; i += 2) {
      if (!parts[i] || !parts[i].includes('[')) continue;
      parts[i] = parts[i].replace(/\[(作者主张|实验观测|AI\s*推断)\]/g, (full, lbl) => resolveEvidenceBadge(lbl) || full);
    }
    return parts.join('');
  }

  function formatInline(v) {
    const s = String(v ?? '');
    if (!s) return '';
    const m = getMath();
    const base = (m && typeof m.formatInline === 'function') ? m.formatInline(s) : esc(s);
    return applyEvidenceBadges(applyBoldSafe(base));
  }

  function isEscapedBackslash(s, idx) {
    let bs = 0;
    for (let i = idx - 1; i >= 0 && s[i] === '\\'; i--) bs++;
    return bs % 2 === 1;
  }

  function splitParagraphsPreservingBlockMath(text) {
    const input = String(text || '');
    if (!input) return [];
    const out = [];
    let buf = '';
    let i = 0;

    function flushProse() {
      if (!buf) return;
      for (const part of buf.split(/\r?\n+/)) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
      buf = '';
    }

    while (i < input.length) {
      if (input[i] === '$' && input[i + 1] === '$' && !isEscapedBackslash(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '$' && input[j + 1] === '$' && !isEscapedBackslash(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2 && input.slice(i + 2, end).trim()) {
          flushProse();
          out.push(input.slice(i, end + 2));
          i = end + 2;
          continue;
        }
      }
      if (input[i] === '\\' && input[i + 1] === '[' && !isEscapedBackslash(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '\\' && input[j + 1] === ']' && !isEscapedBackslash(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2 && input.slice(i + 2, end).trim()) {
          flushProse();
          out.push(input.slice(i, end + 2));
          i = end + 2;
          continue;
        }
      }
      buf += input[i];
      i++;
    }
    flushProse();
    return out;
  }

  function wrapParagraphSafe(html) {
    if (!html) return '';
    if (!html.includes('<pre class="math">')) return '<p>' + html + '</p>';
    const parts = html.split(/(<pre class="math">[\s\S]*?<\/pre>)/g);
    let out = '';
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith('<pre class="math">')) {
        out += part;
      } else {
        const cleaned = part.replace(/^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/gi, '');
        if (cleaned) out += '<p>' + cleaned + '</p>';
      }
    }
    return out;
  }

  function ah(url, label) {
    return '<a href="' + esc(url) + '">' + esc(label) + '</a>';
  }

  const PAPER_TYPE_LABELS = {
    numerical: '数值计算',
    ml: '机器学习',
    theory: '理论',
    empirical: '实验实证',
    experimental: '实验实证',
    survey: '综述',
    review: '综述',
    interdisciplinary: '跨学科',
    general: ''
  };

  const PAPER_TYPE_ALIASES = {
    theoretical: '理论',
    experiment: '实验实证',
    empirical: '实验实证',
    survey: '综述',
    machine_learning: '机器学习',
    'machine-learning': '机器学习',
    ai: '机器学习',
    computational: '数值计算',
    scientific_computing: '数值计算',
    cross_disciplinary: '跨学科',
    'cross-disciplinary': '跨学科',
    '数值计算': '数值计算',
    '机器学习': '机器学习',
    '理论': '理论',
    '实验实证': '实验实证',
    '综述': '综述',
    '跨学科': '跨学科'
  };

  function resolvePaperTypeLabel(paperType) {
    if (!str(paperType)) return '';
    const raw = paperType.trim();
    const key = raw.toLowerCase();
    if (key === 'general' || raw === '通用') return '';
    if (Object.hasOwn(PAPER_TYPE_LABELS, key)) return PAPER_TYPE_LABELS[key];
    if (Object.hasOwn(PAPER_TYPE_ALIASES, key)) return PAPER_TYPE_ALIASES[key];
    if (Object.hasOwn(PAPER_TYPE_ALIASES, raw)) return PAPER_TYPE_ALIASES[raw];
    return '';
  }

  const VISUAL_KIND_LABELS = {
    equation: '公式',
    eq: '公式',
    formula: '公式',
    figure: '图',
    fig: '图',
    table: '表',
    tab: '表',
    derivation: '推导',
    algorithm: '算法',
    theorem: '定理',
    proof: '证明',
    '公式': '公式',
    '图': '图',
    '表': '表',
    '推导': '推导',
    '算法': '算法',
    '定理': '定理',
    '证明': '证明'
  };

  function resolveVisualKindLabel(kind) {
    if (!str(kind)) return '';
    const raw = kind.trim();
    const key = raw.toLowerCase();
    return VISUAL_KIND_LABELS[key] || VISUAL_KIND_LABELS[raw] || '';
  }

  const hands = [
    '<h2 style="color:#103f35; background-color:#66cdaa;">📜 研究核心</h2><hr />\n' +
    '<blockquote>初读先写一句话，再决定是否展开。</blockquote>\n' +
    '<h3>📌 一句话总结</h3><p><span style="color:#596b72;">谁用什么办法，解决了什么问题？</span></p>\n' +
    '<h3>🎯 研究问题</h3><p><span style="color:#596b72;">已有方法卡在哪里？</span></p>\n' +
    '<h3>💡 创新点</h3><p><span style="color:#596b72;">最重要的改变是什么？</span></p>\n' +
    '<h3>🧩 不足</h3><p><span style="color:#596b72;">哪项假设限制了结论？</span></p>\n' +
    '<h3>🔖 阅读决策</h3><p><span style="color:#596b72;">是否精读？下次从哪一页继续？</span></p>\n' +
    '<h2 style="color:#125452; background-color:#afeeee;">🔬 研究内容</h2><hr />\n' +
    '<blockquote>把关键图表或标注拖到对应结论旁，保留原文位置。</blockquote>\n' +
    '<h3>⚙️ 方法</h3><p><span style="color:#596b72;">输入 → 核心机制 → 输出</span></p>\n' +
    '<h3>📐 关键公式</h3><p><span style="color:#596b72;">公式号、变量含义、成立条件</span></p>\n' +
    '<h3>💧 数据</h3><p><span style="color:#596b72;">来源、划分与实验工况</span></p>\n' +
    '<h3>🧪 实验</h3><p><span style="color:#596b72;">基线、控制变量与评价指标</span></p>\n' +
    '<h3>📊 证据</h3><p><span style="color:#596b72;">图表编号、关键数值和对照差异</span></p>\n' +
    '<h3>📜 结论</h3><p><span style="color:#596b72;">数据支持到哪一步？</span></p>\n' +
    '<h2 style="color:#004d99; background-color:#87cefa;">🤔 个人总结</h2><hr />\n' +
    '<h3>🙋 重点记录</h3><p><span style="color:#596b72;">我会引用或复用什么？</span></p>\n' +
    '<h3>📌 待解决</h3><p><span style="color:#596b72;">还有哪一点不信服？</span></p>\n' +
    '<h3>💭 思考启发</h3><p><span style="color:#596b72;">迁移到我的课题，需要改变哪些条件？</span></p>\n' +
    '<h3>➡️ 下一步</h3><p><span style="color:#596b72;">要看的文献或要做的实验</span></p>\n',

    '<h2 style="color:#103f35; background-color:#66cdaa;">📜 综述核心</h2><hr />\n' +
    '<blockquote>先看范围、分类图和结论，再决定追哪条线索。</blockquote>\n' +
    '<h3>📌 一句话定位</h3><p><span style="color:#596b72;">这篇综述回答什么问题？</span></p>\n' +
    '<h3>🔍 覆盖范围</h3><p><span style="color:#596b72;">研究对象、时间范围与纳入标准</span></p>\n' +
    '<h3>🗂 分类依据</h3><p><span style="color:#596b72;">用什么维度划分路线？哪些工作跨类？</span></p>\n' +
    '<h2 style="color:#125452; background-color:#afeeee;">🔬 技术路线与原始证据</h2><hr />\n' +
    '<blockquote>每条路线记一篇代表作。涉及性能数字时，回到原论文核对。</blockquote>\n' +
    '<h3>① 路线与代表作</h3><p><span style="color:#596b72;">核心假设、适用场景、原文链接</span></p>\n' +
    '<h3>② 路线与代表作</h3><p><span style="color:#596b72;">在哪些条件下更有优势？</span></p>\n' +
    '<h3>📊 横向对比</h3><p><span style="color:#596b72;">哪些指标可比？哪些结论相互冲突？</span></p>\n' +
    '<h3>🧩 研究空白</h3><p><span style="color:#596b72;">作者指出的局限与我发现的遗漏</span></p>\n' +
    '<h2 style="color:#004d99; background-color:#87cefa;">🤔 个人总结</h2><hr />\n' +
    '<h3>🧭 我的选题</h3><p><span style="color:#596b72;">值得采用的分类或研究路线</span></p>\n' +
    '<h3>📚 追读清单</h3><p><span style="color:#596b72;">原始论文、理由、要核对的图表</span></p>\n' +
    '<h3>➡️ 下一步</h3><p><span style="color:#596b72;">最值得先验证的一个问题</span></p>\n'
  ];

  const compactHands = [
    '<h2 style="color:#103f35;background-color:#e6f4ee;">📜 研究核心</h2><hr />\n' +
    '<h3>📌 一句话定位与问题</h3><p><span style="color:#596b72;">谁用什么方法，解决了哪一关键瓶颈？</span></p>\n' +
    '<h3>💡 创新、局限与阅读决策</h3><p><span style="color:#596b72;">最值得记住的改变、关键前提假设，以及是否精读。</span></p>\n' +
    '<h2 style="color:#125452;background-color:#e8f4f5;">🔬 研究内容</h2><hr />\n' +
    '<h3>⚙️ 核心方法与关键公式</h3><p><span style="color:#596b72;">输入 → 机制/公式编号 → 输出与成立条件。</span></p>\n' +
    '<h3>📊 关键实验与证据摘录</h3><p><span style="color:#596b72;">拖入或记录关键图表、对照基线与反例边界。</span></p>\n' +
    '<h2 style="color:#004d99;background-color:#e8f2fc;">🤔 个人总结</h2><hr />\n' +
    '<h3>💭 启发与疑问</h3><p><span style="color:#596b72;">可复用的思路、尚未信服之处或迁移条件。</span></p>\n' +
    '<h3>➡️ 下一步</h3><p><span style="color:#596b72;">待追读的参考文献或待验证的实验。</span></p>\n',

    '<h2 style="color:#103f35;background-color:#e6f4ee;">📜 综述核心</h2><hr />\n' +
    '<h3>📌 定位、范围与分类维度</h3><p><span style="color:#596b72;">回答什么问题？覆盖范围与作者的分类依据是什么？</span></p>\n' +
    '<h2 style="color:#125452;background-color:#e8f4f5;">🔬 技术路线与原始证据</h2><hr />\n' +
    '<h3>🗂 主流路线与横向对比</h3><p><span style="color:#596b72;">代表作、核心假设、可比指标与结论冲突（关键数字回原文核对）。</span></p>\n' +
    '<h3>🧩 研究空白</h3><p><span style="color:#596b72;">作者指出的局限与自己发现的遗漏。</span></p>\n' +
    '<h2 style="color:#004d99;background-color:#e8f2fc;">🤔 个人总结</h2><hr />\n' +
    '<h3>📚 追读清单与下一步</h3><p><span style="color:#596b72;">值得采用的路线、必读原始论文与优先验证的问题。</span></p>\n'
  ];

  function isValidPage(page, total) {
    return Number.isInteger(page) && page > 0 && Number.isInteger(total) && total > 0 && page <= total;
  }

  function unverifiedText(obj) {
    if (obj && obj.ambiguous) return '待核对（多处匹配）';
    if (obj && obj.anchorMissing) return '待核对（缺原文短引）';
    return '待核对';
  }

  function targetRefText(t) {
    if (!t || typeof t !== 'object') return '';
    if (str(t.ref)) return t.ref.trim();
    if (str(t.anchor)) return t.anchor.trim();
    if (str(t.label)) return t.label.trim();
    return '';
  }

  function formatRefPrefix(ref) {
    if (!ref) return '';
    if (/^\([^)]+\)$/.test(ref)) return '式 ' + esc(ref) + ' → ';
    return esc(ref) + ' → ';
  }

  function renderTargetLinks(item, pdf, lib, total) {
    if (!item || typeof item !== 'object') return '待核对';
    const hasPdf = Boolean(pdf && str(pdf.key) && Number.isInteger(total) && total > 0);
    const safeLib = str(lib) ? lib : 'library';
    const pdfHref = page => 'zotero://open-pdf/' + safeLib + '/items/' + pdf.key + '?page=' + page;

    if (Array.isArray(item.targets) && item.targets.length > 1) {
      const targets = item.targets.filter(t => t && typeof t === 'object');
      if (!targets.length) return unverifiedText(item);

      const evaluated = targets.map(t => ({
        target: t,
        ref: targetRefText(t),
        ok: hasPdf && t.verified === true && !t.ambiguous && isValidPage(t.page, total)
      }));

      const okList = evaluated.filter(e => e.ok);
      if (okList.length === 0) {
        if (item.ambiguous || targets.some(t => t.ambiguous)) return '待核对（多处匹配）';
        if (item.anchorMissing || targets.every(t => t.anchorMissing)) return '待核对（缺原文短引）';
        return '待核对';
      }

      if (okList.length === evaluated.length) {
        const uniquePages = [...new Set(okList.map(e => e.target.page))];
        if (uniquePages.length === 1) {
          const page = uniquePages[0];
          const refs = okList.map(e => e.ref).filter(Boolean);
          const label = refs.length
            ? 'PDF 第 ' + page + ' 页（' + refs.join('、') + '）'
            : 'PDF 第 ' + page + ' 页';
          return ah(pdfHref(page), label);
        }
        return okList.map(e => {
          const link = ah(pdfHref(e.target.page), 'PDF 第 ' + e.target.page + ' 页');
          return formatRefPrefix(e.ref) + link;
        }).join(' · ');
      }

      // Partial verification: link verified targets and explicitly mark unverified ones.
      return evaluated.map(e => {
        if (e.ok) {
          const link = ah(pdfHref(e.target.page), 'PDF 第 ' + e.target.page + ' 页');
          return formatRefPrefix(e.ref) + link;
        }
        const reason = unverifiedText(e.target);
        return e.ref ? esc(e.ref) + ' ' + reason : reason;
      }).join(' · ');
    }

    if (hasPdf && item.verified === true && !item.ambiguous && isValidPage(item.page, total)) {
      return ah(pdfHref(item.page), 'PDF 第 ' + item.page + ' 页');
    }

    return unverifiedText(item);
  }

  function normalizeStepText(entry) {
    if (str(entry)) return entry.trim();
    if (Array.isArray(entry)) {
      return entry.map(x => String(x ?? '').trim()).filter(Boolean).join(' — ');
    }
    if (entry && typeof entry === 'object') {
      const head = [entry.label, entry.title, entry.name, entry.step].find(str);
      const body = [entry.detail, entry.description, entry.why, entry.content, entry.text].find(str);
      if (head && body) return '**' + head.trim() + '**：' + body.trim();
      if (head) return head.trim();
      if (body) return body.trim();
      return Object.values(entry).map(x => String(x ?? '').trim()).filter(Boolean).join(' — ');
    }
    return '';
  }

  function hasLeadingEmoji(s) {
    return /^[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(s);
  }

  function renderStructure(structure) {
    if (!structure || typeof structure !== 'object') return '';
    const kind = str(structure.kind) ? structure.kind.trim().toLowerCase() : '';
    const rawTitle = str(structure.caption)
      ? structure.caption.trim()
      : (str(structure.title) ? structure.title.trim() : '');

    if (kind === 'table') {
      const headersSource = Array.isArray(structure.headers)
        ? structure.headers
        : (Array.isArray(structure.columns) ? structure.columns : []);
      const headers = headersSource.map(h => String(h ?? '').trim()).filter(Boolean);

      const rawRows = Array.isArray(structure.rows)
        ? structure.rows
        : (Array.isArray(structure.items) ? structure.items : []);
      const rows = rawRows.map(r => {
        if (Array.isArray(r)) return r.map(c => String(c ?? '').trim());
        if (r && typeof r === 'object') {
          if (headers.length && headers.some(h => Object.hasOwn(r, h))) {
            return headers.map(h => String(r[h] ?? '').trim());
          }
          return Object.values(r).map(c => String(c ?? '').trim());
        }
        if (str(r)) return [r.trim()];
        return [];
      }).filter(r => r.some(Boolean));

      if (!rows.length) return '';
      const colCount = Math.max(headers.length, ...rows.map(r => r.length));
      const headingText = rawTitle ? (hasLeadingEmoji(rawTitle) ? rawTitle : '📊 ' + rawTitle) : '📊 结构对比';
      const cellBase = 'border:1px solid #d5dfe3;padding:6px 8px;vertical-align:top;word-break:normal;overflow-wrap:break-word;';
      const thead = headers.length
        ? '<thead><tr>' + Array.from({ length: colCount }, (_, i) =>
          '<th style="' + cellBase + 'background-color:#eef5f8;color:#193c47;text-align:left;">' + formatInline(headers[i] || '') + '</th>'
        ).join('') + '</tr></thead>'
        : '';
      const tbody = '<tbody>' + rows.map((r, idx) =>
        '<tr>' + Array.from({ length: colCount }, (_, i) =>
          '<td style="' + cellBase + 'background-color:' + (idx % 2 ? '#f8fbfc' : '#ffffff') + ';color:#193c47;">' + formatInline(r[i] || '') + '</td>'
        ).join('') + '</tr>'
      ).join('') + '</tbody>';
      return '<h3>' + esc(headingText) + '</h3>' +
        '<table style="border-collapse:collapse;width:100%;margin:6px 0;">' + thead + tbody + '</table>';
    }

    if (kind === 'flow') {
      const rawSteps = Array.isArray(structure.steps)
        ? structure.steps
        : (Array.isArray(structure.items) ? structure.items : (Array.isArray(structure.rows) ? structure.rows : []));
      const steps = rawSteps.map(normalizeStepText).filter(Boolean);
      if (!steps.length) return '';

      const headingText = rawTitle ? (hasLeadingEmoji(rawTitle) ? rawTitle : '🔄 ' + rawTitle) : '🔄 核心流程';
      const compact = steps.length <= 6 && steps.every(s => s.length <= 32);
      if (compact) {
        return '<h3>' + esc(headingText) + '</h3>' +
          '<p style="background-color:#f4f8fa;border:1px solid #d5dfe3;padding:8px 10px;word-break:normal;overflow-wrap:break-word;">' +
          steps.map(s => formatInline(s)).join(' <span style="color:#516865;">→</span> ') +
          '</p>';
      }
      return '<h3>' + esc(headingText) + '</h3><ol>' +
        steps.map((s, i) => '<li><p>' + (i > 0 ? '<span style="color:#516865;">→ </span>' : '') + formatInline(s) + '</p></li>').join('') +
        '</ol>';
    }

    if (kind === 'list') {
      const rawItems = Array.isArray(structure.items)
        ? structure.items
        : (Array.isArray(structure.rows) ? structure.rows : (Array.isArray(structure.steps) ? structure.steps : []));
      const listItems = rawItems.map(normalizeStepText).filter(Boolean);
      if (!listItems.length) return '';

      const headingText = rawTitle ? (hasLeadingEmoji(rawTitle) ? rawTitle : '📋 ' + rawTitle) : '📋 结构要点';
      return '<h3>' + esc(headingText) + '</h3><ul>' +
        listItems.map(s => '<li><p>' + formatInline(s) + '</p></li>').join('') +
        '</ul>';
    }

    return '';
  }

  function normOverlap(s) {
    return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  function isSafeCropDataURI(uri) {
    if (!str(uri)) return false;
    return /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(uri.trim());
  }

  function stripOuterMathDelimiters(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
      const inner = s.slice(2, -2);
      if (!inner.includes('$$')) return inner.trim();
    }
    if (s.startsWith('\\[') && s.endsWith('\\]') && s.length > 4) {
      const inner = s.slice(2, -2);
      if (!inner.includes('\\]')) return inner.trim();
    }
    if (s.startsWith('\\(') && s.endsWith('\\)') && s.length > 4) {
      const inner = s.slice(2, -2);
      if (!inner.includes('\\)')) return inner.trim();
    }
    if (s.startsWith('$') && s.endsWith('$') && !s.startsWith('$$') && s.length > 2) {
      const inner = s.slice(1, -1);
      if (!/(?<!\\)\$/.test(inner)) return inner.trim();
    }
    return s;
  }

  function renderFormulaBlock(rawFormula) {
    const tex = stripOuterMathDelimiters(rawFormula);
    if (!tex) return '';
    const m = getMath();
    if (m && typeof m.formatMathNode === 'function') {
      const rendered = m.formatMathNode(tex, true);
      if (!rendered) return '';
      return wrapParagraphSafe(rendered);
    }
    const hasControl = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(tex);
    const hasDollar = /(?<!\\)\$/.test(tex);
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < tex.length; i++) {
      if (tex[i] === '\\') { i++; continue; }
      if (tex[i] === '{') depth++;
      else if (tex[i] === '}') {
        depth--;
        if (depth < 0) { balanced = false; break; }
      }
    }
    if (!hasControl && !hasDollar && balanced && depth === 0 && tex.length <= 600) {
      return '<pre class="math">$$' + esc(tex) + '$$</pre>';
    }
    return '<p>' + esc(tex) + '</p>';
  }

  function renderVisualItem(item, pdf, lib, total, opts) {
    if (!item || typeof item !== 'object' || !str(item.label)) return '';
    const hasReading = str(item.reading);
    const hasNumbers = str(item.numbers);
    const hasSupports = str(item.supports);
    const hasStructured = hasReading || hasNumbers || hasSupports;
    const hasWhy = str(item.why);
    const hasFormula = str(item.formula);
    if (!hasStructured && !hasWhy && !hasFormula) return '';

    const options = opts && typeof opts === 'object' ? opts : {};
    const kindLabel = resolveVisualKindLabel(item.kind);
    const rawKind = str(item.kind) ? item.kind.trim().toLowerCase() : '';
    const isMathKind = rawKind === 'equation' || rawKind === 'derivation' || kindLabel === '公式' || kindLabel === '推导';
    const kindBadge = kindLabel
      ? '<span style="display:inline-block;background-color:#eef4f6;color:#2b5360;padding:1px 6px;border-radius:3px;font-size:12px;margin-right:2px;">' + esc(kindLabel) + '</span> '
      : '';
    const linksHtml = renderTargetLinks(item, pdf, lib, total);
    const formulaHtml = hasFormula ? renderFormulaBlock(item.formula) : '';

    const lines = [];
    if (hasStructured) {
      if (hasWhy) {
        const wNorm = normOverlap(item.why);
        const structuredNorms = [item.reading, item.numbers, item.supports].filter(str).map(normOverlap).filter(Boolean);
        const duplicated = !wNorm || structuredNorms.some(sn => wNorm.includes(sn) || sn.includes(wNorm));
        if (!duplicated) {
          lines.push(formatInline(item.why.trim()));
        }
      }
      if (isMathKind) {
        if (hasReading) lines.push('<strong>变量与含义</strong>：' + formatInline(item.reading.trim()));
        if (hasNumbers) lines.push('<strong>条件与参数</strong>：' + formatInline(item.numbers.trim()));
        if (hasSupports) lines.push('<strong>作用与边界</strong>：' + formatInline(item.supports.trim()));
      } else {
        if (hasReading) lines.push('<strong>读法</strong>：' + formatInline(item.reading.trim()));
        if (hasNumbers) lines.push('<strong>关键数据</strong>：' + formatInline(item.numbers.trim()));
        if (hasSupports) lines.push('<strong>结论与边界</strong>：' + formatInline(item.supports.trim()));
      }
    } else if (hasWhy) {
      lines.push(formatInline(item.why.trim()));
    }

    let cropHtml = '';
    const clip = item.clip;
    const clipPageValid = !clip || clip.page == null || isValidPage(clip.page, total);
    if (options.embedCrops === true && item.verified === true && !item.ambiguous && clip && typeof clip === 'object' && clipPageValid && isSafeCropDataURI(clip.dataURI)) {
      const uri = clip.dataURI.trim();
      const widthNum = Number(clip.width);
      const heightNum = Number(clip.height);
      const widthAttr = Number.isFinite(widthNum) && widthNum > 0 ? ' width="' + Math.round(widthNum) + '"' : '';
      const heightAttr = Number.isFinite(heightNum) && heightNum > 0 ? ' height="' + Math.round(heightNum) + '"' : '';
      const keyAttr = str(clip.attachmentKey) && /^[A-Z0-9]{8}$/i.test(clip.attachmentKey.trim())
        ? ' data-attachment-key="' + esc(clip.attachmentKey.trim()) + '"'
        : '';
      const defaultCaption = Number.isInteger(clip.page) && clip.page > 0
        ? '来源：PDF 第 ' + clip.page + ' 页 · 原文裁片（不含私人标注）'
        : '来源：原文裁片（不含私人标注）';
      const caption = str(clip.caption) ? clip.caption.trim() : defaultCaption;
      const altText = str(clip.caption) ? clip.caption.trim() : item.label.trim();
      cropHtml = '<p><img src="' + esc(uri) + '" alt="' + esc(altText) + '"' + widthAttr + heightAttr + keyAttr +
        ' style="max-width:100%;height:auto;border:1px solid #dbe4e2;border-radius:4px;" /><br />' +
        '<small style="color:#516865;">' + esc(caption) + '</small></p>';
    }

    const headHtml = kindBadge + linksHtml + '　<strong>' + formatInline(item.label.trim()) + '</strong>';
    if (formulaHtml) {
      const bodyHtml = lines.length ? wrapParagraphSafe(lines.join('<br />')) : '';
      return '<li>' + wrapParagraphSafe(headHtml) + formulaHtml + bodyHtml + cropHtml + '</li>';
    }

    return '<li>' +
      wrapParagraphSafe(headHtml + (lines.length ? '<br />' + lines.join('<br />') : '')) +
      cropHtml + '</li>';
  }

  function renderParagraphs(text, inlineFormat) {
    if (!inlineFormat) {
      const paras = String(text || '').split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
      if (!paras.length) return '';
      return paras.map(p => '<p>' + esc(p) + '</p>').join('');
    }
    const paras = splitParagraphsPreservingBlockMath(text);
    if (!paras.length) return '';
    return paras.map(p => wrapParagraphSafe(formatInline(p))).join('');
  }

  function renderLimits(limits) {
    let lines = [];
    if (Array.isArray(limits)) {
      lines = limits.filter(str).map(s => s.trim());
    } else if (str(limits)) {
      lines = limits.split(/\r?\n+/)
        .map(s => s.trim().replace(/^(?:[-•*]|\d+[.、])\s*/, '').trim())
        .filter(Boolean);
    }
    if (!lines.length) return '';
    if (lines.length === 1) {
      return '<h3>⚠️ 局限与边界条件</h3>' + wrapParagraphSafe(formatInline(lines[0]));
    }
    return '<h3>⚠️ 局限与边界条件</h3><ul>' +
      lines.map(l => '<li>' + wrapParagraphSafe(formatInline(l)) + '</li>').join('') +
      '</ul>';
  }

  function cnText(s) {
    return /[\u4e00-\u9fff]/.test(s) && ((s.match(/[\u4e00-\u9fff]/g) || []).length > Math.min(6, s.trim().length / 3));
  }

  async function renderNoteHTML(arg0, pdfArg, reviewArg, recordArg, settingsArg, zoteroArg) {
    let ctx;
    if (arg0 && typeof arg0 === 'object' && 'topItem' in arg0 && typeof arg0.getField !== 'function') {
      ctx = arg0;
    } else {
      ctx = {
        topItem: arg0,
        pdf: pdfArg,
        review: reviewArg,
        record: recordArg,
        settings: settingsArg,
        Zotero: zoteroArg
      };
    }

    const topItem = ctx.topItem;
    const pdf = ctx.pdf || null;
    const review = Boolean(ctx.review);
    const record = ctx.record || null;
    const settings = ctx.settings && typeof ctx.settings === 'object' ? ctx.settings : {};
    const Z = ctx.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);

    const field = (item, k) => {
      try { return String(item?.getField?.(k) || '').trim(); } catch { return ''; }
    };
    const f = k => field(topItem, k);
    const title = f('title');
    const abs = f('abstractNote');
    const doi = f('DOI').replace(/^https?:\/\/doi\.org\//i, '');
    const extra = k => (f('extra').split(/\r?\n/).find(s => s.toLowerCase().startsWith(k.toLowerCase() + ':')) || '').slice(k.length + 1).trim();

    let lib = 'library';
    if (Z && Z.Libraries) {
      try {
        if (topItem && topItem.libraryID !== undefined && topItem.libraryID !== Z.Libraries.userLibraryID) {
          const grp = Z.Libraries.get?.(topItem.libraryID);
          if (grp && grp.groupID) lib = 'groups/' + grp.groupID;
        }
      } catch {
        lib = 'library';
      }
    }

    let files = [];
    try {
      const attIDs = typeof topItem?.getAttachments === 'function' ? topItem.getAttachments() : [];
      if (Z && Z.Items && typeof Z.Items.get === 'function' && attIDs && attIDs.length) {
        files = Z.Items.get(attIDs).filter(a => a && typeof a.isPDFAttachment === 'function' && a.isPDFAttachment());
      } else if (pdf) {
        files = [pdf];
      }
    } catch {
      files = pdf ? [pdf] : [];
    }

    const links = [
      ...(topItem?.key ? [ah('zotero://select/' + lib + '/items/' + topItem.key, '文库条目')] : []),
      ...files.filter(a => str(a?.key)).map((a, i) => ah('zotero://open-pdf/' + lib + '/items/' + a.key, 'PDF' + (i ? ' ' + (i + 1) : '')))
    ];
    if (/^10\.\d+\//.test(doi)) links.push(ah('https://doi.org/' + doi, 'DOI'));
    if (/^https?:\/\//i.test(f('url'))) links.push(ah(f('url'), '原文网页'));

    let cn = cnText(title) ? '' : (f('titleTranslation') || extra('titleTranslation'));
    let zh = cnText(abs) ? '' : (f('abstractTranslation') || extra('abstractTranslation'));

    const on = k => settings[k] !== '关闭';
    const embedCrops = settings['嵌入关键原图'] === '开启';

    let guide = '';
    let machine = false;
    const { result: ai, model, provider, count, quality, parts } = record || {};
    const total = Number.isInteger(count) && count > 0 ? count : 0;
    const full = total > 0;

    if (ai && typeof ai === 'object') {
      cn = cnText(title) ? '' : (str(ai.title) ? ai.title.trim() : cn);
      zh = cnText(abs) ? '' : (str(ai.abstract) ? ai.abstract.trim() : zh);
      machine = Boolean(str(ai.abstract) && !cnText(abs));

      if (!ai.translationOnly) {
        const itemsOf = k => (Array.isArray(ai[k]) ? ai[k] : []);
        const sections = [];

        // 1. Focus (positioning) FIRST, with optional paperType badge
        if (str(ai.focus)) {
          const typeLabel = resolvePaperTypeLabel(ai.paperType);
          const badge = typeLabel
            ? '<span style="display:inline-block;background-color:#e9e1f7;color:#513975;padding:1px 6px;border-radius:3px;font-size:12px;margin-right:2px;">' + esc(typeLabel) + '</span> '
            : '';
          sections.push(
            '<blockquote><strong>' + (review ? '综述定位' : '论文定位') + '</strong>　' + badge + formatInline(ai.focus.trim()) + '</blockquote>'
          );
        }

        // 2. Intuitive mechanism / core idea
        if (str(ai.mechanism)) {
          sections.push(
            '<h3>' + (review ? '💡 核心思路' : '💡 直观机制') + '</h3>' + renderParagraphs(ai.mechanism, true)
          );
        }

        // 3. Dynamic structure overview (table / flow / list)
        const structureHtml = renderStructure(ai.structure);
        if (structureHtml) sections.push(structureHtml);

        // 4. Highlights / framework features
        const features = itemsOf('features').filter(str);
        if (features.length) {
          sections.push(
            '<h3>' + (review ? '🗂 领域框架与分类思路' : '✨ 本文值得关注的地方') + '</h3><ul>' +
            features.map(v => '<li>' + wrapParagraphSafe(formatInline(v.trim())) + '</li>').join('') +
            '</ul>'
          );
        }

        // 5. Key terms (purple alternating table)
        const terms = itemsOf('terms').filter(t => t && str(t.term) && str(t.meaning));
        if (on('关键术语') && terms.length) {
          sections.push(
            '<h3>🔑 关键术语与前置知识</h3><table style="width:100%;border-collapse:collapse;"><tbody>' +
            terms.map((v, i) =>
              '<tr><td style="background-color:' + (i % 2 ? '#f8f6fc' : '#efeaf8') +
              ';color:#382955;padding:6px 8px;word-break:normal;overflow-wrap:break-word;"><strong>' +
              formatInline(v.term.trim()) + '</strong><br />' + formatInline(v.meaning.trim()) + '</td></tr>'
            ).join('') +
            '</tbody></table>'
          );
        }

        // 6. Recommended reading route (full-text only)
        const route = full ? itemsOf('route').filter(p => p && str(p.label) && str(p.why)) : [];
        if (full && on('推荐阅读路线') && route.length) {
          sections.push(
            '<h3>🗺️ 推荐阅读路线</h3><ol>' +
            route.map(p =>
              '<li>' + wrapParagraphSafe(
                renderTargetLinks(p, pdf, lib, total) + '　<strong>' + formatInline(p.label.trim()) + '</strong><br />' +
                formatInline(p.why.trim())
              ) + '</li>'
            ).join('') +
            '</ol>'
          );
        }

        // 7. Key visuals & equations (full-text only)
        if (full && on('重点图表公式')) {
          const visualItems = itemsOf('visuals')
            .map(v => renderVisualItem(v, pdf, lib, total, { embedCrops }))
            .filter(Boolean);
          if (visualItems.length) {
            sections.push('<h3>📐 重点图表与公式</h3><ol>' + visualItems.join('') + '</ol>');
          }
        }

        // 8. Representative literature clues (review + full-text only)
        const papers = (review && full) ? itemsOf('papers').filter(p => p && str(p.label) && str(p.why)) : [];
        if (papers.length) {
          sections.push(
            '<h3>📚 代表性文献线索</h3><ol>' +
            papers.map(p =>
              '<li><p>' + renderTargetLinks(p, pdf, lib, total) + '　<strong>' + formatInline(p.label.trim()) + '</strong><br />' +
              formatInline(p.why.trim()) + '</p></li>'
            ).join('') +
            '</ol>'
          );
        }

        // 9. Limitations & boundary conditions (AFTER evidence)
        const limitsHtml = renderLimits(ai.limits);
        if (limitsHtml) sections.push(limitsHtml);

        // 10. Guiding questions
        const questions = itemsOf('questions').filter(str);
        if (on('引导问题') && questions.length) {
          sections.push(
            '<h3>' + (review ? '🔎 比较与追读问题' : '🔎 带着问题读原文') + '</h3><ol>' +
            questions.map(q => '<li>' + wrapParagraphSafe(formatInline(q.trim())) + '</li>').join('') +
            '</ol>'
          );
        }

        // 11. Technical & status footer at the END of the AI guide
        const footerParts = ['PaperGuide'];
        if (str(model)) footerParts.push(model.trim());
        if (str(provider)) footerParts.push(provider.trim());
        footerParts.push(
          full
            ? ('已提交 ' + total + ' 页图文' + (Number(parts) > 1 ? '，分批阅读后综合' : ''))
            : '仅题名和摘要，未读全文'
        );
        if (record?.offlineRelayout) footerParts.push('离线重排（未联网）');
        else if (record?.fromCache) footerParts.push('已载入本地缓存（未联网）');

        const MODULE_LABELS = { translation: '译文', visuals: '图表公式', guide: '导读' };
        if (Array.isArray(record?.modules) && record.modules.filter(str).length) {
          footerParts.push('模块刷新：' + record.modules.filter(str).map(s => MODULE_LABELS[s.trim()] || s.trim()).join('、'));
        } else if (str(record?.modules)) {
          footerParts.push('模块刷新：' + (MODULE_LABELS[record.modules.trim()] || record.modules.trim()));
        } else if (record?.modules && typeof record.modules === 'object') {
          const mods = Object.keys(record.modules).filter(str).map(k => MODULE_LABELS[k.trim()] || k.trim());
          if (mods.length) footerParts.push('模块刷新：' + mods.join('、'));
        }

        if (str(quality)) footerParts.push(quality.trim());
        footerParts.push('页码链接仅表示原文位置匹配，推导与结论请回原文核对');

        sections.push(
          '<p style="font-size:12px;color:#516865;margin-top:12px;"><em>' + esc(footerParts.join(' · ')) + '</em></p>'
        );

        guide = '<h2 style="color:#513975;background-color:#e9e1f7;">🧭 AI 阅读导引</h2><hr />' + sections.join('');
      }
    }

    // Metadata header & green table
    const allCreators = typeof topItem?.getCreators === 'function' ? topItem.getCreators() : [];
    const authors = allCreators.filter(c => c && (c.creatorType === 'author' || c.creatorTypeID === 1));
    const people = (authors.length ? authors : allCreators)
      .map(c => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
      .filter(Boolean);
    const year = (f('date').match(/(?:18|19|20)\d{2}/) || [])[0];
    const date = f('date').split('T')[0];

    let s = '<h1 style="color:#193c47; background-color:#eef9fd; padding:8px; word-break:normal; overflow-wrap:break-word;">' +
      esc((date ? '(' + date + ') ' : '') + (title || '未命名')) + '</h1>';
    if (cn && cn !== title) {
      s += '<p style="color:#193c47; background-color:#eef9fd; padding:8px; word-break:normal; overflow-wrap:break-word;"><strong>' +
        esc(cn) + '</strong></p>';
    }

    s += '<table style="width:100%;border-collapse:collapse;"><tbody>';
    let rowIdx = 0;
    const addRow = (label, valueHtml, bg, wrapMode) => {
      if (!valueHtml) return;
      const cellBg = bg || (++rowIdx % 2 ? '#dbeedd' : '#f3faf4');
      const wrapStyle = wrapMode === 'anywhere'
        ? 'word-break:normal;overflow-wrap:anywhere;'
        : 'word-break:normal;overflow-wrap:break-word;';
      s += '<tr><td style="color:#193c47;background-color:' + cellBg + ';padding:8px;' + wrapStyle + '">' +
        (label ? '<strong>' + esc(label) + '</strong>　' : '') + valueHtml + '</td></tr>';
    };

    if (people.length) {
      addRow('作者', esc(people.slice(0, 6).join(' · ') + (people.length > 6 ? ' 等' : '')));
    }

    const journal = f('publicationTitle');
    const conference = f('proceedingsTitle') || f('conferenceName') || extra('Conference Name');
    const repo = f('repository');
    const venue = journal || conference || repo || f('bookTitle') || f('university') || f('publisher') || f('institution');
    const vol = f('volume') + (f('issue') ? '(' + f('issue') + ')' : '');
    const pub = [venue, year, vol, f('pages') || f('articleNumber'), repo && extra('arXiv')].filter(Boolean);
    if (pub.length) {
      addRow(journal ? '期刊' : conference ? '会议' : repo ? '预印本' : '来源', esc(pub.join(' · ')));
    }

    if (journal) {
      let rank = '';
      try {
        const el = await Z?.ZoteroStyle?.api?.renderCell?.(topItem, 'publicationTags');
        rank = Array.from(el?.childNodes || []).map(x => x.textContent?.trim()).filter(Boolean).join(' · ');
      } catch {
        // Ignore if Zotero Style plugin is absent.
      }
      const fallbackRank = ['JCR', '中科院分区', '中科院大类分区', '影响因子']
        .map(k => (extra(k) ? k + ' ' + extra(k) : ''))
        .filter(Boolean)
        .join(' · ');
      addRow('期刊指标', esc(rank || fallbackRank));
    }

    addRow('直达', links.join('　·　'), null, 'anywhere');

    const tags = (typeof topItem?.getTags === 'function' ? topItem.getTags() : []).filter(t => t && str(t.tag));
    const stateTags = tags.filter(t => t.tag.startsWith('/')).map(t => t.tag);
    const manualTags = tags.filter(t => !t.tag.startsWith('/') && (!t.type || t.tag.startsWith('#'))).map(t => t.tag);
    const autoTags = tags.filter(t => t.type && !/^[#/]/.test(t.tag)).map(t => t.tag);

    addRow('个人标签', esc(manualTags.join(' · ')));
    addRow('关键词', esc(autoTags.slice(0, 4).join(' · ')));

    const abstractText = zh || abs;
    if (str(abstractText)) {
      const absLabel = zh
        ? (machine ? ('中文摘要 · ' + (str(provider) ? provider.trim() : 'AI')) : '摘要翻译')
        : '摘要';
      const absParas = zh
        ? splitParagraphsPreservingBlockMath(abstractText)
        : abstractText.split(/\r?\n+/).map(p => p.trim()).filter(Boolean);
      const absHtml = absParas.length > 1
        ? absParas.map(p => (zh ? wrapParagraphSafe(formatInline(p)) : '<p>' + esc(p) + '</p>')).join('')
        : (zh ? formatInline(absParas[0]) : esc(absParas[0]));
      if (absParas.length > 1) {
        s += '<tr><td style="color:#193c47;background-color:#fff6e4;padding:8px;word-break:normal;overflow-wrap:break-word;"><strong>' +
          esc(absLabel) + '</strong>' + absHtml + '</td></tr>';
      } else {
        addRow(absLabel, absHtml, '#fff6e4');
      }
    }

    const annCount = files.reduce((acc, x) => {
      try {
        const anns = typeof x.getAnnotations === 'function' ? x.getAnnotations() : [];
        return acc + anns.filter(m => m && (m.annotationText || (m.annotationComment && m.annotationType === 'note'))).length;
      } catch {
        return acc;
      }
    }, 0);
    addRow('建卡', esc([new Date().toLocaleDateString(), ...stateTags, annCount ? annCount + ' 条文字标注' : ''].filter(Boolean).join('　·　')));

    const original = (zh && abs && zh !== abs)
      ? '<h2 style="color:#436363;background-color:#eef3f3;">📄 摘要原文</h2><hr />' + renderParagraphs(abs, false)
      : '';

    const handTemplates = settings['手写区模板'] === '完整' ? hands : compactHands;
    return s + '</tbody></table>' + guide + handTemplates[review ? 1 : 0] + original;
  }

  function isWrappedSchemaV9(s) {
    if (!/^<div\b[^>]*\bdata-schema-version=["']9["'][^>]*>/i.test(s) || !/<\/div>$/i.test(s)) {
      return false;
    }
    const tagRe = /<(\/?)div\b[^>]*>/gi;
    let depth = 0;
    let m;
    let closedAtEnd = false;
    while ((m = tagRe.exec(s)) !== null) {
      if (m[1]) {
        depth--;
        if (depth === 0) {
          closedAtEnd = (m.index + m[0].length === s.length);
          break;
        }
      } else {
        depth++;
      }
    }
    return depth === 0 && closedAtEnd;
  }

  function prepareNoteForZotero(html) {
    const s = String(html ?? '').trim();
    if (!s) return '<div data-schema-version="9"></div>';
    if (isWrappedSchemaV9(s)) return s;
    return '<div data-schema-version="9">' + s + '</div>';
  }

  const api = {
    hands,
    compactHands,
    PAPER_TYPE_LABELS,
    renderTargetLinks,
    renderStructure,
    renderVisualItem,
    renderNoteHTML,
    prepareNoteForZotero
  };

  root.PG_Render = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
