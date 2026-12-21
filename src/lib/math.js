(function (root) {
  'use strict';

  const MAX_MATH_LEN = 600;

  const GREEK_AND_SIMPLE_SYMBOLS = {
    Delta: 'Δ',
    Gamma: 'Γ',
    Lambda: 'Λ',
    Omega: 'Ω',
    Phi: 'Φ',
    Pi: 'Π',
    Psi: 'Ψ',
    Sigma: 'Σ',
    Theta: 'Θ',
    Upsilon: 'Υ',
    Xi: 'Ξ',
    alpha: 'α',
    beta: 'β',
    gamma: 'γ',
    delta: 'δ',
    epsilon: 'ε',
    varepsilon: 'ε',
    zeta: 'ζ',
    eta: 'η',
    theta: 'θ',
    vartheta: 'θ',
    iota: 'ι',
    kappa: 'κ',
    lambda: 'λ',
    mu: 'μ',
    nu: 'ν',
    xi: 'ξ',
    pi: 'π',
    rho: 'ρ',
    sigma: 'σ',
    tau: 'τ',
    upsilon: 'υ',
    phi: 'φ',
    varphi: 'φ',
    chi: 'χ',
    psi: 'ψ',
    omega: 'ω',
    times: '×',
  };

  const EXTRA_MATH_SYMBOLS = {
    partial: '∂',
    nabla: '∇',
    cdot: '·',
    approx: '≈',
    leq: '≤',
    le: '≤',
    geq: '≥',
    ge: '≥',
    neq: '≠',
    ne: '≠',
    infty: '∞',
    pm: '±',
    mp: '∓',
    in: '∈',
    notin: '∉',
    forall: '∀',
    exists: '∃',
    to: '→',
    rightarrow: '→',
    leftarrow: '←',
    Rightarrow: '⇒',
    Leftarrow: '⇐',
    sum: '∑',
    int: '∫',
    prod: '∏',
    sqrt: '√',
    equiv: '≡',
    sim: '∼',
    propto: '∝',
    subset: '⊂',
    subseteq: '⊆',
    cup: '∪',
    cap: '∩',
  };

  const ALL_LATEX_SYMBOLS = Object.assign({}, GREEK_AND_SIMPLE_SYMBOLS, EXTRA_MATH_SYMBOLS);

  const COMPLEX_LATEX_CMD_RE = /\\(?:frac|dfrac|tfrac|cfrac|sum|int|iint|iiint|oint|prod|coprod|lim|limsup|liminf|sqrt|partial|nabla|begin|end|left|right|big|Big|bigg|Bigg|mathbf|mathcal|mathbb|mathfrak|mathrm|mathit|mathsf|mathtt|boldsymbol|bm|text|textrm|textbf|textit|operatorname|cdot|cdots|ldots|ddots|vdots|approx|sim|simeq|cong|equiv|leq|le|geq|ge|neq|ne|ll|gg|infty|forall|exists|in|notin|subset|subseteq|supset|supseteq|cup|cap|setminus|to|rightarrow|leftarrow|Rightarrow|Leftarrow|mapsto|iff|hat|widehat|tilde|widetilde|bar|overline|underline|vec|dot|ddot|overbrace|underbrace|binom|choose|matrix|pmatrix|bmatrix|cases|aligned|align|equation|gather|split|array|substack|stackrel|overset|underset|propto|perp|parallel|angle|triangle|circ|oplus|otimes|dagger|star|ast|pm|mp|div|quad|qquad|hspace|vspace|phantom)\b/;

  const CJK_RANGE = '\\u4e00-\\u9fff\\u3400-\\u4dbf';
  const LATIN_NUM_RANGE = 'A-Za-z0-9α-ωΑ-ΩΔΓΛΩΦΠΨΣΘΞ';
  const LATIN_NUM_END_RANGE = `${LATIN_NUM_RANGE}²³¹⁰⁴⁵⁶⁷⁸⁹%‰℃`;
  const ENDS_STRONG_CLOSE_RE = new RegExp(`[${LATIN_NUM_END_RANGE})\\]]$`);

  const CJK_THEN_LATIN_RE = new RegExp(`([${CJK_RANGE}])([${LATIN_NUM_RANGE}])`, 'g');
  const LATIN_THEN_CJK_RE = new RegExp(`([${LATIN_NUM_END_RANGE}])([${CJK_RANGE}])`, 'g');
  const CJK_THEN_PAREN_RE = new RegExp(`([${CJK_RANGE}])(\\([A-Za-z0-9])`, 'g');
  const PAREN_THEN_CJK_RE = new RegExp(`([A-Za-z0-9]\\))([${CJK_RANGE}])`, 'g');
  const ENDS_CJK_RE = new RegExp(`[${CJK_RANGE}]$`);
  const STARTS_CJK_RE = new RegExp(`^[${CJK_RANGE}]`);
  const STARTS_LATIN_RE = new RegExp(`^[${LATIN_NUM_RANGE}]`);
  const ENDS_LATIN_RE = new RegExp(`[${LATIN_NUM_END_RANGE}]$`);

  const CJK_CHAR_RE = new RegExp(`[${CJK_RANGE}]`);
  const MATH_TEXT_CMD_RE = /\\(?:text|textrm|textbf|textit|mathrm|mathbf|mbox|operatorname)\{[^{}]*\}/g;
  const MATH_SIGNAL_RE = /[\\_^=+\-*/<>|()[\]{}±×÷≤≥≠≈∼∝∈∉⊂⊆∪∩→←⇒⇐∂∇∑∫∏√∞∀∃·′'!~:α-ωΑ-ΩΔΓΛΩΦΠΨΣΘΞ]/;

  const KNOWN_MATH_STEMS = 'MSE|MAE|RMSE|MAPE|Re|Nu|Pe|Pr|St|CFL|KL|ELBO';
  const MATH_STEM_PART = `(?:${KNOWN_MATH_STEMS}|[a-zA-Zα-ωΑ-ΩΔΓΛΩΦΠΨΣΘΞ])`;
  const PROSE_VAR_SUB_RE = new RegExp(
    `(^|[^a-zA-Z0-9_\\\\])(${MATH_STEM_PART})_(?:\\{([a-zA-Z0-9,+\\-]{1,6})\\}|([a-zA-Z0-9]{1,3}))(?![a-zA-Z0-9_])`,
    'g'
  );
  const PROSE_VAR_SUP_RE = new RegExp(
    `(^|[^a-zA-Z0-9_\\\\])(${MATH_STEM_PART})\\^(?:\\{([a-zA-Z0-9,+\\-]{1,6})\\}|([+-]?[a-zA-Z0-9]{1,3}))(?![a-zA-Z0-9_])`,
    'g'
  );

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasBalancedBraces(str) {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  }

  function hasNestedBraces(str) {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '{') {
        depth++;
        if (depth >= 2) return true;
      } else if (ch === '}') {
        depth = Math.max(0, depth - 1);
      }
    }
    return false;
  }

  function hasUnescapedDollar(str) {
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '\\') {
        i++;
        continue;
      }
      if (str[i] === '$') return true;
    }
    return false;
  }

  function hasMatchingEnvironments(str) {
    const stack = [];
    const envRe = /\\(begin|end)\{([a-zA-Z*]+)\}/g;
    let m;
    while ((m = envRe.exec(str)) !== null) {
      if (m[1] === 'begin') {
        stack.push(m[2]);
      } else if (stack.length === 0 || stack.pop() !== m[2]) {
        return false;
      }
    }
    return stack.length === 0;
  }

  function hasBalancedLeftRight(str) {
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '\\') {
        const rest = str.slice(i + 1);
        if (/^left(?![a-zA-Z])/.test(rest)) {
          depth++;
          i += 4;
          continue;
        }
        if (/^right(?![a-zA-Z])/.test(rest)) {
          depth--;
          if (depth < 0) return false;
          i += 5;
          continue;
        }
        i++;
      }
    }
    return depth === 0;
  }

  function isValidLatexForNode(latex, block) {
    if (typeof latex !== 'string') return false;
    const trimmed = latex.trim();
    if (!trimmed || trimmed.length > MAX_MATH_LEN) return false;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmed)) return false;
    if (!block && /[\r\n]/.test(trimmed)) return false;
    if (hasUnescapedDollar(trimmed)) return false;
    if (!hasBalancedBraces(trimmed)) return false;
    if (!hasMatchingEnvironments(trimmed)) return false;
    if (!hasBalancedLeftRight(trimmed)) return false;
    return true;
  }

  function isComplexLatex(expr) {
    if (typeof expr !== 'string') return false;
    const trimmed = expr.trim();
    if (!trimmed) return false;
    if (COMPLEX_LATEX_CMD_RE.test(trimmed)) return true;
    if (/\\\\/.test(trimmed)) return true;
    if (hasNestedBraces(trimmed)) return true;

    const hasSub = /(?:^|[^\\])_/.test(trimmed);
    const hasSup = /(?:^|[^\\])\^/.test(trimmed);
    if (hasSub && hasSup) return true;

    // Any backslash command not in simple Greek/times list is complex
    const cmdRe = /\\([a-zA-Z]+)/g;
    let m;
    while ((m = cmdRe.exec(trimmed)) !== null) {
      if (!Object.prototype.hasOwnProperty.call(GREEK_AND_SIMPLE_SYMBOLS, m[1])) {
        return true;
      }
    }

    // Complex braced sub/sup (e.g. spaces, backslash commands, or long expressions)
    const bracedRe = /[_^]\{([^{}]*)\}/g;
    while ((m = bracedRe.exec(trimmed)) !== null) {
      const inner = m[1];
      if (inner.length > 6 || /[\s\\=<>]/.test(inner)) return true;
    }

    return false;
  }

  function formatExponentText(exp) {
    return exp.replace(/^-/, '−');
  }

  function replaceLatexSymbols(raw, includeExtra) {
    const map = includeExtra ? ALL_LATEX_SYMBOLS : GREEK_AND_SIMPLE_SYMBOLS;
    return raw.replace(/\\([a-zA-Z]+)(?![a-zA-Z])([ \t]?)/g, (full, name, sp) => {
      if (!Object.prototype.hasOwnProperty.call(map, name)) return full;
      const sym = map[name];
      // In LaTeX, a single space after a Greek letter command often just terminates the command (e.g. \Delta t)
      if (sp && Object.prototype.hasOwnProperty.call(GREEK_AND_SIMPLE_SYMBOLS, name) && name !== 'times') {
        return sym;
      }
      return sym + sp;
    });
  }

  function renderReadableMath(expr) {
    let s = String(expr == null ? '' : expr).trim();
    if (!s) return '';

    // Unwrap simple complete \frac{a}{b} for readable fallback
    s = s.replace(/\\(?:d|t|c)?frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2');
    s = s.replace(/\\(?:left|right)\b\s*/g, '');
    s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, '$1');
    s = replaceLatexSymbols(s, true);

    // Escape BEFORE introducing safe <sub>/<sup> tags
    let safe = esc(s);

    // Scientific notation powers
    safe = safe.replace(
      /(\d+(?:\.\d+)?)\s*[x×]\s*10\^(?:\{([+-]?\d+)\}|([+-]?\d+))/g,
      (_, coeff, e1, e2) => `${coeff}×10<sup>${formatExponentText(e1 || e2)}</sup>`
    );
    safe = safe.replace(
      /\b10\^(?:\{([+-]?\d+)\}|([+-]?\d+))/g,
      (_, e1, e2) => `10<sup>${formatExponentText(e1 || e2)}</sup>`
    );

    // Braced sub/sup
    safe = safe.replace(/_\{([^{}]{1,12})\}/g, '<sub>$1</sub>');
    safe = safe.replace(/\^\{([^{}]{1,12})\}/g, (_, e) => `<sup>${formatExponentText(e)}</sup>`);

    // Unbraced simple sub/sup
    safe = safe.replace(/_([a-zA-Z0-9]{1,3})(?![a-zA-Z0-9_])/g, '<sub>$1</sub>');
    safe = safe.replace(/\^([+-]?[a-zA-Z0-9]{1,3})(?![a-zA-Z0-9_])/g, (_, e) => `<sup>${formatExponentText(e)}</sup>`);

    return safe;
  }

  const LATEX_SKIP_ONE_ARG_CMDS = new Set([
    'text',
    'textrm',
    'textbf',
    'textit',
    'mathrm',
    'mathbf',
    'mathit',
    'mathsf',
    'mathtt',
    'mathcal',
    'mathbb',
    'mathfrak',
    'operatorname',
    'mbox',
    'begin',
    'end',
    'color',
    'label',
    'ref',
    'eqref',
    'tag',
  ]);
  const LATEX_SKIP_TWO_ARG_CMDS = new Set(['textcolor', 'href']);

  const LATEX_TIER1_ABBRS = new Set([
    'MSE', 'MAE', 'RMSE', 'MAPE', 'SMAPE', 'NMSE', 'NRMSE', 'PSNR', 'SSIM',
    'ELBO', 'NLL', 'BCE', 'AUC', 'IoU', 'SNR', 'AIC', 'BIC', 'CFL',
    'PDE', 'ODE', 'SDE', 'PINN', 'MLP', 'CNN', 'RNN', 'LSTM', 'GRU',
    'GAN', 'VAE', 'SGD', 'BFGS', 'FEM', 'FDM', 'FVM', 'CFD', 'FFT', 'DFT',
    'SVD', 'PCA', 'POD', 'DMD', 'TVD', 'WENO', 'ReLU', 'GELU', 'SiLU',
  ]);
  const LATEX_TIER2_DIMLESS = new Set(['Re', 'Nu', 'Pe', 'Pr', 'Ma', 'Gr', 'Ra']);

  const SCI_LATEX_BRACED_EXP_RE = /^(\d+(?:\.\d+)?)\s*\\(?:mathrm|text|textrm)\{[eE]\}\s*\{\s*([+-]?\d+)\s*\}/;
  const SCI_LATEX_INLINE_EXP_RE = /^(\d+(?:\.\d+)?)\s*\\(?:mathrm|text|textrm)\{[eE]\s*([+-]?\d+)\}/;
  const SCI_LATEX_TRAILING_EXP_RE = /^(\d+(?:\.\d+)?)\s*\\(?:mathrm|text|textrm)\{[eE]\}\s*([+-]\d+)(?![0-9_^])/;
  const SCI_BARE_EXP_RE = /^(\d+(?:\.\d+)?)[eE]([+-]\d+)(?![A-Za-z0-9_^])/;

  const TIER2_DIMLESS_NEXT_RE = /^\s*(?:[=<>_(]|\\(?:leq|le|geq|ge|approx|sim|ll|gg)(?![A-Za-z]))/;
  const TIER2_KL_NEXT_RE = /^\s*(?:[([_^|]|\\\|)/;

  function normalizeSciExponent(expStr) {
    const s = String(expStr || '').trim();
    const neg = s.startsWith('-');
    const digits = s.replace(/^[+-]/, '').replace(/^0+(?=\d)/, '');
    if (!digits || digits === '0') return '0';
    return (neg ? '-' : '') + digits;
  }

  function findMatchingBrace(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      if (str[i] === '\\') {
        i++;
        continue;
      }
      if (str[i] === '{') {
        depth++;
      } else if (str[i] === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findMatchingBracket(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      if (str[i] === '\\') {
        i++;
        continue;
      }
      if (str[i] === '[') {
        depth++;
      } else if (str[i] === ']') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function prevNonSpaceUnescapedScript(str, idx) {
    let k = idx - 1;
    while (k >= 0 && /\s/.test(str[k])) k--;
    if (k < 0) return '';
    const ch = str[k];
    if ((ch === '_' || ch === '^') && !isEscapedAt(str, k)) {
      return ch;
    }
    return '';
  }

  function normalizeLatexTypography(latex) {
    if (typeof latex !== 'string') return '';
    if (!latex) return '';

    const len = latex.length;
    const braceStack = [];
    let out = '';
    let i = 0;

    while (i < len) {
      const ch = latex[i];

      // 1. LaTeX commands and protected command arguments
      if (ch === '\\') {
        if (i + 1 < len && /[A-Za-z]/.test(latex[i + 1])) {
          let j = i + 1;
          while (j < len && /[A-Za-z]/.test(latex[j])) j++;
          const cmd = latex.slice(i + 1, j);
          const skipCount = LATEX_SKIP_TWO_ARG_CMDS.has(cmd)
            ? 2
            : LATEX_SKIP_ONE_ARG_CMDS.has(cmd)
              ? 1
              : 0;

          if (skipCount > 0) {
            let k = j;
            // Optional star (e.g. \operatorname*, \tag*)
            if (k < len && latex[k] === '*') k++;
            // Optional bracket argument (e.g. \textcolor[RGB]{...}{...})
            let ws = k;
            while (ws < len && /\s/.test(latex[ws])) ws++;
            if (ws < len && latex[ws] === '[') {
              const closeBr = findMatchingBracket(latex, ws);
              if (closeBr !== -1) {
                k = closeBr + 1;
              }
            }
            for (let a = 0; a < skipCount; a++) {
              let argStart = k;
              while (argStart < len && /\s/.test(latex[argStart])) argStart++;
              if (argStart < len && latex[argStart] === '{') {
                const closeBrace = findMatchingBrace(latex, argStart);
                if (closeBrace !== -1) {
                  k = closeBrace + 1;
                  continue;
                }
              }
              break;
            }
            out += latex.slice(i, k);
            i = k;
            continue;
          }

          // Ordinary command name (e.g. \frac, \alpha, \Re, \Pr) is preserved verbatim
          out += latex.slice(i, j);
          i = j;
          continue;
        }

        // Control symbol (e.g. \\, \;, \{, \}, \|, \ )
        const end = Math.min(len, i + 2);
        out += latex.slice(i, end);
        i = end;
        continue;
      }

      // 2. Track brace groups (subscripts vs others) without skipping their contents
      if (ch === '{') {
        const script = prevNonSpaceUnescapedScript(latex, i);
        braceStack.push(script === '_' ? 'sub' : 'other');
        out += ch;
        i++;
        continue;
      }
      if (ch === '}') {
        if (braceStack.length > 0) braceStack.pop();
        out += ch;
        i++;
        continue;
      }

      // 3. Scientific notation inside math nodes
      if (ch >= '0' && ch <= '9') {
        const prevChar = i > 0 ? latex[i - 1] : '';
        if (!prevChar || !/[A-Za-z0-9_\\^]/.test(prevChar)) {
          const rest = latex.slice(i);
          const m =
            rest.match(SCI_LATEX_BRACED_EXP_RE) ||
            rest.match(SCI_LATEX_INLINE_EXP_RE) ||
            rest.match(SCI_LATEX_TRAILING_EXP_RE) ||
            rest.match(SCI_BARE_EXP_RE);
          if (m) {
            out += `${m[1]} \\times 10^{${normalizeSciExponent(m[2])}}`;
            i += m[0].length;
            continue;
          }
        }
        out += ch;
        i++;
        continue;
      }

      // 4. Multi-letter math abbreviations (Tier 1 & context-gated Tier 2)
      if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
        let j = i + 1;
        while (j < len && ((latex[j] >= 'A' && latex[j] <= 'Z') || (latex[j] >= 'a' && latex[j] <= 'z'))) {
          j++;
        }
        const word = latex.slice(i, j);
        let shouldRoman = false;

        if (LATEX_TIER1_ABBRS.has(word)) {
          shouldRoman = true;
        } else if (LATEX_TIER2_DIMLESS.has(word)) {
          const after = latex.slice(j);
          const before = latex.slice(0, i);
          if (!/^\s*\^/.test(after)) {
            const isStandalone = before.trim() === '' && after.trim() === '';
            if (isStandalone || TIER2_DIMLESS_NEXT_RE.test(after)) {
              shouldRoman = true;
            }
          }
        } else if (word === 'KL') {
          const after = latex.slice(j);
          const before = latex.slice(0, i);
          const isStandalone = before.trim() === '' && after.trim() === '';
          const inSubscript =
            prevNonSpaceUnescapedScript(latex, i) === '_' || braceStack.includes('sub');
          if (isStandalone || inSubscript || TIER2_KL_NEXT_RE.test(after)) {
            shouldRoman = true;
          }
        }

        if (shouldRoman) {
          const script = prevNonSpaceUnescapedScript(latex, i);
          out += script ? `{\\mathrm{${word}}}` : `\\mathrm{${word}}`;
        } else {
          out += word;
        }
        i = j;
        continue;
      }

      out += ch;
      i++;
    }

    return out;
  }

  function formatMathNode(latex, block = false) {
    if (typeof latex !== 'string') return '';
    const trimmed = latex.trim();
    if (!trimmed) return '';
    if (isValidLatexForNode(trimmed, !!block)) {
      const normalized = normalizeLatexTypography(trimmed);
      const safeLatex = isValidLatexForNode(normalized, !!block) ? normalized : trimmed;
      if (block) {
        return '<pre class="math">$$' + esc(safeLatex) + '$$</pre>';
      }
      return '<span class="math">$' + esc(safeLatex) + '$</span>';
    }
    return renderReadableMath(trimmed);
  }

  function isEscapedAt(str, idx) {
    let bs = 0;
    for (let i = idx - 1; i >= 0 && str[i] === '\\'; i--) bs++;
    return bs % 2 === 1;
  }

  function looksLikeCurrencySpan(content, prevChar, nextCharAfterClose) {
    if (prevChar && /\d/.test(prevChar)) return true;
    if (/^\d/.test(content) && nextCharAfterClose && /\d/.test(nextCharAfterClose)) {
      return true;
    }
    if (/^\d+(?:[.,]\d+)?\s*[kKmMbB]$/.test(content)) {
      return true;
    }
    if (/^\d+(?:[.,]\d+)?(?:\s*[kKmMbB])?\s*(?:[-–—~\/,]|to|and|or|per)\s*$/i.test(content)) {
      return true;
    }
    return false;
  }

  function isLikelyInlineMath(content, isExplicitDelimiter) {
    if (typeof content !== 'string') return false;
    const trimmed = content.trim();
    if (!trimmed) return false;

    // Reject bare CJK outside explicit LaTeX text commands (guards pure Chinese spans and stray $ across Chinese prose)
    const withoutTextCmds = trimmed.replace(MATH_TEXT_CMD_RE, '');
    if (CJK_CHAR_RE.test(withoutTextCmds)) {
      return false;
    }

    // Any LaTeX command, sub/sup, operator/relation, bracket/paren, or math/Greek symbol is valid math
    if (MATH_SIGNAL_RE.test(trimmed)) {
      return true;
    }

    // Reject obvious multi-word English prose phrases without any math signals
    const words = trimmed.split(/[\s,.;?]+/).filter(Boolean);
    if (words.length === 0) return false;

    const multiLetterWords = words.filter((w) => /^[a-zA-Z]{2,}$/.test(w));
    if (multiLetterWords.length >= 2 && multiLetterWords.some((w) => w.length >= 3)) {
      return false;
    }

    // Single long lowercase English word without math markers in ambiguous $...$
    if (!isExplicitDelimiter && words.length === 1 && /^[a-z]{5,}$/.test(words[0])) {
      return false;
    }

    return true;
  }

  function tokenizeMathAndUrls(input, allowMathNodes) {
    const tokens = [];
    let buf = '';
    let i = 0;

    function flushProse() {
      if (buf) {
        tokens.push({ type: 'prose', value: buf });
        buf = '';
      }
    }

    while (i < input.length) {
      // Protect URLs
      if (
        (input.startsWith('http://', i) ||
          input.startsWith('https://', i) ||
          input.startsWith('zotero://', i)) &&
        (i === 0 || !/[a-zA-Z0-9]/.test(input[i - 1]))
      ) {
        const urlMatch = input.slice(i).match(/^(?:https?|zotero):\/\/[^\s<>()]+/);
        if (urlMatch) {
          let url = urlMatch[0];
          while (url.length > 0 && /[.,;:!?]$/.test(url)) {
            url = url.slice(0, -1);
          }
          flushProse();
          tokens.push({ type: 'rawHtml', value: esc(url) });
          i += url.length;
          continue;
        }
      }

      // Block math $$...$$
      if (input[i] === '$' && input[i + 1] === '$' && !isEscapedAt(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '$' && input[j + 1] === '$' && !isEscapedAt(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2) {
          const content = input.slice(i + 2, end);
          if (content.trim()) {
            flushProse();
            const rendered = allowMathNodes
              ? formatMathNode(content, true)
              : renderReadableMath(content);
            tokens.push({ type: 'rawHtml', value: rendered });
            i = end + 2;
            continue;
          }
        }
      }

      // Block math \[...\]
      if (input[i] === '\\' && input[i + 1] === '[' && !isEscapedAt(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '\\' && input[j + 1] === ']' && !isEscapedAt(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2) {
          const content = input.slice(i + 2, end);
          if (content.trim()) {
            flushProse();
            const rendered = allowMathNodes
              ? formatMathNode(content, true)
              : renderReadableMath(content);
            tokens.push({ type: 'rawHtml', value: rendered });
            i = end + 2;
            continue;
          }
        }
      }

      // Inline math \(...\)
      if (input[i] === '\\' && input[i + 1] === '(' && !isEscapedAt(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '\n' || input[j] === '\r') break;
          if (input[j] === '\\' && input[j + 1] === ')' && !isEscapedAt(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2) {
          const content = input.slice(i + 2, end);
          if (content.trim() && isLikelyInlineMath(content, true)) {
            flushProse();
            const rendered = allowMathNodes
              ? formatMathNode(content, false)
              : renderReadableMath(content);
            tokens.push({ type: 'rawHtml', value: rendered });
            i = end + 2;
            continue;
          }
        }
      }

      // Inline math $...$
      if (
        input[i] === '$' &&
        input[i + 1] !== '$' &&
        !isEscapedAt(input, i) &&
        i + 1 < input.length &&
        !/\s/.test(input[i + 1])
      ) {
        let end = -1;
        for (let j = i + 1; j < input.length; j++) {
          if (input[j] === '\n' || input[j] === '\r') break;
          if (input[j] === '$' && !isEscapedAt(input, j)) {
            if (j > i + 1 && !/\s/.test(input[j - 1]) && input[j + 1] !== '$') {
              end = j;
            }
            break;
          }
        }
        if (end > i + 1) {
          const content = input.slice(i + 1, end);
          const prevChar = i > 0 ? input[i - 1] : '';
          const nextChar = end + 1 < input.length ? input[end + 1] : '';
          if (!looksLikeCurrencySpan(content, prevChar, nextChar) && isLikelyInlineMath(content, false)) {
            flushProse();
            const rendered = allowMathNodes
              ? formatMathNode(content, false)
              : renderReadableMath(content);
            tokens.push({ type: 'rawHtml', value: rendered });
            i = end + 1;
            continue;
          }
        }
      }

      buf += input[i];
      i++;
    }

    flushProse();
    return tokens;
  }

  function formatEscapedProseMath(escapedText) {
    let s = escapedText;

    // Greek/common LaTeX tokens outside $
    s = s.replace(/\\([a-zA-Z]+)(?![a-zA-Z])([ \t]?)/g, (full, name, sp) => {
      if (!Object.prototype.hasOwnProperty.call(ALL_LATEX_SYMBOLS, name)) return full;
      const sym = ALL_LATEX_SYMBOLS[name];
      if (sp && Object.prototype.hasOwnProperty.call(GREEK_AND_SIMPLE_SYMBOLS, name) && name !== 'times') {
        return sym;
      }
      return sym + sp;
    });

    // Scientific notation: 1.97x10^-3, 1.97×10^{-3}, 10^{-3}, 10^-3
    s = s.replace(
      /(\d+(?:\.\d+)?)\s*[x×]\s*10\^(?:\{([+-]?\d+)\}|([+-]?\d+))(?![0-9])/g,
      (_, coeff, e1, e2) => `${coeff}×10<sup>${formatExponentText(e1 || e2)}</sup>`
    );
    s = s.replace(
      /(^|[^0-9a-zA-Z_])10\^(?:\{([+-]?\d+)\}|([+-]?\d+))(?![0-9])/g,
      (_, pre, e1, e2) => `${pre}10<sup>${formatExponentText(e1 || e2)}</sup>`
    );

    // Simple math variables with subscript or superscript (protecting snake_case)
    s = s.replace(
      PROSE_VAR_SUB_RE,
      (_, pre, stem, braced, plain) => `${pre}${stem}<sub>${braced || plain}</sub>`
    );
    s = s.replace(
      PROSE_VAR_SUP_RE,
      (_, pre, stem, braced, plain) => `${pre}${stem}<sup>${formatExponentText(braced || plain)}</sup>`
    );

    return s;
  }

  function formatProseSegment(rawProse, allowBold) {
    let escaped = esc(rawProse);

    if (allowBold) {
      escaped = escaped.replace(
        /\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/g,
        (_, inner) => {
          const m = inner.match(/^([\s\S]*\S)([：:])$/);
          if (m) {
            return `<strong>${m[1]}</strong>${m[2]}`;
          }
          return `<strong>${inner}</strong>`;
        }
      );
    }

    // Apply ASCII math only outside our own <strong>/</strong> tags
    const parts = escaped.split(/(<\/?strong>)/g);
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === '<strong>' || parts[i] === '</strong>') continue;
      parts[i] = formatEscapedProseMath(parts[i]);
    }
    return parts.join('');
  }

  function applyTextSpacing(text) {
    return text
      .replace(CJK_THEN_LATIN_RE, '$1 $2')
      .replace(LATIN_THEN_CJK_RE, '$1 $2')
      .replace(CJK_THEN_PAREN_RE, '$1 $2')
      .replace(PAREN_THEN_CJK_RE, '$1 $2');
  }

  function normalizeSpacing(html) {
    if (html == null) return '';
    const input = String(html);
    if (!input) return '';

    const tokenRe = /(<pre class="math">[\s\S]*?<\/pre>)|(<span class="math">[\s\S]*?<\/span>)|((?:https?|zotero):\/\/[^\s<>"]+)|(<[^>]+>)/g;
    const parts = [];
    let lastIdx = 0;
    let m;

    while ((m = tokenRe.exec(input)) !== null) {
      if (m.index > lastIdx) {
        parts.push({ type: 'text', value: applyTextSpacing(input.slice(lastIdx, m.index)) });
      }
      if (m[1]) parts.push({ type: 'blockMath', value: m[1] });
      else if (m[2]) parts.push({ type: 'inlineMath', value: m[2] });
      else if (m[3]) parts.push({ type: 'url', value: m[3] });
      else if (m[4]) parts.push({ type: 'tag', value: m[4] });
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < input.length) {
      parts.push({ type: 'text', value: applyTextSpacing(input.slice(lastIdx)) });
    }

    // Cross-boundary spacing around inline math and inline formatting tags
    for (let i = 0; i < parts.length; i++) {
      const cur = parts[i];
      const prev = i > 0 ? parts[i - 1] : null;
      const next = i + 1 < parts.length ? parts[i + 1] : null;

      if (cur.type === 'inlineMath') {
        if (prev && prev.type === 'text' && ENDS_CJK_RE.test(prev.value)) {
          prev.value += ' ';
        }
        if (next && next.type === 'text' && STARTS_CJK_RE.test(next.value)) {
          next.value = ' ' + next.value;
        }
      } else if (cur.type === 'tag') {
        if (/^<(?:strong|em|code)>$/i.test(cur.value)) {
          if (
            prev &&
            prev.type === 'text' &&
            ENDS_CJK_RE.test(prev.value) &&
            next &&
            next.type === 'text' &&
            STARTS_LATIN_RE.test(next.value)
          ) {
            prev.value += ' ';
          }
        } else if (/^<\/strong>$/i.test(cur.value)) {
          if (
            prev &&
            prev.type === 'text' &&
            ENDS_STRONG_CLOSE_RE.test(prev.value) &&
            next &&
            next.type === 'text' &&
            STARTS_CJK_RE.test(next.value)
          ) {
            next.value = ' ' + next.value;
          }
        } else if (/^<\/(?:sup|sub|em|code)>$/i.test(cur.value)) {
          if (
            prev &&
            prev.type === 'text' &&
            ENDS_LATIN_RE.test(prev.value) &&
            next &&
            next.type === 'text' &&
            STARTS_CJK_RE.test(next.value)
          ) {
            next.value = ' ' + next.value;
          }
        }
      }
    }

    return parts.map((p) => p.value).join('');
  }

  function formatInline(text, options = {}) {
    if (text == null) return '';
    const input = String(text);
    if (!input) return '';

    const { allowMathNodes = true, allowBold = true, spacing = true } = options || {};
    const tokens = tokenizeMathAndUrls(input, allowMathNodes);

    const html = tokens
      .map((t) => (t.type === 'rawHtml' ? t.value : formatProseSegment(t.value, allowBold)))
      .join('');

    return spacing ? normalizeSpacing(html) : html;
  }

  function formatText(text, options = {}) {
    if (text == null) return '';
    const input = String(text);
    if (!input) return '';

    const { allowMathNodes = true } = options || {};
    if (!/[\r\n]/.test(input)) {
      return formatInline(input, options);
    }

    // Extract multi-line $$...$$ and \[...\] blocks first so newlines inside them stay intact
    const blocks = [];
    let buf = '';
    let i = 0;

    while (i < input.length) {
      if (input[i] === '$' && input[i + 1] === '$' && !isEscapedAt(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '$' && input[j + 1] === '$' && !isEscapedAt(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2 && input.slice(i + 2, end).trim()) {
          if (buf) {
            blocks.push({ type: 'lines', value: buf });
            buf = '';
          }
          const inner = input.slice(i + 2, end);
          blocks.push({
            type: 'mathBlock',
            value: allowMathNodes ? formatMathNode(inner, true) : renderReadableMath(inner),
          });
          i = end + 2;
          continue;
        }
      }
      if (input[i] === '\\' && input[i + 1] === '[' && !isEscapedAt(input, i)) {
        let end = -1;
        for (let j = i + 2; j < input.length - 1; j++) {
          if (input[j] === '\\' && input[j + 1] === ']' && !isEscapedAt(input, j)) {
            end = j;
            break;
          }
        }
        if (end > i + 2 && input.slice(i + 2, end).trim()) {
          if (buf) {
            blocks.push({ type: 'lines', value: buf });
            buf = '';
          }
          const inner = input.slice(i + 2, end);
          blocks.push({
            type: 'mathBlock',
            value: allowMathNodes ? formatMathNode(inner, true) : renderReadableMath(inner),
          });
          i = end + 2;
          continue;
        }
      }
      buf += input[i];
      i++;
    }
    if (buf) blocks.push({ type: 'lines', value: buf });

    return blocks
      .map((blk) => {
        if (blk.type === 'mathBlock') return blk.value;
        return blk.value
          .split(/\r?\n/)
          .map((line) => formatInline(line, options))
          .join('<br>');
      })
      .join('')
      .replace(/<br>(<pre class="math">)/g, '$1')
      .replace(/(<\/pre>)<br>/g, '$1');
  }

  const api = {
    esc,
    formatInline,
    formatMathNode,
    normalizeLatexTypography,
    renderReadableMath,
    isComplexLatex,
    normalizeSpacing,
    formatText,
  };

  root.PG_Math = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
