(function (root) {
  'use strict';

  const DEFAULT_MAX_ENTRIES = 24;
  const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
  const MAX_PAGE_NUMBER = 99999;

  function str(x) {
    return typeof x === 'string' && x.trim().length > 0;
  }

  function cleanText(x) {
    return String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  }

  function truncate(text, maxLen) {
    const s = cleanText(text);
    if (!s || s.length <= maxLen) return s;
    return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
  }

  /**
   * Parse a zotero://open-pdf/... URL.
   * Supports:
   * - zotero://open-pdf/library/items/<KEY>?page=<N>
   * - zotero://open-pdf/groups/<GROUP_ID>/items/<KEY>?page=<N>
   * - zotero://open-pdf/library/items/<KEY> (hasPage: false, page: null)
   */
  function parseOpenPdfUrl(rawHref) {
    if (!str(rawHref)) return null;
    const href = rawHref.trim();
    const match = href.match(/^zotero:\/\/open-pdf\/(library|groups\/(\d+))\/items\/([A-Za-z0-9_-]{4,32})(?:[?#].*)?$/i);
    if (!match) return null;

    const libPart = match[1].toLowerCase();
    const libraryType = libPart === 'library' ? 'user' : 'group';
    const groupID = libraryType === 'group' ? Number(match[2]) : null;
    if (libraryType === 'group' && (!Number.isSafeInteger(groupID) || groupID < 1)) return null;

    const itemKey = match[3];
    let page = null;
    let hasPage = false;
    let invalidPage = false;
    let annotation = null;

    const qIdx = href.indexOf('?');
    if (qIdx >= 0) {
      const hashIdx = href.indexOf('#', qIdx);
      const queryStr = hashIdx >= 0 ? href.slice(qIdx + 1, hashIdx) : href.slice(qIdx + 1);
      const params = queryStr.split('&');
      for (const pair of params) {
        if (!pair) continue;
        const eqIdx = pair.indexOf('=');
        const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
        const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
        let key;
        let val;
        try {
          key = decodeURIComponent(rawKey).trim().toLowerCase();
          val = decodeURIComponent(rawVal).trim();
        } catch {
          key = rawKey.trim().toLowerCase();
          val = rawVal.trim();
        }
        if (key === 'page') {
          if (/^[1-9]\d*$/.test(val)) {
            const parsed = Number(val);
            if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PAGE_NUMBER) {
              page = parsed;
              hasPage = true;
              invalidPage = false;
            } else {
              page = null;
              hasPage = false;
              invalidPage = true;
            }
          } else {
            page = null;
            hasPage = false;
            invalidPage = true;
          }
        } else if (key === 'annotation' && val) {
          annotation = val;
        }
      }
    }

    return {
      href,
      libraryType,
      groupID,
      itemKey,
      page,
      hasPage,
      invalidPage,
      annotation,
    };
  }

  /**
   * Decide whether an open-pdf URL should trigger the PG-011 preview popup.
   * Frontmatter links without ?page= (e.g. "PDF") remain direct open links.
   */
  function isPreviewablePdfLink(rawHref) {
    const parsed = parseOpenPdfUrl(rawHref);
    return Boolean(parsed && parsed.hasPage);
  }

  function extractFigureTag(text) {
    const s = cleanText(text);
    if (!s) return null;
    const m = s.match(/\b(?:Fig(?:ure)?\.?)\s*([A-Za-z]?\d+(?:\.\d+)?[a-z]?)(?![A-Za-z0-9])/i) ||
      s.match(/(?:^|[\s（(【·：:])(图\s*([A-Za-z]?\d+(?:\.\d+)?[a-z]?))(?![A-Za-z0-9])/);
    if (!m) return null;
    if (m[2]) {
      return { id: m[2], label: '图 ' + m[2] };
    }
    return { id: m[1], label: 'Fig. ' + m[1] };
  }

  function extractEquationRef(prevText, linkText) {
    const prev = cleanText(prevText);
    const link = cleanText(linkText);
    const prevMatch = prev.match(/(?:式|Eq(?:uation)?\.?)\s*(\([^)]+\))\s*(?:→|->|:|：)?\s*$/i);
    if (prevMatch) return '式 ' + prevMatch[1];
    const linkMatch = link.match(/（([^）]+)）|\(([^)]+)\)/);
    if (linkMatch) {
      const inner = cleanText(linkMatch[1] || linkMatch[2]);
      if (/\(\s*[A-Za-z]?\d+(?:\.\d+)?\s*\)/.test(inner) || /^(?:式|Eq)/i.test(inner)) {
        return inner;
      }
    }
    return '';
  }

  /**
   * Identify anchor kind, display mode (crop vs page), figure ID, and popup title.
   * Pure function for offline unit testing.
   */
  function detectAnchorContext(info) {
    const src = info && typeof info === 'object' ? info : {};
    const linkText = cleanText(src.linkText);
    const containerText = cleanText(src.containerText);
    const prevText = cleanText(src.prevText);
    const codeBadge = cleanText(src.codeBadgeText);
    const strongText = cleanText(src.strongText);
    const headingText = cleanText(src.headingText);
    const page = Number.isInteger(src.page) && src.page > 0 ? src.page : null;

    const badgeLow = codeBadge.toLowerCase();
    const headingLow = headingText.toLowerCase();

    let kind = 'page';
    if (
      badgeLow === '公式' || badgeLow === '推导' ||
      badgeLow === 'equation' || badgeLow === 'derivation' ||
      /公式|推导|equation|derivation/i.test(codeBadge)
    ) {
      kind = 'equation';
    } else if (
      badgeLow === '表' || badgeLow === '表格' || badgeLow === 'table' ||
      (/^表/.test(codeBadge) && !/图/.test(codeBadge))
    ) {
      kind = 'table';
    } else if (
      badgeLow === '图' || badgeLow === 'figure' ||
      /(?:图|架构|流程|示意|曲线|散点)/.test(codeBadge)
    ) {
      kind = 'figure';
    } else {
      const eqRef = extractEquationRef(prevText, linkText);
      if (eqRef) {
        kind = 'equation';
      } else if (/逐图解读|图注定位/.test(headingText)) {
        kind = 'figure';
      } else if (/^(?:Table|Tab\.?|表)\s*[A-Za-z]?\d+/i.test(strongText)) {
        kind = 'table';
      } else if (/^(?:Eq(?:uation)?\.?|式|公式)\s*[(\[（]?\s*[A-Za-z]?\d+/i.test(strongText)) {
        kind = 'equation';
      } else if (/^(?:Fig(?:ure)?\.?|图)\s*[A-Za-z]?\d+/i.test(strongText)) {
        kind = 'figure';
      } else if (/推荐阅读路线|reading\s*route/i.test(headingLow)) {
        kind = 'route';
      } else if (/代表性文献|key\s*papers/i.test(headingLow)) {
        kind = 'paper';
      } else if (/^(?:Fig(?:ure)?\.?|图)\s*[A-Za-z]?\d+/i.test(containerText)) {
        kind = 'figure';
      } else if (/^(?:Table|Tab\.?|表)\s*[A-Za-z]?\d+/i.test(containerText)) {
        kind = 'table';
      } else if (/(?:式|Eq(?:uation)?\.?)\s*\([^)]+\)\s*(?:→|->)/i.test(containerText)) {
        kind = 'equation';
      }
    }

    const kindLabels = {
      figure: codeBadge && kind === 'figure' ? codeBadge : '图',
      table: codeBadge && kind === 'table' ? codeBadge : '表',
      equation: codeBadge && kind === 'equation' ? codeBadge : '公式',
      route: '阅读路线',
      paper: '代表文献',
      page: '原页',
    };

    const figTag = kind === 'figure'
      ? (extractFigureTag(strongText) || extractFigureTag(containerText) || extractFigureTag(linkText))
      : null;

    const eqRef = kind === 'equation' ? extractEquationRef(prevText, linkText) : '';

    let title = '';
    if (strongText) {
      title = strongText;
      if (eqRef && !title.includes(eqRef)) {
        const refNums = eqRef.match(/\([^)]+\)/g) || [];
        const alreadyCovered = refNums.length > 0 && refNums.every(tok => title.includes(tok));
        const hasRangeOverlap = refNums.length > 1 && /\([^)]+\)\s*[–—-]\s*\([^)]+\)/.test(title);
        if (!alreadyCovered && !hasRangeOverlap) {
          title = eqRef + ' · ' + title;
        }
      }
    } else if (figTag) {
      title = figTag.label;
    } else if (eqRef) {
      title = eqRef;
    } else if (headingText) {
      title = headingText.replace(/^§\s*/, '');
    } else if (page) {
      title = 'PDF 第 ' + page + ' 页';
    } else {
      title = 'PDF 原页预览';
    }

    return {
      kind,
      kindLabel: kindLabels[kind] || '原页',
      preferredMode: kind === 'figure' ? 'crop' : 'page',
      figureId: figTag ? figTag.id : null,
      figureLabel: figTag ? figTag.label : '',
      refLabel: eqRef,
      title: truncate(title, 76),
      heading: headingText.replace(/^§\s*/, ''),
    };
  }

  function findSectionHeading(node) {
    let cur = node;
    while (cur) {
      let sib = cur.previousElementSibling;
      while (sib) {
        const tag = String(sib.tagName || '').toLowerCase();
        if (tag === 'h3' || tag === 'h2') {
          const text = cleanText(sib.textContent);
          if (text) return text;
        }
        sib = sib.previousElementSibling;
      }
      const parent = cur.parentElement;
      if (!parent) break;
      const pTag = String(parent.tagName || '').toLowerCase();
      if (pTag === 'body' || pTag === 'html' || parent.id === 'preview' || parent.classList?.contains?.('primary-editor')) {
        break;
      }
      cur = parent;
    }
    return '';
  }

  /**
   * Extract contextual metadata around an <a> link inside either the PaperGuide
   * preview window or Zotero 10 note editor DOM.
   */
  function extractLinkContext(linkEl, page) {
    if (!linkEl) return detectAnchorContext({ page });
    const inFrontmatterTable = Boolean(linkEl.closest?.('table'));
    const liEl = linkEl.closest?.('li');
    const pEl = linkEl.closest?.('p') || liEl;
    const headEl = (liEl && liEl.querySelector?.(':scope > p')) || pEl || liEl;

    let prevText = '';
    let prev = linkEl.previousSibling;
    let steps = 0;
    while (prev && steps < 3) {
      const txt = String(prev.textContent || '');
      prevText = txt + prevText;
      if (prevText.trim().length >= 20) break;
      prev = prev.previousSibling;
      steps++;
    }

    const codeEl = headEl?.querySelector?.('code') || null;
    const strongEl = headEl?.querySelector?.('strong') || null;
    const headingText = findSectionHeading(liEl || pEl || linkEl);

    const ctx = detectAnchorContext({
      linkText: linkEl.textContent,
      containerText: headEl?.textContent || pEl?.textContent || '',
      prevText,
      codeBadgeText: codeEl?.textContent || '',
      strongText: strongEl?.textContent || '',
      headingText,
      page,
    });
    ctx.inFrontmatterTable = inFrontmatterTable;
    return ctx;
  }

  /**
   * Find a matching figure caption on a single PDF page text.
   * Reuses PG_Render.figureCatalog when provided, with appendix/supplement fallback.
   */
  function findCaptionForFigureOnPage(pageText, figureId, figureCatalogFn) {
    if (!str(pageText)) return null;
    const catalog = typeof figureCatalogFn === 'function'
      ? (figureCatalogFn([pageText], 1) || [])
      : [];

    const want = str(figureId) ? figureId.trim().toLowerCase() : '';
    const wantBase = want.replace(/[a-z]+$/, '');

    if (want) {
      const exact = catalog.find(f => f && String(f.id || '').trim().toLowerCase() === want);
      if (exact && str(exact.caption)) return exact;
      if (wantBase && wantBase !== want) {
        const baseMatch = catalog.find(f => f && String(f.id || '').trim().toLowerCase() === wantBase);
        if (baseMatch && str(baseMatch.caption)) return baseMatch;
      }

      // Fallback for appendix/supplement figure IDs (e.g. Fig. S1, Figure A.1)
      const escaped = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedBase = wantBase && wantBase !== want
        ? wantBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        : '';
      const idPattern = escapedBase ? '(?:' + escaped + '|' + escapedBase + ')' : escaped;
      const lineRe = new RegExp('^(?:Fig(?:ure)?\\.?|图)\\s*' + idPattern + '(?![A-Za-z0-9])\\s*(?:[.:：。|]\\s*|\\s+)(.{3,})$', 'i');
      const lines = pageText.split(/\r?\n/);
      const matches = [];
      for (const raw of lines) {
        const line = cleanText(raw);
        if (!line) continue;
        if (lineRe.test(line)) matches.push(line);
      }
      if (matches.length === 1) {
        return { id: figureId, caption: matches[0], text: matches[0], page: 1 };
      }
      return null;
    }

    if (catalog.length === 1 && str(catalog[0]?.caption)) {
      return catalog[0];
    }
    return null;
  }

  function makeCacheKey(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const key = cleanText(o.itemKey);
    const page = Number(o.page);
    const mode = o.mode === 'crop' ? 'crop' : 'page';
    const fig = mode === 'crop' && str(o.figureId) ? ':fig:' + o.figureId.trim().toLowerCase() : '';
    return key + ':p' + page + ':' + mode + fig;
  }

  function estimateEntryBytes(entry) {
    if (!entry || typeof entry !== 'object') return 0;
    const uri = typeof entry.dataURI === 'string' ? entry.dataURI : '';
    return uri.length;
  }

  /**
   * In-memory LRU cache for locally rendered PDF previews.
   * - Never caches failed results
   * - Deduplicates concurrent in-flight loads for the same key
   * - Protects against stale late writes after clear()
   */
  function createPreviewCache(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : DEFAULT_MAX_ENTRIES;
    const maxBytes = Number.isInteger(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_BYTES;

    const map = new Map();
    const inflight = new Map();
    let totalBytes = 0;
    let hits = 0;
    let misses = 0;
    let evictions = 0;
    let generation = 0;

    function deleteEntry(key) {
      const existing = map.get(key);
      if (!existing) return false;
      totalBytes = Math.max(0, totalBytes - existing.bytes);
      map.delete(key);
      return true;
    }

    function evictIfNeeded() {
      while (map.size > maxEntries || (totalBytes > maxBytes && map.size > 0)) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        deleteEntry(oldestKey);
        evictions++;
      }
    }

    function isValidValue(val) {
      return Boolean(
        val &&
        typeof val === 'object' &&
        typeof val.dataURI === 'string' &&
        val.dataURI.startsWith('data:image/') &&
        val.dataURI.length > 64
      );
    }

    function get(key) {
      if (!str(key)) return null;
      const existing = map.get(key);
      if (!existing) {
        misses++;
        return null;
      }
      // Refresh LRU recency
      map.delete(key);
      map.set(key, existing);
      hits++;
      return existing.value;
    }

    function peek(key) {
      const existing = str(key) ? map.get(key) : null;
      return existing ? existing.value : null;
    }

    function set(key, value) {
      if (!str(key) || !isValidValue(value)) return false;
      const bytes = estimateEntryBytes(value);
      if (bytes <= 0 || bytes > maxBytes) return false;
      if (map.has(key)) deleteEntry(key);
      map.set(key, { value, bytes });
      totalBytes += bytes;
      evictIfNeeded();
      return true;
    }

    function getOrLoad(key, loader) {
      if (!str(key) || typeof loader !== 'function') {
        return Promise.reject(new Error('无效的预览缓存请求'));
      }
      const cached = get(key);
      if (cached) return Promise.resolve(cached);

      const pending = inflight.get(key);
      if (pending) return pending;

      const gen = generation;
      let rawPromise;
      try {
        rawPromise = Promise.resolve(loader());
      } catch (e) {
        return Promise.reject(e);
      }
      const p = rawPromise
        .then(result => {
          if (gen === generation && isValidValue(result)) {
            set(key, result);
          }
          return result;
        })
        .finally(() => {
          if (inflight.get(key) === p) inflight.delete(key);
        });
      inflight.set(key, p);
      return p;
    }

    function clear() {
      generation++;
      map.clear();
      inflight.clear();
      totalBytes = 0;
    }

    function stats() {
      return {
        size: map.size,
        bytes: totalBytes,
        inflight: inflight.size,
        hits,
        misses,
        evictions,
        maxEntries,
        maxBytes,
      };
    }

    return {
      get,
      peek,
      set,
      delete: deleteEntry,
      getOrLoad,
      clear,
      stats,
    };
  }

  /**
   * Decide click action for PG-011 Scheme A:
   * - Plain left click on previewable open-pdf link -> 'preview'
   * - Cmd (macOS) or Ctrl + left click -> 'open-pdf'
   * - Right click / middle click / Alt / Shift -> 'ignore'
   */
  function classifyLinkClick(eventLike, isMac) {
    if (!eventLike) return 'ignore';
    const button = typeof eventLike.button === 'number' ? eventLike.button : 0;
    if (button !== 0) return 'ignore';
    if (eventLike.altKey || eventLike.shiftKey) return 'ignore';
    const directModifier = isMac ? Boolean(eventLike.metaKey || eventLike.ctrlKey) : Boolean(eventLike.ctrlKey || eventLike.metaKey);
    if (directModifier) return 'open-pdf';
    return 'preview';
  }

  const PREVIEW_POPUP_CSS = `
#pg-pdf-preview-overlay {
  --pg-pv-backdrop: rgba(11, 18, 36, 0.56);
  --pg-pv-bg: #fcfbf8;
  --pg-pv-surface: #ffffff;
  --pg-pv-stage: #efece4;
  --pg-pv-ink: #161f33;
  --pg-pv-heading: #0a163d;
  --pg-pv-muted: #5b667e;
  --pg-pv-border: rgba(15, 25, 52, 0.12);
  --pg-pv-border-strong: rgba(15, 25, 52, 0.2);
  --pg-pv-accent: #1b45e4;
  --pg-pv-accent-hover: #1234be;
  --pg-pv-accent-soft: rgba(27, 69, 228, 0.095);
  --pg-pv-accent-border: rgba(27, 69, 228, 0.28);
  --pg-pv-amber-bg: #fff8ea;
  --pg-pv-amber-ink: #7d4a09;
  --pg-pv-amber-border: rgba(180, 121, 20, 0.34);
  --pg-pv-crimson-bg: #fdf2f0;
  --pg-pv-crimson-ink: #9f2a20;
  --pg-pv-crimson-border: rgba(168, 46, 35, 0.26);
  --pg-pv-shadow: 0 24px 64px -14px rgba(10, 22, 61, 0.34), 0 4px 18px -4px rgba(10, 22, 61, 0.16), 0 0 0 1px rgba(15, 25, 52, 0.1);
  --pg-pv-img-shadow: 0 8px 28px -8px rgba(10, 22, 61, 0.2), 0 0 0 1px rgba(15, 25, 52, 0.09);
  --pg-pv-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  --pg-pv-font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  box-sizing: border-box;
  background: var(--pg-pv-backdrop);
  backdrop-filter: blur(4px);
  font-family: var(--pg-pv-font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--pg-pv-ink);
  -webkit-font-smoothing: antialiased;
}

@media (prefers-color-scheme: dark) {
  #pg-pdf-preview-overlay {
    --pg-pv-backdrop: rgba(4, 7, 15, 0.72);
    --pg-pv-bg: #1a1f29;
    --pg-pv-surface: #222936;
    --pg-pv-stage: #12161e;
    --pg-pv-ink: #e4eaf5;
    --pg-pv-heading: #f5f7fc;
    --pg-pv-muted: #98a4bc;
    --pg-pv-border: rgba(255, 255, 255, 0.11);
    --pg-pv-border-strong: rgba(255, 255, 255, 0.22);
    --pg-pv-accent: #5d87ff;
    --pg-pv-accent-hover: #7498ff;
    --pg-pv-accent-soft: rgba(93, 135, 255, 0.16);
    --pg-pv-accent-border: rgba(122, 162, 255, 0.36);
    --pg-pv-amber-bg: rgba(180, 121, 20, 0.16);
    --pg-pv-amber-ink: #f0c06c;
    --pg-pv-amber-border: rgba(240, 192, 108, 0.34);
    --pg-pv-crimson-bg: rgba(185, 58, 45, 0.18);
    --pg-pv-crimson-ink: #f39b92;
    --pg-pv-crimson-border: rgba(243, 155, 146, 0.34);
    --pg-pv-shadow: 0 28px 72px -12px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.12);
    --pg-pv-img-shadow: 0 10px 32px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.1);
  }
}

#pg-pdf-preview-overlay[data-theme="dark"] {
  --pg-pv-backdrop: rgba(4, 7, 15, 0.72);
  --pg-pv-bg: #1a1f29;
  --pg-pv-surface: #222936;
  --pg-pv-stage: #12161e;
  --pg-pv-ink: #e4eaf5;
  --pg-pv-heading: #f5f7fc;
  --pg-pv-muted: #98a4bc;
  --pg-pv-border: rgba(255, 255, 255, 0.11);
  --pg-pv-border-strong: rgba(255, 255, 255, 0.22);
  --pg-pv-accent: #5d87ff;
  --pg-pv-accent-hover: #7498ff;
  --pg-pv-accent-soft: rgba(93, 135, 255, 0.16);
  --pg-pv-accent-border: rgba(122, 162, 255, 0.36);
  --pg-pv-amber-bg: rgba(180, 121, 20, 0.16);
  --pg-pv-amber-ink: #f0c06c;
  --pg-pv-amber-border: rgba(240, 192, 108, 0.34);
  --pg-pv-crimson-bg: rgba(185, 58, 45, 0.18);
  --pg-pv-crimson-ink: #f39b92;
  --pg-pv-crimson-border: rgba(243, 155, 146, 0.34);
  --pg-pv-shadow: 0 28px 72px -12px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.12);
  --pg-pv-img-shadow: 0 10px 32px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.1);
}

#pg-pdf-preview-overlay[data-theme="light"] {
  --pg-pv-backdrop: rgba(11, 18, 36, 0.56);
  --pg-pv-bg: #fcfbf8;
  --pg-pv-surface: #ffffff;
  --pg-pv-stage: #efece4;
  --pg-pv-ink: #161f33;
  --pg-pv-heading: #0a163d;
  --pg-pv-muted: #5b667e;
  --pg-pv-border: rgba(15, 25, 52, 0.12);
  --pg-pv-border-strong: rgba(15, 25, 52, 0.2);
  --pg-pv-accent: #1b45e4;
  --pg-pv-accent-hover: #1234be;
  --pg-pv-accent-soft: rgba(27, 69, 228, 0.095);
  --pg-pv-accent-border: rgba(27, 69, 228, 0.28);
  --pg-pv-amber-bg: #fff8ea;
  --pg-pv-amber-ink: #7d4a09;
  --pg-pv-amber-border: rgba(180, 121, 20, 0.34);
  --pg-pv-crimson-bg: #fdf2f0;
  --pg-pv-crimson-ink: #9f2a20;
  --pg-pv-crimson-border: rgba(168, 46, 35, 0.26);
  --pg-pv-shadow: 0 24px 64px -14px rgba(10, 22, 61, 0.34), 0 4px 18px -4px rgba(10, 22, 61, 0.16), 0 0 0 1px rgba(15, 25, 52, 0.1);
  --pg-pv-img-shadow: 0 8px 28px -8px rgba(10, 22, 61, 0.2), 0 0 0 1px rgba(15, 25, 52, 0.09);
}

#pg-pdf-preview-overlay * {
  box-sizing: border-box;
}

#pg-pdf-preview-overlay button {
  min-height: 0;
  height: auto;
  margin: 0;
  box-shadow: none;
  transform: none;
}

#pg-pdf-preview-overlay button:focus:not(:focus-visible) {
  outline: none;
  box-shadow: none;
}

#pg-pdf-preview-overlay button:focus-visible {
  outline: 2px solid var(--pg-pv-accent);
  outline-offset: 2px;
}

.pg-pv-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(1060px, calc(100vw - 36px));
  height: min(860px, calc(100vh - 36px));
  max-width: 100%;
  max-height: 100%;
  background: var(--pg-pv-bg);
  color: var(--pg-pv-ink);
  border-radius: 14px;
  box-shadow: var(--pg-pv-shadow);
  overflow: hidden;
}

.pg-pv-ribbon {
  height: 3px;
  width: 100%;
  flex: 0 0 auto;
  background: linear-gradient(90deg, #1b45e4 0%, #3d6bf2 55%, #136b4b 100%);
}

.pg-pv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 16px;
  background: var(--pg-pv-surface);
  border-bottom: 1px solid var(--pg-pv-border);
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.pg-pv-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 240px;
}

.pg-pv-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--pg-pv-accent);
  background: var(--pg-pv-accent-soft);
  border: 1px solid var(--pg-pv-accent-border);
  white-space: nowrap;
  flex: 0 0 auto;
}

.pg-pv-titles {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pg-pv-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--pg-pv-heading);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pg-pv-subtitle {
  font-size: 11.5px;
  color: var(--pg-pv-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pg-pv-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex: 0 0 auto;
}

.pg-pv-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: var(--pg-pv-stage);
  border: 1px solid var(--pg-pv-border);
}

.pg-pv-seg button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--pg-pv-muted);
  font-family: var(--pg-pv-font-sans);
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  line-height: 1.3;
  transition: background-color 120ms ease, color 120ms ease;
}

.pg-pv-seg button[aria-pressed="true"] {
  background: var(--pg-pv-surface);
  color: var(--pg-pv-heading);
  box-shadow: 0 1px 2px rgba(10, 22, 61, 0.12);
}

.pg-pv-seg button:hover:not([aria-pressed="true"]) {
  color: var(--pg-pv-ink);
}

.pg-pv-zoom {
  display: inline-flex;
  align-items: center;
  border-radius: 8px;
  border: 1px solid var(--pg-pv-border);
  background: var(--pg-pv-surface);
  overflow: hidden;
}

.pg-pv-zoom button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--pg-pv-ink);
  font-family: var(--pg-pv-font-mono);
  font-size: 12px;
  font-weight: 600;
  padding: 5px 8px;
  cursor: pointer;
  line-height: 1.2;
  min-width: 28px;
}

.pg-pv-zoom button:hover {
  background: var(--pg-pv-accent-soft);
  color: var(--pg-pv-accent);
}

.pg-pv-zoom button.pg-pv-zoom-reset {
  border-left: 1px solid var(--pg-pv-border);
  border-right: 1px solid var(--pg-pv-border);
  min-width: 50px;
  font-variant-numeric: tabular-nums;
}

.pg-pv-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid var(--pg-pv-border-strong);
  background: var(--pg-pv-surface);
  color: var(--pg-pv-ink);
  font-family: var(--pg-pv-font-sans);
  font-size: 12.5px;
  font-weight: 600;
  padding: 5px 12px;
  border-radius: 8px;
  cursor: pointer;
  line-height: 1.35;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.pg-pv-btn:hover {
  border-color: var(--pg-pv-accent);
  color: var(--pg-pv-accent);
  background: var(--pg-pv-accent-soft);
}

.pg-pv-btn-primary {
  background: var(--pg-pv-accent);
  border-color: var(--pg-pv-accent);
  color: #ffffff;
}

.pg-pv-btn-primary:hover {
  background: var(--pg-pv-accent-hover);
  border-color: var(--pg-pv-accent-hover);
  color: #ffffff;
}

.pg-pv-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--pg-pv-muted);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1;
}

.pg-pv-close:hover {
  background: var(--pg-pv-stage);
  border-color: var(--pg-pv-border);
  color: var(--pg-pv-heading);
}

.pg-pv-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 16px;
  font-size: 12px;
  color: var(--pg-pv-amber-ink);
  background: var(--pg-pv-amber-bg);
  border-bottom: 1px solid var(--pg-pv-amber-border);
  flex: 0 0 auto;
}

.pg-pv-notice[hidden] {
  display: none;
}

.pg-pv-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--pg-pv-stage);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 18px;
}

.pg-pv-stage[data-state="loading"],
.pg-pv-stage[data-state="error"] {
  align-items: center;
}

.pg-pv-canvas-wrap {
  margin: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}

.pg-pv-img {
  display: block;
  background: #ffffff;
  border-radius: 6px;
  box-shadow: var(--pg-pv-img-shadow);
  user-select: none;
  -webkit-user-drag: none;
}

.pg-pv-img.fit-mode {
  max-width: 100%;
  max-height: calc(100vh - 188px);
  width: auto;
  height: auto;
  cursor: zoom-in;
}

.pg-pv-img.zoomed-mode {
  max-width: none;
  max-height: none;
  cursor: grab;
}

.pg-pv-img.zoomed-mode.dragging {
  cursor: grabbing;
}

.pg-pv-state-card {
  max-width: 460px;
  width: 100%;
  padding: 24px 22px;
  border-radius: 12px;
  background: var(--pg-pv-surface);
  border: 1px solid var(--pg-pv-border);
  box-shadow: 0 8px 24px -12px rgba(10, 22, 61, 0.16);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.pg-pv-state-card.is-error {
  border-color: var(--pg-pv-crimson-border);
  background: var(--pg-pv-crimson-bg);
}

.pg-pv-spinner {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2.5px solid var(--pg-pv-border-strong);
  border-top-color: var(--pg-pv-accent);
  animation: pg-pv-spin 0.8s linear infinite;
}

@keyframes pg-pv-spin {
  to { transform: rotate(360deg); }
}

.pg-pv-state-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--pg-pv-heading);
}

.pg-pv-state-card.is-error .pg-pv-state-title {
  color: var(--pg-pv-crimson-ink);
}

.pg-pv-state-desc {
  font-size: 12.5px;
  color: var(--pg-pv-muted);
  word-break: break-word;
}

.pg-pv-state-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.pg-pv-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  font-size: 11.5px;
  color: var(--pg-pv-muted);
  background: var(--pg-pv-surface);
  border-top: 1px solid var(--pg-pv-border);
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.pg-pv-footer-meta {
  font-family: var(--pg-pv-font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .pg-pv-spinner {
    animation: none;
  }
  .pg-pv-btn,
  .pg-pv-seg button {
    transition: none;
  }
}

@media (max-width: 640px) {
  #pg-pdf-preview-overlay {
    padding: 8px;
  }
  .pg-pv-dialog {
    width: calc(100vw - 16px);
    height: calc(100vh - 16px);
    border-radius: 10px;
  }
  .pg-pv-header {
    padding: 10px 12px;
  }
  .pg-pv-stage {
    padding: 10px;
  }
}
`;

  const api = {
    DEFAULT_MAX_ENTRIES,
    DEFAULT_MAX_BYTES,
    PREVIEW_POPUP_CSS,
    parseOpenPdfUrl,
    isPreviewablePdfLink,
    detectAnchorContext,
    extractLinkContext,
    findCaptionForFigureOnPage,
    makeCacheKey,
    createPreviewCache,
    classifyLinkClick,
  };

  root.PG_PdfPreview = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
