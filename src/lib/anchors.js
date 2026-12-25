(function (root) {
  'use strict';

  const MAX_RANGE_EXPAND = 15;
  const EQ_PREFIX_RE = /^(?:equations?|eqs?\.?|式|公式|方程)\s*/i;
  const EQ_INNER_RE = /^(?:[A-Za-z]{1,2}\.?\d+(?:\.\d+)*[a-zA-Z]?|\d{1,3}(?:\.\d+)*[a-zA-Z]?)$/;
  const RANGE_CONN_RE = /^\s*(?:[-–—−~]|to\b|至|到)\s*/i;
  const LIST_SEP_RE = /^\s*(?:[,、;]\s*(?:(?:and\b|&|与|和|及)\s*)?|(?:and\b\s*|&\s*|[与和及]\s*))/i;

  const CAPTION_LINE_START_RE = /^(?:fig(?:ure)?\.?|table|tab\.?)(?:\s|\d|\()|^(?:图|表)(?:\s|\d|[a-z]|\()/i;
  const PROSE_BEFORE_EQ_EN_RE = /(?:^|[^a-zA-Z])(?:eqs?\.?|equations?|formulas?|fig(?:ure)?s?\.?|tables?|tabs?\.?|sections?|secs?\.?|steps?|cases?|items?|refs?\.?|see|in|by|from|of|into|using|via|with|and|or|to)\s*$/i;
  const PROSE_BEFORE_EQ_CJK_RE = /(?:公式|方程|式|图|表|见|由|将|在|第)\s*$/;
  const PROSE_LIST_BEFORE_EQ_RE = /(?:eqs?\.?|equations?|式|公式|方程)\s*\([^)]+\)\s*[,、;–—−~-]\s*$/i;

  const CAPTION_PREFIX_RE = /^(?:fig(?:ure)?\.?|table|tab\.?|图|表|§?[a-z]?\d+\.|appendix)/;
  const SHORT_CAPTION_PREFIX_RE = /^(?:(?:fig(?:ure)?\.?|table|tab\.?|图|表)[a-z]?\d+(?:\.\d+)*[a-z]?\.?|§?\d+(?:\.\d+)+\.?)$/;

  function str(v) {
    return typeof v === 'string' && v.trim().length > 0;
  }

  function norm(x) {
    return String(x == null ? '' : x)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\u00ad]/g, '');
  }

  function expandEquationRange(startInner, endInner) {
    if (startInner.toLowerCase() === endInner.toLowerCase()) {
      return [`(${startInner})`];
    }

    const numA = startInner.match(/^(.*?)(\d+)$/);
    const numB = endInner.match(/^(.*?)(\d+)$/);
    if (numA && numB && numA[1].toLowerCase() === numB[1].toLowerCase()) {
      const prefix = numA[1];
      const a = parseInt(numA[2], 10);
      const b = parseInt(numB[2], 10);
      if (b < a) return null;
      if (b - a <= MAX_RANGE_EXPAND) {
        const out = [];
        for (let i = a; i <= b; i++) out.push(`(${prefix}${i})`);
        return out;
      }
      return [`(${startInner})`, `(${endInner})`];
    }

    const alphaA = startInner.match(/^(.+?)([a-zA-Z])$/);
    const alphaB = endInner.match(/^(.+?)([a-zA-Z])$/);
    if (alphaA && alphaB && alphaA[1].toLowerCase() === alphaB[1].toLowerCase()) {
      const codeA = alphaA[2].charCodeAt(0);
      const codeB = alphaB[2].charCodeAt(0);
      const sameCase = (codeA >= 97 && codeB >= 97) || (codeA < 97 && codeB < 97);
      if (sameCase && codeB > codeA && codeB - codeA <= MAX_RANGE_EXPAND) {
        const out = [];
        for (let c = codeA; c <= codeB; c++) {
          out.push(`(${alphaA[1]}${String.fromCharCode(c)})`);
        }
        return out;
      }
    }

    return [`(${startInner})`, `(${endInner})`];
  }

  function parseEquationRefs(rawAnchor) {
    if (!str(rawAnchor)) return null;

    let s = rawAnchor.normalize('NFKC').trim();
    const leadMatch = s.match(EQ_PREFIX_RE);
    if (leadMatch) {
      s = s.slice(leadMatch[0].length);
    }
    if (!s) return null;

    const refs = [];
    const seen = new Set();
    let pos = 0;

    function pushRef(ref) {
      const key = ref.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(ref);
      }
    }

    function readParenToken() {
      const rest = s.slice(pos);
      const prefixMatch = rest.match(EQ_PREFIX_RE);
      let offset = prefixMatch ? prefixMatch[0].length : 0;
      const tokenMatch = rest.slice(offset).match(/^\(\s*([^\s()]+)\s*\)/);
      if (!tokenMatch) return null;
      const inner = tokenMatch[1];
      if (!EQ_INNER_RE.test(inner)) return null;
      pos += offset + tokenMatch[0].length;
      return inner;
    }

    while (pos < s.length) {
      while (pos < s.length && /\s/.test(s[pos])) pos++;
      if (pos >= s.length) break;

      const first = readParenToken();
      if (!first) return null;

      const rangeMatch = s.slice(pos).match(RANGE_CONN_RE);
      if (rangeMatch) {
        pos += rangeMatch[0].length;
        const second = readParenToken();
        if (!second) return null;
        const expanded = expandEquationRange(first, second);
        if (!expanded) return null;
        for (const r of expanded) pushRef(r);
      } else {
        pushRef(`(${first})`);
      }

      const tail = s.slice(pos);
      if (!tail.trim()) {
        pos = s.length;
        break;
      }

      const sepMatch = tail.match(LIST_SEP_RE);
      if (!sepMatch) return null;
      pos += sepMatch[0].length;
      if (!s.slice(pos).trim()) return null;
    }

    return refs.length ? refs : null;
  }

  function stripTrailingEquationToken(rawLine, normRef) {
    const trimmed = rawLine.normalize('NFKC').trimEnd();
    const closeIdx = trimmed.lastIndexOf(')');
    if (closeIdx !== trimmed.length - 1) return null;
    const openIdx = trimmed.lastIndexOf('(', closeIdx);
    if (openIdx < 0) return null;
    const token = trimmed.slice(openIdx, closeIdx + 1);
    if (norm(token) !== normRef) return null;
    return trimmed.slice(0, openIdx).trimEnd();
  }

  function isEquationDefinitionLine(rawLine, normRef) {
    if (!rawLine || !normRef) return false;
    const normLine = norm(rawLine);
    if (!normLine.endsWith(normRef)) {
      // Some PDF text layers put paired subscripts after the equation number.
      const displaced = rawLine.normalize('NFKC').trim().match(
        /^([=+−∑∇\sA-Za-z0-9_]+[,;]?)\s*(\(\d+\))\s+([a-zA-Z]{1,6})\s+\3\s+([a-zA-Z]{1,6})\s+\4$/
      );
      return !!displaced && norm(displaced[2]) === normRef &&
        /^=/.test(displaced[1]) && /[+−∑∇]/.test(displaced[1]);
    }

    const trimmedStart = rawLine.normalize('NFKC').trim();
    if (CAPTION_LINE_START_RE.test(trimmedStart)) return false;

    const before = stripTrailingEquationToken(rawLine, normRef);
    if (before === null) return false;
    if (!before) return true;

    if (PROSE_BEFORE_EQ_EN_RE.test(before)) return false;
    if (PROSE_BEFORE_EQ_CJK_RE.test(before)) return false;
    if (PROSE_LIST_BEFORE_EQ_RE.test(before)) return false;

    return true;
  }

  function locateEquationRef(ref, texts) {
    const normRef = norm(ref);
    const pageTexts = Array.isArray(texts) ? texts : [];
    const candidates = [];

    if (normRef) {
      pageTexts.forEach((pageText, i) => {
        const lines = String(pageText == null ? '' : pageText).split(/\r?\n/);
        if (lines.some((line) => isEquationDefinitionLine(line, normRef))) {
          candidates.push(i + 1);
        }
      });
    }

    return {
      ref,
      candidates,
      page: candidates.length === 1 ? candidates[0] : null,
      verified: candidates.length === 1,
      ambiguous: candidates.length > 1,
    };
  }

  function hasRawAlnumContinuation(rawLine, normAnchorLen) {
    const lowered = rawLine.normalize('NFKC').toLowerCase();
    let consumed = 0;
    let idx = 0;
    while (idx < lowered.length && consumed < normAnchorLen) {
      if (!/[\s\u00ad]/.test(lowered[idx])) consumed++;
      idx++;
    }
    if (idx >= lowered.length) return false;
    return /[a-z0-9]/.test(lowered[idx]);
  }

  function matchesCaptionLine(rawLine, anchor) {
    const line = norm(rawLine);
    if (!line.startsWith(anchor)) return false;
    const rest = line.slice(anchor.length);
    if (!rest) return true;

    if (/\d$/.test(anchor)) {
      if (/^(?:\d|\.\d)/.test(rest)) {
        return false;
      }
      if (/^[a-z]/.test(rest) && hasRawAlnumContinuation(rawLine, anchor.length)) {
        return false;
      }
    }
    if (/\d[a-z]$/.test(anchor) && /^[a-z0-9]/.test(rest)) {
      if (hasRawAlnumContinuation(rawLine, anchor.length)) {
        return false;
      }
    }
    return true;
  }

  function locateAnchor(rawAnchor, texts, route = false) {
    if (!str(rawAnchor)) {
      return {
        verified: false,
        page: null,
        targets: [],
        ambiguous: false,
        multiPage: false,
        partial: false,
        matchKind: 'none',
        anchorMissing: true,
      };
    }

    const pageTexts = Array.isArray(texts) ? texts : [];
    const eqRefs = parseEquationRefs(rawAnchor);
    if (eqRefs) {
      const located = eqRefs.map((ref) => locateEquationRef(ref, pageTexts));
      const targets = located.map((r) => ({
        ref: r.ref,
        page: r.page,
        verified: r.verified,
        ambiguous: r.ambiguous,
      }));
      const verifiedTargets = targets.filter((t) => t.verified);
      const uniquePages = [...new Set(verifiedTargets.map((t) => t.page))];
      const hasAmbiguous = targets.some((t) => t.ambiguous);
      const multiPage = uniquePages.length > 1;
      const partial = verifiedTargets.length > 0 && verifiedTargets.length < targets.length;

      if (verifiedTargets.length === 0) {
        return {
          verified: false,
          page: null,
          targets,
          ambiguous: hasAmbiguous,
          multiPage: false,
          partial: false,
          matchKind: 'equation',
          anchorMissing: false,
        };
      }

      if (uniquePages.length === 1 && verifiedTargets.length === targets.length) {
        return {
          verified: true,
          page: uniquePages[0],
          targets,
          ambiguous: false,
          multiPage: false,
          partial: false,
          matchKind: 'equation',
          anchorMissing: false,
        };
      }

      return {
        verified: true,
        page: uniquePages.length === 1 ? uniquePages[0] : null,
        targets,
        ambiguous: hasAmbiguous,
        multiPage,
        partial,
        matchKind: 'equation',
        anchorMissing: false,
      };
    }

    const anchor = norm(rawAnchor);
    const isShortCaption = SHORT_CAPTION_PREFIX_RE.test(anchor);
    if (anchor.length < 5 && !isShortCaption) {
      return {
        verified: false,
        page: null,
        targets: [],
        ambiguous: false,
        multiPage: false,
        partial: false,
        matchKind: 'none',
        anchorMissing: false,
      };
    }

    const isCaption = isShortCaption || CAPTION_PREFIX_RE.test(anchor);
    const candidates = [];

    if (isCaption) {
      pageTexts.forEach((pageText, i) => {
        const lines = String(pageText == null ? '' : pageText).split(/\r?\n/);
        if (lines.some((line) => matchesCaptionLine(line, anchor))) {
          candidates.push(i + 1);
        }
      });
    } else {
      pageTexts.forEach((pageText, i) => {
        if (norm(pageText).includes(anchor)) {
          candidates.push(i + 1);
        }
      });
    }

    if (route && !isCaption && candidates.length > 1) {
      const headings = candidates.filter(page => String(pageTexts[page - 1])
        .split(/\r?\n/).some(line => norm(line) === anchor));
      if (headings.length === 1) candidates.splice(0, candidates.length, headings[0]);
    }

    if (candidates.length === 1) {
      return {
        verified: true,
        page: candidates[0],
        targets: [{
          ref: rawAnchor.trim(),
          page: candidates[0],
          verified: true,
          ambiguous: false,
        }],
        ambiguous: false,
        multiPage: false,
        partial: false,
        matchKind: isCaption ? 'caption' : 'quote',
        anchorMissing: false,
      };
    }

    return {
      verified: false,
      page: null,
      targets: [],
      ambiguous: candidates.length > 1,
      multiPage: false,
      partial: false,
      matchKind: isCaption ? 'caption' : 'quote',
      anchorMissing: false,
    };
  }

  function verifyItem(item, texts, route = false) {
    const src = item && typeof item === 'object' ? item : {};
    const rawAnchor = str(src.anchor) ? src.anchor.trim() : '';
    const hasTexts = Array.isArray(texts) && texts.length > 0;
    const loc = hasTexts
      ? locateAnchor(rawAnchor, texts, route)
      : {
          verified: false,
          page: null,
          targets: [],
          ambiguous: false,
          multiPage: false,
          partial: false,
          matchKind: 'none',
          anchorMissing: !rawAnchor,
        };

    return {
      ...src,
      anchor: rawAnchor,
      page: loc.page,
      verified: loc.verified,
      targets: loc.targets,
      ambiguous: loc.ambiguous,
      multiPage: !!loc.multiPage,
      partial: !!loc.partial,
      matchKind: loc.matchKind,
      anchorMissing: loc.anchorMissing,
    };
  }

  function verify(r, texts) {
    if (!r || typeof r !== 'object') return {};
    const pageTexts = Array.isArray(texts) ? texts : [];
    for (const k of ['route', 'visuals', 'papers']) {
      const items = Array.isArray(r[k]) ? r[k] : [];
      r[k] = items
        .filter((v) => str(v?.label) && str(v?.why))
        .map((v) => verifyItem(v, pageTexts, k === 'route'));
    }
    return r;
  }

  function reverifyRecord(record, texts) {
    const updatedRecord = record == null ? {} : JSON.parse(JSON.stringify(record));
    let missingAnchors = 0;
    let verifiedCount = 0;
    let totalCount = 0;

    if (updatedRecord.result && typeof updatedRecord.result === 'object') {
      verify(updatedRecord.result, texts);
      for (const k of ['route', 'visuals', 'papers']) {
        const list = Array.isArray(updatedRecord.result[k]) ? updatedRecord.result[k] : [];
        for (const item of list) {
          totalCount++;
          if (item.verified) verifiedCount++;
          if (item.anchorMissing) missingAnchors++;
        }
      }
    }

    return {
      record: updatedRecord,
      missingAnchors,
      verifiedCount,
      totalCount,
    };
  }

  const api = {
    norm,
    parseEquationRefs,
    locateEquationRef,
    locateAnchor,
    verifyItem,
    verify,
    reverifyRecord,
  };

  root.PG_Anchors = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
