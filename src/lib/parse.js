(function (root) {
  'use strict';

  const CACHE_VERSION = 2;

  const str = x => typeof x === 'string' && !!x.trim();

  function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    return JSON.parse(JSON.stringify(obj));
  }

  // Only read own data fields. Never use model-supplied HTML, verified flags or links.
  function unpack(x) {
    for (let i = 0; i < 3 && str(x); i++) {
      const v = x.trim().replace(/^`{3}(?:json)?\s*/i, '').replace(/\s*`{3}$/, '');
      if (!/^[{\[]/.test(v)) break;
      try {
        x = JSON.parse(v);
      } catch {
        break;
      }
    }
    return x;
  }

  function pick(obj, keys) {
    if (!obj || typeof obj !== 'object') return;
    for (const k of keys.split('|')) {
      if (!Object.hasOwn(obj, k)) continue;
      const v = obj[k];
      if (str(v) || (v && typeof v === 'object' && Object.keys(v).length)) {
        return unpack(v);
      }
    }
  }

  function words(value, depth = 0) {
    if (str(value)) return value.trim();
    if (!value || typeof value !== 'object' || depth > 3) return '';
    const a = Array.isArray(value)
      ? value
      : Object.entries(value)
          .filter(([k]) => !/^(?:anchor|page|pages|url|id|verified|source|bbox|kind)$/i.test(k))
          .map(([, v]) => v);
    return [...new Set(a.map(v => words(v, depth + 1)).filter(Boolean))].join('　');
  }

  function cellText(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (str(v)) return v.trim();
    return words(v);
  }

  function list(v) {
    if (Array.isArray(v)) return v;
    if (str(v)) {
      return v
        .split(/\n(?=\s*(?:[-•*]|\d+[.、]))/)
        .map(t => t.replace(/^\s*[-•*]\s*/, ''));
    }
    if (v && typeof v === 'object') {
      if (pick(v, 'title|label|term|name|question|point|description|why|heading|标题|名称|要点|术语')) {
        return [v];
      }
      return Object.entries(v).map(([k, x]) => (typeof x === 'object' ? x : { label: k, why: x }));
    }
    return [];
  }

  function normalizePaperType(rawVal) {
    if (!str(rawVal)) return null;
    const v = rawVal.trim().toLowerCase();
    const map = {
      theory: 'theory',
      theoretical: 'theory',
      math: 'theory',
      mathematical: 'theory',
      '理论': 'theory',
      '理论研究': 'theory',
      '数学理论': 'theory',

      numerical: 'numerical',
      computational: 'numerical',
      'scientific computing': 'numerical',
      pde: 'numerical',
      simulation: 'numerical',
      '数值': 'numerical',
      '数值计算': 'numerical',
      '科学计算': 'numerical',

      ml: 'ml',
      'machine learning': 'ml',
      'deep learning': 'ml',
      ai: 'ml',
      '机器学习': 'ml',
      '深度学习': 'ml',
      '人工智能': 'ml',

      empirical: 'empirical',
      experimental: 'empirical',
      experiment: 'empirical',
      '实验': 'empirical',
      '实证': 'empirical',
      '实验实证': 'empirical',

      survey: 'survey',
      review: 'survey',
      'literature review': 'survey',
      '综述': 'survey',
      '文献综述': 'survey',

      interdisciplinary: 'interdisciplinary',
      'cross-disciplinary': 'interdisciplinary',
      multidisciplinary: 'interdisciplinary',
      '跨学科': 'interdisciplinary',
      '交叉学科': 'interdisciplinary',

      general: 'general',
      other: 'general',
      auto: 'general',
      '通用': 'general',
      '自动': 'general',
    };
    if (Object.hasOwn(map, v)) return map[v];

    // Compound or parenthetical interdisciplinary annotations (e.g. "numerical + ml", "数值计算 + 机器学习")
    if (/(?:interdisciplinary|cross-disciplinary|multidisciplinary|跨学科|交叉学科)/i.test(v)) {
      return 'interdisciplinary';
    }

    const stripped = v.replace(/[（(][^）)]*[）)]/g, ' ').trim();
    const rawParts = [
      ...v.split(/[+/、&|｜,，;；()（）]+/),
      ...stripped.split(/[+/、&|｜,，;；]+|\s+(?:and|with|与|和|及)\s+/i),
    ]
      .map(s => s.trim())
      .filter(Boolean);

    const matchedKeys = new Set();
    for (const part of rawParts) {
      if (Object.hasOwn(map, part)) {
        const k = map[part];
        if (k === 'interdisciplinary') return 'interdisciplinary';
        if (k !== 'general') matchedKeys.add(k);
      }
    }
    if (matchedKeys.size >= 2) return 'interdisciplinary';
    if (Object.hasOwn(map, stripped)) return map[stripped];
    return 'general';
  }

  function normalizeVisualKind(rawKind, label, anchor) {
    if (str(rawKind)) {
      const k = rawKind.trim().toLowerCase();
      if (/^(?:figure|fig\.?|chart|plot|image|diagram|图|插图|图像)$/.test(k)) return 'figure';
      if (/^(?:table|tab\.?|表|表格)$/.test(k)) return 'table';
      if (/^(?:equation|eq\.?|formula|公式|方程)$/.test(k)) return 'equation';
      if (/^(?:derivation|proof|theorem|lemma|推导|证明|定理)$/.test(k)) return 'derivation';
      if (/^(?:other|其他)$/.test(k)) return 'other';
    }
    const hint = (str(anchor) ? anchor : str(label) ? label : '').trim();
    if (/^(?:fig(?:ure)?\.?\s*\d|图\s*[a-z]?\d)/i.test(hint)) return 'figure';
    if (/^(?:table|tab\.?|表)\s*[a-z]?\d/i.test(hint)) return 'table';
    if (/^(?:eq(?:uation)?\.?\s*|式\s*|公式\s*)?\(\d+[a-z]?\)/i.test(hint)) return 'equation';
    if (/^(?:theorem|lemma|proof|proposition|derivation|定理|引理|证明|推导)/i.test(hint)) return 'derivation';
    return 'other';
  }

  function normalizeBbox(b) {
    const unpacked = unpack(b);
    if (!Array.isArray(unpacked) || unpacked.length !== 4) return null;

    const nums = [];
    for (const item of unpacked) {
      if (typeof item === 'boolean' || item === null || item === undefined) return null;
      if (typeof item === 'string' && !item.trim()) return null;
      const n = Number(item);
      if (!Number.isFinite(n) || n < 0) return null;
      nums.push(n);
    }

    let [x1, y1, x2, y2] = nums;
    const maxVal = Math.max(x1, y1, x2, y2);
    if (maxVal > 1000) return null;
    if (maxVal > 1) {
      x1 /= 1000;
      y1 /= 1000;
      x2 /= 1000;
      y2 /= 1000;
    }

    const round4 = n => Math.round(n * 10000) / 10000;
    x1 = round4(x1);
    y1 = round4(y1);
    x2 = round4(x2);
    y2 = round4(y2);

    const eps = 1e-9;
    if (x1 < 0 || y1 < 0 || x2 > 1 || y2 > 1) return null;
    if (x1 >= x2 || y1 >= y2) return null;

    const w = x2 - x1;
    const h = y2 - y1;
    if (w < 0.03 - eps || h < 0.03 - eps) return null;
    if (w * h > 0.92 + eps) return null;

    return [x1, y1, x2, y2];
  }

  function normalizeStructure(raw) {
    const v = unpack(raw);
    if (!v || typeof v !== 'object') return null;

    if (Array.isArray(v)) {
      const items = v.map(cellText).filter(Boolean);
      return items.length
        ? { kind: 'list', caption: '', headers: [], rows: [], items }
        : null;
    }

    const kindAlias = {
      table: 'table',
      matrix: 'table',
      comparison: 'table',
      '表格': 'table',
      '对比表': 'table',
      '矩阵': 'table',
      flow: 'flow',
      workflow: 'flow',
      pipeline: 'flow',
      steps: 'flow',
      '流程': 'flow',
      '流程图': 'flow',
      '步骤': 'flow',
      list: 'list',
      bullets: 'list',
      outline: 'list',
      points: 'list',
      '列表': 'list',
      '要点': 'list',
    };

    const rawKindVal = pick(v, 'kind|type|形态|类型');
    let kind = '';
    if (rawKindVal !== undefined) {
      if (!str(rawKindVal)) return null;
      const k = rawKindVal.trim().toLowerCase();
      if (!Object.hasOwn(kindAlias, k)) return null;
      kind = kindAlias[k];
    }

    const caption = words(pick(v, 'caption|title|heading|label|标题|说明'));

    const rawHeaders = pick(v, 'headers|columns|表头|列名');
    const headers = Array.isArray(rawHeaders)
      ? rawHeaders.map(cellText).filter(Boolean)
      : [];

    const rawRows = pick(v, 'rows|data|行');
    const rows = [];
    if (Array.isArray(rawRows)) {
      for (const row of rawRows) {
        let cells = [];
        if (Array.isArray(row)) {
          cells = row.map(cellText);
        } else if (row && typeof row === 'object') {
          if (headers.length && headers.some(h => Object.hasOwn(row, h))) {
            cells = headers.map(h => cellText(row[h]));
          } else {
            cells = Object.values(row).map(cellText);
          }
        }
        if (cells.some(Boolean)) {
          if (headers.length > 0 && cells.length < headers.length) {
            while (cells.length < headers.length) cells.push('');
          }
          rows.push(cells);
        }
      }
    }

    const rawItems = pick(v, 'items|steps|nodes|points|entries|步骤|要点|节点');
    const items = rawItems !== undefined
      ? list(rawItems).map(cellText).filter(Boolean)
      : [];

    if (!kind) {
      if (rows.length > 0) kind = 'table';
      else if (items.length > 0) kind = 'list';
      else return null;
    }

    if (kind === 'table') {
      if (rows.length === 0) return null;
      return { kind: 'table', caption, headers, rows, items: [] };
    }

    if (kind === 'flow') {
      if (items.length === 0) return null;
      return { kind: 'flow', caption, headers: [], rows: [], items };
    }

    // kind === 'list'
    if (items.length === 0) return null;
    return { kind: 'list', caption, headers: [], rows: [], items };
  }

  function normalizeLimits(v) {
    if (Array.isArray(v)) {
      return v.map(x => words(x)).filter(Boolean).join('\n');
    }
    if (str(v)) {
      return v.replace(/\r\n/g, '\n').trim();
    }
    if (v && typeof v === 'object') {
      return words(v);
    }
    return '';
  }

  function collectRoots(raw) {
    const roots = [];
    const skipPattern = /^(?:features|terms|route|visuals|papers|questions|highlights|key_points|keyPoints|structure|overview_structure|framework|figures|figures_and_equations|reading_route|reading_path|key_terms|concepts|guiding_questions|references|limits|limitations|结构概览|方法框架|对比表|流程)$/i;

    function visit(v, depth) {
      v = unpack(v);
      if (!v || typeof v !== 'object' || depth > 4 || roots.length > 60) return;
      if (Array.isArray(v)) {
        if (v.length === 1) visit(v[0], depth + 1);
        return;
      }
      roots.push(v);
      for (const [k, child] of Object.entries(v)) {
        if (skipPattern.test(k)) continue;
        if (typeof child === 'object' || (str(child) && /^\s*[{[]/.test(child))) {
          visit(child, depth + 1);
        }
      }
    }

    visit(raw, 0);
    return roots;
  }

  function normalize(raw) {
    const roots = collectRoots(raw);
    const find = names => roots.map(r => pick(r, names)).find(v => v !== undefined);
    const translated = v => words(pick(v, 'zh|zh_CN|zh-CN|chinese|translated|translation|cn|中文|译文') || v);

    const details = fields =>
      list(find(fields))
        .map(x => {
          const label = words(pick(x, 'label|title|name|section|figure|equation|reference|object|标题|名称|章节|编号'));
          const why = words(pick(x, 'why|reason|purpose|explanation|meaning|description|content|guide|how_to_read|重点|说明|原因|解读'));
          const anchor = words(pick(x, 'anchor|quote|excerpt|原文|锚点'));
          return {
            label: label || '阅读提示',
            why: why || words(x),
            anchor,
            page: null,
            verified: false,
          };
        })
        .filter(x => x.why);

    const visuals = list(find('visuals|figures|figures_and_equations|重点图表与公式|图表公式'))
      .map(x => {
        const label = words(pick(x, 'label|title|name|section|figure|equation|reference|object|标题|名称|章节|编号'));
        const anchor = words(pick(x, 'anchor|quote|excerpt|原文|锚点'));
        const formula = words(pick(x, 'formula|latex|math|expression|核心公式|公式本体'));
        const reading = words(pick(x, 'reading|how_to_read|variables|读法|读图方式|变量说明'));
        const numbers = words(pick(x, 'numbers|data|metrics|conditions|关键数据|数值|实验条件'));
        const supports = words(pick(x, 'supports|claim|conclusion|boundary|支持结论|结论与边界'));
        const rawWhy = words(pick(x, 'why|reason|purpose|explanation|meaning|description|content|guide|重点|说明|原因|解读'));
        const synthesized = [reading, numbers, supports].filter(Boolean).join('；');
        const why = rawWhy || synthesized || words(x);
        const kind = normalizeVisualKind(pick(x, 'kind|type|category|类型'), label, anchor);
        const bbox = normalizeBbox(pick(x, 'bbox|box|bounding_box|region|坐标框'));
        return {
          kind,
          label: label || '图表公式',
          why,
          anchor,
          formula,
          reading,
          numbers,
          supports,
          bbox,
          page: null,
          verified: false,
        };
      })
      .filter(x => x.why);

    const rawPaperType = find('paperType|paper_type|type|category|论文类型|论文结构|文章类型');
    const paperType = normalizePaperType(words(rawPaperType)) || 'general';

    const rawStructure = find('structure|overview_structure|framework|结构概览|方法框架|对比表|流程');
    const structure = normalizeStructure(rawStructure);

    return {
      paperType,
      title: translated(find('title_zh|titleZh|zhTitle|chinese_title|translated_title|中文题名|中文标题|题名译文|题名|title|标题')),
      abstract: translated(find('abstract_zh|abstractZh|zhAbstract|translated_abstract|中文摘要|摘要译文|摘要翻译|abstract|摘要')),
      focus: words(find('focus|positioning|paper_focus|overview|定位|论文定位|综述定位|文章定位|核心定位')),
      mechanism: words(find('mechanism|intuitive_mechanism|core_mechanism|intuition|直观机制|核心机制|核心思路|方法直觉')),
      structure,
      features: list(find('features|highlights|key_points|keyPoints|points|关注点|值得关注的地方|值得关注之处|本文值得关注的地方|分类思路|特色'))
        .map(x => words(x))
        .filter(Boolean),
      terms: list(find('terms|key_terms|concepts|关键术语|术语|关键概念'))
        .map(x => ({
          term: words(pick(x, 'term|name|label|title|术语|概念')) || '术语',
          meaning: words(pick(x, 'meaning|definition|description|explanation|why|含义|解释')) || words(x),
        }))
        .filter(x => x.meaning),
      route: details('route|reading_route|reading_path|阅读路线|推荐阅读路线'),
      visuals,
      papers: details('papers|references|代表性文献线索|代表文献'),
      questions: list(find('questions|guiding_questions|引导问题|问题'))
        .map(x => words(pick(x, 'question|问题') || x))
        .filter(Boolean),
      limits: normalizeLimits(find('limits|limitations|caveats|boundaries|限制|局限|局限性|解析限制|边界与限制')),
    };
  }

  function canonicalAnchorKey(anchor) {
    if (!str(anchor)) return '';
    const s = anchor.normalize('NFKC').trim().toLowerCase();
    let m;
    if ((m = s.match(/^(?:fig(?:ure)?\.?\s*|图\s*)([a-z]?\d+(?:\.\d+)*)(?![0-9a-z])/i))) {
      return 'fig:' + m[1];
    }
    if ((m = s.match(/^(?:table|tab\.?|表)\s*([a-z]?\d+(?:\.\d+)*)(?![0-9a-z])/i))) {
      return 'table:' + m[1];
    }
    if ((m = s.match(/^(?:eq(?:uation)?\.?\s*|式\s*|公式\s*)?\((\d+[a-z]?)\)/i))) {
      return 'eq:' + m[1];
    }
    const compact = s.replace(/[\s\u00ad.,:：;；]+/g, '');
    return compact.length >= 3 ? 'raw:' + compact : '';
  }

  function compactForOverlap(text) {
    return String(text || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\u00ad.,!?;:()[\]{}"'“”‘’、，。！？；：（）【】—–-]+/g, '');
  }

  function overlapRatio(aText, bText) {
    const a = compactForOverlap(aText);
    const b = compactForOverlap(bText);
    if (!a || !b) return 0;
    if (b.includes(a)) return 1;
    if (a.length < 4 || b.length < 4) return 0;

    const bGrams = new Set();
    for (let i = 0; i < b.length - 1; i++) {
      bGrams.add(b.slice(i, i + 2));
    }
    let hit = 0;
    const total = a.length - 1;
    for (let i = 0; i < total; i++) {
      if (bGrams.has(a.slice(i, i + 2))) hit++;
    }
    return hit / total;
  }

  const DEDUPE_OVERLAP_THRESHOLD = 0.55;
  const DANGLING_LEAD_RE =
    /^\s*(?:(?:这(?:些|样|一|种|个|里|点|表明|说明|有助|反映|提示|意味|显示|正是|也是|可以|能|会|将|使得|导致)|它|该|其|上述|前者|后者|由此|因此|因而|所以|从而|进而|并且|而且|同时|此外|另外|然而|但是|不过|换言之|也就是说|相应地|可见|综上)|(?:this|these|that|those|it|such|thus|therefore|hence|however|moreover)\b)/i;
  const ROUTE_GUIDE_WORD_RE = /核对|关注|对比|查看|先看|检验|理解|判断/;

  function hasClosingInlineDollar(text, startIdx) {
    for (let j = startIdx + 1; j < text.length; j++) {
      if (text[j] === '\n' || text[j] === '\r') return false;
      if (text[j] === '\\') {
        j++;
        continue;
      }
      if (text[j] === '$' && text[j + 1] !== '$') {
        return j > startIdx + 1;
      }
    }
    return false;
  }

  function splitSentencesSafe(text) {
    const s = String(text || '');
    const out = [];
    let buf = '';
    let inDisplay = false;
    let inInline = false;
    let inParenMath = false;
    let inBracketMath = false;
    let parenDepth = 0;

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];

      if (ch === '\\') {
        const next = i + 1 < s.length ? s[i + 1] : '';
        if (!inDisplay && !inInline) {
          if (next === '(') inParenMath = true;
          else if (next === ')') inParenMath = false;
          else if (next === '[') inBracketMath = true;
          else if (next === ']') inBracketMath = false;
        }
        buf += next ? ch + next : ch;
        if (next) i++;
        continue;
      }

      if (ch === '$' && s[i + 1] === '$' && !inInline && !inParenMath && !inBracketMath) {
        inDisplay = !inDisplay;
        buf += '$$';
        i++;
        continue;
      }

      if (ch === '$' && !inDisplay && !inParenMath && !inBracketMath) {
        if (inInline) {
          inInline = false;
        } else if (hasClosingInlineDollar(s, i)) {
          inInline = true;
        }
        buf += ch;
        continue;
      }

      const inMath = inDisplay || inInline || inParenMath || inBracketMath;
      if (!inMath) {
        if (ch === '(' || ch === '（') {
          parenDepth++;
        } else if ((ch === ')' || ch === '）') && parenDepth > 0) {
          parenDepth--;
        } else if (parenDepth === 0 && /[。！？；;\n]/.test(ch)) {
          const piece = buf.trim();
          if (piece) out.push(piece);
          buf = '';
          continue;
        }
      }

      buf += ch;
    }

    const tail = buf.trim();
    if (tail) out.push(tail);
    return out;
  }

  function maxFieldOverlap(text, targets) {
    let best = 0;
    for (const target of targets) {
      const r = overlapRatio(text, target);
      if (r > best) best = r;
    }
    return best;
  }

  function repairExistingRefWhy(why) {
    const trimmed = String(why || '').trim();
    if (!trimmed.includes('见下方图表公式详析')) return null;
    if (trimmed === '见下方图表公式详析') return trimmed;
    if (DANGLING_LEAD_RE.test(trimmed) && /[（(]见下方图表公式详析[）)]\s*$/.test(trimmed)) {
      const body = trimmed.replace(/[（(]见下方图表公式详析[）)]\s*$/, '').trim();
      const sents = splitSentencesSafe(body);
      while (sents.length > 0 && DANGLING_LEAD_RE.test(sents[0])) {
        sents.shift();
      }
      return sents.length ? sents.join('；') + '（见下方图表公式详析）' : '见下方图表公式详析';
    }
    return trimmed;
  }

  function dedupeRouteAndVisuals(r) {
    if (!r || typeof r !== 'object') return r;
    const routes = Array.isArray(r.route) ? r.route : [];
    const visuals = Array.isArray(r.visuals) ? r.visuals : [];
    if (!routes.length) return r;

    const visualMap = new Map();
    for (const v of visuals) {
      const key = canonicalAnchorKey(v && v.anchor);
      if (!key) continue;
      const targets = visualMap.get(key) || [];
      if (str(v.why)) targets.push(v.why);
      if (str(v.reading)) targets.push(v.reading);
      if (str(v.numbers)) targets.push(v.numbers);
      if (str(v.supports)) targets.push(v.supports);
      if (str(v.why) && str(v.numbers)) targets.push(v.why + ' ' + v.numbers);
      if (targets.length) visualMap.set(key, targets);
    }

    const nextRoute = routes.map(item => {
      if (!item || typeof item !== 'object') return item;

      // Idempotency & repair for already-processed or legacy broken half-sentences
      const repaired = repairExistingRefWhy(item.why);
      if (repaired !== null) {
        return repaired === item.why ? item : { ...item, why: repaired };
      }

      const key = canonicalAnchorKey(item.anchor);
      if (!key || !visualMap.has(key)) return item;

      const targets = visualMap.get(key);
      const ratio = maxFieldOverlap(item.why, targets);
      const compactLen = compactForOverlap(item.why).length;

      if (compactLen < 12) return item;

      const sentences = splitSentencesSafe(item.why);
      const annotated = sentences.map((text, index) => {
        const len = compactForOverlap(text).length;
        const overlap = maxFieldOverlap(text, targets);
        return {
          text,
          index,
          len,
          overlap,
          keep: len >= 4 && overlap < DEDUPE_OVERLAP_THRESHOLD,
        };
      });

      const hasDuplicateSentence = annotated.some(
        x => x.len >= 12 && x.overlap >= DEDUPE_OVERLAP_THRESHOLD
      );
      if (ratio < DEDUPE_OVERLAP_THRESHOLD && !hasDuplicateSentence) return item;

      const kept = annotated.filter(x => x.keep);

      // Guard against leaving a dangling anaphoric lead after deleting preceding sentences
      while (kept.length > 0 && kept[0].index > 0 && DANGLING_LEAD_RE.test(kept[0].text)) {
        const prev = annotated[kept[0].index - 1];
        if (
          prev &&
          prev.overlap < 0.75 &&
          ROUTE_GUIDE_WORD_RE.test(prev.text) &&
          (prev.index === 0 || !DANGLING_LEAD_RE.test(prev.text))
        ) {
          kept.unshift(prev);
          break;
        }
        kept.shift();
      }

      // If all sentences were preserved (e.g. restored via guard), keep original item untouched
      if (kept.length === annotated.length && annotated.length > 0) {
        return item;
      }

      const shortened = kept.length
        ? kept.map(x => x.text).join('；') + '（见下方图表公式详析）'
        : '见下方图表公式详析';

      return { ...item, why: shortened };
    });

    return { ...r, route: nextRoute };
  }

  function valid(r) {
    return (
      !!r &&
      Array.isArray(r.features) &&
      (str(r.focus) ||
        str(r.mechanism) ||
        r.features.some(str) ||
        str(r.abstract) ||
        !!r.structure ||
        ['route', 'visuals', 'terms', 'questions', 'papers'].some(
          k => Array.isArray(r[k]) && r[k].length
        ))
    );
  }

  function getVerifier(verifyFn) {
    if (typeof verifyFn === 'function') return verifyFn;
    if (root.PG_Anchors && typeof root.PG_Anchors.verify === 'function') {
      return root.PG_Anchors.verify;
    }
    return null;
  }

  function clean(raw, texts = [], verifyFn) {
    const normalized = normalize(raw);
    if (!valid(normalized)) {
      throw Error('接口已响应，但无法识别可用的导读或译文。未自动重试。');
    }
    const deduped = dedupeRouteAndVisuals(normalized);
    const verifier = getVerifier(verifyFn);
    return verifier ? verifier(deduped, Array.isArray(texts) ? texts : []) : deduped;
  }

  function missing(r, meta, full) {
    return [
      !r.title && '题名译文',
      meta && meta.abstract && !r.abstract && '摘要译文',
      !r.focus && '定位',
      !(Array.isArray(r.features) && r.features.length) && '关注点',
      full && !(Array.isArray(r.route) && r.route.length) && '阅读路线',
      full && !(Array.isArray(r.visuals) && r.visuals.length) && '图表公式',
    ].filter(Boolean);
  }

  function validBatch(rows, a, b) {
    return (
      Array.isArray(rows) &&
      rows.length === b - a &&
      rows.every(x => Number.isInteger(x?.page) && x.page > a && x.page <= b && str(x.evidence)) &&
      new Set(rows.map(x => x.page)).size === b - a
    );
  }

  function hasAnyKey(raw, keys) {
    const roots = collectRoots(raw);
    const listKeys = keys.split('|');
    return roots.some(obj => listKeys.some(k => Object.hasOwn(obj, k)));
  }

  function mergePartialResult(baseResult, moduleName, partialRaw, texts = [], verifyFn) {
    if (!baseResult || typeof baseResult !== 'object') {
      throw Error('基础导读结果无效，无法合并局部刷新内容。');
    }
    if (!['translation', 'visuals', 'guide'].includes(moduleName)) {
      throw Error('不支持的局部刷新模块：' + String(moduleName));
    }

    const parsed = normalize(partialRaw);
    const next = deepClone(baseResult);
    const verifier = getVerifier(verifyFn);
    const pageTexts = Array.isArray(texts) ? texts : [];

    if (moduleName === 'translation') {
      if (!str(parsed.title) && !str(parsed.abstract)) {
        throw Error('局部刷新（译文）未返回有效的题名或摘要译文，已保留原结果。');
      }
      if (str(parsed.title)) next.title = parsed.title;
      if (str(parsed.abstract)) next.abstract = parsed.abstract;
      return next;
    }

    if (moduleName === 'visuals') {
      if (!Array.isArray(parsed.visuals) || parsed.visuals.length === 0) {
        throw Error('局部刷新（图表公式）未返回有效条目，已保留原结果。');
      }
      const verifiedVisuals = verifier
        ? verifier({ route: [], visuals: parsed.visuals, papers: [] }, pageTexts).visuals
        : parsed.visuals;
      next.visuals = verifiedVisuals;
      if (str(parsed.limits)) {
        next.limits = parsed.limits;
      }
      return dedupeRouteAndVisuals(next);
    }

    // moduleName === 'guide'
    const hasGuide =
      str(parsed.focus) ||
      str(parsed.mechanism) ||
      !!parsed.structure ||
      parsed.features.length > 0 ||
      parsed.terms.length > 0 ||
      parsed.route.length > 0 ||
      parsed.papers.length > 0 ||
      parsed.questions.length > 0;

    if (!hasGuide) {
      throw Error('局部刷新（导读）未返回有效导读内容，已保留原结果。');
    }

    const verifiedSub = verifier
      ? verifier({ route: parsed.route, visuals: [], papers: parsed.papers }, pageTexts)
      : { route: parsed.route, papers: parsed.papers };

    if (hasAnyKey(partialRaw, 'paperType|paper_type|type|category|论文类型|论文结构|文章类型')) {
      next.paperType = parsed.paperType;
    } else if (!str(next.paperType)) {
      next.paperType = 'general';
    }

    next.focus = parsed.focus;
    next.mechanism = parsed.mechanism;
    next.structure = parsed.structure;
    next.features = parsed.features;
    next.terms = parsed.terms;
    next.route = verifiedSub.route;
    next.papers = verifiedSub.papers;
    next.questions = parsed.questions;

    if (str(parsed.limits) || hasAnyKey(partialRaw, 'limits|limitations|caveats|boundaries|限制|局限|局限性|解析限制|边界与限制')) {
      next.limits = parsed.limits;
    }

    return dedupeRouteAndVisuals(next);
  }

  function upgradeAnchorList(items, isVisual) {
    if (!Array.isArray(items)) return [];
    return items
      .filter(item => item && typeof item === 'object' && str(item.label) && str(item.why))
      .map(item => {
        const anchor = str(item.anchor) ? item.anchor.trim() : '';
        const verified = Boolean(item.verified);
        const page = verified && Number.isInteger(item.page) && item.page > 0 ? item.page : null;
        const pages = Array.isArray(item.pages)
          ? item.pages.filter(p => Number.isInteger(p) && p > 0)
          : page !== null
            ? [page]
            : [];

        const base = {
          ...item,
          label: item.label.trim(),
          why: item.why.trim(),
          anchor,
          page,
          pages,
          verified,
        };

        if (isVisual) {
          return {
            ...base,
            kind: normalizeVisualKind(item.kind, base.label, base.anchor),
            formula: str(item.formula) ? item.formula.trim() : '',
            reading: str(item.reading) ? item.reading.trim() : '',
            numbers: str(item.numbers) ? item.numbers.trim() : '',
            supports: str(item.supports) ? item.supports.trim() : '',
            bbox: normalizeBbox(item.bbox),
          };
        }
        return base;
      });
  }

  function upgradeCacheRecord(record) {
    if (!record || typeof record !== 'object') return null;
    const cloned = deepClone(record);
    const priorVersion = Number.isInteger(cloned.cacheVersion) && cloned.cacheVersion >= 1
      ? cloned.cacheVersion
      : 1;

    cloned.cacheVersion = CACHE_VERSION;
    if (!Number.isInteger(cloned.promptVersion)) {
      cloned.promptVersion = priorVersion < CACHE_VERSION ? 1 : 2;
    }

    if (cloned.result && typeof cloned.result === 'object') {
      const r = cloned.result;
      const route = upgradeAnchorList(r.route, false);
      const visuals = upgradeAnchorList(r.visuals, true);
      const papers = upgradeAnchorList(r.papers, false);

      cloned.result = dedupeRouteAndVisuals({
        ...r,
        paperType: normalizePaperType(r.paperType) || 'general',
        title: str(r.title) ? r.title.trim() : '',
        abstract: str(r.abstract) ? r.abstract.trim() : '',
        focus: str(r.focus) ? r.focus.trim() : '',
        mechanism: str(r.mechanism) ? r.mechanism.trim() : '',
        structure: r.structure ? normalizeStructure(r.structure) : null,
        features: Array.isArray(r.features) ? r.features.filter(str).map(s => s.trim()) : [],
        terms: Array.isArray(r.terms)
          ? r.terms
              .filter(t => t && str(t.term) && str(t.meaning))
              .map(t => ({ term: t.term.trim(), meaning: t.meaning.trim() }))
          : [],
        route,
        visuals,
        papers,
        questions: Array.isArray(r.questions) ? r.questions.filter(str).map(s => s.trim()) : [],
        limits: normalizeLimits(r.limits),
      });
    }

    return cloned;
  }

  const api = {
    CACHE_VERSION,
    str,
    unpack,
    pick,
    words,
    list,
    normalizePaperType,
    normalizeBbox,
    normalizeStructure,
    normalize,
    dedupeRouteAndVisuals,
    valid,
    clean,
    missing,
    validBatch,
    mergePartialResult,
    upgradeCacheRecord,
  };

  root.PG_Parse = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
