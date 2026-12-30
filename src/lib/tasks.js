(function (root) {
  'use strict';

  const SNAPSHOT_SCHEMA_VERSION = 1;
  const HISTORY_SCHEMA_VERSION = 1;
  const DEFAULT_HISTORY_LIMIT = 30;
  const DEFAULT_HISTORY_MAX_AGE_DAYS = 30;
  const DEFAULT_REQUEST_TIMEOUT_MS = 360000;

  const CANCEL_BILLING_NOTICE = '已取消任务，已发送的请求仍可能产生计费。';
  const TIMEOUT_BILLING_NOTICE = '等待服务端响应超时，远端状态未知，可能已计费，未自动重试。';

  const STATES = Object.freeze({
    IDLE: 'idle',
    PREPARING: 'preparing',
    CONFIRMING: 'confirming',
    RUNNING: 'running',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
    FAILED: 'failed',
    TIMED_OUT: 'timed_out',
    INTERRUPTED: 'interrupted',
  });

  const ACTIVE_STATES = Object.freeze([
    STATES.PREPARING,
    STATES.CONFIRMING,
    STATES.RUNNING,
  ]);

  const TERMINAL_STATES = Object.freeze([
    STATES.COMPLETED,
    STATES.CANCELLED,
    STATES.FAILED,
    STATES.TIMED_OUT,
    STATES.INTERRUPTED,
  ]);

  const STATE_LABELS = Object.freeze({
    idle: '空闲',
    preparing: '准备中',
    confirming: '等待确认',
    running: '运行中',
    completed: '已完成',
    cancelled: '已取消',
    failed: '已失败',
    timed_out: '已超时',
    interrupted: '上次异常中断',
  });

  const ACTIONS = Object.freeze({
    PAPER: 'paper',
    REVIEW: 'review',
    FRESH: 'fresh',
    RELAYOUT: 'relayout',
    PARTIAL_TRANSLATION: 'partial:translation',
    PARTIAL_VISUALS: 'partial:visuals',
    FIGURES: 'partial:figures',
    PARTIAL_GUIDE: 'partial:guide',
  });

  const ACTION_LABELS = Object.freeze({
    paper: '生成论文笔记',
    review: '生成综述笔记',
    fresh: '重新生成 AI 导读',
    relayout: '离线重排缓存导读',
    'partial:translation': '局部刷新：题名与摘要译文',
    'partial:visuals': '局部刷新：重点图表与公式',
    'partial:figures': '逐图解读',
    'partial:guide': '局部刷新：导读与阅读路线',
  });

  const MODE_LABELS = Object.freeze({
    paper: '论文笔记',
    review: '综述笔记',
    fresh: '重新生成',
    relayout: '离线重排',
    'partial:translation': '仅重译题摘',
    'partial:visuals': '仅重析图表公式',
    'partial:figures': '逐图解读',
    'partial:guide': '仅重做导读路线',
  });

  const PHASES = Object.freeze({
    INIT: 'init',
    CACHE: 'cache',
    EXTRACT: 'extract',
    CONFIRM: 'confirm',
    REQUEST: 'request',
    PARSE: 'parse',
    CROP: 'crop',
    DONE: 'done',
    ERROR: 'error',
  });

  const PHASE_LABELS = Object.freeze({
    init: '初始化',
    cache: '检查本地缓存',
    extract: '提取正文与页图',
    confirm: '等待发送确认',
    request: '等待服务端响应',
    parse: '解析与核对锚点',
    crop: '本地裁切原图',
    done: '已完成',
    error: '已停止',
  });

  const str = x => typeof x === 'string' && !!x.trim();

  function toNonNegInt(v, fallback = 0) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.floor(n);
  }

  function toOptionalId(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) return v.trim();
    return null;
  }

  function toTimestamp(v, fallback) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
    return fallback;
  }

  function redactSensitiveText(text) {
    if (typeof text !== 'string' || !text) return '';
    return text
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
      .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
      .replace(/("(?:api[_-]?key|x-api-key|access_token|token|password|passwd|secret)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[REDACTED]"')
      .replace(/(\b(?:api[_-]?key|x-api-key|password|passwd|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]');
  }

  function sanitizeShortText(text, maxLen = 240) {
    if (typeof text !== 'string') return '';
    const cleaned = redactSensitiveText(text).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (cleaned.length <= maxLen) return cleaned;
    return cleaned.slice(0, Math.max(8, maxLen - 1)) + '…';
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatTimestamp(ts) {
    const ms = toTimestamp(ts, 0);
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return (
      d.getFullYear() + '-' +
      pad2(d.getMonth() + 1) + '-' +
      pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' +
      pad2(d.getMinutes())
    );
  }

  function toPositiveInt(v) {
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v <= 0) {
      return null;
    }
    return v;
  }

  function normalizeUsage(raw) {
    if (!raw || typeof raw !== 'object') {
      return { totalTokens: null, perCall: [] };
    }
    const perCall = [];
    if (Array.isArray(raw.perCall)) {
      for (const item of raw.perCall) {
        const n = toPositiveInt(item);
        if (n !== null) perCall.push(n);
      }
    }
    let totalTokens = toPositiveInt(raw.totalTokens);
    if (totalTokens === null && perCall.length > 0) {
      totalTokens = perCall.reduce((acc, n) => acc + n, 0);
    }
    return { totalTokens, perCall };
  }

  function formatQueueSuffix(queueCount, isIdle) {
    const n = toNonNegInt(queueCount, 0);
    if (n <= 0) return '';
    return isIdle ? '（' + n + ' 篇排队）' : '（另有 ' + n + ' 篇排队）';
  }

  function isActiveStatus(status) {
    return ACTIVE_STATES.includes(status);
  }

  function isActive(task) {
    if (!task) return false;
    if (typeof task === 'string') return isActiveStatus(task);
    if (typeof task !== 'object') return false;
    return !task.cancelled && isActiveStatus(task.status);
  }

  function getStateLabel(status) {
    return Object.hasOwn(STATE_LABELS, status) ? STATE_LABELS[status] : '未知状态';
  }

  function getActionLabel(action) {
    return Object.hasOwn(ACTION_LABELS, action) ? ACTION_LABELS[action] : '生成导读';
  }

  function getModeLabel(action, meta) {
    if (meta && str(meta.modeLabel)) return meta.modeLabel.trim();
    if (action === ACTIONS.FRESH && meta && meta.review) return '重生成综述';
    return Object.hasOwn(MODE_LABELS, action) ? MODE_LABELS[action] : '论文笔记';
  }

  function getPhaseLabel(phase) {
    return Object.hasOwn(PHASE_LABELS, phase) ? PHASE_LABELS[phase] : '处理中';
  }

  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges)) return [];
    const out = [];
    for (const r of ranges) {
      if (Array.isArray(r) && r.length >= 2) {
        const a = toNonNegInt(r[0], -1);
        const b = toNonNegInt(r[1], -1);
        if (a >= 0 && b > a) out.push([a, b]);
      } else if (r && typeof r === 'object') {
        const a = toNonNegInt(r.a !== undefined ? r.a : r.start, -1);
        const b = toNonNegInt(r.b !== undefined ? r.b : r.end, -1);
        if (a >= 0 && b > a) out.push([a, b]);
      }
    }
    return out;
  }

  function normalizePageProgress(p) {
    if (!p || typeof p !== 'object') return null;
    const total = toNonNegInt(p.total, 0);
    const current = toNonNegInt(p.current, 0);
    const label = str(p.label) ? p.label.trim() : '';
    return { current, total, label };
  }

  function normalizeRequestProgress(p, nowMs, defaultTimeoutMs) {
    if (!p || typeof p !== 'object') return null;
    const current = Math.max(1, toNonNegInt(p.current, 1));
    const total = Math.max(current, toNonNegInt(p.total, current));
    const startedAt = toTimestamp(p.startedAt, nowMs);
    const timeoutMs = toNonNegInt(p.timeoutMs, defaultTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS) ||
      DEFAULT_REQUEST_TIMEOUT_MS;
    return { current, total, startedAt, timeoutMs };
  }

  function shortenTitle(title, maxLen = 32) {
    const s = str(title) ? title.trim().replace(/\s+/g, ' ') : '';
    if (!s) return '当前文献';
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(4, maxLen - 1)) + '…';
  }

  // Strictly formats duration without percentages or ETA.
  function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '0 秒';
    const totalSec = Math.floor(n / 1000);
    if (totalSec < 60) return totalSec + ' 秒';
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const parts = [];
    if (hours > 0) parts.push(hours + ' 小时');
    if (mins > 0) parts.push(mins + ' 分');
    if (secs > 0) parts.push(secs + ' 秒');
    return parts.join(' ');
  }

  function formatPageProgress(pageProgress) {
    if (!pageProgress || typeof pageProgress !== 'object') return '';
    const total = toNonNegInt(pageProgress.total, 0);
    if (total <= 0) return '';
    const current = Math.min(total, toNonNegInt(pageProgress.current, 0));
    const label = str(pageProgress.label) ? pageProgress.label.trim() : '';
    return (label ? label + ' ' : '') + current + ' / ' + total + ' 页';
  }

  function formatRequestProgress(requestProgress, now) {
    if (!requestProgress || typeof requestProgress !== 'object') return '';
    const current = Math.max(1, toNonNegInt(requestProgress.current, 1));
    const total = Math.max(current, toNonNegInt(requestProgress.total, current));
    const timeoutMs = toNonNegInt(requestProgress.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS) ||
      DEFAULT_REQUEST_TIMEOUT_MS;
    const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const waitedMs = requestProgress.startedAt
      ? Math.max(0, nowMs - requestProgress.startedAt)
      : 0;
    return (
      '请求 ' + current + ' / ' + total +
      ' · 本次已等待 ' + formatDuration(waitedMs) +
      '（超时上限 ' + formatDuration(timeoutMs) + '）'
    );
  }

  function formatStatusSummary(task, now, queueCount) {
    if (!task || task.status === STATES.IDLE) {
      return '空闲 · 当前无进行中的任务' + formatQueueSuffix(queueCount, true);
    }
    const queueSuffix = formatQueueSuffix(queueCount, false);
    const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const title = shortenTitle(task.itemTitle || task.pdfName, 36);
    const mode = task.modeLabel || getModeLabel(task.action, task);
    const phaseLabel = task.phaseLabel || getPhaseLabel(task.phase);
    const elapsedMs = task.startedAt
      ? Math.max(0, (task.finishedAt || nowMs) - task.startedAt)
      : 0;

    if (isActive(task)) {
      const segments = [];
      segments.push((task.backgrounded ? '后台运行中' : getStateLabel(task.status)) + ' · ' + mode);
      segments.push('《' + title + '》');
      if (task.phase === PHASES.REQUEST && task.requestProgress) {
        segments.push(formatRequestProgress(task.requestProgress, nowMs));
      } else if (
        (task.phase === PHASES.EXTRACT || task.phase === PHASES.CROP) &&
        task.pageProgress &&
        task.pageProgress.total > 0
      ) {
        segments.push(formatPageProgress(task.pageProgress));
      } else {
        segments.push(phaseLabel);
        if (str(task.lastMessage) && task.lastMessage.trim() !== phaseLabel) {
          segments.push(task.lastMessage.trim());
        }
      }
      segments.push('总已用 ' + formatDuration(elapsedMs));
      return segments.join(' · ') + queueSuffix;
    }

    if (task.status === STATES.COMPLETED) {
      const saveText = task.savedNoteId ? '已保存笔记' : '待确认保存';
      const detail = str(task.lastMessage) ? ' · ' + task.lastMessage.trim() : '';
      return '已完成 · ' + mode + ' · 《' + title + '》 · ' + saveText + ' · 用时 ' + formatDuration(elapsedMs) + detail + queueSuffix;
    }

    if (task.status === STATES.CANCELLED) {
      const reason = str(task.notice) ? task.notice.trim() : CANCEL_BILLING_NOTICE;
      return '已取消 · ' + mode + ' · 《' + title + '》 · ' + reason + queueSuffix;
    }

    if (task.status === STATES.TIMED_OUT) {
      const reason = str(task.error) ? task.error.trim() : (str(task.notice) ? task.notice.trim() : TIMEOUT_BILLING_NOTICE);
      return '已超时 · ' + mode + ' · 《' + title + '》 · ' + reason + queueSuffix;
    }

    if (task.status === STATES.FAILED) {
      const reason = str(task.error) ? task.error.trim() : (str(task.lastMessage) ? task.lastMessage.trim() : '操作失败');
      return '已失败 · ' + mode + ' · 《' + title + '》 · ' + reason + queueSuffix;
    }

    if (task.status === STATES.INTERRUPTED) {
      const summary = str(task.interruptedInfo?.summary)
        ? task.interruptedInfo.summary.trim()
        : (str(task.lastMessage) ? task.lastMessage.trim() : '上次任务异常中断，未自动重发付费请求。');
      return '上次异常中断 · ' + mode + ' · 《' + title + '》 · ' + summary + queueSuffix;
    }

    return getStateLabel(task.status) + ' · ' + mode + ' · 《' + title + '》' + queueSuffix;
  }

  function formatMenuLabel(task, now, queueCount) {
    if (!task || task.status === STATES.IDLE) {
      return '任务状态：空闲' + formatQueueSuffix(queueCount, true);
    }
    const queueSuffix = formatQueueSuffix(queueCount, false);
    const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const title = shortenTitle(task.itemTitle || task.pdfName, 24);
    const elapsedMs = task.startedAt
      ? Math.max(0, (task.finishedAt || nowMs) - task.startedAt)
      : 0;

    if (isActive(task)) {
      if (task.status === STATES.CONFIRMING) {
        return '待确认发送：' + title + queueSuffix;
      }
      if (task.phase === PHASES.REQUEST && task.requestProgress) {
        const cur = Math.max(1, toNonNegInt(task.requestProgress.current, 1));
        const tot = Math.max(cur, toNonNegInt(task.requestProgress.total, cur));
        const waitedMs = task.requestProgress.startedAt
          ? Math.max(0, nowMs - task.requestProgress.startedAt)
          : 0;
        const timeoutMs = toNonNegInt(task.requestProgress.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS) ||
          DEFAULT_REQUEST_TIMEOUT_MS;
        return (
          '进行中：' + title +
          ' · 请求 ' + cur + '/' + tot +
          ' · 已等 ' + formatDuration(waitedMs) +
          '/上限 ' + formatDuration(timeoutMs) +
          queueSuffix
        );
      }
      if (
        (task.phase === PHASES.EXTRACT || task.phase === PHASES.CROP) &&
        task.pageProgress &&
        task.pageProgress.total > 0
      ) {
        const cur = Math.min(task.pageProgress.total, toNonNegInt(task.pageProgress.current, 0));
        return '进行中：' + title + ' · ' + cur + '/' + task.pageProgress.total + ' 页' + queueSuffix;
      }
      const phaseLabel = task.phaseLabel || getPhaseLabel(task.phase);
      return '进行中：' + title + ' · ' + phaseLabel + ' · 已用 ' + formatDuration(elapsedMs) + queueSuffix;
    }

    if (task.status === STATES.COMPLETED) {
      return (task.savedNoteId ? '已完成（已保存）：' : '已完成（查看预览）：') + title + queueSuffix;
    }
    if (task.status === STATES.CANCELLED) {
      return '已取消：' + title + queueSuffix;
    }
    if (task.status === STATES.TIMED_OUT) {
      return '已超时：' + title + queueSuffix;
    }
    if (task.status === STATES.FAILED) {
      return '已失败：' + title + queueSuffix;
    }
    if (task.status === STATES.INTERRUPTED) {
      return (task.interruptedInfo?.hasPending
        ? '上次中断（可离线恢复）：' + title
        : '上次异常中断：' + title) + queueSuffix;
    }
    return getStateLabel(task.status) + '：' + title + queueSuffix;
  }

  function getAvailableActions(task) {
    if (!task || task.status === STATES.IDLE) {
      return ['start'];
    }
    if (isActive(task)) {
      return ['open_window', 'cancel'];
    }
    if (task.status === STATES.COMPLETED) {
      return task.savedNoteId
        ? ['open_preview', 'dismiss']
        : ['open_preview', 'save_note', 'dismiss'];
    }
    if (task.status === STATES.INTERRUPTED) {
      return task.interruptedInfo?.hasPending
        ? ['recover_offline', 'dismiss']
        : ['retry', 'dismiss'];
    }
    return ['retry', 'dismiss'];
  }

  function buildRetryPlan(params) {
    const p = params && typeof params === 'object' ? params : {};
    const action = str(p.action) ? p.action.trim() : ACTIONS.PAPER;
    const isPartial = action.startsWith('partial:');
    const full = p.full !== undefined ? Boolean(p.full) : true;
    const hasPending = isPartial ? false : Boolean(p.hasPending);
    const totalParts = toNonNegInt(p.totalParts, 0);
    const reusableParts = isPartial
      ? 0
      : Math.min(totalParts || toNonNegInt(p.reusableParts, 0), toNonNegInt(p.reusableParts, 0));
    const totalPages = toNonNegInt(p.totalPages, 0);
    const reusablePages = isPartial
      ? 0
      : (totalPages > 0
          ? Math.min(totalPages, toNonNegInt(p.reusablePages, 0))
          : toNonNegInt(p.reusablePages, 0));

    let estimatedCalls = null;
    if (action === ACTIONS.RELAYOUT || hasPending) {
      estimatedCalls = 0;
    } else if (action === ACTIONS.PARTIAL_TRANSLATION || action === ACTIONS.PARTIAL_GUIDE) {
      estimatedCalls = 1;
    } else if (action === ACTIONS.PARTIAL_VISUALS) {
      if (totalParts > 1) {
        estimatedCalls = totalParts + 1;
      } else if (totalParts === 1) {
        estimatedCalls = 1;
      } else if (Number.isInteger(p.fallbackCalls) && p.fallbackCalls > 0) {
        estimatedCalls = p.fallbackCalls;
      }
    } else if (!full) {
      estimatedCalls = 1;
    } else if (totalParts > 1) {
      const pendingParts = Math.max(0, totalParts - reusableParts);
      estimatedCalls = pendingParts + 1; // remaining batch calls + 1 synthesis call
    } else if (totalParts === 1) {
      estimatedCalls = 1;
    } else if (Number.isInteger(p.fallbackCalls) && p.fallbackCalls > 0) {
      estimatedCalls = p.fallbackCalls;
    }

    let scope = '';
    if (action === ACTIONS.RELAYOUT) {
      scope = '本地缓存离线重排（不联网）';
    } else if (hasPending) {
      scope = '本地待恢复结果（.pending，离线恢复）';
    } else if (action === ACTIONS.PARTIAL_TRANSLATION) {
      scope = '题名与摘要译文';
    } else if (action === ACTIONS.PARTIAL_GUIDE) {
      scope = full && totalPages > 0 ? '题名、摘要与 ' + totalPages + ' 页正文文字层' : '题名与摘要';
    } else if (action === ACTIONS.PARTIAL_VISUALS) {
      if (totalParts > 1) {
        scope = totalPages > 0
          ? totalPages + ' 页正文及页图（分 ' + totalParts + ' 批重析图表公式）'
          : '共 ' + totalParts + ' 批重析图表公式';
      } else if (totalPages > 0) {
        scope = totalPages + ' 页正文及页图（重析图表公式）';
      } else {
        scope = '正文及页图（重析图表公式，待重新检查页数）';
      }
    } else if (!full) {
      scope = '仅题名与摘要';
    } else if (totalParts > 1) {
      const pageDesc = totalPages > 0 ? totalPages + ' 页正文（共 ' + totalParts + ' 批' : '共 ' + totalParts + ' 批正文';
      const reuseDesc = reusableParts > 0
        ? '，可复用 ' + reusableParts + ' 批' + (reusablePages > 0 ? ' / ' + reusablePages + ' 页' : '')
        : '，无可复用批次';
      scope = pageDesc + reuseDesc + '）';
    } else if (totalPages > 0) {
      scope = totalPages + ' 页正文及页图';
    } else {
      scope = '全文正文及页图（待重新检查页数）';
    }

    let description = '';
    if (hasPending) {
      description = '本机已保留待恢复结果，可离线恢复（预计 0 次联网请求），不会自动重发付费请求。';
    } else if (action === ACTIONS.RELAYOUT) {
      description = '离线重排本地缓存，预计 0 次联网请求。';
    } else if (estimatedCalls === null) {
      description = '重试将在重新检查正文页数后确认范围与预计调用次数，不会自动发送。';
    } else if (totalParts > 1 && reusableParts > 0) {
      const remainingBatches = Math.max(0, totalParts - reusableParts);
      description = remainingBatches > 0
        ? '重试将复用 ' + reusableParts + ' / ' + totalParts + ' 批' +
          (reusablePages > 0 ? '（' + reusablePages + ' 页）' : '') +
          '，继续处理剩余 ' + remainingBatches + ' 批并汇总，预计 ' + estimatedCalls + ' 次请求，不会自动发送。'
        : '重试将复用全部 ' + reusableParts + ' 批' +
          (reusablePages > 0 ? '（' + reusablePages + ' 页）' : '') +
          '，仅需执行最终汇总，预计 1 次请求，不会自动发送。';
    } else {
      description = '重试范围：' + scope + '，预计 ' + estimatedCalls + ' 次请求，不会自动发送。';
    }

    return {
      scope,
      reusableParts,
      totalParts,
      reusablePages,
      totalPages,
      estimatedCalls,
      hasPending,
      requiresNetwork: estimatedCalls === null ? true : estimatedCalls > 0,
      description,
    };
  }

  // Strict allowlist serializer: NEVER emits keys, passwords, pageTexts, images, result, raw, body, prompt, etc.
  function serializeSnapshot(task) {
    if (!task || typeof task !== 'object' || task.status === STATES.IDLE) {
      return null;
    }
    const ranges = normalizeRanges(task.ranges);
    const totalParts = toNonNegInt(task.totalParts, ranges.length) || ranges.length;
    const pagesFromRanges = ranges.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0);
    const totalPages = toNonNegInt(
      task.totalPages,
      pagesFromRanges || (task.pageProgress ? toNonNegInt(task.pageProgress.total, 0) : 0)
    );
    const pageProgress = normalizePageProgress(task.pageProgress);
    const requestProgress = task.requestProgress
      ? {
          current: Math.max(1, toNonNegInt(task.requestProgress.current, 1)),
          total: Math.max(
            Math.max(1, toNonNegInt(task.requestProgress.current, 1)),
            toNonNegInt(task.requestProgress.total, 1)
          ),
          startedAt: toTimestamp(task.requestProgress.startedAt, 0),
          timeoutMs: toNonNegInt(task.requestProgress.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS) ||
            DEFAULT_REQUEST_TIMEOUT_MS,
        }
      : null;

    const action = str(task.action) ? task.action.trim() : ACTIONS.PAPER;

    return {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      id: str(task.id) ? task.id.trim() : '',
      status: str(task.status) ? task.status.trim() : STATES.PREPARING,
      itemKey: str(task.itemKey) ? task.itemKey.trim() : '',
      itemID: toOptionalId(task.itemID),
      libraryID: toOptionalId(task.libraryID),
      itemTitle: str(task.itemTitle) ? task.itemTitle.trim() : '',
      pdfKey: toOptionalId(task.pdfKey),
      pdfID: toOptionalId(task.pdfID),
      pdfName: str(task.pdfName) ? task.pdfName.trim() : '',
      action,
      actionLabel: str(task.actionLabel) ? task.actionLabel.trim() : getActionLabel(action),
      modeLabel: str(task.modeLabel) ? task.modeLabel.trim() : getModeLabel(action, task),
      phase: str(task.phase) ? task.phase.trim() : PHASES.INIT,
      digest: str(task.digest) ? task.digest.trim() : '',
      model: str(task.model) ? task.model.trim() : '',
      provider: str(task.provider) ? task.provider.trim() : '',
      full: task.full !== undefined ? Boolean(task.full) : true,
      review: Boolean(task.review),
      cacheEnabled: task.cacheEnabled !== undefined ? Boolean(task.cacheEnabled) : true,
      backgrounded: Boolean(task.backgrounded),
      ranges,
      totalParts,
      totalPages,
      pageProgress: pageProgress
        ? {
            current: pageProgress.current,
            total: pageProgress.total,
            label: redactSensitiveText(pageProgress.label),
          }
        : null,
      requestProgress,
      startedAt: toTimestamp(task.startedAt, 0),
      updatedAt: toTimestamp(task.updatedAt, 0),
      lastMessage: redactSensitiveText(str(task.lastMessage) ? task.lastMessage.trim() : ''),
    };
  }

  function restoreInterruptedSnapshot(snapshot, probePartsResult, now) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (!isActiveStatus(snapshot.status)) return null;

    const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const probe = probePartsResult && typeof probePartsResult === 'object' ? probePartsResult : {};
    const action = str(snapshot.action) ? snapshot.action.trim() : ACTIONS.PAPER;
    const cacheEnabled = snapshot.cacheEnabled !== undefined ? Boolean(snapshot.cacheEnabled) : true;
    const allowArtifacts = cacheEnabled && action !== ACTIONS.RELAYOUT && !action.startsWith('partial:');
    const ranges = normalizeRanges(snapshot.ranges);
    const hasPending = allowArtifacts ? Boolean(probe.hasPending) : false;

    // Build normalized per-part status list matching snapshot ranges & probe parts.
    const probeByRange = new Map();
    const probePartsRaw = allowArtifacts && Array.isArray(probe.parts) ? probe.parts : [];
    for (const entry of probePartsRaw) {
      if (!entry) continue;
      let a, b, validFlag, pages;
      if (Array.isArray(entry) && entry.length >= 2) {
        a = toNonNegInt(entry[0], -1);
        b = toNonNegInt(entry[1], -1);
        validFlag = true;
        pages = Math.max(0, b - a);
      } else if (typeof entry === 'object') {
        a = toNonNegInt(entry.a !== undefined ? entry.a : entry.start, -1);
        b = toNonNegInt(entry.b !== undefined ? entry.b : entry.end, -1);
        validFlag = entry.valid !== undefined ? Boolean(entry.valid) : true;
        pages = Number.isInteger(entry.pages) && entry.pages >= 0
          ? entry.pages
          : (a >= 0 && b > a ? b - a : 0);
      } else {
        continue;
      }
      if (a >= 0 && b > a) {
        const key = a + '-' + b;
        const prev = probeByRange.get(key);
        probeByRange.set(key, {
          a,
          b,
          pages,
          valid: prev ? (prev.valid || validFlag) : validFlag,
          label: '第 ' + (a + 1) + '–' + b + ' 页',
        });
      }
    }

    const parts = [];
    const seen = new Set();
    for (let i = 0; i < ranges.length; i++) {
      const [a, b] = ranges[i];
      const key = a + '-' + b;
      seen.add(key);
      const probed = probeByRange.get(key);
      parts.push({
        index: i + 1,
        a,
        b,
        pages: probed ? probed.pages : Math.max(0, b - a),
        valid: probed ? probed.valid : false,
        label: '第 ' + (a + 1) + '–' + b + ' 页',
      });
    }
    for (const [key, probed] of probeByRange.entries()) {
      if (seen.has(key)) continue;
      parts.push({
        index: parts.length + 1,
        a: probed.a,
        b: probed.b,
        pages: probed.pages,
        valid: probed.valid,
        label: probed.label,
      });
    }

    const totalPartsFromData = Math.max(
      ranges.length,
      parts.length,
      toNonNegInt(probe.totalParts, 0),
      toNonNegInt(snapshot.totalParts, 0)
    );
    const pagesFromParts = parts.reduce((acc, p) => acc + p.pages, 0);
    const totalPages = Math.max(
      pagesFromParts,
      toNonNegInt(probe.totalPages, 0),
      toNonNegInt(snapshot.totalPages, 0),
      snapshot.pageProgress ? toNonNegInt(snapshot.pageProgress.total, 0) : 0
    );

    const validPartsList = parts.filter(p => p.valid);
    let reusableParts = allowArtifacts ? validPartsList.length : 0;
    if (allowArtifacts && reusableParts === 0 && Number.isInteger(probe.reusableParts) && probe.reusableParts > 0) {
      reusableParts = totalPartsFromData > 0
        ? Math.min(totalPartsFromData, probe.reusableParts)
        : probe.reusableParts;
    }

    let reusablePages = allowArtifacts ? validPartsList.reduce((acc, p) => acc + p.pages, 0) : 0;
    if (allowArtifacts && reusablePages === 0 && Number.isInteger(probe.reusablePages) && probe.reusablePages > 0) {
      reusablePages = totalPages > 0
        ? Math.min(totalPages, probe.reusablePages)
        : probe.reusablePages;
    }

    const full = snapshot.full !== undefined ? Boolean(snapshot.full) : true;
    const fallbackCalls = snapshot.requestProgress && snapshot.requestProgress.total > 0
      ? toNonNegInt(snapshot.requestProgress.total, 0)
      : null;

    const retryPlan = buildRetryPlan({
      action,
      full,
      hasPending,
      totalParts: totalPartsFromData,
      reusableParts,
      totalPages,
      reusablePages,
      fallbackCalls,
    });

    const remainingCalls = retryPlan.estimatedCalls;
    const reusableLabels = validPartsList.map(p => p.label);

    let summary = '';
    if (hasPending) {
      summary = '上次任务异常中断，本机已保留待恢复结果（.pending），可离线恢复（预计 0 次联网请求），不会自动重发付费请求。';
    } else if (totalPartsFromData > 1 && reusableParts > 0) {
      const rangeDetail = reusableLabels.length ? '（' + reusableLabels.join('、') + '）' : '';
      const pageDetail = reusablePages > 0
        ? '，共 ' + reusablePages + (totalPages > 0 ? ' / ' + totalPages : '') + ' 页'
        : '';
      summary =
        '上次任务异常中断，不会自动重发付费请求。可复用 ' +
        reusableParts + ' / ' + totalPartsFromData + ' 批' + rangeDetail + pageDetail +
        '，重试预计还需 ' + remainingCalls + ' 次请求。';
    } else if (remainingCalls === 0) {
      summary = '上次任务异常中断，不会自动重发请求。可重新执行离线操作。';
    } else if (remainingCalls === null) {
      summary = '上次任务异常中断，不会自动重发付费请求。暂无可复用批次，重试将在重新检查正文页数后确认预计调用次数。';
    } else {
      summary =
        '上次任务异常中断，不会自动重发付费请求。暂无可复用的中间批次，重试预计需 ' +
        remainingCalls + ' 次请求。';
    }

    const digest = str(snapshot.digest) ? snapshot.digest.trim() : '';
    const interruptedInfo = {
      reusableParts,
      totalParts: totalPartsFromData,
      reusablePages,
      totalPages,
      remainingCalls,
      hasPending,
      digest,
      parts,
      summary,
    };

    const startedAt = toTimestamp(snapshot.startedAt, nowMs);
    const updatedAt = nowMs;
    const finishedAt = toTimestamp(snapshot.updatedAt, nowMs);

    return {
      id: str(snapshot.id) ? snapshot.id.trim() : 'task-restored-' + nowMs,
      status: STATES.INTERRUPTED,
      itemKey: str(snapshot.itemKey) ? snapshot.itemKey.trim() : '',
      itemID: toOptionalId(snapshot.itemID),
      libraryID: toOptionalId(snapshot.libraryID),
      itemTitle: str(snapshot.itemTitle) ? snapshot.itemTitle.trim() : '',
      pdfKey: toOptionalId(snapshot.pdfKey),
      pdfID: toOptionalId(snapshot.pdfID),
      pdfName: str(snapshot.pdfName) ? snapshot.pdfName.trim() : '',
      action,
      actionLabel: str(snapshot.actionLabel) ? snapshot.actionLabel.trim() : getActionLabel(action),
      modeLabel: str(snapshot.modeLabel) ? snapshot.modeLabel.trim() : getModeLabel(action, snapshot),
      phase: PHASES.ERROR,
      phaseLabel: PHASE_LABELS.error,
      pageProgress: normalizePageProgress(snapshot.pageProgress),
      requestProgress: snapshot.requestProgress
        ? normalizeRequestProgress(snapshot.requestProgress, finishedAt, DEFAULT_REQUEST_TIMEOUT_MS)
        : null,
      startedAt,
      updatedAt,
      finishedAt,
      lastMessage: summary,
      error: '上次会话异常退出，任务已中断。',
      notice: '不会自动重发付费请求，请确认重试范围后手动继续。',
      cacheEnabled: snapshot.cacheEnabled !== undefined ? Boolean(snapshot.cacheEnabled) : true,
      digest,
      model: str(snapshot.model) ? snapshot.model.trim() : '',
      provider: str(snapshot.provider) ? snapshot.provider.trim() : '',
      full,
      review: Boolean(snapshot.review),
      ranges,
      totalParts: totalPartsFromData,
      totalPages,
      backgrounded: Boolean(snapshot.backgrounded),
      cancelled: false,
      result: null,
      savedNoteId: null,
      interruptedInfo,
      retryPlan,
    };
  }

  // Strict allowlist history builder:
  // NEVER emits key, apiKey, password, pageTexts, texts, image, result, raw, body, prompt, messages, content, etc.
  function extractErrorText(val) {
    if (val instanceof Error) return str(val.message) ? val.message : '';
    if (typeof val === 'string') return val;
    return '';
  }

  function normalizeSavedNoteId(val) {
    if (val === null || val === undefined || val === false || val === '') return null;
    if (val === true) return true;
    return toOptionalId(val);
  }

  function createHistoryEntry(task, extra) {
    if (!task || typeof task !== 'object') return null;
    const ex = extra && typeof extra === 'object' ? extra : {};
    const status = str(ex.status)
      ? ex.status.trim()
      : (str(task.status) ? task.status.trim() : '');
    if (!TERMINAL_STATES.includes(status)) return null;

    const action = str(ex.action)
      ? ex.action.trim()
      : (str(task.action) ? task.action.trim() : ACTIONS.PAPER);
    const id = str(ex.id) ? ex.id.trim() : (str(task.id) ? task.id.trim() : '');
    const itemKey = str(ex.itemKey)
      ? ex.itemKey.trim()
      : (str(task.itemKey) ? task.itemKey.trim() : '');
    const itemID = toOptionalId(ex.itemID !== undefined ? ex.itemID : task.itemID);
    const libraryID = toOptionalId(ex.libraryID !== undefined ? ex.libraryID : task.libraryID);
    const itemTitle = sanitizeShortText(
      str(ex.itemTitle) ? ex.itemTitle : (str(task.itemTitle) ? task.itemTitle : ''),
      200
    );
    const pdfKey = toOptionalId(ex.pdfKey !== undefined ? ex.pdfKey : task.pdfKey);
    const pdfName = sanitizeShortText(
      str(ex.pdfName) ? ex.pdfName : (str(task.pdfName) ? task.pdfName : ''),
      200
    );
    const actionLabel = str(ex.actionLabel)
      ? ex.actionLabel.trim()
      : (str(task.actionLabel) ? task.actionLabel.trim() : getActionLabel(action));
    const modeLabel = str(ex.modeLabel)
      ? ex.modeLabel.trim()
      : (str(task.modeLabel) ? task.modeLabel.trim() : getModeLabel(action, task));
    const provider = str(ex.provider)
      ? ex.provider.trim()
      : (str(task.provider) ? task.provider.trim() : '');
    const model = str(ex.model)
      ? ex.model.trim()
      : (str(task.model) ? task.model.trim() : '');

    const fallbackNow = toTimestamp(ex.now, Date.now());
    const startedAt = toTimestamp(ex.startedAt !== undefined ? ex.startedAt : task.startedAt, 0);
    const finishedAt = toTimestamp(
      ex.finishedAt !== undefined ? ex.finishedAt : (task.finishedAt || task.updatedAt),
      fallbackNow
    );
    let durationMs = 0;
    if (ex.durationMs !== undefined && Number.isFinite(Number(ex.durationMs)) && Number(ex.durationMs) >= 0) {
      durationMs = Math.floor(Number(ex.durationMs));
    } else if (task.durationMs !== undefined && Number.isFinite(Number(task.durationMs)) && Number(task.durationMs) >= 0) {
      durationMs = Math.floor(Number(task.durationMs));
    } else if (startedAt > 0 && finishedAt >= startedAt) {
      durationMs = finishedAt - startedAt;
    }

    const usage = normalizeUsage(ex.usage !== undefined ? ex.usage : task.usage);

    let calls = 0;
    if (ex.calls !== undefined && ex.calls !== null) {
      calls = toNonNegInt(ex.calls, 0);
    } else if (task.calls !== undefined && task.calls !== null) {
      calls = toNonNegInt(task.calls, 0);
    } else if (usage.perCall.length > 0) {
      calls = usage.perCall.length;
    } else if (task.requestProgress && task.requestProgress.current) {
      calls = toNonNegInt(task.requestProgress.current, 0);
    }

    let error = null;
    if (status !== STATES.COMPLETED) {
      const rawErr = extractErrorText(ex.error) || extractErrorText(task.error);
      const safeErr = sanitizeShortText(rawErr, 240);
      error = safeErr || null;
    }

    const savedNoteId = normalizeSavedNoteId(
      ex.savedNoteId !== undefined ? ex.savedNoteId : task.savedNoteId
    );

    return {
      schemaVersion: HISTORY_SCHEMA_VERSION,
      id,
      itemKey,
      itemID,
      libraryID,
      itemTitle,
      pdfKey,
      pdfName,
      action,
      actionLabel,
      modeLabel,
      status,
      provider,
      model,
      startedAt,
      finishedAt,
      durationMs,
      calls,
      usage,
      error,
      savedNoteId,
    };
  }

  function pruneHistory(entries, opts) {
    if (!Array.isArray(entries)) return [];
    const o = opts && typeof opts === 'object' ? opts : {};
    const nowMs = typeof o.now === 'number' && Number.isFinite(o.now) ? o.now : Date.now();
    const limit = o.limit !== undefined
      ? toNonNegInt(o.limit, DEFAULT_HISTORY_LIMIT)
      : DEFAULT_HISTORY_LIMIT;
    const hasAgeLimit = o.maxAgeDays !== null && o.maxAgeDays !== false;
    const maxAgeDays = hasAgeLimit
      ? (o.maxAgeDays !== undefined
          ? toNonNegInt(o.maxAgeDays, DEFAULT_HISTORY_MAX_AGE_DAYS)
          : DEFAULT_HISTORY_MAX_AGE_DAYS)
      : null;
    const cutoff = hasAgeLimit ? nowMs - maxAgeDays * 24 * 60 * 60 * 1000 : -Infinity;

    if (limit <= 0) return [];

    const valid = [];
    for (let i = 0; i < entries.length; i++) {
      const raw = entries[i];
      if (!raw || typeof raw !== 'object') continue;
      if (!str(raw.id)) continue;
      if (!TERMINAL_STATES.includes(raw.status)) continue;
      const finishedAt = toTimestamp(raw.finishedAt, 0);
      if (!finishedAt) continue;
      if (hasAgeLimit && finishedAt < cutoff) continue;
      const clean = createHistoryEntry(raw, { finishedAt });
      if (!clean || !clean.id) continue;
      valid.push({ entry: clean, idx: i });
    }

    // Sort by finishedAt descending; on tie, prefer later entry in input array.
    valid.sort((a, b) => (b.entry.finishedAt - a.entry.finishedAt) || (b.idx - a.idx));

    const out = [];
    const seen = new Set();
    for (const item of valid) {
      if (seen.has(item.entry.id)) continue;
      seen.add(item.entry.id);
      out.push(item.entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  function mergeDefined(base, patch) {
    const out = { ...base };
    for (const key of Object.keys(patch)) {
      if (patch[key] !== undefined) out[key] = patch[key];
    }
    return out;
  }

  function appendHistory(entries, entry, opts) {
    const baseList = Array.isArray(entries) ? entries.slice() : [];
    const o = opts && typeof opts === 'object' ? opts : {};
    if (entry && typeof entry === 'object') {
      const targetId = str(entry.id) ? entry.id.trim() : '';
      let existing = null;
      if (targetId) {
        for (let i = baseList.length - 1; i >= 0; i--) {
          const item = baseList[i];
          if (item && typeof item === 'object' && str(item.id) && item.id.trim() === targetId) {
            existing = item;
            break;
          }
        }
      }
      const candidate = existing ? mergeDefined(existing, entry) : entry;
      const clean = createHistoryEntry(candidate, { now: o.now });
      if (clean && clean.id) {
        baseList.push(clean);
      }
    }
    return pruneHistory(baseList, o);
  }

  // Human-readable single-line history summary without percentages or ETA.
  function formatHistoryEntry(entry) {
    if (!entry || typeof entry !== 'object') return '';
    const parts = [];
    const timeText = formatTimestamp(entry.finishedAt);
    if (timeText) parts.push(timeText);

    const statusLabel = entry.status === STATES.COMPLETED && entry.savedNoteId
      ? '已完成（已存笔记）'
      : getStateLabel(entry.status);
    parts.push(statusLabel);

    const title = shortenTitle(entry.itemTitle || entry.pdfName, 36);
    parts.push('《' + title + '》');

    const modelParts = [];
    if (str(entry.provider)) modelParts.push(entry.provider.trim());
    if (str(entry.model)) modelParts.push(entry.model.trim());
    if (modelParts.length > 0) parts.push(modelParts.join('/'));

    parts.push('用时 ' + formatDuration(entry.durationMs));

    const totalTokens = entry.usage && typeof entry.usage === 'object'
      ? toPositiveInt(entry.usage.totalTokens)
      : null;
    if (totalTokens !== null) {
      parts.push('实际用量 ' + totalTokens + ' tokens');
    } else if (toNonNegInt(entry.calls, 0) > 0) {
      parts.push(toNonNegInt(entry.calls, 0) + ' 次请求');
    }

    if (entry.status !== STATES.COMPLETED && str(entry.error)) {
      const safeErr = sanitizeShortText(entry.error, 120);
      if (safeErr) parts.push(safeErr);
    }

    return parts.join(' · ').replace(/[\r\n]+/g, ' ').trim();
  }

  // Notification payload for background completed / failed / timed_out tasks.
  // Never leaks secrets or paper contents; explicitly states results are not auto-saved.
  function buildNotificationPayload(task) {
    if (!task || typeof task !== 'object') return null;
    const status = str(task.status) ? task.status.trim() : '';
    if (
      status !== STATES.COMPLETED &&
      status !== STATES.FAILED &&
      status !== STATES.TIMED_OUT
    ) {
      return null;
    }

    const titleText = sanitizeShortText(shortenTitle(task.itemTitle || task.pdfName, 36), 60) || '当前文献';
    const mode = task.modeLabel || getModeLabel(task.action, task);
    const elapsedMs = task.startedAt && task.finishedAt
      ? Math.max(0, task.finishedAt - task.startedAt)
      : toNonNegInt(task.durationMs, 0);
    const durationPart = elapsedMs > 0 ? '（用时 ' + formatDuration(elapsedMs) + '）' : '';

    let title = '';
    let body = '';
    if (status === STATES.COMPLETED) {
      title = 'PaperGuide · ' + mode + '已完成';
      body = task.savedNoteId
        ? '《' + titleText + '》' + durationPart + '已生成并保存笔记。'
        : '《' + titleText + '》' + durationPart + '已生成完成。结果未自动保存，请打开预览确认后手动保存笔记。';
    } else if (status === STATES.TIMED_OUT) {
      title = 'PaperGuide · ' + mode + '超时';
      const reason = sanitizeShortText(extractErrorText(task.error) || extractErrorText(task.notice), 160) ||
        TIMEOUT_BILLING_NOTICE;
      body = '《' + titleText + '》' + durationPart + '等待响应超时：' + reason + ' 结果未自动保存，请手动确认后续操作。';
    } else {
      title = 'PaperGuide · ' + mode + '失败';
      const reason = sanitizeShortText(extractErrorText(task.error) || extractErrorText(task.lastMessage), 160) ||
        '操作未能完成，未自动重试。';
      body = '《' + titleText + '》' + durationPart + '处理失败：' + reason + ' 结果未自动保存，请手动确认后续操作。';
    }

    return {
      title: redactSensitiveText(title),
      body: redactSensitiveText(body),
      status,
      taskId: str(task.id) ? task.id.trim() : null,
      itemKey: str(task.itemKey) ? task.itemKey.trim() : '',
    };
  }

  function normKeyPart(v) {
    if (v === null || v === undefined || v === '') return '';
    return String(v).trim();
  }

  function isSameQueueTarget(a, b) {
    if (!a || !b) return false;
    const actA = str(a.action) ? a.action.trim() : ACTIONS.PAPER;
    const actB = str(b.action) ? b.action.trim() : ACTIONS.PAPER;
    return (
      normKeyPart(a.libraryID) === normKeyPart(b.libraryID) &&
      normKeyPart(a.itemKey) === normKeyPart(b.itemKey) &&
      normKeyPart(a.pdfKey) === normKeyPart(b.pdfKey) &&
      actA === actB &&
      Boolean(a.review) === Boolean(b.review)
    );
  }

  function cloneQueueItem(q) {
    if (!q) return null;
    return { ...q };
  }

  function createAbortControllerCompat() {
    if (typeof AbortController === 'function') {
      return new AbortController();
    }
    const listeners = new Set();
    const signal = {
      aborted: false,
      reason: undefined,
      addEventListener(type, fn) {
        if (type === 'abort' && typeof fn === 'function') listeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'abort') listeners.delete(fn);
      },
    };
    return {
      signal,
      abort(reason) {
        if (signal.aborted) return;
        signal.aborted = true;
        signal.reason = reason !== undefined ? reason : Error('Aborted');
        for (const fn of [...listeners]) {
          try { fn({ type: 'abort', target: signal }); } catch {}
        }
      },
    };
  }

  function cloneTaskView(t) {
    if (!t) return null;
    return {
      ...t,
      pageProgress: t.pageProgress ? { ...t.pageProgress } : null,
      requestProgress: t.requestProgress ? { ...t.requestProgress } : null,
      ranges: Array.isArray(t.ranges) ? t.ranges.map(r => [r[0], r[1]]) : [],
      interruptedInfo: t.interruptedInfo
        ? {
            ...t.interruptedInfo,
            parts: Array.isArray(t.interruptedInfo.parts)
              ? t.interruptedInfo.parts.map(p => ({ ...p }))
              : [],
          }
        : null,
      retryPlan: t.retryPlan ? { ...t.retryPlan } : null,
    };
  }

  function createTaskManager(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const defaultTimeoutMs = toNonNegInt(opts.defaultTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS) ||
      DEFAULT_REQUEST_TIMEOUT_MS;

    let seq = 0;
    let queueSeq = 0;
    let currentTask = null;
    let activeAbort = null; // { taskId, controller, hooks: Set<fn>, namedHooks: Map<string, fn>, cancelled, reason }
    const queue = [];
    const subscribers = new Set();

    function notify(type, prevStatus, taskId, extraEvent) {
      const view = cloneTaskView(currentTask);
      const event = {
        type,
        taskId: taskId || (currentTask ? currentTask.id : null),
        status: currentTask ? currentTask.status : STATES.IDLE,
        prevStatus: prevStatus || STATES.IDLE,
        queueLength: queue.length,
        timestamp: nowFn(),
        ...(extraEvent && typeof extraEvent === 'object' ? extraEvent : {}),
      };
      for (const fn of [...subscribers]) {
        try {
          fn(view, event);
        } catch {
          // Never let a subscriber error corrupt task state.
        }
      }
    }

    function clearAbortState() {
      if (!activeAbort) return;
      activeAbort.hooks.clear();
      activeAbort.namedHooks.clear();
      activeAbort = null;
    }

    function isCurrent(taskId) {
      return Boolean(
        currentTask &&
        taskId &&
        currentTask.id === taskId &&
        !currentTask.cancelled &&
        isActiveStatus(currentTask.status)
      );
    }

    function isManagerActive(task) {
      if (arguments.length > 0) return isActive(task);
      return isActive(currentTask);
    }

    function nextTaskId() {
      seq += 1;
      return 'task-' + seq;
    }

    function nextQueueId() {
      queueSeq += 1;
      return 'queue-' + queueSeq;
    }

    /**
     * Enqueues a paper task into the serial queue with duplicate protection.
     * Deduplicates on (libraryID, itemKey, pdfKey, action, review) against both
     * the currently active task and existing queued items.
     *
     * @returns {{ added: boolean, duplicate: boolean, reason: ('active'|'queued'|null), item: object, queue: object[] }}
     */
    function enqueueTask(spec) {
      const s = spec && typeof spec === 'object' ? spec : {};
      const action = str(s.action) ? s.action.trim() : ACTIONS.PAPER;
      const candidate = {
        itemKey: str(s.itemKey) ? s.itemKey.trim() : '',
        itemID: toOptionalId(s.itemID),
        libraryID: toOptionalId(s.libraryID),
        itemTitle: str(s.itemTitle) ? s.itemTitle.trim() : '',
        pdfKey: toOptionalId(s.pdfKey),
        pdfID: toOptionalId(s.pdfID),
        pdfName: str(s.pdfName) ? s.pdfName.trim() : '',
        action,
        actionLabel: str(s.actionLabel) ? s.actionLabel.trim() : getActionLabel(action),
        modeLabel: getModeLabel(action, s),
        review: Boolean(s.review),
        full: s.full !== undefined ? Boolean(s.full) : true,
        fresh: Boolean(s.fresh),
        scope: str(s.scope) ? s.scope.trim() : '',
      };

      if (isActive(currentTask) && isSameQueueTarget(currentTask, candidate)) {
        return {
          added: false,
          duplicate: true,
          reason: 'active',
          item: cloneTaskView(currentTask),
          queue: getQueue(),
        };
      }

      const existing = queue.find(q => isSameQueueTarget(q, candidate));
      if (existing) {
        return {
          added: false,
          duplicate: true,
          reason: 'queued',
          item: cloneQueueItem(existing),
          queue: getQueue(),
        };
      }

      const queuedItem = {
        queueId: nextQueueId(),
        addedAt: nowFn(),
        ...candidate,
      };
      queue.push(queuedItem);
      const status = currentTask ? currentTask.status : STATES.IDLE;
      notify('queue_add', status, currentTask ? currentTask.id : null, {
        queueId: queuedItem.queueId,
      });
      return {
        added: true,
        duplicate: false,
        reason: null,
        item: cloneQueueItem(queuedItem),
        queue: getQueue(),
      };
    }

    function getQueue() {
      return queue.map(cloneQueueItem);
    }

    function getQueueLength() {
      return queue.length;
    }

    function removeQueuedTask(queueId) {
      if (!str(queueId)) return false;
      const target = queueId.trim();
      const idx = queue.findIndex(q => q.queueId === target);
      if (idx === -1) return false;
      queue.splice(idx, 1);
      const status = currentTask ? currentTask.status : STATES.IDLE;
      notify('queue_remove', status, currentTask ? currentTask.id : null, {
        queueId: target,
      });
      return true;
    }

    function clearQueue() {
      const count = queue.length;
      if (count === 0) return 0;
      queue.length = 0;
      const status = currentTask ? currentTask.status : STATES.IDLE;
      notify('queue_clear', status, currentTask ? currentTask.id : null, {
        clearedCount: count,
      });
      return count;
    }

    function shiftNextQueuedTask() {
      if (isActive(currentTask) || queue.length === 0) return null;
      const next = queue.shift();
      const status = currentTask ? currentTask.status : STATES.IDLE;
      notify('queue_shift', status, currentTask ? currentTask.id : null, {
        queueId: next.queueId,
      });
      return cloneQueueItem(next);
    }

    function syncSeqFromId(id) {
      if (typeof id !== 'string') return;
      const m = id.match(/(\d+)$/);
      if (m) {
        const n = Number(m[1]);
        if (Number.isSafeInteger(n) && n > seq) seq = n;
      }
    }

    function beginTask(meta) {
      if (isActive(currentTask)) {
        const err = new Error('当前已有进行中的任务，请先查看当前任务或取消后再开始新任务。');
        err.code = 'TASK_ACTIVE';
        err.activeTask = cloneTaskView(currentTask);
        throw err;
      }

      clearAbortState();
      const prevStatus = currentTask ? currentTask.status : STATES.IDLE;
      const m = meta && typeof meta === 'object' ? meta : {};
      const ts = nowFn();
      const action = str(m.action) ? m.action.trim() : ACTIONS.PAPER;
      const initialStatus = m.status && isActiveStatus(m.status) ? m.status : STATES.PREPARING;
      const initialPhase = str(m.phase) ? m.phase.trim() : PHASES.INIT;
      const ranges = normalizeRanges(m.ranges);
      const totalParts = toNonNegInt(m.totalParts, ranges.length) || ranges.length;
      const totalPages = toNonNegInt(
        m.totalPages,
        ranges.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0)
      );

      const id = nextTaskId();
      currentTask = {
        id,
        status: initialStatus,
        itemKey: str(m.itemKey) ? m.itemKey.trim() : '',
        itemID: toOptionalId(m.itemID),
        libraryID: toOptionalId(m.libraryID),
        itemTitle: str(m.itemTitle) ? m.itemTitle.trim() : '',
        pdfKey: toOptionalId(m.pdfKey),
        pdfID: toOptionalId(m.pdfID),
        pdfName: str(m.pdfName) ? m.pdfName.trim() : '',
        action,
        actionLabel: str(m.actionLabel) ? m.actionLabel.trim() : getActionLabel(action),
        modeLabel: getModeLabel(action, m),
        phase: initialPhase,
        phaseLabel: getPhaseLabel(initialPhase),
        pageProgress: normalizePageProgress(m.pageProgress),
        requestProgress: m.requestProgress
          ? normalizeRequestProgress(m.requestProgress, ts, defaultTimeoutMs)
          : null,
        startedAt: ts,
        updatedAt: ts,
        finishedAt: null,
        lastMessage: str(m.lastMessage) ? m.lastMessage.trim() : getPhaseLabel(initialPhase),
        error: null,
        notice: str(m.notice) ? m.notice.trim() : null,
        cacheEnabled: m.cacheEnabled !== undefined ? Boolean(m.cacheEnabled) : true,
        digest: str(m.digest) ? m.digest.trim() : '',
        model: str(m.model) ? m.model.trim() : '',
        provider: str(m.provider) ? m.provider.trim() : '',
        full: m.full !== undefined ? Boolean(m.full) : true,
        review: Boolean(m.review),
        ranges,
        totalParts,
        totalPages,
        backgrounded: false,
        cancelled: false,
        result: null,
        savedNoteId: null,
        interruptedInfo: null,
        retryPlan: m.retryPlan && typeof m.retryPlan === 'object' ? { ...m.retryPlan } : null,
      };

      const abortController = createAbortControllerCompat();
      const abortState = {
        taskId: id,
        controller: abortController,
        hooks: new Set(),
        namedHooks: new Map(),
        cancelled: false,
        reason: null,
      };
      activeAbort = abortState;

      const token = {
        taskId: id,
        get cancelled() {
          return abortState.cancelled || !isCurrent(id);
        },
        get reason() {
          return abortState.reason;
        },
        isCurrent() {
          return isCurrent(id);
        },
        isActive() {
          return isCurrent(id);
        },
        throwIfCancelled() {
          if (abortState.cancelled || !isCurrent(id)) {
            const err = new Error(abortState.reason || '任务已取消');
            err.code = 'TASK_CANCELLED';
            err.cancelled = true;
            throw err;
          }
        },
        onCancel(fn) {
          if (typeof fn !== 'function') return () => {};
          if (abortState.cancelled) {
            try { fn(abortState.reason); } catch {}
            return () => {};
          }
          abortState.hooks.add(fn);
          return () => abortState.hooks.delete(fn);
        },
        setAbortHook(slotOrFn, maybeFn) {
          const hasSlot = typeof slotOrFn === 'string';
          const slot = hasSlot ? slotOrFn : 'http';
          const fn = hasSlot ? maybeFn : slotOrFn;
          if (fn === null || fn === undefined) {
            abortState.namedHooks.delete(slot);
            return () => {};
          }
          if (typeof fn !== 'function') return () => {};
          if (abortState.cancelled) {
            try { fn(abortState.reason); } catch {}
            return () => {};
          }
          abortState.namedHooks.set(slot, fn);
          return () => {
            if (abortState.namedHooks.get(slot) === fn) {
              abortState.namedHooks.delete(slot);
            }
          };
        },
      };

      notify('begin', prevStatus, id);
      return {
        task: cloneTaskView(currentTask),
        token,
        abortController,
      };
    }

    function registerAbortHook(taskId, fn, slotName) {
      if (!isCurrent(taskId) || !activeAbort || activeAbort.taskId !== taskId) {
        return () => {};
      }
      if (typeof slotName === 'string' && slotName) {
        if (fn === null || fn === undefined) {
          activeAbort.namedHooks.delete(slotName);
          return () => {};
        }
        if (typeof fn !== 'function') return () => {};
        activeAbort.namedHooks.set(slotName, fn);
        return () => {
          if (activeAbort && activeAbort.taskId === taskId && activeAbort.namedHooks.get(slotName) === fn) {
            activeAbort.namedHooks.delete(slotName);
          }
        };
      }
      if (typeof fn !== 'function') return () => {};
      activeAbort.hooks.add(fn);
      return () => {
        if (activeAbort && activeAbort.taskId === taskId) {
          activeAbort.hooks.delete(fn);
        }
      };
    }

    function updateTask(taskId, patch) {
      if (!isCurrent(taskId)) return false;
      if (!patch || typeof patch !== 'object') return false;

      const prevStatus = currentTask.status;
      const ts = nowFn();

      if (patch.status !== undefined && isActiveStatus(patch.status)) {
        currentTask.status = patch.status;
      }
      if (patch.phase !== undefined && str(patch.phase)) {
        currentTask.phase = patch.phase.trim();
        currentTask.phaseLabel = getPhaseLabel(currentTask.phase);
      }
      if (Object.hasOwn(patch, 'pageProgress')) {
        currentTask.pageProgress = normalizePageProgress(patch.pageProgress);
        if (currentTask.pageProgress && currentTask.pageProgress.total > currentTask.totalPages) {
          currentTask.totalPages = currentTask.pageProgress.total;
        }
      }
      if (Object.hasOwn(patch, 'requestProgress')) {
        currentTask.requestProgress = patch.requestProgress
          ? normalizeRequestProgress(patch.requestProgress, ts, defaultTimeoutMs)
          : null;
      }
      if (Object.hasOwn(patch, 'ranges')) {
        currentTask.ranges = normalizeRanges(patch.ranges);
        currentTask.totalParts = currentTask.ranges.length;
        const pages = currentTask.ranges.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0);
        if (pages > 0) currentTask.totalPages = pages;
      }
      if (Object.hasOwn(patch, 'totalParts')) {
        currentTask.totalParts = toNonNegInt(patch.totalParts, currentTask.totalParts);
      }
      if (Object.hasOwn(patch, 'totalPages')) {
        currentTask.totalPages = toNonNegInt(patch.totalPages, currentTask.totalPages);
      }

      const stringFields = [
        'itemKey', 'itemTitle', 'pdfName', 'digest', 'model', 'provider',
        'action', 'actionLabel', 'modeLabel', 'lastMessage',
      ];
      for (const f of stringFields) {
        if (Object.hasOwn(patch, f) && typeof patch[f] === 'string') {
          currentTask[f] = patch[f].trim();
        }
      }
      if (Object.hasOwn(patch, 'action') && !Object.hasOwn(patch, 'actionLabel')) {
        currentTask.actionLabel = getActionLabel(currentTask.action);
      }
      if (Object.hasOwn(patch, 'action') && !Object.hasOwn(patch, 'modeLabel')) {
        currentTask.modeLabel = getModeLabel(currentTask.action, currentTask);
      }

      if (Object.hasOwn(patch, 'itemID')) currentTask.itemID = toOptionalId(patch.itemID);
      if (Object.hasOwn(patch, 'libraryID')) currentTask.libraryID = toOptionalId(patch.libraryID);
      if (Object.hasOwn(patch, 'pdfKey')) currentTask.pdfKey = toOptionalId(patch.pdfKey);
      if (Object.hasOwn(patch, 'pdfID')) currentTask.pdfID = toOptionalId(patch.pdfID);
      if (Object.hasOwn(patch, 'cacheEnabled')) currentTask.cacheEnabled = Boolean(patch.cacheEnabled);
      if (Object.hasOwn(patch, 'full')) currentTask.full = Boolean(patch.full);
      if (Object.hasOwn(patch, 'review')) currentTask.review = Boolean(patch.review);
      if (Object.hasOwn(patch, 'backgrounded')) currentTask.backgrounded = Boolean(patch.backgrounded);
      if (Object.hasOwn(patch, 'notice')) {
        currentTask.notice = str(patch.notice) ? patch.notice.trim() : null;
      }
      if (Object.hasOwn(patch, 'retryPlan')) {
        currentTask.retryPlan = patch.retryPlan && typeof patch.retryPlan === 'object'
          ? { ...patch.retryPlan }
          : null;
      }

      currentTask.updatedAt = ts;
      notify('update', prevStatus, taskId);
      return true;
    }

    function setPhase(taskId, phase, message, extraPatch) {
      const nextPatch = { ...(extraPatch && typeof extraPatch === 'object' ? extraPatch : {}), phase };
      if (str(message)) nextPatch.lastMessage = message;
      if (
        phase !== PHASES.EXTRACT &&
        phase !== PHASES.CROP &&
        !Object.hasOwn(nextPatch, 'pageProgress')
      ) {
        nextPatch.pageProgress = null;
      }
      if (phase === PHASES.CONFIRM && !nextPatch.status) {
        nextPatch.status = STATES.CONFIRMING;
      } else if (
        (phase === PHASES.REQUEST || phase === PHASES.PARSE || phase === PHASES.CROP) &&
        !nextPatch.status
      ) {
        nextPatch.status = STATES.RUNNING;
      }
      return updateTask(taskId, nextPatch);
    }

    function setPageProgress(taskId, current, total, label) {
      const progress = {
        current: toNonNegInt(current, 0),
        total: toNonNegInt(total, 0),
        label: str(label) ? label.trim() : '',
      };
      return updateTask(taskId, {
        pageProgress: progress,
        lastMessage: formatPageProgress(progress),
      });
    }

    function beginRequest(taskId, reqOpts) {
      if (!isCurrent(taskId)) return false;
      const o = reqOpts && typeof reqOpts === 'object' ? reqOpts : {};
      const ts = nowFn();
      const current = Math.max(1, toNonNegInt(o.current, 1));
      const total = Math.max(current, toNonNegInt(o.total, current));
      const timeoutMs = toNonNegInt(o.timeoutMs, defaultTimeoutMs) || defaultTimeoutMs;
      const reqProgress = { current, total, startedAt: ts, timeoutMs };
      return updateTask(taskId, {
        status: STATES.RUNNING,
        phase: PHASES.REQUEST,
        requestProgress: reqProgress,
        lastMessage: str(o.message)
          ? o.message.trim()
          : '等待服务端响应 · 请求 ' + current + ' / ' + total,
      });
    }

    function markBackground(taskId) {
      const id = taskId || (currentTask ? currentTask.id : null);
      if (!isCurrent(id)) return false;
      if (currentTask.backgrounded) return true;
      return updateTask(id, { backgrounded: true });
    }

    function markForeground(taskId) {
      const id = taskId || (currentTask ? currentTask.id : null);
      if (!isCurrent(id)) return false;
      if (!currentTask.backgrounded) return true;
      return updateTask(id, { backgrounded: false });
    }

    function cancelTask(taskId, reason) {
      const targetId = taskId || (currentTask ? currentTask.id : null);
      if (!isCurrent(targetId)) return false;

      const prevStatus = currentTask.status;
      const ts = nowFn();
      const reasonText = str(reason) ? reason.trim() : '';

      currentTask.cancelled = true;
      currentTask.status = STATES.CANCELLED;
      currentTask.phase = PHASES.ERROR;
      currentTask.phaseLabel = PHASE_LABELS.error;
      currentTask.finishedAt = ts;
      currentTask.updatedAt = ts;
      currentTask.notice = CANCEL_BILLING_NOTICE;
      currentTask.error = reasonText || null;
      currentTask.lastMessage = reasonText
        ? '已取消（' + reasonText + '）· ' + CANCEL_BILLING_NOTICE
        : CANCEL_BILLING_NOTICE;

      const abortToRun = activeAbort && activeAbort.taskId === targetId ? activeAbort : null;
      activeAbort = null;

      if (abortToRun && !abortToRun.cancelled) {
        abortToRun.cancelled = true;
        abortToRun.reason = reasonText || '用户取消任务';
        const callbacks = [...abortToRun.namedHooks.values(), ...abortToRun.hooks];
        abortToRun.namedHooks.clear();
        abortToRun.hooks.clear();

        try {
          abortToRun.controller.abort(abortToRun.reason);
        } catch {}

        for (const fn of callbacks) {
          try {
            fn(abortToRun.reason);
          } catch {
            // Abort hook failure must not prevent cancellation completion.
          }
        }
      }

      notify('cancel', prevStatus, targetId);
      return true;
    }

    function completeTask(taskId, payload) {
      if (!isCurrent(taskId)) return false;

      const prevStatus = currentTask.status;
      const ts = nowFn();
      const p = payload && typeof payload === 'object' ? payload : {};

      currentTask.status = STATES.COMPLETED;
      currentTask.phase = PHASES.DONE;
      currentTask.phaseLabel = PHASE_LABELS.done;
      currentTask.finishedAt = ts;
      currentTask.updatedAt = ts;
      currentTask.result = Object.hasOwn(p, 'record') ? p.record : null;
      currentTask.lastMessage = str(p.summary) ? p.summary.trim() : '任务已完成';
      currentTask.notice = str(p.notice) ? p.notice.trim() : null;
      currentTask.error = null;

      clearAbortState();
      notify('complete', prevStatus, taskId);
      return true;
    }

    function failTask(taskId, errorOrOpts) {
      if (!isCurrent(taskId)) return false;

      const prevStatus = currentTask.status;
      const ts = nowFn();

      let message = '操作失败';
      let timedOut = false;
      let notice = null;
      let retryPlan = currentTask.retryPlan;

      if (typeof errorOrOpts === 'string') {
        if (errorOrOpts.trim()) message = errorOrOpts.trim();
      } else if (errorOrOpts instanceof Error) {
        message = str(errorOrOpts.message) ? errorOrOpts.message.trim() : '操作失败';
        timedOut = Boolean(errorOrOpts.timedOut || errorOrOpts.code === 'TASK_TIMEOUT');
      } else if (errorOrOpts && typeof errorOrOpts === 'object') {
        const errField = errorOrOpts.error;
        if (errField instanceof Error || (errField && typeof errField === 'object' && str(errField.message))) {
          message = str(errField.message) ? errField.message.trim() : '操作失败';
          timedOut = Boolean(errField.timedOut || errField.code === 'TASK_TIMEOUT');
        } else if (str(errField)) {
          message = errField.trim();
        } else if (str(errorOrOpts.message)) {
          message = errorOrOpts.message.trim();
          timedOut = Boolean(errorOrOpts.timedOut || errorOrOpts.code === 'TASK_TIMEOUT');
        }
        if (errorOrOpts.timedOut !== undefined) timedOut = Boolean(errorOrOpts.timedOut);
        if (str(errorOrOpts.notice)) notice = errorOrOpts.notice.trim();
        if (errorOrOpts.retryPlan && typeof errorOrOpts.retryPlan === 'object') {
          retryPlan = { ...errorOrOpts.retryPlan };
        }
      }

      currentTask.status = timedOut ? STATES.TIMED_OUT : STATES.FAILED;
      currentTask.phase = PHASES.ERROR;
      currentTask.phaseLabel = PHASE_LABELS.error;
      currentTask.finishedAt = ts;
      currentTask.updatedAt = ts;
      currentTask.error = message;
      currentTask.notice = notice || (timedOut ? TIMEOUT_BILLING_NOTICE : null);
      currentTask.lastMessage = message;
      currentTask.retryPlan = retryPlan;

      clearAbortState();
      notify(timedOut ? 'timeout' : 'fail', prevStatus, taskId);
      return true;
    }

    function timeoutTask(taskId, message, notice) {
      return failTask(taskId, {
        error: str(message) ? message.trim() : TIMEOUT_BILLING_NOTICE,
        timedOut: true,
        notice: str(notice) ? notice.trim() : TIMEOUT_BILLING_NOTICE,
      });
    }

    function markSaved(taskId, noteId) {
      if (!currentTask || currentTask.status !== STATES.COMPLETED) return false;
      if (taskId && currentTask.id !== taskId) return false;
      currentTask.savedNoteId = noteId !== undefined ? noteId : true;
      currentTask.updatedAt = nowFn();
      notify('saved', currentTask.status, currentTask.id);
      return true;
    }

    function dismissTask(taskId) {
      if (!currentTask || isActive(currentTask)) return false;
      if (taskId && currentTask.id !== taskId) return false;
      const prevStatus = currentTask.status;
      const oldId = currentTask.id;
      currentTask = null;
      clearAbortState();
      notify('dismiss', prevStatus, oldId);
      return true;
    }

    function clearCompleted() {
      return dismissTask();
    }

    function restoreInterrupted(snapshot, probePartsResult) {
      if (isActive(currentTask)) return null;
      const restored = restoreInterruptedSnapshot(snapshot, probePartsResult, nowFn());
      if (!restored) return null;
      const prevStatus = currentTask ? currentTask.status : STATES.IDLE;
      syncSeqFromId(restored.id);
      currentTask = restored;
      clearAbortState();
      notify('restore_interrupted', prevStatus, restored.id);
      return cloneTaskView(currentTask);
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') {
        throw new TypeError('Subscriber must be a function');
      }
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    }

    return {
      getTask: () => cloneTaskView(currentTask),
      getStatus: () => (currentTask ? currentTask.status : STATES.IDLE),
      isActive: isManagerActive,
      isCurrent,
      beginTask,
      updateTask,
      setPhase,
      setPageProgress,
      beginRequest,
      registerAbortHook,
      markBackground,
      markForeground,
      cancelTask,
      completeTask,
      failTask,
      timeoutTask,
      markSaved,
      dismissTask,
      clearCompleted,
      restoreInterrupted,
      enqueueTask,
      getQueue,
      getQueueLength,
      removeQueuedTask,
      clearQueue,
      shiftNextQueuedTask,
      getSnapshot: () => serializeSnapshot(currentTask),
      subscribe,
    };
  }

  const api = {
    SNAPSHOT_SCHEMA_VERSION,
    HISTORY_SCHEMA_VERSION,
    DEFAULT_HISTORY_LIMIT,
    DEFAULT_HISTORY_MAX_AGE_DAYS,
    DEFAULT_REQUEST_TIMEOUT_MS,
    CANCEL_BILLING_NOTICE,
    TIMEOUT_BILLING_NOTICE,
    STATES,
    ACTIVE_STATES,
    TERMINAL_STATES,
    STATE_LABELS,
    ACTIONS,
    ACTION_LABELS,
    MODE_LABELS,
    PHASES,
    PHASE_LABELS,
    isActiveStatus,
    isActive,
    getStateLabel,
    getActionLabel,
    getModeLabel,
    getPhaseLabel,
    getAvailableActions,
    formatDuration,
    formatPageProgress,
    formatRequestProgress,
    formatStatusSummary,
    formatMenuLabel,
    buildRetryPlan,
    serializeSnapshot,
    restoreInterruptedSnapshot,
    createHistoryEntry,
    pruneHistory,
    appendHistory,
    formatHistoryEntry,
    buildNotificationPayload,
    createTaskManager,
  };

  root.PG_Tasks = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
