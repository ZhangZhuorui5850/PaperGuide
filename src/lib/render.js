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
    '作者主张': '<span style="background-color:rgba(217,145,26,0.18);color:#b06d0c;">〔作者主张〕</span>',
    '实验观测': '<span style="background-color:rgba(25,135,84,0.18);color:#1f8a5b;">〔实验观测〕</span>',
    'AI推断': '<span style="background-color:rgba(115,85,200,0.18);color:#7055c8;">〔AI 推断〕</span>'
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
    '<h2 style="color:#1f8a5b;">§ 研究核心</h2><hr />\n' +
    '<blockquote><p>初读先写一句话，再决定是否展开。</p></blockquote>\n' +
    '<h3>一句话总结</h3><p><em><span style="color:#6b788e;">谁用什么办法，解决了什么问题？</span></em></p>\n' +
    '<h3>研究问题</h3><p><em><span style="color:#6b788e;">已有方法卡在哪里？</span></em></p>\n' +
    '<h3>创新点</h3><p><em><span style="color:#6b788e;">最重要的改变是什么？</span></em></p>\n' +
    '<h3>不足</h3><p><em><span style="color:#6b788e;">哪项假设限制了结论？</span></em></p>\n' +
    '<h3>阅读决策</h3><p><em><span style="color:#6b788e;">是否精读？下次从哪一页继续？</span></em></p>\n' +
    '<h2 style="color:#148299;">§ 研究内容</h2><hr />\n' +
    '<blockquote><p>把关键图表或标注拖到对应结论旁，保留原文位置。</p></blockquote>\n' +
    '<h3>方法</h3><p><em><span style="color:#6b788e;">输入 → 核心机制 → 输出</span></em></p>\n' +
    '<h3>关键公式</h3><p><em><span style="color:#6b788e;">公式号、变量含义、成立条件</span></em></p>\n' +
    '<h3>数据</h3><p><em><span style="color:#6b788e;">来源、划分与实验工况</span></em></p>\n' +
    '<h3>实验</h3><p><em><span style="color:#6b788e;">基线、控制变量与评价指标</span></em></p>\n' +
    '<h3>证据</h3><p><em><span style="color:#6b788e;">图表编号、关键数值和对照差异</span></em></p>\n' +
    '<h3>结论</h3><p><em><span style="color:#6b788e;">数据支持到哪一步？</span></em></p>\n' +
    '<h2 style="color:#6356c7;">§ 个人总结</h2><hr />\n' +
    '<h3>重点记录</h3><p><em><span style="color:#6b788e;">我会引用或复用什么？</span></em></p>\n' +
    '<h3>待解决</h3><p><em><span style="color:#6b788e;">还有哪一点不信服？</span></em></p>\n' +
    '<h3>思考启发</h3><p><em><span style="color:#6b788e;">迁移到我的课题，需要改变哪些条件？</span></em></p>\n' +
    '<h3>下一步</h3><p><em><span style="color:#6b788e;">要看的文献或要做的实验</span></em></p>\n',

    '<h2 style="color:#1f8a5b;">§ 综述核心</h2><hr />\n' +
    '<blockquote><p>先看范围、分类图和结论，再决定追哪条线索。</p></blockquote>\n' +
    '<h3>一句话定位</h3><p><em><span style="color:#6b788e;">这篇综述回答什么问题？</span></em></p>\n' +
    '<h3>覆盖范围</h3><p><em><span style="color:#6b788e;">研究对象、时间范围与纳入标准</span></em></p>\n' +
    '<h3>分类依据</h3><p><em><span style="color:#6b788e;">用什么维度划分路线？哪些工作跨类？</span></em></p>\n' +
    '<h2 style="color:#148299;">§ 技术路线与原始证据</h2><hr />\n' +
    '<blockquote><p>每条路线记一篇代表作。涉及性能数字时，回到原论文核对。</p></blockquote>\n' +
    '<h3>① 路线与代表作</h3><p><em><span style="color:#6b788e;">核心假设、适用场景、原文链接</span></em></p>\n' +
    '<h3>② 路线与代表作</h3><p><em><span style="color:#6b788e;">在哪些条件下更有优势？</span></em></p>\n' +
    '<h3>横向对比</h3><p><em><span style="color:#6b788e;">哪些指标可比？哪些结论相互冲突？</span></em></p>\n' +
    '<h3>研究空白</h3><p><em><span style="color:#6b788e;">作者指出的局限与我发现的遗漏</span></em></p>\n' +
    '<h2 style="color:#6356c7;">§ 个人总结</h2><hr />\n' +
    '<h3>我的选题</h3><p><em><span style="color:#6b788e;">值得采用的分类或研究路线</span></em></p>\n' +
    '<h3>追读清单</h3><p><em><span style="color:#6b788e;">原始论文、理由、要核对的图表</span></em></p>\n' +
    '<h3>下一步</h3><p><em><span style="color:#6b788e;">最值得先验证的一个问题</span></em></p>\n'
  ];

  const compactHands = [
    '<h2 style="color:#1f8a5b;">§ 研究核心</h2><hr />\n' +
    '<h3>一句话定位与问题</h3><p><em><span style="color:#6b788e;">谁用什么方法，解决了哪一关键瓶颈？</span></em></p>\n' +
    '<h3>创新、局限与阅读决策</h3><p><em><span style="color:#6b788e;">最值得记住的改变、关键前提假设，以及是否精读。</span></em></p>\n' +
    '<h2 style="color:#148299;">§ 研究内容</h2><hr />\n' +
    '<h3>核心方法与关键公式</h3><p><em><span style="color:#6b788e;">输入 → 机制/公式编号 → 输出与成立条件。</span></em></p>\n' +
    '<h3>关键实验与证据摘录</h3><p><em><span style="color:#6b788e;">拖入或记录关键图表、对照基线与反例边界。</span></em></p>\n' +
    '<h2 style="color:#6356c7;">§ 个人总结</h2><hr />\n' +
    '<h3>启发与疑问</h3><p><em><span style="color:#6b788e;">可复用的思路、尚未信服之处或迁移条件。</span></em></p>\n' +
    '<h3>下一步</h3><p><em><span style="color:#6b788e;">待追读的参考文献或待验证的实验。</span></em></p>\n',

    '<h2 style="color:#1f8a5b;">§ 综述核心</h2><hr />\n' +
    '<h3>定位、范围与分类维度</h3><p><em><span style="color:#6b788e;">回答什么问题？覆盖范围与作者的分类依据是什么？</span></em></p>\n' +
    '<h2 style="color:#148299;">§ 技术路线与原始证据</h2><hr />\n' +
    '<h3>主流路线与横向对比</h3><p><em><span style="color:#6b788e;">代表作、核心假设、可比指标与结论冲突（关键数字回原文核对）。</span></em></p>\n' +
    '<h3>研究空白</h3><p><em><span style="color:#6b788e;">作者指出的局限与自己发现的遗漏。</span></em></p>\n' +
    '<h2 style="color:#6356c7;">§ 个人总结</h2><hr />\n' +
    '<h3>追读清单与下一步</h3><p><em><span style="color:#6b788e;">值得采用的路线、必读原始论文与优先验证的问题。</span></em></p>\n'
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
      const headingText = rawTitle || '结构对比';
      const cellBase = 'border:1px solid rgba(128,142,175,0.22);padding:7px 10px;vertical-align:top;word-break:normal;overflow-wrap:break-word;';
      const colAttr = i => (i === 0 && colCount >= 2 ? ' data-colwidth="116"' : '');
      const thead = headers.length
        ? '<thead><tr>' + Array.from({ length: colCount }, (_, i) =>
          '<th' + colAttr(i) + ' style="' + cellBase + 'background-color:rgba(96,122,205,0.14);text-align:left;">' + formatInline(headers[i] || '') + '</th>'
        ).join('') + '</tr></thead>'
        : '';
      const tbody = '<tbody>' + rows.map((r, idx) =>
        '<tr>' + Array.from({ length: colCount }, (_, i) => {
          const rowBg = idx % 2 ? 'background-color:rgba(128,142,175,0.06);' : '';
          const cellVal = formatInline(r[i] || '');
          const cellBody = (i === 0 && colCount >= 2 && cellVal && !cellVal.includes('<strong>'))
            ? '<strong>' + cellVal + '</strong>'
            : cellVal;
          return '<td' + colAttr(i) + ' style="' + cellBase + rowBg + '">' + cellBody + '</td>';
        }).join('') + '</tr>'
      ).join('') + '</tbody>';
      return '<h3>' + esc(headingText) + '</h3>' +
        '<table style="border-collapse:collapse;width:100%;margin:8px 0;">' + thead + tbody + '</table>';
    }

    if (kind === 'flow') {
      const rawSteps = Array.isArray(structure.steps)
        ? structure.steps
        : (Array.isArray(structure.items) ? structure.items : (Array.isArray(structure.rows) ? structure.rows : []));
      const steps = rawSteps.map(normalizeStepText).filter(Boolean);
      if (!steps.length) return '';

      const headingText = rawTitle || '核心流程';
      const compact = steps.length <= 6 && steps.every(s => s.length <= 32);
      if (compact) {
        return '<h3>' + esc(headingText) + '</h3>' +
          '<blockquote><p>' +
          steps.map(s => formatInline(s)).join(' <span style="color:#64748b;">→</span> ') +
          '</p></blockquote>';
      }
      return '<h3>' + esc(headingText) + '</h3><ol>' +
        steps.map((s, i) => '<li><p>' + (i > 0 ? '<span style="color:#64748b;">→ </span>' : '') + formatInline(s) + '</p></li>').join('') +
        '</ol>';
    }

    if (kind === 'list') {
      const rawItems = Array.isArray(structure.items)
        ? structure.items
        : (Array.isArray(structure.rows) ? structure.rows : (Array.isArray(structure.steps) ? structure.steps : []));
      const listItems = rawItems.map(normalizeStepText).filter(Boolean);
      if (!listItems.length) return '';

      const headingText = rawTitle || '结构要点';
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

  // Only compare a complete repeated percentage axis with a unique numeric row.
  // A page match alone is insufficient to infer units or column boundaries.
  // Accept only complete rectangular groups with a monotonic numeric row axis.
  function wholeTableRange(clause, lines, labels, levels, rowKey) {
    const pair = clause.match(/^([a-zA-Zα-ω]+\d*)误差在(\d+(?:\.\d+)?)%[–—~至-](\d+(?:\.\d+)?)%之间(?:\(最大出现在([^)]*)\))?(?=,|$)/);
    const extrema = clause.match(/^([a-zA-Zα-ω]+\d*)误差最小(\d+(?:\.\d+)?)%\(([^)]*)\),最大(\d+(?:\.\d+)?)%\(([^)]*)\)$/);
    if (!pair && !extrema) return null;
    const [,label,low] = pair || extrema;
    const high = pair ? pair[3] : extrema[4];
    const minAt = extrema?.[3], maxAt = pair ? pair[4] : extrema[5];
    const group = labels.indexOf(label);
    if (group < 0 || labels.lastIndexOf(label) !== group || lines.length < 2) return null;
    let min, max, previous = -Infinity;
    const width = levels.length;
    for (const line of lines) {
      const [id,...cells] = line.replace(/(\d) \. (?=\d)/g,'$1.').split(' ');
      if (cells.length !== width * labels.length || ![id,...cells].every(v =>
        /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v))) || Number(id) <= previous) return null;
      previous = Number(id);
      cells.slice(group * width, group * width + width).forEach((value,i) => {
        const point = {value, id, noise:levels[i]};
        if (!min || +value < +min.value) min = point;
        else if (+value === +min.value) min.tied = true;
        if (!max || +value > +max.value) max = point;
        else if (+value === +max.value) max.tied = true;
      });
    }
    // Some PDF text layers map the delta in the time gap to U+0005.
    const key = rowKey === '\u0005t' ? 'Δt' : rowKey;
    if (!/^[a-zA-ZΔ]+$/.test(key)) return null;
    const at = p => key + '=' + p.id + ',' + p.noise + '%噪声';
    if ([minAt,maxAt].some(value => value && !value.startsWith(key + '='))) return null;
    if ((minAt && min.tied) || (maxAt && max.tied)) return null;
    if (+low === +min.value && +high === +max.value &&
        (!minAt || minAt === at(min)) && (!maxAt || maxAt === at(max))) return '';
    return '区间冲突 · ' + label + ' 全表候选范围为 ' + min.value + '%–' + max.value +
      '%（' + at(min) + '、' + at(max) + '），请核对原表。';
  }

  function tableRangeNote(item, pages) {
    if (item.kind !== 'table' || !str(item.numbers)) return '';
    const claim = item.numbers.normalize('NFKC').replace(/\\lambda/g, 'λ').replace(/\\Delta/g, 'Δ').replace(/[$_{}\\\s]/g, '');
    if (!/误差最小|\d%[–—~至-]\d/.test(claim)) return '';
    const uncertain = '区间待核对，请回原表确认列名、单位和极值。';
    const page = pages?.[item.page - 1];
    if (!item.verified || item.ambiguous || item.partial || item.multiPage || !str(page)) return uncertain;
    const lines = page.normalize('NFKC').split(/\r?\n/).map(s => s.trim().replace(/\s+/g, ' '));
    const caption = String(item.anchor || '').trim();
    if (!caption) return uncertain;
    const start = lines.indexOf(caption);
    if (start < 0 || start !== lines.lastIndexOf(caption)) return uncertain;
    const end = lines.findIndex((line, i) => i > start && /^(?:Table\s|表\s*\d|Fig\.\s)/i.test(line));
    const block = lines.slice(start + 1, end < 0 ? undefined : end);
    const heads = block.filter(s => /^% error in /i.test(s));
    if (heads.length !== 1) return uncertain;
    const labels = heads[0].replace(/\s/g, '').split(/%errorin/i).slice(1);
    const pos = block.indexOf(heads[0]);
    const rowKey = block[pos + 1]?.replace(/\s/g, '');
    const [axisName, ...axis] = (block[pos + 2] || '').split(' ');
    if (!/^noise$/i.test(axisName)) return uncertain;
    if (!labels.length || axis.length > 256 || labels.some(label => !label)) return uncertain;
    const width = axis.length / labels.length;
    if (!rowKey || !Number.isInteger(width) || width < 2 || !axis.every((v,i) =>
      /^\d+(?:\.\d+)?%$/.test(v) && v === axis[i % width])) return uncertain;
    const levels = axis.slice(0, width).map(parseFloat);
    if (levels.some((v,i) => i && v <= levels[i-1])) return uncertain;
    const messages = [];
    for (const clause of claim.split(/[。;；]/)) {
      const whole = wholeTableRange(clause, block.slice(pos + 3).filter(Boolean), labels, levels, rowKey);
      if (whole !== null) {
        messages.push(whole);
        continue;
      }
      const parts = clause.match(/^在?([a-zA-Z]+)=(\d+)时?,?([a-zA-Zα-ω]+\d*)误差在(\d+(?:\.\d+)?)%[–—~至-](\d+(?:\.\d+)?)%噪声下(?:为|是)(\d+(?:\.\d+)?)%[–—~至-](\d+(?:\.\d+)?)%/);
      if (!parts) continue;
      const [,key,id,label,from,to,low,high] = parts;
      const group = labels.indexOf(label);
      if (key !== rowKey || group < 0 || group !== labels.lastIndexOf(label) ||
          Number(from) !== levels[0] || Number(to) !== levels[width-1]) continue;
      const rows = block.slice(pos + 3).filter(line => line.startsWith(id + ' '));
      if (rows.length !== 1) continue;
      const cells = rows[0].split(' ').slice(1);
      if (cells.length !== axis.length || !cells.every(v => /^\d+(?:\.\d+)?$/.test(v))) continue;
      const values = cells.slice(group * width, (group + 1) * width);
      const nums = values.map(Number);
      if (!nums.every(Number.isFinite)) continue;
      const min = nums.indexOf(Math.min(...nums)), max = nums.indexOf(Math.max(...nums));
      if (Number(low) !== nums[min] || Number(high) !== nums[max]) {
        messages.push('区间冲突 · 第 ' + item.page + ' 页 ' + key + '=' + id + '，' + label +
          ' 的原表候选范围为 ' + values[min] + '%–' + values[max] + '%（分别对应 ' +
          levels[min] + '%、' + levels[max] + '%），请核对原表。');
      } else messages.push('');
    }
    return messages.length ? messages.filter(Boolean).join(' ') : uncertain;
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
    const kindBadge = kindLabel ? '<code>' + esc(kindLabel) + '</code> ' : '';
    const linksHtml = renderTargetLinks(item, pdf, lib, total);
    const formulaHtml = hasFormula ? renderFormulaBlock(item.formula) : '';

    let leadHtml = '';
    let bodyHtml = '';

      if (Array.isArray(item.sections) && item.sections.length) {
      if (hasWhy) leadHtml = wrapParagraphSafe(formatInline(item.why.trim()));
      const mainPoints = [];
      const detailPoints = [];
      let inDetail = false;
      for (const section of item.sections) {
        if (!inDetail && section?.label?.startsWith('图中观察')) {
          inDetail = true;
        }
        if (str(section?.label) && str(section.text)) {
          const isLiteral = section.label.startsWith('原表摘录') ||
            section.label.startsWith('关联表格线索') ||
            section.label === '原文短引' ||
            section.label.startsWith('同页核对线索');
          const content = isLiteral ? esc(section.text) : formatInline(section.text);
          const itemHtml = wrapParagraphSafe('<strong>' + esc(section.label) + '</strong>：' + content);
          if (inDetail) detailPoints.push(itemHtml);
          else mainPoints.push(itemHtml);
        }
      }
      if (mainPoints.length) bodyHtml += mainPoints.join('');
      if (detailPoints.length) {
        bodyHtml += '<p><strong>面板与原文详解</strong></p>' + detailPoints.join('');
      }
    } else if (hasStructured) {
      if (hasWhy) {
        const wNorm = normOverlap(item.why);
        const structuredNorms = [item.reading, item.numbers, item.supports].filter(str).map(normOverlap).filter(Boolean);
        const duplicated = !wNorm || structuredNorms.some(sn => wNorm.includes(sn) || sn.includes(wNorm));
        if (!duplicated) {
          leadHtml = wrapParagraphSafe(formatInline(item.why.trim()));
        }
      }
      const subItems = [];
      if (isMathKind) {
        if (hasReading) subItems.push(wrapParagraphSafe('<strong>变量与含义</strong>：' + formatInline(item.reading.trim())));
        if (hasNumbers) subItems.push(wrapParagraphSafe('<strong>条件与参数</strong>：' + formatInline(item.numbers.trim())));
        if (hasSupports) subItems.push(wrapParagraphSafe('<strong>作用与边界</strong>：' + formatInline(item.supports.trim())));
      } else {
        if (hasReading) subItems.push(wrapParagraphSafe('<strong>读法</strong>：' + formatInline(item.reading.trim())));
        const note = tableRangeNote(item, options.pageTexts);
        if (note) subItems.push('<p><strong style="color:#b45309;">' + esc(note) + '</strong></p>');
        if (hasNumbers) subItems.push(wrapParagraphSafe('<strong>关键数据</strong>：' + formatInline(item.numbers.trim())));
        if (hasSupports) subItems.push(wrapParagraphSafe('<strong>结论与边界</strong>：' + formatInline(item.supports.trim())));
      }
      if (subItems.length) bodyHtml = subItems.join('');
    } else if (hasWhy) {
      leadHtml = wrapParagraphSafe(formatInline(item.why.trim()));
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
        ' style="max-width:100%;height:auto;border:1px solid rgba(15,36,84,0.12);border-radius:6px;" /><br />' +
        '<em><span style="color:#64748b;">' + esc(caption) + '</span></em></p>';
    }

    const headHtml = kindBadge + linksHtml + '　<strong>' + formatInline(item.label.trim()) + '</strong>';
    return '<li>' + wrapParagraphSafe(headHtml) + formulaHtml + leadHtml + bodyHtml + cropHtml + '</li>';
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

  function renderLimits(limits, review) {
    const heading = review ? "争议与研究空白" : "局限与边界条件";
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
      return '<h3>' + heading + '</h3>' + wrapParagraphSafe(formatInline(lines[0]));
    }
    return '<h3>' + heading + '</h3><ul>' +
      lines.map(l => '<li>' + wrapParagraphSafe(formatInline(l)) + '</li>').join('') +
      '</ul>';
  }

  function cnText(s) {
    return /[\u4e00-\u9fff]/.test(s) && ((s.match(/[\u4e00-\u9fff]/g) || []).length > Math.min(6, s.trim().length / 3));
  }

  // Choose complementary stops in reading order, without rewriting cache records.
  function readingStops(route) {
    if (route.length <= 5) return route;
    const chosen = new Set();
    for (const topic of [
      /setup|principle|framework|框架|问题定义/i,
      /method|model|methodology|方法|模型/i,
      /discrete|alternative|comparison|离散|对照/i,
      /result|experiment|example|application|实验|应用/i,
      /limitation|outlook|discussion|局限|展望/i,
      /appendix|supplement|附录/i,
    ]) {
      if (chosen.size === 5) break;
      const match = route.find(r => r.verified && !chosen.has(r) && topic.test(r.label));
      if (match) chosen.add(match);
    }
    for (const item of [...route.filter(r => r.verified), ...route]) {
      if (chosen.size === 5) break;
      chosen.add(item);
    }
    return route.filter(r => chosen.has(r));
  }

  // Use the exact same excerpts for consent, transmission and evidence checks.
  function figureReferences(pages,f) {
    const pattern = new RegExp('(?:\\bF\\s*i\\s*g(?:ures?|s)?\\.?\\s*(?:\\d+\\s*(?:,\\s*and|[,&]|and|–|-|to)\\s*)*|图\\s*)'+f.id+'(?!\\d|\\.\\d)','gi');
    const spans = [];
    const width = 450, limit = 3;
    const order = pages.map((_,i)=>i+1).filter(n=>n!==f.page)
      .sort((a,b)=>Math.abs(a-f.page)-Math.abs(b-f.page));
    let hits = 0;
    collect: for (const page of order) {
      // Keep line-break evidence for quoteKey without changing window offsets.
      const text = String(pages[page-1] || '').replace(/\s+/g,(space,i,raw)=>
        raw[i-1]==='-' && space.includes('\n') ? '\n' : ' ').trim();
      let end = 0;
      for (const match of text.matchAll(pattern)) {
        if (match.index + match[0].length <= end) continue;
        const start = Math.max(0,match.index-280);
        end = Math.min(text.length,start+width);
        const last = spans.at(-1);
        if (last?.page === page && last.end >= start) last.end = end;
        else spans.push({page,text,start,end});
        if (++hits === limit) break collect;
      }
    }
    // Reserve every original hit before spending spare characters on up to three sentence ends.
    let spare = width*limit - spans.reduce((sum,s)=>sum+s.end-s.start,0);
    return spans.map(({page,text,start,end},i)=>{
      const cap = end + Math.floor(spare/(spans.length-i));
      let stop = end, count = 0;
      const boundary = /(?<!Fig)(?<! al)(?<!e\.g)(?<!i\.e)[.!?](?=\s+[A-Z0-9]|$)/g;
      boundary.lastIndex = end;
      while (boundary.exec(text) && boundary.lastIndex <= cap) {
        stop = boundary.lastIndex;
        if (++count === 3) break;
      }
      spare -= stop-end;
      return {page,text:text.slice(start,stop)};
    });
  }

  // A computational domain is a comparison point, never a replacement for a plot axis.
  const figurePlain = text => text.normalize('NFKC').replace(/−/g,'-').replace(/\s+/g,' ').trim();
  const axisInterval = String.raw`\[\s*(-?\s*\d+(?:\.\d+)?)\s*[,，]\s*(-?\s*\d+(?:\.\d+)?)\s*\]`;
  const endpoints = m => m.slice(1).map(v=>Number(v.replace(/\s/g,'')));

  function figureDomain(sources) {
    const domains = new Map();
    const pattern = new RegExp(axisInterval+'\\s*[×xX]\\s*'+axisInterval,'g');
    for (const {page,text} of sources) {
      const body = figurePlain(text);
      for (const m of body.matchAll(pattern)) {
        if (!/(?:\bdomain|计算域|求解域)\s*(?:is|为|:|=)?\s*$/i.test(body.slice(0,m.index)) &&
            !/^\s*(?:domain\b|计算域)/i.test(body.slice(m.index+m[0].length))) continue;
        const [a,b,c,d] = endpoints(m);
        if (a<b && c<d) domains.set([a,b,c,d].join(','),{page,x:[a,b],y:[c,d]});
      }
    }
    return domains.size === 1 ? [...domains.values()][0] : null;
  }

  function rangeWarning(text,domain) {
    if (!domain) return '';
    const axes = [];
    for (const axis of ['x','y']) {
      const match = figurePlain(text).replace(/[$ {}]/g,'').replace(/横轴|横坐标/g,'x').replace(/纵轴|纵坐标/g,'y')
        .replace(/明确标注|明确显示|显示为|范围为|从/g,'').replace(/([xy])轴?±(\d+(?:\.\d+)?)/gi,'$1[-$2,$2]')
        .replace(/(-?\d+(?:\.\d+)?)\s*(?:至|到|–|~)\s*(-?\d+(?:\.\d+)?)/g,'[$1,$2]').match(new RegExp('\\b'+axis+'\\s*(?:轴)?\\s*[约≈:=∈为]*\\s*'+axisInterval,'i'));
      if (!match) continue;
      const [a,b] = endpoints(match);
      if (a !== domain[axis][0] || b !== domain[axis][1]) axes.push(axis+' ∈ ['+domain[axis].join(', ')+']');
    }
    return axes.length ? '第 '+domain.page+' 页正文计算域为 '+axes.join('，')+
      '，与图示估计不同。可能为局部视图，请核对端点，勿用最外刻度代替。' : '';
  }

  function normalizedFigureNumbers(text) {
    return figurePlain(text).replace(/\\%/g,'%').replace(/(\d)\s*\.\s*(?=\d)/g,'$1.')
      .replace(/(\d)(?:,|\s+,\s*)(?=\d{3}(?!\d))/g,'$1')
      .replace(/(\d)\s+%/g,'$1%').replace(/-\s+(?=\d)/g,'-');
  }

  const figureNumberPattern = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?/g;
  function figureNumbers(text) {
    return normalizedFigureNumbers(text).match(figureNumberPattern) || [];
  }

  function stripStructuralRefs(text) {
    return figurePlain(text)
      .replace(/(?:^|[（(，,；;\s])(?:p\.?\s*|pp\.?\s*)\d+(?![.\d%])/gi, ' ')
      .replace(/第\s*\d+\s*[页节章]/g, ' ')
      .replace(/(?:\b(?:Fig(?:ure)?s?|Tables?|Tabs?|Eqs?|Sections?|Secs?)\.?\s*|图|表|式)\s*\d+(?:\s*\([a-z]\)|[a-z])?(?![.\d%])/gi, ' ');
  }

  function coveredNumbers(claim,quote) {
    const available = figureNumbers(quote);
    const text = normalizedFigureNumbers(stripStructuralRefs(claim));
    const allowGain = !/降低|下降|减少|下跌|下滑|降至|损失|负|未|不|没有/.test(text);
    for (const match of text.matchAll(figureNumberPattern)) {
      const value = match[0];
      let i = available.indexOf(value);
      // Only accept a missing plus for the number directly following an explicit increase.
      if (i < 0 && allowGain && /(?:提高|增加|提升|上升|增长)了?\s*$/.test(text.slice(0,match.index))) {
        i = available.indexOf('+'+value);
      }
      if (i<0) return false;
      available.splice(i,1);
    }
    return true;
  }

  // Only display literal excerpts, not inferred claims, when recovering omitted details.
  function experimentExcerpts(body) {
    const cues = [
      ['采样',/\bN\s*=\s*\d+(?:\s*,\s*\d{3})*(?:[^.;=]{0,65}?\d+(?:\.\d+)?\s*%|(?:\s+(?:training )?(?:samples|points|observations)\b))/i],
      ['网络结构',/\b\d+\s+layers?\s+(?:with|of)\s+\d+\s+(?:neurons?|units?)(?:\s+in each layer)?/i],
      ['观测变量',/(?:data|measurements)\s+on\s+.{0,100}?(?:velocity components|observed variables)/i],
      ['监督限制',/(?:absence of (?:any )?|without (?:any )?)training data (?:on|for)\s+[^.;]{1,70}/i],
      ['待识别量',/identify (?:the )?unknown parameters? [a-zα-ω]\s*\d*(?:\s+and\s+[a-zα-ω]\s*\d*)?(?=[,.; ]|$)/i]
    ];
    return cues.flatMap(([label,pattern])=>{
      const hits = new Set(Array.from(body.matchAll(new RegExp(pattern.source,'gi')),m=>m[0].trim()));
      return hits.size===1 ? [{label,quote:[...hits][0]}] : [];
    });
  }

  // Preserve numeric boundaries. A printed subscript may be separated from its variable.
  function quoteKey(s) {
    return figurePlain(s.replace(/([a-z])-\s*\n\s*(?=[a-z])/g,'$1')).replace(/\\(lambda|nu|alpha|beta|Delta)\b/g,(_,k)=>
      ({lambda:'λ',nu:'ν',alpha:'α',beta:'β',Delta:'Δ'})[k])
      .replace(/([a-zA-Zα-ωΑ-Ω])[_^]\{?(\d+)\}?/g,'$1$2')
      .replace(/(\d)\s*([.,])\s*(?=\d)/g,'$1$2')
      .replace(/(\d)\s+(?=\d)/g,'$1|').replace(/[$\s]/g,'');
  }

  function locateQuote(source,quote) {
    const q = quoteKey(quote);
    // A hyphen at the line break can be part of a compound or only a soft break.
    return containsQuote(quoteKey(source),q) ||
      (source.includes('-\n') && containsQuote(quoteKey(source.replace(/-\n/g,'-')),q));
  }

  function containsQuote(body,q) {
    if (q.length < 4) return false;
    for (let i=body.indexOf(q);i>=0;i=body.indexOf(q,i+1)) {
      if (/^\d/.test(q) && /(?:\d[.,]?|-)$/.test(body.slice(0,i))) continue;
      if (/\d$/.test(q) && /^(?:\d|[.,]\d|%)/.test(body.slice(i+q.length))) continue;
      return true;
    }
    return false;
  }

  // Local only. A reference is a pointer, not proof of a shared experimental condition.
  function linkedTables(pages,f) {
    const page = pages[f.page-1] || '';
    const at = page.split(/\r?\n/).findIndex(line=>figurePlain(line)===figurePlain(f.caption || ''));
    const lines = page.split(/\r?\n/);
    const nearby = at<0 ? '' : lines.slice(Math.max(0,at-3),at+2)
      .filter(line=>!/^\s*(?:Table\s+|表\s*)\d/i.test(line)).join(' ');
    const mention = new RegExp('(?:\\bFig(?:ure)?\\.?\\s*|图\\s*)'+f.id+'(?!\\d)','i');
    const context = [nearby,...figureReferences(pages,f).map(r=>{
      const i = r.text.search(mention);
      return i<0 ? '' : r.text.slice(Math.max(0,i-110),i+110);
    })].join(' ');
    const ids = new Set();
    for (const m of context.matchAll(/(?:\bTables?\s+|表\s*)(\d+(?:\s*[,、]\s*\d+)*)(?!\d|\.\d)/gi))
      for (const id of m[1].match(/\d+/g)) ids.add(id);
    if (!ids.size) return [];
    const found = new Map();
    pages.forEach((text,i)=>{
      const rows = String(text||'').split(/\r?\n/).map(line=>figurePlain(line).replace(/(\d)\s*\.\s*(?=\d)/g,'$1.'));
      for (let j=0;j<rows.length;j++) {
        const m = rows[j].match(/^(?:Table\s+|表\s*)(\d+)(?:[:：]\s*|\.\s+|\s+)(.+)/i);
        if (!m || !ids.has(m[1]) || /^(?:shows|lists|reports|presents|summarizes)\b/i.test(m[2])) continue;
        const block = [];
        for (const row of rows.slice(j+1,j+40)) {
          if (/^(?:Table|Fig(?:ure)?\.?|表|图)\s*\d/i.test(row)) break;
          block.push(row);
        }
        if (!block.some(r=>/\d/.test(r))) continue;
        found.set(m[1],found.has(m[1]) ? null : {id:m[1],title:m[2],page:i+1,block});
      }
    });
    return [...found.values()].filter(Boolean).slice(0,6);
  }

  function compareRows(table,panel,estimate,legend) {
    const {block,title} = table;
    const words = panel.toLowerCase().match(/[a-z]{4,}/g) || [];
    if (!words.some(w=>!['equation','panel','figure','error','relative','model','results'].includes(w) &&
        title.toLowerCase().includes(w))) return [];
    const cols = block[0]?.match(/\b\w+\s*=\s*\d+(?![\w.])/g);
    if (!cols || cols.length<2 || new Set(cols).size!==cols.length ||
        new Set(cols.map(c=>c.split('=')[0].trim())).size!==1) return [];
    const rows = [];
    for (const line of block.slice(1)) {
      const [key,...cells] = line.split(' ');
      if (!/^[A-Za-z][\w-]+$/.test(key) || cells.length!==cols.length ||
          !cells.every(x=>/^-?\d+(?:\.\d+)?$/.test(x) && Number.isFinite(Number(x)))) continue;
      if (rows.some(r=>r.key===key)) return [];
      rows.push({key,values:cells.map(Number)});
    }
    const names = s=>s.match(/[A-Za-z][\w-]*/g)||[];
    const estimated = names(estimate), listed = names(legend);
    const linked = rows.filter(r=>estimated.includes(r.key) && listed.includes(r.key));
    if (linked.length<2) return [];
    const low = linked.find(a=>linked.every(b=>a===b || a.values.every((v,i)=>v<b.values[i])));
    const ranges = linked.map(({key,values})=>key+' '+Math.min(...values)+'–'+Math.max(...values));
    const reported = estimate.replace(/\$|[{}]/g,'').replace(/\\times/g,'×');
    const bounds = new Map();
    for (const sentence of reported.split(/[；。;]/)) {
      const method = sentence.match(/^\s*([A-Za-z][\w-]*)/)?.[1];
      if (!method || !linked.some(row=>row.key===method)) continue;
      const values = Array.from(sentence.slice(sentence.indexOf(method)+method.length)
        .matchAll(/(\d+(?:\.\d+)?)\s*×\s*10\^(-?\d+)/g),m=>Number(m[1])*10**Number(m[2]));
      const interval = sentence.match(/(\d+\.\d+)\s*(?:至|到|–|~)\s*(\d+\.\d+)/);
      if (values.length===2 && values.every(Number.isFinite)) bounds.set(method,values);
      else if (!values.length && interval) bounds.set(method,interval.slice(1).map(Number));
    }
    const conflict = low && bounds.has(low.key) && linked.some(r=>r!==low && bounds.has(r.key) &&
      Math.max(...bounds.get(r.key)) <= Math.min(...bounds.get(low.key)));
    return [{label:'原表对照 · 表 '+table.id+' · 第 '+table.page+' 页',
      text:(conflict?'估读排序与表格冲突。':'')+title+'（'+cols.join('、')+'）。'+(low ? low.key+' 在以下方法中各列数值均最低。':'')+
        ranges.join('，')+'。请核对指标和图例，以原表为准，已略去该面板的曲线估读。'}];
  }

  function arrangeFigure(sections,pages,f) {
    const tables = linkedTables(pages,f);
    const lead = [], body = [], common = new Map();
    sections = sections.filter(s=>str(s?.label) && str(s.text));
    const panels = sections.filter(s=>s.label.startsWith('图中观察'));
    let panel = '';
    const legends = new Map();
    for (const s of sections) {
      if (s.label.startsWith('图中观察')) panel = s.label;
      if (s.label.startsWith('本面板色标')) legends.set(panel,s.text);
      if (/^(轴与刻度|本面板色标|图示范围|刻度与边界|估读)/.test(s.label) && panels.length>1) {
        const key = s.label+'\n'+s.text;
        if (!common.has(key)) common.set(key,new Set());
        common.get(key).add(panel);
      }
    }
    const shared = new Set();
    for (const s of sections) {
      const {label,text} = s;
      if (label.startsWith('图中观察')) panel = label;
      if (/^本面板色标/.test(label) && /^(未确认|未见独立|无独立)/.test(text)) continue;
      if (/^估读/.test(label)) {
        const matches = tables.flatMap(t=>compareRows(t,panel,text,legends.get(panel)||''));
        if (matches.length===1) { lead.push(...matches); continue; }
      }
      const key = label+'\n'+text;
      if (common.get(key)?.size===panels.length && panels.length>1) {
        if (!shared.has(key)) body.push({label:'各面板共用 · '+label,text});
        shared.add(key);
        continue;
      }
      if (label==='本图能支持' && /(?:采样|数据点|样本)/.test(text) && /\d/.test(text) &&
          sections.some(x=>x.label.startsWith('正文条件 ·') && /采样|数据点|样本/.test(x.text) &&
            figureNumbers(x.text).some(n=>figureNumbers(text).includes(n)))) {
        lead.push({label:'本图能支持（结合正文，样本数请查原文）',text});
        continue;
      }
      if (/^(本图能支持|本图不能证明|结论待核对|正文计算域|范围待核对|阅读路径|关键差异|研究启发|排名待核对)/.test(label)) lead.push(s);
      else if (label.startsWith('正文条件 ·') && /^作者/.test(text)) body.push({label:label.replace('正文条件','作者陈述'),text});
      else if (label==='正文条件' && body.some(x=>x.label===label && x.text===text)) continue;
      else body.push(s);
    }
    for (const t of tables) {
      body.push({label:'关联表格线索 · 表 '+t.id+' · 第 '+t.page+' 页',text:t.title});
      const errors = t.block.filter(x=>/^(prediction|test|validation) error\b/i.test(x));
      if (errors.length===1 && errors[0].includes('±')) {
        const heads = t.block.slice(0,4).filter(x=>/model|Hz/i.test(x));
        if (heads.length) lead.push({label:'原表摘录 · 请核对列顺序',text:heads.join(' / ')+' · '+errors[0].replace(/(\([^)]*\))\s+\d+(?:\s+\d+)*$/,'$1')});
      }
    }
    if (!lead.some(s=>s.label==='阅读路径')) {
      const cues = panels.map(s=>s.label+' '+s.text).join(' ');
      const guide = [
        [/雷达图/,'逐轴看成本与误差的方向，再对照训练曲线和快照的比较条件。'],
        [/照片|姿态序列/,'先看姿态顺序，再查时间与控制条件。照片不能量化跟踪误差。'],
        [/架构|流程图|支路|architecture/i,'从输入沿箭头追踪分支与合并点，对照公式或训练和部署条件。'],
        [/误差|预测曲线|参考曲线/,'先核对方法、线型和坐标尺度，再在相同条件下比较差异。'],
        [/采样路径|亚稳态/,'先找两端状态，再沿路径参数读中间形态。'],
        [/温度场|速度场|涡量/,'分开看观测与重建，对照每个面板自己的色标和单位。']
      ].find(([pattern])=>pattern.test(cues));
      if (guide) lead.push({label:'阅读路径',text:guide[1]});
    }
    lead.sort((a,b)=>Number(b.label.startsWith('本图能支持'))-Number(a.label.startsWith('本图能支持')));
    return [...lead,...body];
  }

  // Read each panel with its own legend. Two named series allow an explicit
  // outer/inner comparison to be read from either side, never as a merit score.
  function panelComparisons(sections) {
    const panels=[];
    let panel;
    for (const s of sections) {
      if (s.label.startsWith('图中观察')) {
        panel={text:s.text,legend:''};
        panels.push(panel);
      }
      if (panel && s.label.startsWith('本面板色标')) panel.legend=s.text;
    }
    return panels.map(({text,legend})=>{
      const aliases=new Map();
      for (const m of legend.matchAll(/([红蓝橙绿紫黄黑灰]色)\s*(?:为|代表|对应|表示|[:：])\s*([a-z][\w-]*)/gi)) {
        aliases.set(m[1],m[2].toLowerCase());
      }
      const series=new Set(aliases.values());
      const reverseScale=/反向刻度|逆向归一|反向归一|越靠外.{0,6}越小/.test(text+legend);
      const directions=new Map();
      const normalize=t=>t.toLowerCase().replace(/元学习/g,'meta-learning')
        .replace(/模型参数(?:量|数量|个数)?|参数量|参数数量|model parameters?\b/g,' model parameters ')
        .replace(/平均时间/g,' avg. time ');
      const subjectOf=t=>{
        const name=normalize(t).match(/[红蓝橙绿紫黄黑灰]色|[a-z][\w-]*(?=\s*(?:pinn\b|轮廓|多边形|在|模型|适应|的|model parameters|macs\b))/i)?.[0];
        return aliases.get(name)||name;
      };
      function record(axis,subject,inner) {
        if (!directions.has(axis)) directions.set(axis,new Map());
        const values=directions.get(axis);
        if (values.has(subject) && values.get(subject)!==inner) values.set(subject,null);
        else values.set(subject,inner);
      }
      for (const part of text.split(/[，。；]/)) {
        if (/无法|不确定|并非|不能|没有|未能/.test(part)) continue;
        const m=normalize(part).match(/^(.+?)(靠近中心|靠内|靠外|远离中心)/);
        if (!m) continue;
        const subject=subjectOf(m[1]);
        if (!subject) continue;
        const axes=m[1].split('比')[0].split('在').pop().replace(/轴上|方向|更|较/g,'')
          .match(/[a-z][\w.-]*(?: +[a-z][\w.-]*)*|[\u4e00-\u9fff]+/g)||[];
        const inner=/靠内|靠近/.test(m[2]);
        for (const axis of axes) {
          if (/^(?:和|与|及|均|上|也)$/.test(axis)) continue;
          record(axis,subject,inner);
          if (series.size===2 && series.has(subject)) {
            for (const other of series) if (other!==subject) record(axis,other,!inner);
          }
        }
      }
      return {directions,subjectOf,normalize,reverseScale};
    }).filter(p=>p.directions.size);
  }

  function directionConflict(sentence,previous,panels) {
    for (const part of sentence.replace(/，并在/g,'并在').split(/[，。；]/)) {
      if (/无法|不确定|并非|不能|没有|未能|不一定|是否|未必|并不|不代表|不意味着|未显示|反向刻度|逆向归一/.test(part)) continue;
      const matches=[...part.matchAll(/靠近中心|靠内|靠外|远离中心|[更较](?:高|低|大|小|多|少)/g)];
      if (matches.length!==1) continue;
      const inner=/靠内|靠近|低|小|少/.test(matches[0][0]);
      const conflicts=new Map();
      for (const {directions,subjectOf,normalize,reverseScale} of panels) {
        if (reverseScale && /[更较][高低大小多少]/.test(matches[0][0])) continue;
        const subject=subjectOf(part) || (/其(?:在|优势|模型|参数|平均)/.test(part) && subjectOf(previous));
        if (!subject) continue;
        const body=normalize(part).split('并在').pop();
        const words=' '+(body.match(/[a-z][\w.-]*/g)||[]).join(' ')+' ';
        for (const [axis,values] of directions) {
          if (!values.has(subject)) continue;
          const present=/[a-z]/.test(axis) ? words.includes(' '+axis+' ') : body.includes(axis);
          if (!present) continue;
          const value=values.get(subject);
          // Different panels can legitimately reverse the same comparison.
          const mismatch=value===null ? null : value!==inner;
          conflicts.set(axis,conflicts.has(axis) && conflicts.get(axis)!==mismatch ? null : mismatch);
        }
      }
      for (const [axis,conflict] of conflicts) {
        if (!conflict) continue;
        // Only split a coordinated phrase if its other metric was checked
        // independently. Otherwise withhold the clause, keeping the observation.
        const pair=part.match(/(模型参数(?:量|数量|个数)?|参数量|model parameters?)\s*(?:和|与|及|、)\s*([a-z][\w-]*)\b/i);
        if (axis==='model parameters' && pair && conflicts.get(pair[2].toLowerCase())===false &&
            !/分别|两项|二者|均|都/.test(part) && !sentence.includes('并在')) {
          const keep=/[一-鿿]$/.test(part.slice(0,pair.index)) ? ' '+pair[2] : pair[2];
          return {axis,text:sentence.replace(part,part.replace(pair[0],keep))};
        }
        return {axis,text:''};
      }
    }
    return '';
  }

  // Compare explicit statements, never infer the direction from an axis name.
  function checkFigureClaims(sections,domain) {
    sections=sections.filter(s=>str(s?.label) && str(s.text));
    const observations = sections.filter(s=>s.label.startsWith('图中观察')).map(s=>s.text);
    const panels=panelComparisons(sections);
    const warnings=new Set(), result=[];
    const hasBoundaryAgreement=observations.some(t=>/(?:边界|外侧|四周).{0,18}(?:相同|一致|同样)|两图四周均/.test(t));
    for (const s of sections) {
      if (/^(阅读路径|关键差异|设计理由|推断|研究启发|关联图与公式|本图能支持|本图不能证明)/.test(s.label)) {
        let previous='';
        const text=s.text.split(/(?<=[。；！？])/).map(sentence=>{
          const conflict=directionConflict(sentence,previous,panels);
          previous=sentence.endsWith('；') ? sentence : '';
          if (conflict) {
            const {axis}=conflict;
            const name=axis==='model parameters' ? '模型参数' : axis==='macs' ? 'MACs' : axis;
            warnings.add('“'+name+'”的比较与面板方向不一致，请核对图例和轴的定义。');
            return conflict.text;
          }
          if (hasBoundaryAgreement && !/无法|不能|未必|是否|不代表/.test(sentence) && /边界(?:条件|标记|符号)?(?:完全|彼此|互为)?(?:相反|不同)/.test(sentence)) {
            warnings.add('边界比较与面板观察不一致，请分别核对外侧标记和内部颜色。');
            return '';
          }
          return sentence;
        }).join('').replace(/；$/,'。');
        if (text) result.push({...s,text});
      } else if (s.label.startsWith('图示范围') && rangeWarning(s.text,domain)) {
        result.push({label:'范围待核对',text:rangeWarning(s.text,domain)});
      } else result.push(s);
    }
    const priorWarning=result.findIndex(s=>s.label==='结论待核对');
    if (priorWarning<0 && !warnings.size && sections.some(s=>/雷达图|雷达轴/.test(s.text)) &&
        sections.some(s=>/靠内|靠外|靠近中心|远离中心/.test(s.text))) {
      result.unshift({label:'结论待核对',text:'雷达图的径向判断来自模型，未从像素独立核实。请按图例逐轴核对。'});
    }
    if (warnings.size) {
      const warning=[...warnings].join('')+'已略去冲突表述。';
      if (priorWarning<0) result.unshift({label:'结论待核对',text:warning});
      else {
        const prior=result[priorWarning].text;
        const sameAxis=/Model Parameters/i.test(prior) && warning.includes('“模型参数”');
        result[priorWarning]={label:'结论待核对',text:sameAxis ? warning : prior+warning};
      }
    }
    if (domain && result.some(s=>s.label==='轴与刻度' && /横轴|纵轴|\b[xy]\b/i.test(s.text)) &&
        !result.some(s=>s.label==='范围待核对' || s.label==='正文计算域')) {
      result.push({label:'正文计算域',text:'第 '+domain.page+' 页 x ∈ ['+domain.x.join(', ')+
        ']，y ∈ ['+domain.y.join(', ')+']。仅供对照，图示端点需独立确认。'});
    }
    return result;
  }

  function auditFigureSections(sections,sources,page) {
    const domain = figureDomain(sources);
    let ticks = '';
    const out = [], quotes = [], seen = new Set(), facts = new Set();
    const append = (label,text) => out.push({label,text});
    const norm = s => s.replace(/\s+/g,' ').trim();
    const pageBody = norm(sources.find(s=>s.page===page)?.text || '');
    for (let i=0;i<sections.length;i++) {
      const {label,text} = sections[i] || {};
      if (!str(label) || !str(text)) continue;
      if (label.startsWith('图中观察') || label.startsWith('设计理由')) seen.clear();
      const key = norm(text).replace(/[。.]$/,'');
      if (/^(图中观察|估读|设计理由|推断|关联图|本图能支持)/.test(label)) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      if (label.startsWith('图中观察')) ticks = '';
      if (label==='轴与刻度') ticks = text;
      if (label.startsWith('图示范围')) {
        const warning = rangeWarning(text,domain);
        if (warning) {
          append('范围待核对',warning);
          continue;
        }
        if (ticks && /轴|[xy]\s*[=:∈]|横坐标|纵坐标/i.test(text) && !/未确认端点/.test(text)) {
          const values = figureNumbers(ticks);
          const edges = figureNumbers(text.replace(/(\d)[–—-](?=\d)/g,'$1 至 '));
          if (edges.length>=2 && edges.every(x=>values.includes(x))) {
            append('刻度与边界','所列端点均见于刻度，未独立确认显示边界。');
            continue;
          }
        }
      }
      const fact = label.match(/^正文条件 · PDF 第 (\d+) 页/);
      if (fact) {
        const n = Number(fact[1]);
        const rawQuote = sections[i+1]?.label === '原文短引' ? sections[++i].text : '';
        const quote = String(rawQuote || '').replace(/^\s*作者报告(?:[（(][^）)]{0,40}[）)])?[：:]\s*/, '').trim();
        if (!str(quote) || norm(quote).length < 6 ||
            !sources.some(s=>s.page===n && locateQuote(s.text,quote))) {
          append('正文条件','未找到可核验短引，请回原文确认。');
          continue;
        }
        const identity = JSON.stringify([n,norm(text),norm(quote)]);
        if (facts.has(identity)) continue;
        facts.add(identity);
        if (coveredNumbers(text,quote)) append(label,text);
        else append('数字待核对','第 '+n+' 页短引未覆盖所述数字，已隐藏该项解释。');
        append('原文短引',quote);
        quotes.push(norm(quote));
        continue;
      }
      append(label,text);
    }
    const extra = experimentExcerpts(pageBody).filter(e=>!quotes.some(q=>quoteKey(q).includes(quoteKey(e.quote))));
    for (const e of extra) append('同页核对线索 · '+e.label+' · 第 '+page+' 页',e.quote);
    return checkFigureClaims(out,domain);
  }

  function figureCatalog(pages, total) {
    if (!Array.isArray(pages) || !Number.isInteger(total) || total <= 0) return [];
    const entries = new Map();
    const register = (id, text, caption, page, tier) => {
      const cur = entries.get(id);
      if (!cur || tier > cur.tier) {
        entries.set(id, { tier, count: 1, item: { id, text, caption, page, verified: true } });
      } else if (tier === cur.tier) {
        cur.count++;
      }
    };
    pages.slice(0,total).forEach((page,i) => {
      if (!str(page)) return;
      const lines = page.split(/\r?\n/);
      for (let li = 0; li < lines.length; li++) {
        const caption = lines[li].trim().replace(/\s+/g,' ');
        if (!caption) continue;
        const match = caption.match(/^(Fig(?:ure)?\.?|图)\s*([1-9]\d*)\s*(\.\s+|[|:：。]\s*)(.{5,})$/i);
        if (match) {
          const [,head,id,sep,title] = match;
          const text = title.split(/\.\s+|:\s+Top:/)[0];
          const tier = /^[|:：]/.test(sep) ? 3 : /^(?:figure|图)/i.test(head) ? 2 : 1;
          register(id, text, caption, i+1, tier);
          continue;
        }
        const solo = caption.match(/^(?:(FIGURE|FIG\.?|图)\s*([1-9]\d*)\s*([|:：]?)|(Fig(?:ure)?\.?)\s*([1-9]\d*)\s*([|:：]))$/);
        if (solo) {
          const id = solo[2] || solo[5];
          let ni = li + 1;
          while (ni < lines.length && !lines[ni].trim()) ni++;
          const nextLine = ni < lines.length ? lines[ni].trim().replace(/\s+/g,' ') : '';
          if (nextLine.length >= 5 && !/^(?:Fig(?:ure)?\.?|Table|Tab\.?|图|表|\d+(?:\.\d+)*\s+[A-Z])/i.test(nextLine)) {
            const merged = caption + ' ' + nextLine;
            const text = nextLine.split(/\.\s+|:\s+Top:/)[0];
            register(id, text, merged, i+1, 0.5);
          }
        }
      }
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const midRe = /(?:^|\s{2,})((?:Fig(?:ure)?\.?|图)\s*([1-9]\d*)\s*[:：]\s*([^\r\n]+?))(?=\s{2,}(?:Fig(?:ure)?\.?|图)\s*[1-9]\d*\s*[:：]|$)/gi;
        for (const m of line.matchAll(midRe)) {
          if (m.index === 0 && !/\s{2,}(?:Fig(?:ure)?\.?|图)\s*[1-9]\d*\s*[:：]/i.test(line)) continue;
          const cap = m[1].trim().replace(/\s+/g,' ');
          const id = m[2];
          const title = m[3].trim().replace(/\s+/g,' ');
          if (title.length < 5) continue;
          const text = title.split(/\.\s+|:\s+Top:/)[0];
          register(id, text, cap, i+1, 0.5);
        }
      }
    });
    return [...entries.values()].filter(e => e.count === 1).map(e => e.item);
  }

  function figureMatch(record, f) {
    return record?.result?.visuals?.find(v => {
      const number = text => String(text || '').trim().match(/^(?:fig(?:ure)?\.?|图)\s*(\d+)(?!\d|\.\d)/i)?.[1];
      return v?.kind === 'figure' && v.verified === true && !v.ambiguous && !v.partial &&
        !v.multiPage && v.page === f.page && number(v.label) === f.id && number(v.anchor) === f.id &&
        str(v.reading);
    });
  }

  // Only standalone, unique captions. Never treat a caption as model evidence.
  function missingFigures(pages, visuals, pdf, lib, total) {
    if (!Array.isArray(pages) || !Number.isInteger(total) || total <= 0 || !pdf?.key) return '';
    const known = new Set();
    for (const {v} of visuals) {
      for (const text of [v.label, v.anchor]) {
        const id = String(text || '').match(/^(?:fig(?:ure)?\.?|图)\s*(\d+)(?!\d)/i);
        if (id) known.add(id[1]);
      }
    }
    const priority = f => /architectur|framework|schematic|架构/i.test(f.text) ? 2 :
      /experiment|prediction|solution|equation|comparison|实验/i.test(f.text) ? 1 : 0;
    const links = figureCatalog(pages,total).filter(f => !known.has(f.id))
      .sort((a,b) => priority(b) - priority(a)).slice(0, 4)
      .map(f => '<li><p>' + renderTargetLinks(f,pdf,lib,total) + '　<strong>Fig. ' + f.id + '</strong> · ' +
        esc(f.text.length > 80 ? f.text.slice(0,80) + '…' : f.text) + '</p></li>');
    return links.length ? '<h3>图注定位（未单列解读）</h3><ul>' + links.join('') + '</ul>' : '';
  }

  function keyEvidence(entries) {
    if (entries.length <= 5) return new Set(entries);
    const selected = new Set();
    const choose = predicate => {
      const found = entries.find(({v}) => predicate(v));
      if (found) selected.add(found);
    };
    choose(v => str(v.formula) && /loss|MSE|损失|目标函数/i.test(v.formula + v.label + v.reading));
    if (!selected.size) choose(v => str(v.formula) || /equation|derivation/.test(v.kind));
    choose(v => v.kind === 'figure' && v.verified && /架构|框架|architectur|framework/i.test(v.label));
    // A numerical table cannot replace the experiment's plotted result.
    choose(v => v.kind === 'figure' && v.verified && /实验|对照|误差|预测|测量|基线/.test([v.reading,v.supports,v.why].join(' ')));
    if (![...selected].some(e => e.v.kind === 'figure')) choose(v => v.kind === 'figure' && v.verified);
    if (![...selected].some(e => e.v.kind === 'figure')) choose(v => v.kind === 'figure');
    if (![...selected].some(e => e.v.kind === 'figure')) choose(v => v.kind === 'table' && v.verified);
    // Prioritize failures even when they occur only in the appendix.
    const risk = v => /反例|失效|恶化|非单调|高噪声|波动剧烈|误差.{0,8}高达/.test(
      [v.why, v.supports, v.numbers].join(' '));
    for (const e of [...entries.filter(e => risk(e.v)).reverse(), ...entries]) {
      if (selected.size === 5) break;
      selected.add(e);
    }
    return selected;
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
        const blocks = {};
        const compact = settings['导读详略'] !== '完整';
        const trimList = (list, limit) => compact ? list.slice(0, limit) : list;

        blocks.structure = renderStructure(ai.structure);
        // When the table already names the same branches, keep its comparison
        // and suppress redundant enumerations only in the compact view.
        const rows = Array.isArray(ai.structure?.rows) ? ai.structure.rows : [];
        const names = rows.map(row => Array.isArray(row) && str(row[0])
          ? row[0].split(/[（(]/)[0].trim() : '').filter(name => name.length >= 2);
        const repeatsTable = text => compact && review && blocks.structure && str(text) &&
          !/[无不]法|不宜|失效|反例|风险|局限|不能|\$|\d%/.test(text) &&
          new Set(names.filter(name => text.includes(name))).size >= 3;
        const fallback = !review && (!str(ai.mechanism) || !str(zh || abs));
        if (str(ai.focus) && (review || fallback || ![ai.mechanism, zh, abs].includes(ai.focus.trim()))) {
          const typeLabel = resolvePaperTypeLabel(ai.paperType);
          const badge = typeLabel ? '<code>' + esc(typeLabel) + '</code> ' : '';
          const focusText = ai.focus.trim().replace(/（[^（）]*）/g, phrase =>
            repeatsTable(phrase) && !/[。；：]/.test(phrase) ? '' : phrase);
          blocks.focus = '<blockquote>' + wrapParagraphSafe('<strong>' + (review ? '研究范围与领域脉络' : fallback ? '论文定位' : '研究背景') + '</strong>　' + badge + formatInline(focusText)) + '</blockquote>';
        }

        if (str(ai.mechanism)) {
          blocks.mechanism = '<h3>' + (review ? '研究路线与组织思路' : '核心方法与直观理解') + '</h3>' + renderParagraphs(ai.mechanism, true);
        }

        const compactSentence = sentence => {
          if (!repeatsTable(sentence)) return sentence;
          // Keep the independent claim after an enumeration, including hybrids.
          if (/仅当|不适用|优于|低于|实验|样本|噪声|仅在|前提|受限/.test(sentence)) return sentence;
          const split = sentence.indexOf('：');
          if (split > 0 && /引入.+类|分为.+类/.test(sentence.slice(0,split)) &&
              repeatsTable(sentence.slice(split + 1)) && /^[^。；]+（[^）]+）(?:[、与和及][^（）]+（[^）]+）)+。?$/.test(sentence.slice(split + 1))) {
            return sentence.slice(0, split) + '（见下表）。';
          }
          if (split > 0 && /路径|分类|分为/.test(sentence.slice(0, split)) &&
              repeatsTable(sentence.slice(split + 1)) && sentence.includes('；')) {
            return sentence.slice(0, split) + '（见下表）。';
          }
          const tail = sentence.match(/[，,；;](?:并指出|并且|但|且)?((?:三者|各类|这些方法|上述方法|它们|可组合|可构成|可混合|可形成).+)$/);
          if (tail) return (sentence.match(/^\[[^\]]+\]\s*/)?.[0] || '') + tail[1];
          if (/互斥|组合|混合|条件|仅当|不适用|优于|低于/.test(sentence)) return sentence;
          if (sentence.includes('并以') && repeatsTable(sentence.split('并以').at(-1))) {
            return sentence.replace(/，并以[^，。]+三条路径组织现有方法。$/, '。');
          }
          return /分为|归为|包括|分成|划分|路径[：:]|分类[：:]/.test(sentence) ? '' : sentence;
        };
        const compactText = text => text.split(/(?<=。)/).map(compactSentence).join('').trim();
        if (compact && review && blocks.structure && str(ai.mechanism)) {
          const rest = compactText(ai.mechanism);
          blocks.mechanism = str(rest) ? '<h3>研究路线与组织思路</h3>' + renderParagraphs(rest, true) : '';
        }
        const features = itemsOf('features').filter(str).map(text =>
          compact && review && blocks.structure ? compactText(text) : text
        ).filter(str).filter(text => {
          if (!compact || !review || !blocks.structure) return true;
          const plain = text.replace(/^\[[^\]]+\]\s*/, '').trim();
          return ![ai.mechanism, ai.focus, ...rows.flat()]
            .some(value => str(value) && value.includes(plain));
        });
        if (features.length) {
          blocks.features = '<h3>' + (review ? (blocks.structure ? '补充比较与适用条件' : '领域框架与分类思路') : '相比已有工作的改进') + '</h3><ul>' +
            features.map(v => '<li>' + wrapParagraphSafe(formatInline(v.trim())) + '</li>').join('') +
            '</ul>';
        }

        const termMeaning = t => {
          if (!compact || !review || !blocks.structure || !names.includes(t.term.split(/[（(]/)[0].trim())) return t.meaning;
          const parts = t.meaning.split('；');
          const tail = parts.at(-1);
          return parts.length > 1 && /^本文将其与[^，；。]+并列为[一二三四五六]+条[^，；。]+。?$/.test(tail) &&
            names.filter(n => tail.includes(n)).length >= 2 ? parts.slice(0,-1).join('；') + '。' : t.meaning;
        };
        const terms = itemsOf('terms').filter(t => t && str(t.term) && str(t.meaning))
          .filter(t => !(compact && review && blocks.structure &&
            rows.some(row => Array.isArray(row) && row[0] === t.term)));
        if (on('关键术语') && terms.length) {
          const tCell = 'border:1px solid rgba(124,98,198,0.18);padding:8px 12px;vertical-align:top;word-break:normal;overflow-wrap:break-word;';
          blocks.terms = '<h3>关键术语与前置知识</h3><table style="width:100%;border-collapse:collapse;"><tbody>' +
            trimList(terms, 5).map((v, i) => {
              const bg = i % 2 ? '' : 'background-color:rgba(124,98,198,0.075);';
              return '<tr><td style="' + tCell + bg + '"><strong>' +
                formatInline(v.term.trim()) + '</strong><br />' + formatInline(termMeaning(v).trim()) +
                '</td></tr>';
            }).join('') +
            '</tbody></table>';
        }

        const route = full ? itemsOf('route').filter(p => p && str(p.label) && str(p.why)) : [];
        if (full && on('推荐阅读路线') && route.length) {
          const routePurpose = why => {
            if (!repeatsTable(why)) return why;
            return why.replace(/按([^，。；]{1,80})三条(路线|路径)/g, (all, list, kind) => {
              const parts = list.split(/[、与和]/);
              return new Set(parts).size === 3 && parts.every(n => names.includes(n)) ? '按表中三条' + kind : all;
            });
          };
          blocks.route = '<h3>推荐阅读路线</h3><ol>' +
            (compact ? readingStops(route) : route).map(p =>
              '<li>' +
              wrapParagraphSafe(renderTargetLinks(p, pdf, lib, total) + '　<strong>' + formatInline(p.label.trim()) + '</strong>') +
              wrapParagraphSafe(formatInline(routePurpose(p.why.trim()))) +
              '</li>'
            ).join('') +
            '</ol>';
        }

        if (full && on('重点图表公式')) {
          const visualItems = itemsOf('visuals')
            .map(v => ({v, html: renderVisualItem(v, pdf, lib, total, { embedCrops, pageTexts: record.pageTexts })}))
            .filter(entry => entry.html);
          const supplements = figureCatalog(record.pageTexts,total).map(f => {
            const v = record.figureNotes?.[f.id];
            if (!v || v.caption !== f.caption || v.page !== f.page ||
                (v.historical && figureMatch(record,f))) return null;
            let display = v;
            if (Array.isArray(v.sections)) {
              const sources = [{page:f.page,text:record.pageTexts[f.page-1]},...figureReferences(record.pageTexts,f)];
              const checked = v.auditVersion>=4 ? v.sections :
                v.auditVersion>=2 ? checkFigureClaims(v.sections,figureDomain(sources)) :
                auditFigureSections(v.sections,sources,f.page);
              display = {...v,sections:arrangeFigure(checked,record.pageTexts,f)};
            }
            return {v,html:renderVisualItem(display,pdf,lib,total)};
          }).filter(e => e?.html);
          const figures = missingFigures(record.pageTexts, visualItems.concat(supplements), pdf, lib, total);
          if (supplements.length) {
            blocks.figures = '<h3>逐图解读</h3><ol>' + supplements.map(e => e.html).join('') + '</ol>';
          }
          if (visualItems.length) {
            const main = keyEvidence(visualItems);
            const group = primary => visualItems.filter(e => main.has(e) === primary).map(e => e.html).join('');
            blocks.visuals = '<h3>重点图表与公式</h3><ol>' + group(true) + '</ol>';
            if (main.size < visualItems.length) {
              blocks.extra = '<h3>补充证据</h3><ol>' + group(false) + '</ol>';
            }
          }
          if (figures) blocks.visuals = (blocks.visuals || '') + figures;
        }

        const papers = (review && full) ? itemsOf('papers').filter(p => p && str(p.label) && str(p.why)) : [];
        if (papers.length) {
          blocks.papers = '<h3>代表性文献线索</h3><ol>' +
            papers.map(p =>
              '<li>' +
              wrapParagraphSafe(renderTargetLinks(p, pdf, lib, total) + '　<strong>' + formatInline(p.label.trim()) + '</strong>') +
              wrapParagraphSafe(formatInline(p.why.trim())) +
              '</li>'
            ).join('') +
            '</ol>';
        }

        blocks.limits = renderLimits(ai.limits, review);

        const questions = itemsOf('questions').filter(str);
        if (on('引导问题') && questions.length) {
          blocks.questions = '<h3>' + (review ? '比较与追读问题' : '带着问题读原文') + '</h3><ol>' +
            trimList(questions, 2).map(q => '<li>' + wrapParagraphSafe(formatInline(q.trim())) + '</li>').join('') +
            '</ol>';
        }

        // Keep legacy focus text as context without repeating the abstract up front.
        const order = review
          ? ['focus', 'mechanism', 'structure', 'features', 'visuals', 'limits', 'papers']
          : [fallback && 'focus', 'mechanism', 'visuals', 'limits', 'features', 'structure', !fallback && 'focus'];
        const sections = order.concat(['figures', 'route', 'extra', 'terms', 'questions']).map(key => blocks[key]).filter(Boolean);

        // 11. Technical & status footer at the END of the AI guide
        const footerParts = ['PaperGuide'];
        if (compact && ((blocks.route && route.length > 5) || (blocks.terms && terms.length > 5) ||
            (blocks.questions && questions.length > 2))) {
          footerParts.push('已精选显示，设置「导读详略=完整」后可离线重排查看全部');
        }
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
          '<p style="font-size:12px;color:#6b788e;margin-top:14px;"><span style="color:#6b788e;"><em>' + esc(footerParts.join(' · ')) + '</em></span></p>'
        );

        guide = '<h2 style="color:#2b59d9;">§ AI 阅读导引</h2><hr />' + sections.join('');
      }
    }

    // Editorial Frontmatter: clean title, translated subtitle, full-width single-column metadata card (never split 50/50 by Zotero), standalone abstract blockquote
    const allCreators = typeof topItem?.getCreators === 'function' ? topItem.getCreators() : [];
    const authors = allCreators.filter(c => c && (c.creatorType === 'author' || c.creatorTypeID === 1));
    const people = (authors.length ? authors : allCreators)
      .map(c => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
      .filter(Boolean);
    const year = (f('date').match(/(?:18|19|20)\d{2}/) || [])[0];
    const date = f('date').split('T')[0];

    let s = '<h1 style="word-break:normal;overflow-wrap:break-word;">' +
      esc(title || '未命名') + '</h1>';
    if (cn && cn !== title) {
      s += '<p style="word-break:normal;overflow-wrap:break-word;"><span style="color:#6b788e;"><strong>' +
        esc(cn) + '</strong></span></p>';
    }

    s += '<table style="width:100%;border-collapse:collapse;"><tbody>';
    let metaRowIdx = 0;
    const addRow = (label, valueHtml, wrapMode) => {
      if (!valueHtml) return;
      const rowBg = (++metaRowIdx % 2) ? 'background-color:rgba(128,142,175,0.09);' : '';
      const wrapStyle = wrapMode === 'anywhere'
        ? 'word-break:normal;overflow-wrap:anywhere;'
        : 'word-break:normal;overflow-wrap:break-word;';
      s += '<tr><td style="' + rowBg + 'padding:7px 12px;vertical-align:top;' + wrapStyle + '">' +
        '<strong>' + esc(label) + '</strong>　' + valueHtml + '</td></tr>';
    };

    if (people.length) {
      addRow('作者', esc(people.slice(0, 6).join(' · ') + (people.length > 6 ? ' 等' : '')));
    }

    const journal = f('publicationTitle');
    const conference = f('proceedingsTitle') || f('conferenceName') || extra('Conference Name');
    const repo = f('repository');
    const venue = journal || conference || repo || f('bookTitle') || f('university') || f('publisher') || f('institution');
    const vol = f('volume') + (f('issue') ? '(' + f('issue') + ')' : '');
    const pub = [venue, date || year, vol, f('pages') || f('articleNumber'), repo && extra('arXiv')].filter(Boolean);
    if (pub.length) {
      addRow(journal ? '期刊' : conference ? '会议' : repo ? '预印本' : '来源', esc(pub.join(' · ')));
    } else if (date) {
      addRow('日期', esc(date));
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

    addRow('直达', links.join(' · '), 'anywhere');

    const tags = (typeof topItem?.getTags === 'function' ? topItem.getTags() : []).filter(t => t && str(t.tag));
    const stateTags = tags.filter(t => t.tag.startsWith('/')).map(t => t.tag);
    const manualTags = tags.filter(t => !t.tag.startsWith('/') && (!t.type || t.tag.startsWith('#'))).map(t => t.tag);
    const autoTags = tags.filter(t => t.type && !/^[#/]/.test(t.tag)).map(t => t.tag);

    addRow('个人标签', esc(manualTags.join(' · ')));
    addRow('关键词', esc(autoTags.slice(0, 4).join(' · ')));

    const annCount = files.reduce((acc, x) => {
      try {
        const anns = typeof x.getAnnotations === 'function' ? x.getAnnotations() : [];
        return acc + anns.filter(m => m && (m.annotationText || (m.annotationComment && m.annotationType === 'note'))).length;
      } catch {
        return acc;
      }
    }, 0);
    addRow('建卡', esc([new Date().toLocaleDateString(), ...stateTags, annCount ? annCount + ' 条文字标注' : ''].filter(Boolean).join(' · ')));

    let abstractCallout = '';
    const abstractText = zh || abs;
    if (str(abstractText)) {
      const absLabelHtml = zh
        ? (machine
          ? ('<strong>中文摘要</strong> · <span style="color:#6b788e;">' + esc(str(provider) ? provider.trim() : 'AI') + '</span>')
          : '<strong>摘要翻译</strong>')
        : '<strong>摘要</strong>';
      const absParas = zh
        ? splitParagraphsPreservingBlockMath(abstractText)
        : abstractText.split(/\r?\n+/).map(p => p.trim()).filter(Boolean);
      const absBodyHtml = absParas.map(p => (zh ? wrapParagraphSafe(formatInline(p)) : '<p>' + esc(p) + '</p>')).join('');
      abstractCallout = '<blockquote><p>' + absLabelHtml + '</p>' + absBodyHtml + '</blockquote>';
    }

    const original = (zh && abs && zh !== abs)
      ? '<h2 style="color:#6b788e;">§ 摘要原文</h2><hr />' + renderParagraphs(abs, false)
      : '';

    const handTemplates = settings['手写区模板'] === '完整' ? hands : compactHands;
    return s + '</tbody></table>' + abstractCallout + guide + handTemplates[review ? 1 : 0] + original;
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

  // Editorial stylesheet injected into Zotero 10's note-editor iframe when 笔记界面美化=开启.
  // Strictly scoped to html[data-pg-note="1"] so non-PaperGuide user notes remain 100% untouched.
  // Never mutates stored note HTML; adapts automatically to light/dark themes and narrow sidebars.
  const NOTE_EDITOR_CSS = `
/* PaperGuide Editorial Note Theme for Zotero 10 Note Editor */
html[data-pg-note="1"] {
  --pg-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  --pg-font-serif: "New York", "Iowan Old Style", Georgia, "Songti SC", "Noto Serif SC", "STSong", serif;
  --pg-ink: #162033;
  --pg-ink-heading: #0a163d;
  --pg-ink-secondary: #4a556e;
  --pg-ink-muted: #6c778e;
  --pg-surface: #ffffff;
  --pg-card: #faf9f5;
  --pg-card-hover: #ffffff;
  --pg-subtle: #f5f2ea;
  --pg-parchment: #fdf7ea;
  --pg-parchment-border: rgba(209, 143, 34, 0.34);
  --pg-parchment-accent: #cf8a1d;
  --pg-accent: #1b45e4;
  --pg-accent-soft: rgba(27, 69, 228, 0.085);
  --pg-accent-border: rgba(27, 69, 228, 0.22);
  --pg-emerald: #136b4b;
  --pg-emerald-soft: rgba(19, 107, 75, 0.09);
  --pg-teal: #116273;
  --pg-teal-soft: rgba(17, 98, 115, 0.09);
  --pg-iris: #4d3780;
  --pg-iris-soft: rgba(77, 55, 128, 0.085);
  --pg-border: rgba(15, 25, 52, 0.11);
  --pg-hairline: rgba(15, 25, 52, 0.075);
  --pg-math-bg: #faf8f2;
  --pg-shadow-card: 0 1px 2px rgba(10, 22, 61, 0.04), 0 4px 12px -6px rgba(10, 22, 61, 0.08);
  --pg-shadow-card-hover: 0 2px 6px rgba(10, 22, 61, 0.06), 0 8px 20px -8px rgba(27, 69, 228, 0.14);
}

@media (prefers-color-scheme: dark) {
  html[data-pg-note="1"] {
    --pg-ink: #e5eaf4;
    --pg-ink-heading: #f5f7fc;
    --pg-ink-secondary: #a8b3c9;
    --pg-ink-muted: #8491a8;
    --pg-surface: #1e2129;
    --pg-card: #242833;
    --pg-card-hover: #292e3b;
    --pg-subtle: #262a35;
    --pg-parchment: rgba(217, 145, 26, 0.1);
    --pg-parchment-border: rgba(224, 162, 59, 0.32);
    --pg-parchment-accent: #e5a93c;
    --pg-accent: #7da2ff;
    --pg-accent-soft: rgba(125, 162, 255, 0.14);
    --pg-accent-border: rgba(125, 162, 255, 0.32);
    --pg-emerald: #52c593;
    --pg-emerald-soft: rgba(82, 197, 147, 0.12);
    --pg-teal: #57bdd1;
    --pg-teal-soft: rgba(87, 189, 209, 0.12);
    --pg-iris: #b29df0;
    --pg-iris-soft: rgba(178, 157, 240, 0.12);
    --pg-border: rgba(255, 255, 255, 0.13);
    --pg-hairline: rgba(255, 255, 255, 0.085);
    --pg-math-bg: rgba(255, 255, 255, 0.04);
    --pg-shadow-card: 0 1px 3px rgba(0, 0, 0, 0.25);
    --pg-shadow-card-hover: 0 3px 10px rgba(0, 0, 0, 0.38);
  }
}

html[data-pg-note="1"] .primary-editor {
  font-family: var(--pg-font-sans);
  color: var(--pg-ink);
  line-height: 1.76;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

/* Editorial Title Masthead with Origami Bookmark Gradient Ribbon */
html[data-pg-note="1"] .primary-editor > h1:first-child {
  font-family: var(--pg-font-serif);
  font-size: 1.66em;
  font-weight: 700;
  line-height: 1.28;
  letter-spacing: -0.02em;
  color: var(--pg-ink-heading);
  margin: 0 0 0.45em;
  padding-top: 16px;
  background: linear-gradient(90deg, #091c7a 0%, var(--pg-accent) 46%, #5d7ef7 76%, #f2d38c 100%) no-repeat 0 0 / 100% 3.5px;
  border-radius: 2px 2px 0 0;
  text-wrap: balance;
}

html[data-pg-note="1"] .primary-editor > h1:first-child + p {
  font-size: 1.04em;
  line-height: 1.56;
  color: var(--pg-ink-secondary);
  margin: 0 0 1.15em;
  padding-bottom: 0.9em;
  border-bottom: 1px solid var(--pg-border);
}

/* Frontmatter Card Table (full-width single-column, zero harsh #ccc gridlines) */
html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type {
  margin: 0.4em 0 1.25em;
}

html[data-pg-note="1"] .primary-editor .tableWrapper table {
  border: 1px solid var(--pg-border);
  border-collapse: separate;
  border-spacing: 0;
  border-radius: 10px;
  overflow: hidden;
  width: 100%;
  box-shadow: var(--pg-shadow-card);
  background: var(--pg-surface);
}

html[data-pg-note="1"] .primary-editor .tableWrapper table td,
html[data-pg-note="1"] .primary-editor .tableWrapper table th {
  border: 0;
  border-bottom: 1px solid var(--pg-hairline);
  border-right: 1px solid var(--pg-hairline);
  padding: 8px 13px;
  line-height: 1.64;
  vertical-align: top;
  word-break: normal;
  overflow-wrap: break-word;
}

html[data-pg-note="1"] .primary-editor .tableWrapper table td:last-child,
html[data-pg-note="1"] .primary-editor .tableWrapper table th:last-child {
  border-right: 0;
}

html[data-pg-note="1"] .primary-editor .tableWrapper table tr:last-child td {
  border-bottom: 0;
}

html[data-pg-note="1"] .primary-editor .tableWrapper table th {
  background: var(--pg-subtle);
  color: var(--pg-ink-heading);
  font-weight: 700;
  font-size: 0.92em;
  border-bottom: 1px solid var(--pg-border);
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type table td {
  font-size: 0.94em;
  padding: 7px 14px;
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type table td strong:first-child {
  display: inline-block;
  min-width: 4.5em;
  color: var(--pg-ink-secondary);
  font-size: 0.92em;
  font-weight: 600;
  letter-spacing: 0.02em;
}

/* Prevent ProseMirror inherited cell background-color from creating double tint strips behind inline text */
html[data-pg-note="1"] .primary-editor .tableWrapper table td span[style*="background-color"]:not([style*="217, 145, 26"]):not([style*="25, 135, 84"]):not([style*="115, 85, 200"]) {
  background-color: transparent !important;
}

/* Standalone Editorial Abstract Callout (crisp left corners prevent border-left hook artifact) */
html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type + blockquote {
  margin: 0.9em 0 1.65em;
  padding: 14px 18px;
  background: var(--pg-parchment);
  border: 1px solid var(--pg-parchment-border);
  border-left: 3.5px solid var(--pg-parchment-accent);
  border-radius: 3px 10px 10px 3px;
  box-shadow: var(--pg-shadow-card);
  color: var(--pg-ink);
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type + blockquote > p:first-child {
  margin: 0 0 0.45em;
  font-size: 0.9em;
  letter-spacing: 0.03em;
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type + blockquote > p:first-child strong {
  color: var(--pg-parchment-accent);
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type + blockquote > p:last-child {
  margin-bottom: 0;
}

/* Standard Blockquotes (Background / Flow / Tips) */
html[data-pg-note="1"] .primary-editor blockquote {
  margin: 1em 0 1.25em;
  padding: 11px 16px;
  border-left: 3px solid var(--pg-iris);
  background: var(--pg-iris-soft);
  border-radius: 0 9px 9px 0;
}

html[data-pg-note="1"] .primary-editor blockquote > p:first-child { margin-top: 0; }
html[data-pg-note="1"] .primary-editor blockquote > p:last-child { margin-bottom: 0; }

/* Major Section Headings (h2) — Distinct Authoritative Banner (crisp left radius + Better Notes icon clearance) */
html[data-pg-note="1"] .primary-editor > h2:not([data-indent]) {
  font-size: 1.22em;
  font-weight: 700;
  letter-spacing: -0.012em;
  line-height: 1.38;
  margin: 1.9em 0 0.85em;
  padding: 9px 14px !important;
  border-radius: 3px 9px 9px 3px;
  border-left: 3.5px solid var(--pg-accent);
  background: var(--pg-accent-soft);
  color: var(--pg-ink-heading);
}

/* Shift Better Notes [H2]/[H3] gutter badges cleanly to the left margin so they align with [H1] and never collide with accent bars */
html[data-pg-note="1"] .primary-editor > h2:not([data-indent])::before {
  transform: translateX(-18px);
}

html[data-pg-note="1"] .primary-editor > h3:not([data-indent])::before {
  transform: translateX(-14px);
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="31, 138, 91"]),
html[data-pg-note="1"] .primary-editor > h2:has(span[style*="#1f8a5b"]) {
  border-left-color: var(--pg-emerald);
  background: var(--pg-emerald-soft);
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="20, 130, 153"]),
html[data-pg-note="1"] .primary-editor > h2:has(span[style*="#148299"]) {
  border-left-color: var(--pg-teal);
  background: var(--pg-teal-soft);
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="99, 86, 199"]),
html[data-pg-note="1"] .primary-editor > h2:has(span[style*="#6356c7"]) {
  border-left-color: var(--pg-iris);
  background: var(--pg-iris-soft);
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="107, 120, 142"]),
html[data-pg-note="1"] .primary-editor > h2:has(span[style*="#6b788e"]) {
  border-left-color: var(--pg-ink-muted);
  background: var(--pg-subtle);
}

html[data-pg-note="1"] .primary-editor > h2 + hr {
  display: none;
}

/* Subsection Headings (h3) — Text-Height Capsule Accent Bar (never penetrates underline or collides with gutter icon) */
html[data-pg-note="1"] .primary-editor > h3:not([data-indent]) {
  font-size: 1.08em;
  font-weight: 700;
  line-height: 1.42;
  color: var(--pg-ink-heading);
  margin: 1.55em 0 0.72em;
  padding: 2px 0 7px 12px !important;
  border-left: 0;
  background: linear-gradient(var(--pg-accent), var(--pg-accent)) no-repeat 0 5px / 3px 14px;
  border-bottom: 1px solid var(--pg-hairline);
}

/* Atelier Margin Notes: Dashed Editorial Prompt Boxes inside Handwritten Sections */
html[data-pg-note="1"] .primary-editor > h2:has(span[style*="31, 138, 91"]) ~ h3:not([data-indent]) {
  background: linear-gradient(var(--pg-emerald), var(--pg-emerald)) no-repeat 0 5px / 3px 14px;
  border-bottom: 0;
  margin-top: 1.25em;
  margin-bottom: 0.42em;
  padding-bottom: 2px !important;
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="31, 138, 91"]) ~ h3 + p:not([data-indent]):has(> em) {
  padding: 10px 14px !important;
  margin: 0 0 0.9em;
  background: var(--pg-card);
  border: 1px dashed var(--pg-border);
  border-radius: 8px;
  font-size: 0.94em;
}

html[data-pg-note="1"] .primary-editor > h2:has(span[style*="107, 120, 142"]) ~ p {
  padding: 0 !important;
  background: transparent;
  border: 0;
}

/* Body Paragraphs & Breathing Rhythm */
html[data-pg-note="1"] .primary-editor > p {
  line-height: 1.76;
  margin: 0.6em 0;
}

/* Exhibit Cards for Ordered Lists (Visuals, Figures, Reading Route, Questions) */
html[data-pg-note="1"] .primary-editor > ol {
  padding-left: 1.75rem;
  margin: 0.7em 0 1.35em;
}

html[data-pg-note="1"] .primary-editor > ol > li {
  margin: 0.85em 0;
  padding: 13px 16px;
  background: var(--pg-card);
  border: 1px solid var(--pg-border);
  border-radius: 10px;
  box-shadow: var(--pg-shadow-card);
  line-height: 1.74;
  transition: border-color 160ms ease, box-shadow 160ms ease, background-color 160ms ease;
}

html[data-pg-note="1"] .primary-editor > ol > li:hover {
  border-color: var(--pg-accent-border);
  background: var(--pg-card-hover);
  box-shadow: var(--pg-shadow-card-hover);
}

html[data-pg-note="1"] .primary-editor > ol > li::marker {
  color: var(--pg-accent);
  font-weight: 700;
  font-size: 0.92em;
  font-variant-numeric: tabular-nums;
}

html[data-pg-note="1"] .primary-editor > ol > li > p {
  margin: 0.48em 0;
  line-height: 1.74;
}

html[data-pg-note="1"] .primary-editor > ol > li > p:not(:first-child) > strong:first-child {
  color: var(--pg-ink-heading);
  letter-spacing: 0.01em;
}

html[data-pg-note="1"] .primary-editor > ol > li > p:first-child {
  margin-top: 0;
  padding-bottom: 0.55em;
  margin-bottom: 0.6em;
  border-bottom: 1px solid var(--pg-hairline);
}

html[data-pg-note="1"] .primary-editor > ol > li > p:only-child {
  padding-bottom: 0;
  margin-bottom: 0;
  border-bottom: 0;
}

html[data-pg-note="1"] .primary-editor > ol > li > p:last-child {
  margin-bottom: 0;
}

/* Unordered Lists (Features, Limits, Missing Figures) */
html[data-pg-note="1"] .primary-editor > ul {
  padding-left: 1.5rem;
  margin: 0.55em 0 1.1em;
}

html[data-pg-note="1"] .primary-editor > ul > li {
  margin: 0.42em 0;
  line-height: 1.74;
}

html[data-pg-note="1"] .primary-editor > ul > li > p {
  margin: 0.25em 0;
}

/* Math Presentation Stage (Zotero 10 uses <math-display> NodeView at runtime) */
html[data-pg-note="1"] .primary-editor math-display,
html[data-pg-note="1"] .primary-editor pre.math {
  display: block;
  background: var(--pg-math-bg);
  border: 1px solid var(--pg-border);
  border-radius: 9px;
  padding: 12px 16px;
  margin: 0.7em 0 0.85em;
  text-align: center;
  overflow-x: auto;
}

html[data-pg-note="1"] .primary-editor math-display .katex-display {
  margin: 0.15em 0;
}

/* Native Kind Badges (<code>) */
html[data-pg-note="1"] .primary-editor p code {
  font-family: var(--pg-font-sans);
  font-size: 0.82em;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--pg-subtle);
  color: var(--pg-ink-heading);
  border: 1px solid var(--pg-border);
  vertical-align: 1px;
}

/* PDF Jump Pills */
html[data-pg-note="1"] .primary-editor a[href^="zotero://open-pdf/"] {
  display: inline-block;
  font-size: 0.86em;
  font-weight: 600;
  line-height: 1.45;
  color: var(--pg-accent);
  background: var(--pg-accent-soft);
  border: 1px solid var(--pg-accent-border);
  border-radius: 5px;
  padding: 0 7px;
  margin-right: 2px;
  text-decoration: none;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: background-color 140ms ease, border-color 140ms ease;
}

html[data-pg-note="1"] .primary-editor a[href^="zotero://open-pdf/"]:hover {
  background: var(--pg-accent-border);
  border-color: var(--pg-accent);
}

@media (prefers-reduced-motion: reduce) {
  html[data-pg-note="1"] .primary-editor > ol > li,
  html[data-pg-note="1"] .primary-editor a[href^="zotero://open-pdf/"] {
    transition: none;
  }
}

html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type a[href^="zotero://open-pdf/"] {
  display: inline;
  font-size: inherit;
  font-weight: 500;
  background: transparent;
  border: 0;
  padding: 0;
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* Epistemic Evidence Badges */
html[data-pg-note="1"] .primary-editor span[style*="217, 145, 26"],
html[data-pg-note="1"] .primary-editor span[style*="217,145,26"],
html[data-pg-note="1"] .primary-editor span[style*="25, 135, 84"],
html[data-pg-note="1"] .primary-editor span[style*="25,135,84"],
html[data-pg-note="1"] .primary-editor span[style*="115, 85, 200"],
html[data-pg-note="1"] .primary-editor span[style*="115,85,200"] {
  display: inline-block;
  border-radius: 5px;
  padding: 0 6px;
  font-size: 0.86em;
  font-weight: 500;
  line-height: 1.5;
  vertical-align: 1px;
  margin-right: 2px;
}

/* Narrow Zotero Sidebar Responsive Polish */
@media (max-width: 480px) {
  html[data-pg-note="1"] .primary-editor > h1:first-child {
    font-size: 1.38em;
  }

  html[data-pg-note="1"] .primary-editor > ol {
    padding-left: 1.25rem;
  }

  html[data-pg-note="1"] .primary-editor > ol > li {
    padding: 10px 11px;
  }

  html[data-pg-note="1"] .primary-editor > .tableWrapper:first-of-type + blockquote {
    padding: 11px 13px;
  }
}
`;

  const api = {
    hands,
    compactHands,
    PAPER_TYPE_LABELS,
    NOTE_EDITOR_CSS,
    renderTargetLinks,
    renderStructure,
    figureReferences,
    auditFigureSections, arrangeFigure,
    figureCatalog,
    figureMatch,
    renderVisualItem,
    renderNoteHTML,
    prepareNoteForZotero
  };

  root.PG_Render = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
