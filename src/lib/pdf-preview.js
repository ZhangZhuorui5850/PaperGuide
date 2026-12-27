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

  /**
   * Compute anchored bubble placement inside host viewport (Scheme 3).
   * - In narrow right-side note panes (anchor in right half with room on the left),
   *   pops out to the LEFT of the link with a right-pointing arrow so note text stays clear.
   * - Otherwise pops below or above the link with a top/bottom arrow pointing to link center.
   * - Always clamps inside [margin, hostSize - bubbleSize - margin].
   */
  function computeBubblePlacement(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const margin = Number.isFinite(o.margin) && o.margin >= 0 ? o.margin : 12;
    const gap = Number.isFinite(o.gap) && o.gap >= 0 ? o.gap : 12;
    const hostW = Math.max(320, Number(o.hostWidth) || 1024);
    const hostH = Math.max(260, Number(o.hostHeight) || 768);
    const bw = Math.min(Math.max(280, Number(o.bubbleWidth) || 460), Math.max(280, hostW - margin * 2));
    const bh = Math.min(Math.max(220, Number(o.bubbleHeight) || 380), Math.max(220, hostH - margin * 2));
    const a = o.anchorRect;

    const clampX = x => Math.round(Math.max(margin, Math.min(hostW - bw - margin, x)));
    const clampY = y => Math.round(Math.max(margin, Math.min(hostH - bh - margin, y)));

    if (!a || !Number.isFinite(a.left) || !Number.isFinite(a.top)) {
      return {
        left: clampX((hostW - bw) / 2),
        top: clampY((hostH - bh) / 2),
        width: Math.round(bw),
        height: Math.round(bh),
        placement: 'center',
        arrowSide: 'none',
        arrowOffset: 0,
      };
    }

    const aLeft = a.left;
    const aTop = a.top;
    const aRight = Number.isFinite(a.right) ? a.right : aLeft + (Number(a.width) || 0);
    const aBottom = Number.isFinite(a.bottom) ? a.bottom : aTop + (Number(a.height) || 0);
    const aCenterX = (aLeft + aRight) / 2;
    const aCenterY = (aTop + aBottom) / 2;

    // 1. Right-sidebar preference: link sits in right half & there is clean room on the left
    const spaceLeft = aLeft - margin - gap;
    if (aLeft > hostW * 0.48 && spaceLeft >= bw * 0.85) {
      const left = clampX(aLeft - bw - gap);
      const top = clampY(aTop - 28);
      const arrowOffset = Math.round(Math.max(18, Math.min(bh - 28, aCenterY - top - 5)));
      return {
        left,
        top,
        width: Math.round(bw),
        height: Math.round(bh),
        placement: 'left',
        arrowSide: 'right',
        arrowOffset,
      };
    }

    // 2. Below or above the anchor link
    const spaceBelow = hostH - aBottom - margin - gap;
    const spaceAbove = aTop - margin - gap;
    const left = clampX(aCenterX - bw / 2);
    const arrowOffsetX = Math.round(Math.max(18, Math.min(bw - 28, aCenterX - left - 5)));

    if (spaceBelow >= bh || (spaceBelow >= spaceAbove && spaceBelow >= 180)) {
      const top = clampY(aBottom + gap);
      return {
        left,
        top,
        width: Math.round(bw),
        height: Math.round(bh),
        placement: 'bottom',
        arrowSide: top >= aBottom + 2 ? 'top' : 'none',
        arrowOffset: arrowOffsetX,
      };
    }

    if (spaceAbove >= 180) {
      const top = clampY(aTop - bh - gap);
      return {
        left,
        top,
        width: Math.round(bw),
        height: Math.round(bh),
        placement: 'top',
        arrowSide: top + bh <= aTop - 2 ? 'bottom' : 'none',
        arrowOffset: arrowOffsetX,
      };
    }

    // 3. Fallback to right side or clamped center
    const spaceRight = hostW - aRight - margin - gap;
    if (spaceRight >= bw * 0.85) {
      const rLeft = clampX(aRight + gap);
      const top = clampY(aTop - 28);
      const arrowOffset = Math.round(Math.max(18, Math.min(bh - 28, aCenterY - top - 5)));
      return {
        left: rLeft,
        top,
        width: Math.round(bw),
        height: Math.round(bh),
        placement: 'right',
        arrowSide: 'left',
        arrowOffset,
      };
    }

    return {
      left: clampX((hostW - bw) / 2),
      top: clampY((hostH - bh) / 2),
      width: Math.round(bw),
      height: Math.round(bh),
      placement: 'center',
      arrowSide: 'none',
      arrowOffset: 0,
    };
  }

  const PREVIEW_POPUP_CSS = `
#pg-pdf-preview-bubble {
  --pg-pv-bg: #fcfbf8;
  --pg-pv-head-bg: linear-gradient(180deg, #f9fbff 0%, #f1f5fd 100%);
  --pg-pv-surface: #ffffff;
  --pg-pv-stage: #f2f0ea;
  --pg-pv-ink: #161f33;
  --pg-pv-heading: #0a163d;
  --pg-pv-muted: #5b667e;
  --pg-pv-border: rgba(27, 69, 228, 0.22);
  --pg-pv-border-subtle: rgba(15, 25, 52, 0.1);
  --pg-pv-border-strong: rgba(15, 25, 52, 0.18);
  --pg-pv-accent: #1b45e4;
  --pg-pv-accent-hover: #1234be;
  --pg-pv-accent-soft: rgba(27, 69, 228, 0.1);
  --pg-pv-accent-border: rgba(27, 69, 228, 0.28);
  --pg-pv-amber-bg: #fff8ea;
  --pg-pv-amber-ink: #7d4a09;
  --pg-pv-amber-border: rgba(180, 121, 20, 0.34);
  --pg-pv-crimson-bg: #fdf2f0;
  --pg-pv-crimson-ink: #9f2a20;
  --pg-pv-crimson-border: rgba(168, 46, 35, 0.26);
  --pg-pv-shadow: 0 18px 46px -10px rgba(10, 22, 61, 0.26), 0 4px 16px -4px rgba(10, 22, 61, 0.12), 0 0 0 1px rgba(27, 69, 228, 0.14);
  --pg-pv-shadow-pinned: 0 20px 50px -10px rgba(27, 69, 228, 0.26), 0 4px 16px -4px rgba(10, 22, 61, 0.14), 0 0 0 2px rgba(27, 69, 228, 0.28);
  --pg-pv-img-shadow: 0 4px 16px -4px rgba(10, 22, 61, 0.16), 0 0 0 1px rgba(15, 25, 52, 0.08);
  --pg-pv-arrow-bg: #f5f8fe;
  --pg-pv-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  --pg-pv-font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  position: fixed;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  min-width: 320px;
  min-height: 230px;
  max-width: calc(100vw - 20px);
  max-height: calc(100vh - 20px);
  box-sizing: border-box;
  border-radius: 13px;
  background: var(--pg-pv-bg);
  color: var(--pg-pv-ink);
  border: 1px solid var(--pg-pv-border);
  box-shadow: var(--pg-pv-shadow);
  font-family: var(--pg-pv-font-sans);
  font-size: 12.5px;
  line-height: 1.48;
  -webkit-font-smoothing: antialiased;
  animation: pg-pv-pop 140ms cubic-bezier(0.2, 0.85, 0.3, 1);
}

#pg-pdf-preview-bubble.is-pinned {
  border-color: var(--pg-pv-accent);
  box-shadow: var(--pg-pv-shadow-pinned);
}

@keyframes pg-pv-pop {
  from { opacity: 0; transform: translateY(4px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

@media (prefers-color-scheme: dark) {
  #pg-pdf-preview-bubble {
    --pg-pv-bg: #1a1f29;
    --pg-pv-head-bg: linear-gradient(180deg, #232b3a 0%, #1e2532 100%);
    --pg-pv-surface: #222936;
    --pg-pv-stage: #12161e;
    --pg-pv-ink: #e4eaf5;
    --pg-pv-heading: #f5f7fc;
    --pg-pv-muted: #98a4bc;
    --pg-pv-border: rgba(110, 152, 255, 0.32);
    --pg-pv-border-subtle: rgba(255, 255, 255, 0.1);
    --pg-pv-border-strong: rgba(255, 255, 255, 0.22);
    --pg-pv-accent: #5d87ff;
    --pg-pv-accent-hover: #7498ff;
    --pg-pv-accent-soft: rgba(93, 135, 255, 0.18);
    --pg-pv-accent-border: rgba(122, 162, 255, 0.38);
    --pg-pv-amber-bg: rgba(180, 121, 20, 0.18);
    --pg-pv-amber-ink: #f0c06c;
    --pg-pv-amber-border: rgba(240, 192, 108, 0.34);
    --pg-pv-crimson-bg: rgba(185, 58, 45, 0.18);
    --pg-pv-crimson-ink: #f39b92;
    --pg-pv-crimson-border: rgba(243, 155, 146, 0.34);
    --pg-pv-shadow: 0 22px 54px -10px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(122, 162, 255, 0.2);
    --pg-pv-shadow-pinned: 0 24px 60px -10px rgba(0, 0, 0, 0.68), 0 0 0 2px rgba(93, 135, 255, 0.45);
    --pg-pv-img-shadow: 0 8px 26px -6px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.1);
    --pg-pv-arrow-bg: #202736;
  }
}

#pg-pdf-preview-bubble[data-theme="dark"] {
  --pg-pv-bg: #1a1f29;
  --pg-pv-head-bg: linear-gradient(180deg, #232b3a 0%, #1e2532 100%);
  --pg-pv-surface: #222936;
  --pg-pv-stage: #12161e;
  --pg-pv-ink: #e4eaf5;
  --pg-pv-heading: #f5f7fc;
  --pg-pv-muted: #98a4bc;
  --pg-pv-border: rgba(110, 152, 255, 0.32);
  --pg-pv-border-subtle: rgba(255, 255, 255, 0.1);
  --pg-pv-border-strong: rgba(255, 255, 255, 0.22);
  --pg-pv-accent: #5d87ff;
  --pg-pv-accent-hover: #7498ff;
  --pg-pv-accent-soft: rgba(93, 135, 255, 0.18);
  --pg-pv-accent-border: rgba(122, 162, 255, 0.38);
  --pg-pv-amber-bg: rgba(180, 121, 20, 0.18);
  --pg-pv-amber-ink: #f0c06c;
  --pg-pv-amber-border: rgba(240, 192, 108, 0.34);
  --pg-pv-crimson-bg: rgba(185, 58, 45, 0.18);
  --pg-pv-crimson-ink: #f39b92;
  --pg-pv-crimson-border: rgba(243, 155, 146, 0.34);
  --pg-pv-shadow: 0 22px 54px -10px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(122, 162, 255, 0.2);
  --pg-pv-shadow-pinned: 0 24px 60px -10px rgba(0, 0, 0, 0.68), 0 0 0 2px rgba(93, 135, 255, 0.45);
  --pg-pv-img-shadow: 0 8px 26px -6px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.1);
  --pg-pv-arrow-bg: #202736;
}

#pg-pdf-preview-bubble[data-theme="light"] {
  --pg-pv-bg: #fcfbf8;
  --pg-pv-head-bg: linear-gradient(180deg, #f9fbff 0%, #f1f5fd 100%);
  --pg-pv-surface: #ffffff;
  --pg-pv-stage: #f2f0ea;
  --pg-pv-ink: #161f33;
  --pg-pv-heading: #0a163d;
  --pg-pv-muted: #5b667e;
  --pg-pv-border: rgba(27, 69, 228, 0.22);
  --pg-pv-border-subtle: rgba(15, 25, 52, 0.1);
  --pg-pv-border-strong: rgba(15, 25, 52, 0.18);
  --pg-pv-accent: #1b45e4;
  --pg-pv-accent-hover: #1234be;
  --pg-pv-accent-soft: rgba(27, 69, 228, 0.1);
  --pg-pv-accent-border: rgba(27, 69, 228, 0.28);
  --pg-pv-amber-bg: #fff8ea;
  --pg-pv-amber-ink: #7d4a09;
  --pg-pv-amber-border: rgba(180, 121, 20, 0.34);
  --pg-pv-crimson-bg: #fdf2f0;
  --pg-pv-crimson-ink: #9f2a20;
  --pg-pv-crimson-border: rgba(168, 46, 35, 0.26);
  --pg-pv-shadow: 0 18px 46px -10px rgba(10, 22, 61, 0.26), 0 4px 16px -4px rgba(10, 22, 61, 0.12), 0 0 0 1px rgba(27, 69, 228, 0.14);
  --pg-pv-shadow-pinned: 0 20px 50px -10px rgba(27, 69, 228, 0.26), 0 4px 16px -4px rgba(10, 22, 61, 0.14), 0 0 0 2px rgba(27, 69, 228, 0.28);
  --pg-pv-img-shadow: 0 4px 16px -4px rgba(10, 22, 61, 0.16), 0 0 0 1px rgba(15, 25, 52, 0.08);
  --pg-pv-arrow-bg: #f5f8fe;
}

#pg-pdf-preview-bubble * {
  box-sizing: border-box;
}

#pg-pdf-preview-bubble button {
  min-height: 0;
  height: auto;
  margin: 0;
  box-shadow: none;
  transform: none;
}

#pg-pdf-preview-bubble button:focus:not(:focus-visible) {
  outline: none;
  box-shadow: none;
}

#pg-pdf-preview-bubble button:focus-visible {
  outline: 2px solid var(--pg-pv-accent);
  outline-offset: 2px;
}

/* Anchored speech arrow */
.pg-pv-arrow {
  position: absolute;
  width: 12px;
  height: 12px;
  background: var(--pg-pv-arrow-bg);
  border-left: 1px solid var(--pg-pv-border);
  border-top: 1px solid var(--pg-pv-border);
  pointer-events: none;
  z-index: 0;
}

.pg-pv-arrow[data-side="none"] {
  display: none;
}

.pg-pv-arrow[data-side="top"] {
  top: -6px;
  transform: rotate(45deg);
}

.pg-pv-arrow[data-side="bottom"] {
  bottom: -6px;
  background: var(--pg-pv-surface);
  transform: rotate(225deg);
}

.pg-pv-arrow[data-side="right"] {
  right: -6px;
  transform: rotate(135deg);
}

.pg-pv-arrow[data-side="left"] {
  left: -6px;
  transform: rotate(-45deg);
}

.pg-pv-shell {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  border-radius: 12px;
  overflow: hidden;
  background: var(--pg-pv-bg);
}

.pg-pv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background: var(--pg-pv-head-bg);
  border-bottom: 1px solid var(--pg-pv-border-subtle);
  flex: 0 0 auto;
  cursor: grab;
  user-select: none;
}

.pg-pv-header.is-dragging {
  cursor: grabbing;
}

.pg-pv-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 120px;
}

.pg-pv-grip {
  display: inline-flex;
  align-items: center;
  color: var(--pg-pv-muted);
  opacity: 0.6;
  font-size: 12px;
  letter-spacing: -1px;
  flex: 0 0 auto;
}

.pg-pv-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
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
  gap: 0;
}

.pg-pv-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--pg-pv-heading);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pg-pv-subtitle {
  font-size: 11px;
  color: var(--pg-pv-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pg-pv-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  cursor: default;
}

.pg-pv-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1px solid var(--pg-pv-border-strong);
  background: var(--pg-pv-surface);
  color: var(--pg-pv-ink);
  font-family: var(--pg-pv-font-sans);
  font-size: 11.5px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  line-height: 1.35;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.pg-pv-btn[hidden] {
  display: none;
}

.pg-pv-btn:hover:not(:disabled) {
  border-color: var(--pg-pv-accent);
  color: var(--pg-pv-accent);
  background: var(--pg-pv-accent-soft);
}

.pg-pv-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.pg-pv-btn-primary {
  background: var(--pg-pv-accent);
  border-color: var(--pg-pv-accent);
  color: #ffffff;
}

.pg-pv-btn-primary:hover:not(:disabled) {
  background: var(--pg-pv-accent-hover);
  border-color: var(--pg-pv-accent-hover);
  color: #ffffff;
}

.pg-pv-btn-pin[aria-pressed="true"] {
  background: var(--pg-pv-accent);
  border-color: var(--pg-pv-accent);
  color: #ffffff;
}

.pg-pv-close {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--pg-pv-muted);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1;
}

.pg-pv-close:hover {
  background: var(--pg-pv-stage);
  border-color: var(--pg-pv-border-subtle);
  color: var(--pg-pv-heading);
}

.pg-pv-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 11px;
  font-size: 11.5px;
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
  padding: 10px;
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
  max-width: 100%;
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
  max-width: 360px;
  width: 100%;
  padding: 18px 16px;
  border-radius: 10px;
  background: var(--pg-pv-surface);
  border: 1px solid var(--pg-pv-border-subtle);
  box-shadow: 0 6px 18px -10px rgba(10, 22, 61, 0.16);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.pg-pv-state-card.is-error {
  border-color: var(--pg-pv-crimson-border);
  background: var(--pg-pv-crimson-bg);
}

.pg-pv-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--pg-pv-border-strong);
  border-top-color: var(--pg-pv-accent);
  animation: pg-pv-spin 0.8s linear infinite;
}

@keyframes pg-pv-spin {
  to { transform: rotate(360deg); }
}

.pg-pv-state-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--pg-pv-heading);
}

.pg-pv-state-card.is-error .pg-pv-state-title {
  color: var(--pg-pv-crimson-ink);
}

.pg-pv-state-desc {
  font-size: 12px;
  color: var(--pg-pv-muted);
  word-break: break-word;
}

.pg-pv-state-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 4px;
  flex-wrap: wrap;
}

.pg-pv-footer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 22px 5px 10px;
  font-size: 11px;
  color: var(--pg-pv-muted);
  background: var(--pg-pv-surface);
  border-top: 1px solid var(--pg-pv-border-subtle);
  flex: 0 0 auto;
}

.pg-pv-footer-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pg-pv-zoom {
  display: inline-flex;
  align-items: center;
  border-radius: 6px;
  border: 1px solid var(--pg-pv-border-subtle);
  background: var(--pg-pv-bg);
  overflow: hidden;
  flex: 0 0 auto;
}

.pg-pv-zoom button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--pg-pv-ink);
  font-family: var(--pg-pv-font-mono);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  cursor: pointer;
  line-height: 1.25;
  min-width: 22px;
}

.pg-pv-zoom button:hover {
  background: var(--pg-pv-accent-soft);
  color: var(--pg-pv-accent);
}

.pg-pv-zoom button.pg-pv-zoom-reset {
  border-left: 1px solid var(--pg-pv-border-subtle);
  border-right: 1px solid var(--pg-pv-border-subtle);
  min-width: 40px;
  font-variant-numeric: tabular-nums;
}

.pg-pv-footer-meta {
  font-family: var(--pg-pv-font-mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pg-pv-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  opacity: 0.55;
  background:
    linear-gradient(135deg, transparent 45%, var(--pg-pv-muted) 45%, var(--pg-pv-muted) 54%, transparent 54%),
    linear-gradient(135deg, transparent 68%, var(--pg-pv-muted) 68%, var(--pg-pv-muted) 77%, transparent 77%);
}

.pg-pv-resize-handle:hover {
  opacity: 0.95;
}

@media (prefers-reduced-motion: reduce) {
  #pg-pdf-preview-bubble,
  .pg-pv-spinner {
    animation: none;
  }
  .pg-pv-btn {
    transition: none;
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
    computeBubblePlacement,
  };

  root.PG_PdfPreview = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
