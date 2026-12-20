var registration, menus = [], panel = null, closed = false;
const id = 'paperguide@local.zotero';
const LIB_FILES = ['lib/anchors.js', 'lib/math.js', 'lib/prompts.js', 'lib/parse.js', 'lib/render.js', 'lib/tasks.js'];
const MAX_CLIPS = 4;
const ACTIVE_TASK_FILE = 'active-task.json';
const REQUEST_TIMEOUT_MS = 360000;
const QUIT_TOPICS = ['quit-application-requested', 'quit-application-granted', 'quit-application'];

var defaults, providers, safe, shape, hands, CACHE_VERSION, PROMPT_VERSION;
var taskManager = null;
var appQuitting = false;
var quitObserverRegistered = false;
var snapshotWriteChain = Promise.resolve();
var currentTaskRun = null;
var activeRunPromise = null;
const inFlightCancellers = new Set();

function bindGlobals() {
  if (globalThis.PG_Prompts) {
    defaults = globalThis.PG_Prompts.defaults;
    providers = globalThis.PG_Prompts.providers;
    safe = globalThis.PG_Prompts.safe;
    shape = globalThis.PG_Prompts.shape;
    PROMPT_VERSION = globalThis.PG_Prompts.PROMPT_VERSION;
  }
  if (globalThis.PG_Parse) {
    CACHE_VERSION = globalThis.PG_Parse.CACHE_VERSION;
  }
  if (globalThis.PG_Render) {
    hands = globalThis.PG_Render.hands;
  }
  if (globalThis.PG_Tasks && !taskManager) {
    taskManager = globalThis.PG_Tasks.createTaskManager({ defaultTimeoutMs: REQUEST_TIMEOUT_MS });
  }
}

function loadModules(rootURI) {
  if (typeof Services !== 'undefined' && Services.scriptloader && rootURI) {
    for (const f of LIB_FILES) {
      Services.scriptloader.loadSubScript(rootURI + f, globalThis);
    }
  } else if (typeof require === 'function' && (!globalThis.PG_Prompts || !globalThis.PG_Tasks)) {
    for (const f of LIB_FILES) {
      try { require('./' + f); } catch {}
    }
  }
  bindGlobals();
}

const M = () => ({
  anchors: globalThis.PG_Anchors,
  math: globalThis.PG_Math,
  prompts: globalThis.PG_Prompts,
  parse: globalThis.PG_Parse,
  render: globalThis.PG_Render,
  tasks: globalThis.PG_Tasks,
});

function getTaskManager() {
  if (!taskManager && globalThis.PG_Tasks) {
    taskManager = globalThis.PG_Tasks.createTaskManager({ defaultTimeoutMs: REQUEST_TIMEOUT_MS });
  }
  return taskManager;
}

function resetTaskManager(opts) {
  currentTaskRun = null;
  activeRunPromise = null;
  inFlightCancellers.clear();
  taskManager = globalThis.PG_Tasks
    ? globalThis.PG_Tasks.createTaskManager({ defaultTimeoutMs: REQUEST_TIMEOUT_MS, ...(opts || {}) })
    : null;
  return taskManager;
}

bindGlobals();

const str = x => typeof x === 'string' && !!x.trim();
function config(raw, review) { return M().prompts.config(raw, review); }
function verify(r, texts) { return M().anchors.verify(r, texts); }
function unpack(x) { return M().parse.unpack(x); }
function normalize(raw) { return M().parse.normalize(raw); }
function valid(r) { return M().parse.valid(r); }
function clean(raw, texts) { return M().parse.clean(raw, texts, M().anchors.verify); }
function missing(r, meta, full) { return M().parse.missing(r, meta, full); }
function validBatch(rows, a, b) { return M().parse.validBatch(rows, a, b); }
async function render(topItem, pdf, review, record, settings) {
  return M().render.renderNoteHTML(
    topItem,
    pdf,
    review,
    record,
    settings,
    typeof Zotero !== 'undefined' ? Zotero : null
  );
}

function makeCancelledError(reason) {
  const err = Error(reason || '任务已取消');
  err.code = 'TASK_CANCELLED';
  err.cancelled = true;
  return err;
}

function makeTimeoutError(message) {
  const err = Error(
    message ||
    M().tasks?.TIMEOUT_BILLING_NOTICE ||
    '等待服务端响应超时，远端状态未知，可能已计费，未自动重试。'
  );
  err.code = 'TASK_TIMEOUT';
  err.timedOut = true;
  return err;
}

function makeQuittingError() {
  const err = Error('Zotero 正在退出');
  err.code = 'APP_QUITTING';
  err.quitting = true;
  return err;
}

function isCancelledError(e) {
  return Boolean(e && (e.code === 'TASK_CANCELLED' || e.cancelled === true));
}

function isTimeoutError(e) {
  return Boolean(e && (e.code === 'TASK_TIMEOUT' || e.timedOut === true));
}

function isQuittingError(e) {
  return Boolean(e && (e.code === 'APP_QUITTING' || e.quitting === true));
}

function abortInFlightForQuit() {
  for (const fn of [...inFlightCancellers]) {
    try { fn(); } catch {}
  }
  inFlightCancellers.clear();
}

function getParentMenuLabel(task) {
  const T = M().tasks;
  if (!task || !T) return 'PaperGuide';
  if (T.isActive(task)) return 'PaperGuide（进行中）';
  if (task.status === T.STATES.COMPLETED && !task.savedNoteId) return 'PaperGuide（已完成）';
  if (task.status === T.STATES.INTERRUPTED) return 'PaperGuide（上次中断）';
  return 'PaperGuide';
}

function formatTaskMenuLabel(task, now) {
  const T = M().tasks;
  if (!T) return '任务状态：空闲';
  return T.formatMenuLabel(task, now);
}

const quitObserver = {
  observe(subject, topic) {
    const mgr = getTaskManager();
    if (topic === 'quit-application-requested') {
      try {
        const cancelQuit = subject?.QueryInterface?.(Components.interfaces.nsISupportsPRBool);
        if (cancelQuit?.data) return;
      } catch {}
      if (!mgr || !mgr.isActive()) return;
      const t = mgr.getTask();
      const title = t?.itemTitle ? '《' + t.itemTitle + '》' : '当前文献';
      const win = (panel && !panel.closed) ? panel : Zotero.getMainWindow();
      const msg =
        'PaperGuide 正在处理' + title + '，退出 Zotero 将中断当前任务。\n\n' +
        '已发送的请求仍可能产生计费；下次启动 Zotero 时将识别中断状态并提示可复用的本地批次，不会自动重发付费请求。\n\n' +
        '确认退出 Zotero？';
      const allowQuit = Services.prompt.confirm(win, 'PaperGuide · 确认退出 Zotero', msg);
      if (!allowQuit) {
        try {
          subject.QueryInterface(Components.interfaces.nsISupportsPRBool).data = true;
        } catch {}
      }
      return;
    }
    if (topic === 'quit-application-granted' || topic === 'quit-application') {
      appQuitting = true;
      abortInFlightForQuit();
      if (panel && !panel.closed) {
        panel.__pgForceClosing = true;
      }
    }
  },
};

function install() {}
function uninstall() {}

async function startup({ rootURI }) {
  closed = false;
  appQuitting = false;
  loadModules(rootURI);
  await Zotero.initializationPromise;
  await recoverInterruptedTask().catch(() => null);

  if (typeof Services !== 'undefined' && Services.obs && !quitObserverRegistered) {
    for (const topic of QUIT_TOPICS) {
      try {
        Services.obs.addObserver(quitObserver, topic);
      } catch {}
    }
    quitObserverRegistered = true;
  }

  const registrar = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup);
  registration = registrar.registerChrome(
    Services.io.newURI(rootURI + 'manifest.json'),
    [['content', 'paperguide', rootURI]]
  );
  const entry = (label, action) => ({
    menuType: 'menuitem',
    onShowing: (e, c) => {
      c.menuElem.setAttribute('label', label);
      c.setVisible?.(true);
      c.setEnabled?.(true);
    },
    onCommand: () => launch(action),
  });
  const taskStatusEntry = () => ({
    menuType: 'menuitem',
    onShowing: (e, c) => {
      const t = getTaskManager()?.getTask() || null;
      c.menuElem.setAttribute('label', formatTaskMenuLabel(t, Date.now()));
      c.setVisible?.(true);
      c.setEnabled?.(true);
    },
    onCommand: () => openTaskCenter(),
  });
  for (const target of ['main/library/item', 'main/menubar/tools']) {
    const key = Zotero.MenuManager.registerMenu({
      menuID: target.endsWith('item') ? 'pg-item' : 'pg-tools',
      pluginID: id,
      target,
      menus: [{
        menuType: 'submenu',
        onShowing: (e, c) => {
          const t = getTaskManager()?.getTask() || null;
          c.menuElem.setAttribute('label', getParentMenuLabel(t));
        },
        menus: [
          taskStatusEntry(),
          { menuType: 'separator' },
          entry('生成论文笔记', 'paper'),
          entry('生成综述笔记', 'review'),
          entry('离线重排缓存导读', 'relayout'),
          entry('重新生成 AI 导读…', 'fresh'),
          entry('阅读设置…', 'settings'),
        ],
      }],
    });
    if (key) menus.push(key);
  }
  /*TEST*/
}

function shutdown() {
  closed = true;
  if (typeof Services !== 'undefined' && Services.obs && quitObserverRegistered) {
    for (const topic of QUIT_TOPICS) {
      try {
        Services.obs.removeObserver(quitObserver, topic);
      } catch {}
    }
    quitObserverRegistered = false;
  }
  abortInFlightForQuit();
  const mgr = getTaskManager();
  if (!appQuitting && mgr && mgr.isActive()) {
    try { mgr.cancelTask(null, '插件已停用或关闭'); } catch {}
    clearTaskSnapshot();
  }
  for (const k of menus) Zotero.MenuManager.unregisterMenu(k);
  menus.length = 0;
  if (panel && !panel.closed) {
    panel.__pgForceClosing = true;
    panel.close();
  }
  registration?.destruct();
}

async function documentOf(pdf) {
  let reader = Zotero.Reader._readers?.find(r => r.itemID === pdf.id && !r._isTabClosed);
  if (!reader) reader = await Zotero.Reader.open(pdf.id, null, { openInBackground: true });
  for (let i = 0; i < 250; i++) {
    if (!reader) reader = Zotero.Reader._readers?.find(r => r.itemID === pdf.id && !r._isTabClosed);
    const view = reader?._internalReader?._primaryView;
    const frame = view?._iframeWindow || view?._iframe?.contentWindow;
    const scope = frame?.wrappedJSObject || frame;
    const doc = scope?.PDFViewerApplication?.pdfDocument;
    if (doc?.numPages) return { doc, scope };
    await Zotero.Promise.delay(100);
  }
  throw Error('无法初始化 PDF，请打开正文后重试。');
}

async function pageData({ doc, scope }, n) {
  const raw = await doc.getPage(n), page = raw.wrappedJSObject || raw;
  const d = await page.getTextContent(), data = d.wrappedJSObject || d;
  const text = Array.from(data.items, t => (t.str || '') + (t.hasEOL ? '\n' : ' ')).join('').trim();
  const args = new scope.Object();
  args.scale = 1;
  const { width: w, height: h } = page.getViewport(args);
  args.scale = Math.min(2000 / Math.max(w, h), Math.sqrt(1690000 / (w * h)));
  const viewport = page.getViewport(args);
  const canvas = scope.document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  if (!canvas.width || !canvas.height) throw Error('页面尺寸异常 ' + n);
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    const opts = new scope.Object();
    opts.canvasContext = ctx;
    opts.viewport = viewport;
    opts.annotationMode = 0;
    opts.background = 'white';
    // Hidden PDF tabs throttle animation frames. Print rendering uses the raw page without that scheduler.
    opts.intent = 'print';
    const task = page.render(opts);
    const timer = setTimeout(() => task.cancel(), 60000);
    try { await task.promise; } finally { clearTimeout(timer); }
    const image = canvas.toDataURL('image/jpeg', 0.68);
    if (!image.startsWith('data:image/jpeg;base64,') || image.length < 500) throw Error('页图异常 ' + n);
    return { page: n, text, image };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function checkLive(w, taskCtx) {
  if (appQuitting) throw makeQuittingError();
  if (taskCtx) {
    if (taskCtx.token) taskCtx.token.throwIfCancelled();
    if (taskCtx.manager && taskCtx.taskId && !taskCtx.manager.isCurrent(taskCtx.taskId)) {
      throw makeCancelledError('任务已取消');
    }
    if (closed) throw makeCancelledError('插件已关闭');
    return;
  }
  if (w?.closed || closed) throw Error('任务已关闭');
}

function taskSetPhase(taskCtx, phase, message, extra) {
  if (!taskCtx?.manager || !taskCtx.taskId) return;
  taskCtx.manager.setPhase(taskCtx.taskId, phase, message, extra);
  if (typeof taskCtx.persistSnapshot === 'function') {
    taskCtx.persistSnapshot();
  }
}

function taskUpdate(taskCtx, patch, persist = false) {
  if (!taskCtx?.manager || !taskCtx.taskId) return;
  taskCtx.manager.updateTask(taskCtx.taskId, patch);
  if (persist && typeof taskCtx.persistSnapshot === 'function') {
    taskCtx.persistSnapshot();
  }
}

function taskSetPageProgress(taskCtx, current, total, label) {
  if (!taskCtx?.manager || !taskCtx.taskId) return;
  taskCtx.manager.setPageProgress(taskCtx.taskId, current, total, label);
}

function taskBeginRequest(taskCtx, current, total, timeoutMs, message) {
  if (!taskCtx?.manager || !taskCtx.taskId) return;
  taskCtx.manager.beginRequest(taskCtx.taskId, {
    current,
    total,
    timeoutMs: timeoutMs || REQUEST_TIMEOUT_MS,
    message,
  });
  if (typeof taskCtx.persistSnapshot === 'function') {
    taskCtx.persistSnapshot();
  }
}

async function extractPageTexts(pdf, fingerprint, maxPages = 0, status = null, taskCtx = null) {
  if (!pdf || typeof Zotero === 'undefined' || !Zotero.Reader) return [];
  checkLive(null, taskCtx);
  const src = await documentOf(pdf);
  checkLive(null, taskCtx);
  if (fingerprint && typeof src.doc.getData === 'function') {
    const data = await src.doc.getData();
    if (await hash(data.wrappedJSObject || data) !== fingerprint) {
      throw Error('阅读器正在使用另一个 PDF 版本，请关闭旧标签再重试。');
    }
  }
  if (typeof src.doc.getPermissions === 'function') {
    const perm = await src.doc.getPermissions();
    if (perm !== null && !Array.from(perm).includes(16)) {
      throw Error('PDF 不允许复制，已停止。');
    }
  }
  const total = src.doc.numPages;
  if (!Number.isSafeInteger(total) || total < 1) return [];
  const limit = maxPages > 0 ? Math.min(total, maxPages) : total;
  const texts = [];
  if (taskCtx) taskSetPhase(taskCtx, 'extract', '正在提取正文文字层…');
  for (let i = 1; i <= limit; i++) {
    checkLive(null, taskCtx);
    taskSetPageProgress(taskCtx, i, limit, '提取正文文字层');
    if (typeof status === 'function') status('本地提取正文文字层 · ' + i + ' / ' + limit + ' 页');
    const raw = await src.doc.getPage(i), page = raw.wrappedJSObject || raw;
    const d = await page.getTextContent(), data = d.wrappedJSObject || d;
    checkLive(null, taskCtx);
    texts.push(Array.from(data.items, t => (t.str || '') + (t.hasEOL ? '\n' : ' ')).join('').trim());
  }
  return texts;
}

async function cropVisuals(pdf, result, settings, status, taskCtx = null) {
  if (settings?.['嵌入关键原图'] !== '开启' || !pdf || !Array.isArray(result?.visuals)) return;
  checkLive(null, taskCtx);
  const candidates = result.visuals.filter(
    v => v && v.verified === true && !v.ambiguous &&
      Number.isInteger(v.page) && v.page > 0 &&
      Array.isArray(v.bbox) && v.bbox.length === 4
  ).slice(0, MAX_CLIPS);
  if (!candidates.length) return;

  let src;
  try {
    src = await documentOf(pdf);
  } catch {
    return;
  }
  checkLive(null, taskCtx);
  const totalPages = src.doc?.numPages || 0;
  if (!totalPages) return;

  const byPage = new Map();
  for (const v of candidates) {
    if (v.page > totalPages) continue;
    if (!byPage.has(v.page)) byPage.set(v.page, []);
    byPage.get(v.page).push(v);
  }
  const totalCropPages = byPage.size;
  if (!totalCropPages) return;

  let doneCropPages = 0;
  if (taskCtx) taskSetPhase(taskCtx, 'crop', '正在本地裁切关键原图…');
  for (const [pageNum, items] of byPage.entries()) {
    checkLive(null, taskCtx);
    doneCropPages += 1;
    taskSetPageProgress(taskCtx, doneCropPages, totalCropPages, '本地裁切关键原图');
    let canvas = null;
    try {
      if (typeof status === 'function') {
        status('正在本地裁切关键原图 · ' + doneCropPages + ' / ' + totalCropPages + ' 页（PDF 第 ' + pageNum + ' 页）…');
      }
      const rawPage = await src.doc.getPage(pageNum);
      checkLive(null, taskCtx);
      const page = rawPage.wrappedJSObject || rawPage;
      const args = new src.scope.Object();
      args.scale = 1;
      const { width: pw, height: ph } = page.getViewport(args);
      args.scale = Math.min(2000 / Math.max(pw, ph), Math.sqrt(2000000 / (pw * ph)));
      const viewport = page.getViewport(args);
      canvas = src.scope.document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      if (!canvas.width || !canvas.height) continue;

      const ctx = canvas.getContext('2d', { alpha: false });
      const opts = new src.scope.Object();
      opts.canvasContext = ctx;
      opts.viewport = viewport;
      // CRITICAL: annotationMode = 0 ensures private user highlights/annotations are NEVER captured.
      opts.annotationMode = 0;
      opts.background = 'white';
      opts.intent = 'print';
      const task = page.render(opts);
      const timer = setTimeout(() => task.cancel(), 60000);
      try { await task.promise; } finally { clearTimeout(timer); }
      checkLive(null, taskCtx);

      for (const v of items) {
        checkLive(null, taskCtx);
        let cropCanvas = null;
        try {
          const [x1, y1, x2, y2] = v.bbox;
          const pad = 0.015;
          const rx1 = Math.max(0, x1 - pad);
          const ry1 = Math.max(0, y1 - pad);
          const rx2 = Math.min(1, x2 + pad);
          const ry2 = Math.min(1, y2 + pad);
          const sx = Math.max(0, Math.floor(rx1 * canvas.width));
          const sy = Math.max(0, Math.floor(ry1 * canvas.height));
          const ex = Math.min(canvas.width, Math.ceil(rx2 * canvas.width));
          const ey = Math.min(canvas.height, Math.ceil(ry2 * canvas.height));
          const sw = ex - sx;
          const sh = ey - sy;
          if (sw < 16 || sh < 16) continue;

          const scale = sw > 900 ? 900 / sw : 1;
          const cropW = Math.max(1, Math.round(sw * scale));
          const cropH = Math.max(1, Math.round(sh * scale));
          cropCanvas = src.scope.document.createElement('canvas');
          cropCanvas.width = cropW;
          cropCanvas.height = cropH;
          const cctx = cropCanvas.getContext('2d', { alpha: false });
          cctx.fillStyle = 'white';
          cctx.fillRect(0, 0, cropW, cropH);
          cctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, cropW, cropH);

          let dataURI = cropCanvas.toDataURL('image/jpeg', 0.82);
          if (dataURI.length > 220000) {
            dataURI = cropCanvas.toDataURL('image/jpeg', 0.68);
          }
          if (!dataURI.startsWith('data:image/jpeg;base64,') || dataURI.length > 260000) continue;

          checkLive(null, taskCtx);
          v.clip = {
            dataURI,
            page: v.page,
            width: cropW,
            height: cropH,
            caption: '来源：PDF 第 ' + v.page + ' 页 · 原文裁片（不含私人标注）',
          };
        } catch (err) {
          if (isCancelledError(err) || isQuittingError(err)) throw err;
          // Skip failed clip gracefully without breaking note rendering.
        } finally {
          if (cropCanvas) cropCanvas.width = cropCanvas.height = 0;
        }
      }
    } catch (err) {
      if (isCancelledError(err) || isQuittingError(err)) throw err;
      // Skip failed page crop gracefully without breaking note rendering.
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
    }
  }
}

const join = (...args) => PathUtils.join(PathUtils.profileDir, 'PaperGuide', ...args);
const read = async path => JSON.parse(await IOUtils.readUTF8(path));
async function write(path, data, liveCheck = null) {
  await IOUtils.makeDirectory(join(), { permissions: 448, ignoreExisting: true });
  if (typeof liveCheck === 'function') liveCheck();
  await IOUtils.writeUTF8(path, JSON.stringify(data), { permissions: 384, tmpPath: path + '.tmp' });
}

function queueSnapshotOp(fn) {
  snapshotWriteChain = snapshotWriteChain.then(fn, fn).catch(() => {});
  return snapshotWriteChain;
}

function flushSnapshotQueue() {
  return snapshotWriteChain;
}

function persistActiveSnapshot(forceTask) {
  if (appQuitting) return snapshotWriteChain;
  return queueSnapshotOp(async () => {
    if (appQuitting) return;
    if (typeof IOUtils === 'undefined' || typeof PathUtils === 'undefined') return;
    const mgr = getTaskManager();
    const task = forceTask !== undefined ? forceTask : (mgr ? mgr.getTask() : null);
    const T = M().tasks;
    const snap = T && task && T.isActive(task) ? T.serializeSnapshot(task) : null;
    const path = join(ACTIVE_TASK_FILE);
    if (!snap) {
      if (mgr && mgr.isActive()) return;
      await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
      return;
    }
    await write(path, snap);
  });
}

function clearTaskSnapshot(expectedTaskId = null) {
  if (appQuitting) return snapshotWriteChain;
  return queueSnapshotOp(async () => {
    if (appQuitting) return;
    if (typeof IOUtils === 'undefined' || typeof PathUtils === 'undefined') return;
    const mgr = getTaskManager();
    const cur = mgr ? mgr.getTask() : null;
    const T = M().tasks;
    if (cur && T && T.isActive(cur)) {
      return;
    }
    if (expectedTaskId && cur && cur.id !== expectedTaskId && T && cur.status === T.STATES.INTERRUPTED) {
      return;
    }
    await IOUtils.remove(join(ACTIVE_TASK_FILE), { ignoreAbsent: true }).catch(() => {});
  });
}

async function cleanupOrphanTempDirs() {
  const mgr = getTaskManager();
  if (mgr && mgr.isActive()) return 0;
  if (typeof IOUtils === 'undefined' || typeof PathUtils === 'undefined') return 0;
  if (typeof IOUtils.getChildren !== 'function') return 0;
  const dir = join();
  if (!await IOUtils.exists(dir)) return 0;
  let removed = 0;
  try {
    const children = await IOUtils.getChildren(dir);
    for (const child of children) {
      const base = String(child).split(/[\\/]/).pop() || '';
      if (/^job-(?:part-)?[A-Za-z0-9_-]+$/.test(base)) {
        await IOUtils.remove(child, { recursive: true, ignoreAbsent: true }).catch(() => {});
        removed++;
      }
    }
  } catch {}
  return removed;
}

async function probeInterruptedArtifacts(snapshot) {
  const digest = str(snapshot?.digest) ? snapshot.digest.trim() : '';
  const result = { hasPending: false, parts: [] };
  const action = str(snapshot?.action) ? snapshot.action.trim() : '';
  if (
    snapshot?.cacheEnabled === false ||
    action === 'relayout' ||
    action.startsWith('partial:')
  ) {
    return result;
  }
  if (!digest || typeof IOUtils === 'undefined' || typeof PathUtils === 'undefined') {
    return result;
  }

  const pendingPath = join(digest + '.pending');
  if (await IOUtils.exists(pendingPath)) {
    try {
      const rec = await read(pendingPath);
      if (rec && rec.digest === digest && rec.raw != null) {
        result.hasPending = true;
      }
    } catch {}
  }

  const ranges = Array.isArray(snapshot.ranges) ? snapshot.ranges : [];
  if (ranges.length > 0) {
    for (const r of ranges) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const a = Number(r[0]), b = Number(r[1]);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b <= a) continue;
      const partPath = join(digest + '-' + a + '-' + b + '.part');
      let isValid = false;
      if (await IOUtils.exists(partPath)) {
        try {
          const rows = await read(partPath);
          isValid = validBatch(rows, a, b);
        } catch {
          isValid = false;
        }
      }
      result.parts.push({ a, b, pages: b - a, valid: isValid });
    }
  } else if (typeof IOUtils.getChildren === 'function') {
    const dir = join();
    if (await IOUtils.exists(dir)) {
      try {
        const children = await IOUtils.getChildren(dir);
        const prefix = digest + '-';
        const found = [];
        for (const child of children) {
          const base = String(child).split(/[\\/]/).pop() || '';
          if (!base.startsWith(prefix) || !base.endsWith('.part')) continue;
          const rest = base.slice(prefix.length, -'.part'.length);
          const m = rest.match(/^(\d+)-(\d+)$/);
          if (!m) continue;
          const a = Number(m[1]), b = Number(m[2]);
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b <= a) continue;
          let isValid = false;
          try {
            const rows = await read(child);
            isValid = validBatch(rows, a, b);
          } catch {
            isValid = false;
          }
          found.push({ a, b, pages: b - a, valid: isValid });
        }
        found.sort((x, y) => x.a - y.a || x.b - y.b);
        result.parts.push(...found);
      } catch {}
    }
  }

  return result;
}

async function recoverInterruptedTask(customMgr) {
  const mgr = customMgr || getTaskManager();
  if (!mgr || !M().tasks) return null;
  if (mgr.isActive()) return null;
  if (typeof IOUtils === 'undefined' || typeof PathUtils === 'undefined') return null;

  await cleanupOrphanTempDirs();

  const snapPath = join(ACTIVE_TASK_FILE);
  if (!await IOUtils.exists(snapPath)) return null;

  let snapshot;
  try {
    snapshot = await read(snapPath);
  } catch {
    await IOUtils.remove(snapPath, { ignoreAbsent: true }).catch(() => {});
    return null;
  }

  if (!snapshot || typeof snapshot !== 'object' || !M().tasks.isActiveStatus(snapshot.status)) {
    await IOUtils.remove(snapPath, { ignoreAbsent: true }).catch(() => {});
    return null;
  }

  const probe = await probeInterruptedArtifacts(snapshot);
  return mgr.restoreInterrupted(snapshot, probe);
}
const hash = async value => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value)),
  v => v.toString(16).padStart(2, '0')
).join('');

function metaOf(item) {
  return JSON.stringify({ title: item.getField('title'), abstract: item.getField('abstractNote') });
}

async function digestOf(item, pdf, cfg, fingerprint, meta) {
  const m = meta !== undefined ? meta : metaOf(item);
  const pr = M().prompts;
  const pa = M().parse;
  return hash(JSON.stringify([
    pa.CACHE_VERSION,
    item.libraryID,
    item.key,
    cfg.full && pdf ? pdf.key : null,
    fingerprint,
    m,
    cfg.review,
    cfg.model,
    cfg.provider,
    cfg.prompt,
    cfg.temp,
    cfg.settings['思考模式'],
    cfg.paperType,
    pr.safe,
    pr.shape,
  ]));
}

function indexKeyOf(item, pdf, review) {
  return `${item.libraryID}:${item.key}:${pdf?.key || ''}:${review ? 1 : 0}`;
}

async function readIndex() {
  try {
    const p = join('index.json');
    if (!await IOUtils.exists(p)) return {};
    const data = await read(p);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

async function updateIndex(item, pdf, review, entry) {
  try {
    const idx = await readIndex();
    idx[indexKeyOf(item, pdf, review)] = {
      digest: entry.digest,
      fingerprint: entry.fingerprint || '',
      updatedAt: entry.updatedAt || new Date().toISOString(),
      model: entry.model || '',
      provider: entry.provider || '',
      cacheVersion: M().parse.CACHE_VERSION,
    };
    await write(join('index.json'), idx);
  } catch {
    // Best-effort index maintenance; never breaks main flow.
  }
}

function stripClipsForDisk(record) {
  if (!record || typeof record !== 'object') return record;
  const copy = JSON.parse(JSON.stringify(record));
  if (Array.isArray(copy.result?.visuals)) {
    for (const v of copy.result.visuals) {
      if (v && typeof v === 'object' && Object.hasOwn(v, 'clip')) {
        delete v.clip;
      }
    }
  }
  delete copy.fromCache;
  delete copy.offlineRelayout;
  return copy;
}

async function findLocalCache(item, pdf, cfg, fingerprint, meta) {
  const pa = M().parse;
  const m = meta !== undefined ? meta : metaOf(item);
  const digest = await digestOf(item, pdf, cfg, fingerprint, m);
  const exactFile = join(digest + '.json');

  // 1. Exact digest match
  if (await IOUtils.exists(exactFile)) {
    try {
      const prior = await read(exactFile);
      if (prior?.digest === digest && valid(prior.result) && (!cfg.full || prior.count > 0)) {
        return { record: pa.upgradeCacheRecord(prior), source: 'exact', exact: true };
      }
    } catch {}
  }

  // 2. Pending recovery file
  const pendingFile = join(digest + '.pending');
  if (await IOUtils.exists(pendingFile)) {
    try {
      const rec = await read(pendingFile);
      if (rec && rec.digest === digest && rec.raw != null) {
        const pageTexts = Array.isArray(rec.pageTexts) ? rec.pageTexts : [];
        const res = clean(rec.raw, pageTexts);
        if (valid(res) && (!cfg.full || (rec.count || pageTexts.length) > 0)) {
          const built = {
            cacheVersion: pa.CACHE_VERSION,
            promptVersion: cfg.promptVersion,
            digest,
            model: cfg.model,
            provider: cfg.provider,
            itemKey: item.key,
            pdfKey: cfg.full && pdf ? pdf.key : null,
            review: cfg.review,
            parts: rec.parts || 1,
            count: rec.count || pageTexts.length || 0,
            quality: '',
            result: res,
            usage: Array.isArray(rec.usage) ? rec.usage : [],
            fingerprint: fingerprint || '',
            pageTexts,
            updatedAt: new Date().toISOString(),
          };
          return { record: pa.upgradeCacheRecord(built), source: 'pending', exact: true };
        }
      }
    } catch {}
  }

  // 3. Index lookup (survives prompt/settings/toggle upgrades)
  const idx = await readIndex();
  const entry = idx[indexKeyOf(item, pdf, cfg.review)]
    || (!cfg.full && pdf ? idx[indexKeyOf(item, null, cfg.review)] : null);
  if (entry?.digest) {
    const idxFile = join(entry.digest + '.json');
    if (await IOUtils.exists(idxFile)) {
      try {
        const prior = await read(idxFile);
        const fpOk = !cfg.full || !fingerprint || !prior?.fingerprint || prior.fingerprint === fingerprint;
        const entryFpOk = !cfg.full || !fingerprint || !entry.fingerprint || entry.fingerprint === fingerprint;
        if (prior && valid(prior.result) && (!cfg.full || prior.count > 0) && fpOk && entryFpOk) {
          return { record: pa.upgradeCacheRecord(prior), source: 'index', exact: false };
        }
      } catch {}
    }
  }

  return null;
}

function credentials(provider) {
  const map = providers || M().prompts.providers;
  const host = new URL(map[provider]).origin;
  const get = (realm, user) => Services.logins.findLogins(host, null, realm).find(x => x.username === user);
  const saved = get('PaperGuide', provider);
  return {
    host,
    saved,
    legacy: !saved && provider === 'DeepSeek' ? get('Better Notes · PaperNote DeepSeek', 'PaperNote') : null,
  };
}

async function editKey(w, provider) {
  const { host, saved } = credentials(provider);
  const input = { value: '' };
  if (!Services.prompt.promptPassword(w, 'PaperGuide · ' + provider, '输入插件专用 API Key。仅保存在本机登录管理器，不更改原模板密钥，不联网。', input, null, { value: false })) return;
  const key = input.value.trim();
  if (!key || /\s/.test(key)) throw Error('密钥为空或含空格，未保存。');
  const login = Components.classes['@mozilla.org/login-manager/loginInfo;1'].createInstance(Components.interfaces.nsILoginInfo);
  login.init(host, null, 'PaperGuide', provider, key, '', '');
  if (saved) Services.logins.modifyLogin(saved, login);
  else await Services.logins.addLoginAsync(login);
}

async function request(cfg, key, system, content, usage, reqOpts = {}) {
  const token = reqOpts && reqOpts.token ? reqOpts.token : null;
  if (appQuitting) throw makeQuittingError();
  if (token?.cancelled) throw makeCancelledError(token.reason);

  const map = providers || M().prompts.providers;
  const timeoutMs = (reqOpts && Number(reqOpts.timeoutMs) > 0)
    ? Math.floor(Number(reqOpts.timeoutMs))
    : REQUEST_TIMEOUT_MS;
  const payload = {
    model: cfg.model,
    stream: false,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content }],
  };
  if (cfg.provider === 'DeepSeek') {
    Object.assign(payload, {
      temperature: cfg.temp,
      thinking: { type: cfg.settings['思考模式'] === '开启' ? 'enabled' : 'disabled' },
      max_tokens: 15000,
    });
  }
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length > 46 * 1048576) {
    throw Error('请求过大，已在发送前停止。');
  }

  let activeCanceller = null;
  let unregisterAbort = null;
  const cleanupAbort = () => {
    if (unregisterAbort) {
      try { unregisterAbort(); } catch {}
      unregisterAbort = null;
    }
    if (activeCanceller) {
      inFlightCancellers.delete(activeCanceller);
      activeCanceller = null;
    }
  };

  let res;
  try {
    res = await Zotero.HTTP.request('POST', map[cfg.provider], {
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body,
      logBodyLength: 0,
      timeout: timeoutMs,
      errorDelayMax: 0,
      errorDelayIntervals: [],
      noRetryOnThrottle: true,
      followRedirects: false,
      debug: false,
      cancellerReceiver: fn => {
        if (typeof fn !== 'function') return;
        activeCanceller = fn;
        inFlightCancellers.add(fn);
        if (token && typeof token.setAbortHook === 'function') {
          unregisterAbort = token.setAbortHook('http', () => {
            try { fn(); } catch {}
          });
        }
        if (appQuitting || token?.cancelled) {
          try { fn(); } catch {}
        }
      },
    });
  } catch (e) {
    cleanupAbort();
    if (appQuitting) throw makeQuittingError();
    const isZoteroCancelled =
      (typeof Zotero !== 'undefined' && Zotero.HTTP?.CancelledException && e instanceof Zotero.HTTP.CancelledException) ||
      e?.name === 'CancelledException';
    if (isZoteroCancelled || token?.cancelled) {
      throw makeCancelledError(token?.reason || '任务已取消');
    }
    const isZoteroTimeout =
      (typeof Zotero !== 'undefined' && Zotero.HTTP?.TimeoutException && e instanceof Zotero.HTTP.TimeoutException) ||
      e?.name === 'TimeoutException';
    if (isZoteroTimeout) {
      const capLabel = M().tasks ? M().tasks.formatDuration(timeoutMs) : Math.round(timeoutMs / 1000) + ' 秒';
      throw makeTimeoutError('等待服务端响应超时（上限 ' + capLabel + '），远端状态未知，可能已计费，未自动重试。');
    }
    const code = e.status || e.xmlhttp?.status;
    const detail = code
      ? 'HTTP ' + code + ' · ' + ({
          401: '密钥无效',
          402: '请检查余额',
          403: '权限受限',
          413: '请求过大',
          429: '额度或速率受限',
          400: '模型或图像参数不兼容',
        }[code] || '请求失败')
      : '网络中断或超时，远端状态未知';
    throw Error(detail + '。可能已计费，未自动重试。');
  } finally {
    cleanupAbort();
  }

  if (appQuitting) throw makeQuittingError();
  if (token?.cancelled) throw makeCancelledError(token.reason);

  try {
    const packet = JSON.parse(res.responseText), c = packet.choices[0];
    usage.push(Number(packet.usage?.total_tokens) || null);
    if (c.finish_reason !== 'stop' || !c.message.content) throw Error();
    return unpack(c.message.content);
  } catch {
    throw Error('模型返回为空、截断或 JSON 无效。可能已计费，未重试。');
  }
}

function policy(item) {
  if (item.libraryID !== Zotero.Libraries?.userLibraryID || item.getTags().some(t => /^(#?confidential|#?保密|#?涉密)$/i.test(t.tag.trim()))) {
    throw Error('群组库或保密条目仅允许本地建卡。');
  }
}

async function targetFile(pdf) {
  if (!pdf) return null;
  const path = await pdf.getFilePathAsync();
  if (!path || !await IOUtils.exists(path)) throw Error('请先下载 PDF 正文，或选择仅本地建卡。');
  return await hash(await IOUtils.read(path));
}

function guard(item, pdf) {
  const parent = Zotero.Items.get(item.id);
  if (!parent?.isRegularItem() || parent.deleted || parent.key !== item.key || !Zotero.Libraries.get(parent.libraryID)?.editable) {
    throw Error('父条目不可用或无编辑权限。');
  }
  if (pdf) {
    const a = Zotero.Items.get(pdf.id);
    if (!a || a.deleted || a.parentID !== parent.id || a.libraryID !== parent.libraryID || !a.isPDFAttachment()) {
      throw Error('附件已移动或不可用。请重新选择。');
    }
  }
}

function base64ToBytes(b64) {
  const cleaned = String(b64 || '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }
  throw Error('Base64 decoder unavailable');
}

async function save(item, pdf, html) {
  guard(item, pdf);
  const prepared = M().render.prepareNoteForZotero(html);
  const DATA_IMG_RE = /<img\b[^>]*\bsrc=["']data:(image\/[a-z0-9.+-]+);base64,([^"']+)["'][^>]*>/gi;
  const hasDataImgs = DATA_IMG_RE.test(prepared);
  DATA_IMG_RE.lastIndex = 0;

  if (!hasDataImgs || typeof Zotero.Attachments?.importEmbeddedImage !== 'function') {
    const note = new Zotero.Item('note');
    note.libraryID = item.libraryID;
    note.parentID = item.id;
    note.setNote(prepared);
    await note.saveTx();
    return note;
  }

  // Step 1: create note first so note.id is available for embedded image attachments.
  const note = new Zotero.Item('note');
  note.libraryID = item.libraryID;
  note.parentID = item.id;
  note.setNote(prepared.replace(DATA_IMG_RE, ''));
  await note.saveTx();

  // Step 2: import each data-URI image as a native Zotero embedded image attachment.
  DATA_IMG_RE.lastIndex = 0;
  let finalHtml = '';
  let lastIndex = 0;
  let match;
  while ((match = DATA_IMG_RE.exec(prepared)) !== null) {
    finalHtml += prepared.slice(lastIndex, match.index);
    const [fullTag, mime, b64] = match;
    try {
      const bytes = base64ToBytes(b64);
      const blob = new Blob([bytes], { type: mime });
      const att = await Zotero.Attachments.importEmbeddedImage({ blob, parentItemID: note.id });
      if (!att || !str(att.key)) throw Error('missing attachment key');
      const cleanedTag = fullTag
        .replace(/\s+data-attachment-key=["'][^"']*["']/gi, '')
        .replace(/\bsrc=["']data:image\/[a-z0-9.+-]+;base64,[^"']+["']/i, 'data-attachment-key="' + att.key + '"');
      finalHtml += cleanedTag;
    } catch {
      finalHtml += '<em>（原图裁片附加失败，已保留文字说明）</em>';
    }
    lastIndex = match.index + fullTag.length;
  }
  finalHtml += prepared.slice(lastIndex);

  // Step 3: update note HTML with attachment-key references.
  note.setNote(finalHtml);
  await note.saveTx();
  return note;
}

async function offlineRelayout(w, item, pdf, cfg, status, taskCtx = null) {
  guard(item, pdf);
  const live = () => checkLive(w, taskCtx);
  live();
  const report = typeof status === 'function' ? status : () => {};
  taskSetPhase(taskCtx, 'cache', '正在查找本地缓存（离线重排，不联网）…');
  report('正在查找本地缓存（离线重排，不联网）…');
  const meta = metaOf(item);
  const fingerprint = cfg.full && pdf ? await targetFile(pdf) : '';
  live();
  const found = await findLocalCache(item, pdf, cfg, fingerprint, meta);
  live();
  if (!found || !found.record) {
    throw Error('未找到可离线重排的本地缓存（未联网）。请先生成一次导读，或检查是否更换了 PDF。');
  }

  let record = found.record;
  let missingAnchors = 0;

  if (cfg.full && pdf) {
    let texts = Array.isArray(record.pageTexts) && record.pageTexts.length > 0 ? record.pageTexts : [];
    if (!texts.length) {
      try {
        report('正在本地读取 PDF 文字层以重验页码锚点（未联网）…');
        texts = await extractPageTexts(pdf, fingerprint, 0, report, taskCtx);
      } catch (e) {
        if (isCancelledError(e) || isQuittingError(e)) throw e;
        texts = [];
      }
    }
    live();
    if (texts.length > 0 && (!record.count || record.count === texts.length)) {
      taskSetPhase(taskCtx, 'parse', '正在离线重验页码锚点…');
      const rev = M().anchors.reverifyRecord(record, texts);
      record = rev.record;
      missingAnchors = rev.missingAnchors;
      if (!record.count) record.count = texts.length;
      if (!Array.isArray(record.pageTexts) || !record.pageTexts.length) record.pageTexts = texts;
      if (missingAnchors > 0) {
        const notice = '旧缓存缺少 ' + missingAnchors + ' 条原始定位短引，无法离线重验页码（未凭空补链）。';
        record.quality = record.quality
          ? (record.quality.includes(notice) ? record.quality : record.quality + ' ' + notice)
          : notice;
      }
    }
  }

  live();
  if (cfg.embedCrops && cfg.full && pdf) {
    await cropVisuals(pdf, record.result, cfg.settings, report, taskCtx);
  }
  live();

  record = {
    ...record,
    offlineRelayout: true,
    reverifiedAt: new Date().toISOString(),
  };

  report(
    '已离线重排本地缓存 · 0 次请求 · 未联网' +
    (missingAnchors ? '（旧缓存缺 ' + missingAnchors + ' 条原短引）' : '')
  );
  return record;
}

async function readPdfBatches(w, pdf, fingerprint, status, tmp, taskCtx = null) {
  const live = () => checkLive(w, taskCtx);
  live();
  await IOUtils.makeDirectory(join(), { permissions: 448, ignoreExisting: true });
  await IOUtils.makeDirectory(tmp, { permissions: 448 });
  taskSetPhase(taskCtx, 'extract', '正在打开本地 PDF…');
  status('正在打开本地 PDF…');
  const src = await documentOf(pdf);
  live();
  const data = await src.doc.getData();
  if (await hash(data.wrappedJSObject || data) !== fingerprint) {
    throw Error('阅读器正在使用另一个 PDF 版本，请关闭旧标签再重试。');
  }
  const perm = await src.doc.getPermissions();
  if (perm !== null && !Array.from(perm).includes(16)) {
    throw Error('PDF 不允许复制，已停止。');
  }
  const count = src.doc.numPages;
  if (!Number.isSafeInteger(count) || count < 1) throw Error('页数无效。');

  const texts = [], ranges = [], sparse = [];
  let start = 0, size = 0, chars = 0;
  const part = () => {
    if (start < texts.length) ranges.push([start, texts.length]);
    start = texts.length;
    size = chars = 0;
  };
  for (let i = 1; i <= count; i++) {
    live();
    taskSetPageProgress(taskCtx, i, count, '提取正文与页图');
    status('本地解析正文和页图　' + i + ' / ' + count + ' 页');
    let d;
    try { d = await pageData(src, i); } catch {
      throw Error('第 ' + i + ' 页无法渲染，请重新打开原文。未发送。');
    }
    live();
    const bytes = d.image.length + new TextEncoder().encode(d.text).length;
    if (bytes > 32000000 || d.text.length > 180000) throw Error('第 ' + i + ' 页过大，未上传。');
    if (i - 1 - start >= 36 || size + bytes > 32000000 || chars + d.text.length > 180000) part();
    texts.push(d.text);
    size += bytes;
    chars += d.text.length;
    if (d.text.length < 60) sparse.push(i);
    live();
    await IOUtils.writeUTF8(PathUtils.join(tmp, i + '.jpg64'), d.image, { permissions: 384 });
  }
  part();
  live();
  if (fingerprint !== await targetFile(pdf)) {
    throw Error('处理期间 PDF 已变更。请重开阅读器再试。');
  }
  return { texts, ranges, sparse };
}

function buildBoundedTextPayload(meta, texts, footerText, maxChars = 160000) {
  const parts = [meta];
  if (Array.isArray(texts) && texts.length) {
    let used = meta.length + (footerText ? footerText.length : 0);
    const budget = Math.max(8000, maxChars - used);
    const totalLen = texts.reduce((acc, t) => acc + t.length + 16, 0);
    if (totalLen <= budget) {
      for (let i = 0; i < texts.length; i++) {
        parts.push('PDF page ' + (i + 1) + '\n' + texts[i]);
      }
    } else {
      const perPage = Math.max(400, Math.floor(budget / texts.length) - 24);
      for (let i = 0; i < texts.length; i++) {
        const t = texts[i];
        const clipped = t.length > perPage ? t.slice(0, perPage) + '…' : t;
        parts.push('PDF page ' + (i + 1) + '\n' + clipped);
      }
    }
  }
  if (footerText) parts.push(footerText);
  return parts.join('\n\n');
}

function getPromptParentWindow(w) {
  if (panel && !panel.closed) return panel;
  if (w && !w.closed) return w;
  if (typeof Zotero !== 'undefined' && typeof Zotero.getMainWindow === 'function') {
    return Zotero.getMainWindow();
  }
  return w || null;
}

async function analyzePartial(w, item, pdf, cfg, moduleName, baseRecord, status, transport = request, taskCtx = null) {
  if (!['translation', 'visuals', 'guide'].includes(moduleName)) {
    throw Error('不支持的局部刷新模块：' + String(moduleName));
  }
  guard(item, pdf);
  policy(item);

  const live = () => checkLive(w, taskCtx);
  live();
  const report = typeof status === 'function' ? status : () => {};
  const { model, provider, review, full, cache, settings } = cfg;
  const meta = metaOf(item);
  if (moduleName === 'visuals' && (!full || !pdf)) {
    throw Error('仅重析图表公式需要开启“全文图文”并选择正文 PDF。');
  }
  if (!full && !item.getField('abstractNote') && moduleName === 'translation') {
    throw Error('该条目没有摘要，请使用全文图文。');
  }

  taskSetPhase(taskCtx, 'cache', '检查本地基础缓存…');
  report('检查本地基础缓存…');
  const fingerprint = full && pdf ? await targetFile(pdf) : '';
  const digest = await digestOf(item, pdf, cfg, fingerprint, meta);
  taskUpdate(taskCtx, { digest }, true);
  live();

  let base = baseRecord?.result && valid(baseRecord.result) ? baseRecord : null;
  if (!base) {
    const found = await findLocalCache(item, pdf, cfg, fingerprint, meta);
    base = found?.record || null;
  }
  if (!base?.result) {
    throw Error('请先生成完整导读或载入本地缓存，再执行分模块刷新。');
  }

  const built = M().prompts.buildPartialPrompt(moduleName, cfg, base.result);
  const { system, user } = built;
  const usage = [];
  const tmp = moduleName === 'visuals'
    ? join('job-part-' + Zotero.Utilities.randomString(16))
    : null;

  try {
    let texts = Array.isArray(base.pageTexts) ? base.pageTexts.slice() : [];
    let ranges = [];
    let calls = 1;
    let scopeLabel = built.scopeLabel || '';
    let reuseLabel = built.reuseLabel || '';
    let textContent = '';

    if (moduleName === 'translation') {
      reuseLabel = reuseLabel || '导读定位、直观机制、阅读路线、图表公式、术语与思考问题';
      if (!item.getField('abstractNote') && full && pdf) {
        if (!texts.length) {
          try { texts = await extractPageTexts(pdf, fingerprint, 2, report, taskCtx); } catch (e) {
            if (isCancelledError(e) || isQuittingError(e)) throw e;
            texts = [];
          }
        }
        scopeLabel = scopeLabel || '题名与前 2 页正文文字（用于提取原文摘要）';
        textContent = buildBoundedTextPayload(meta, texts.slice(0, 2), user);
      } else {
        scopeLabel = scopeLabel || '仅题名与摘要（不上传正文 PDF）';
        textContent = meta + '\n\n' + user;
      }
      calls = 1;
    } else if (moduleName === 'guide') {
      reuseLabel = reuseLabel || '题名摘要译文与重点图表公式';
      if (full && pdf && !texts.length) {
        report('正在本地读取 PDF 文字层（用于导读刷新）…');
        texts = await extractPageTexts(pdf, fingerprint, 0, report, taskCtx);
      }
      scopeLabel = scopeLabel || (
        full && texts.length
          ? '题名、摘要、' + texts.length + ' 页正文文字层与已有图表目录'
          : '仅题名与摘要'
      );
      textContent = buildBoundedTextPayload(meta, full ? texts : [], user);
      calls = 1;
    } else {
      // moduleName === 'visuals'
      reuseLabel = reuseLabel || '题名摘要译文、定位、直观机制、阅读路线、术语与思考问题';
      const batchInfo = await readPdfBatches(w, pdf, fingerprint, report, tmp, taskCtx);
      texts = batchInfo.texts;
      ranges = batchInfo.ranges;
      const multi = ranges.length > 1;
      calls = multi ? ranges.length + 1 : 1;
      scopeLabel = scopeLabel || (
        texts.length + ' 页正文与页面图像' + (multi ? '（分 ' + ranges.length + ' 批提取图表公式后综合）' : '')
      );
    }

    live();
    const retryPlan = M().tasks?.buildRetryPlan({
      action: 'partial:' + moduleName,
      full,
      hasPending: false,
      totalParts: ranges.length,
      reusableParts: 0,
      totalPages: texts.length,
      reusablePages: 0,
      fallbackCalls: calls,
    }) || null;
    taskUpdate(taskCtx, {
      digest,
      ranges,
      totalParts: ranges.length,
      totalPages: texts.length,
      retryPlan,
    }, true);

    const confirmText =
      '《' + item.getField('title') + '》\n\n' +
      provider + ' API  ·  ' + model + '  ·  ' + calls + ' 次请求，按量计费\n' +
      '读取范围：' + scopeLabel + '\n' +
      '复用本地模块：' + reuseLabel + '\n' +
      '不会发送 Zotero 笔记或批注。失败不会覆盖当前可用结果。\n\n确认发送？';
    taskSetPhase(taskCtx, 'confirm', '等待确认 · ' + scopeLabel);
    report('等待确认 · ' + scopeLabel);

    let key = '';
    if (typeof taskCtx?.confirmFn === 'function') {
      const ok = await taskCtx.confirmFn({ title: 'PaperGuide · 确认局部刷新', message: confirmText, calls, scope: scopeLabel });
      if (!ok) return null;
      live();
    } else if (transport === request) {
      const pWin = getPromptParentWindow(w);
      if (pWin && !pWin.closed && typeof pWin.focus === 'function') pWin.focus();
      const creds = credentials(provider);
      if (!creds.saved && !creds.legacy) {
        throw Error('请点击阅读设置，先保存 ' + provider + ' API Key。');
      }
      if (!Services.prompt.confirm(
        pWin,
        'PaperGuide · 确认局部刷新',
        confirmText + (creds.legacy ? '\n将使用原模板已保存的 DeepSeek 凭据。' : '')
      )) {
        return null;
      }
      live();
      key = (creds.saved || creds.legacy).password;
    }

    let attempts = 0;
    const ask = async (sys, content) => {
      live();
      guard(item, pdf);
      policy(item);
      const reqNum = ++attempts;
      const reqMsg = '等待服务端响应（局部刷新） · 请求 ' + reqNum + ' / ' + calls;
      taskBeginRequest(taskCtx, reqNum, calls, REQUEST_TIMEOUT_MS, reqMsg);
      report(reqMsg + '（单次超时上限 6 分）');
      const reqOpts = taskCtx?.token ? { token: taskCtx.token, timeoutMs: REQUEST_TIMEOUT_MS } : {};
      const resp = await transport(cfg, key, sys, content, usage, reqOpts);
      live();
      return resp;
    };

    let raw;
    if (moduleName === 'visuals') {
      const multi = ranges.length > 1;
      if (!multi) {
        const [a, b] = ranges[0];
        const blocks = [{ type: 'text', text: meta }];
        for (let n = a + 1; n <= b; n++) {
          live();
          const url = await IOUtils.readUTF8(PathUtils.join(tmp, n + '.jpg64'));
          blocks.push(
            { type: 'text', text: 'PDF page ' + n + '\n' + texts[n - 1] },
            { type: 'image_url', image_url: { url, ...(provider === 'Gemini' ? {} : { detail: 'high' }) } }
          );
        }
        blocks.push({ type: 'text', text: user });
        raw = await ask(system, blocks);
      } else {
        const pieces = [];
        for (const [a, b] of ranges) {
          live();
          const blocks = [{ type: 'text', text: meta }];
          for (let n = a + 1; n <= b; n++) {
            live();
            const url = await IOUtils.readUTF8(PathUtils.join(tmp, n + '.jpg64'));
            blocks.push(
              { type: 'text', text: 'PDF page ' + n + '\n' + texts[n - 1] },
              { type: 'image_url', image_url: { url, ...(provider === 'Gemini' ? {} : { detail: 'high' }) } }
            );
          }
          const batchSys = M().prompts.safe + '\n本批只提取每页的关键图、表、公式、定量数值、反例及原文短引/坐标框，返回 {"notes":[{"page":1,"evidence":"..."}]}，每页一项。';
          const resp = await ask(batchSys, blocks);
          live();
          if (!validBatch(resp?.notes, a, b)) {
            throw Error('批次图表公式证据缺页，已停止。当前可用结果未被覆盖。');
          }
          pieces.push(...resp.notes);
        }
        raw = await ask(system, JSON.stringify({ meta, user, pageNotes: pieces.sort((x, y) => x.page - y.page) }));
      }
    } else {
      raw = await ask(system, textContent);
    }

    live();
    taskSetPhase(taskCtx, 'parse', '正在合并局部刷新结果并核对锚点…');
    // Merge without mutating baseRecord or disk cache if merging fails.
    const mergedResult = M().parse.mergePartialResult(
      base.result,
      moduleName,
      raw,
      texts,
      M().anchors.verify
    );
    live();

    const now = new Date().toISOString();
    const prevModules =
      base.modules && typeof base.modules === 'object' && !Array.isArray(base.modules)
        ? base.modules
        : {};
    const nextRecord = {
      ...base,
      cacheVersion: M().parse.CACHE_VERSION,
      promptVersion: cfg.promptVersion,
      digest,
      model,
      provider,
      itemKey: item.key,
      pdfKey: full && pdf ? pdf.key : (base.pdfKey || null),
      review,
      count: texts.length || base.count || 0,
      result: mergedResult,
      usage,
      fingerprint: fingerprint || base.fingerprint || '',
      pageTexts: texts.length ? texts : (Array.isArray(base.pageTexts) ? base.pageTexts : []),
      updatedAt: now,
      modules: {
        ...prevModules,
        [moduleName]: { model, provider, updatedAt: now },
      },
    };
    delete nextRecord.fromCache;
    delete nextRecord.offlineRelayout;

    live();
    if (cache) {
      try {
        await write(join(digest + '.json'), stripClipsForDisk(nextRecord), live);
        live();
        await updateIndex(item, pdf, review, nextRecord);
      } catch (err) {
        if (isCancelledError(err) || isQuittingError(err)) throw err;
        nextRecord.quality = (nextRecord.quality ? nextRecord.quality + ' ' : '') + '本地缓存保存失败。';
      }
    }

    live();
    if (cfg.embedCrops && full && pdf) {
      await cropVisuals(pdf, nextRecord.result, settings, report, taskCtx);
    }
    live();

    const modLabel = { translation: '题名摘要译文', visuals: '重点图表公式', guide: '导读与路线' }[moduleName];
    const tokenText = usage.length === calls && usage.every(Boolean)
      ? ' · 本次 ' + usage.reduce((a, b) => a + b, 0) + ' tokens'
      : ' · 用量未知';
    report('局部刷新完成（' + modLabel + '） · ' + calls + ' 次请求' + tokenText);
    return nextRecord;
  } finally {
    if (tmp) await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true }).catch(() => {});
  }
}

async function analyze(w, item, pdf, cfg, fresh, status, transport = request, taskCtx = null) {
  guard(item, pdf);
  policy(item);
  const live = () => checkLive(w, taskCtx);
  live();
  const report = typeof status === 'function' ? status : () => {};
  const { model, provider, review, full, cache, prompt, settings } = cfg;
  const meta = metaOf(item);
  if (!full && !item.getField('abstractNote')) throw Error('该条目没有摘要，请使用全文图文。');
  if (full && !pdf) throw Error('未找到 PDF 正文。可先仅本地建卡。');

  taskSetPhase(taskCtx, 'cache', '检查原文版本与本地缓存…');
  report('检查原文版本与本地缓存…');
  const fingerprint = full ? await targetFile(pdf) : '';
  const digest = await digestOf(item, pdf, cfg, fingerprint, meta);
  taskUpdate(taskCtx, { digest }, true);
  const file = join(digest + '.json'), recovery = join(digest + '.pending');
  live();

  const preferPending = Boolean(taskCtx?.preferPending);
  if (!fresh && !preferPending && cache && await IOUtils.exists(file)) {
    let prior;
    try { prior = await read(file); } catch {}
    if (prior?.digest === digest && valid(prior.result) && (!full || prior.count > 0)) {
      const upgraded = M().parse.upgradeCacheRecord(prior);
      live();
      if (cfg.embedCrops && full && pdf) {
        await cropVisuals(pdf, upgraded.result, settings, report, taskCtx);
      }
      live();
      report('已载入本地导读 · 未联网');
      return { ...upgraded, fromCache: true };
    }
    throw Error('旧缓存不完整。可点重新生成，确认前不联网。');
  }

  const usage = [];
  const tmp = join('job-' + Zotero.Utilities.randomString(16));
  let texts = [], ranges = [], sparse = [];
  try {
    if (full) {
      const batchInfo = await readPdfBatches(w, pdf, fingerprint, report, tmp, taskCtx);
      texts = batchInfo.texts;
      ranges = batchInfo.ranges;
      sparse = batchInfo.sparse;
    }
    live();

    const multi = ranges.length > 1;
    let recovered = null;
    if (cache && !fresh && await IOUtils.exists(recovery)) {
      recovered = await read(recovery);
      if (recovered.digest !== digest || recovered.count !== texts.length) {
        throw Error('待恢复结果与本次文档不一致。');
      }
    }

    const canReuseParts = multi && cache && (!fresh || Boolean(taskCtx?.reuseParts));
    const pieces = [], pending = [];
    for (const [a, b] of ranges) {
      const checkpoint = join(digest + '-' + a + '-' + b + '.part');
      const done = canReuseParts && await IOUtils.exists(checkpoint) ? await read(checkpoint) : null;
      if (validBatch(done, a, b)) pieces.push(...done);
      else pending.push({ a, b, checkpoint });
    }

    const calls = recovered ? 0 : (pending.length + Number(multi || !full));
    const reusablePartsInit = Math.max(0, ranges.length - pending.length);
    const retryPlan = M().tasks?.buildRetryPlan({
      action: taskCtx?.action || (fresh ? 'fresh' : (review ? 'review' : 'paper')),
      full,
      hasPending: Boolean(recovered),
      totalParts: ranges.length,
      reusableParts: reusablePartsInit,
      totalPages: texts.length,
      reusablePages: pieces.length,
      fallbackCalls: calls,
    }) || null;
    taskUpdate(taskCtx, {
      digest,
      ranges,
      totalParts: ranges.length,
      totalPages: texts.length,
      retryPlan,
    }, true);

    live();
    const scopeLine = full
      ? texts.length + ' 页正文及页面图像' + (multi ? '（分批阅读后汇总）' : '')
      : '仅题名与摘要';
    const reuseLine = pieces.length > 0
      ? '已复用本地 ' + reusablePartsInit + ' / ' + ranges.length + ' 批（' + pieces.length + ' 页）'
      : '无（全新生成）';
    const confirmText =
      '《' + item.getField('title') + '》\n\n' +
      provider + ' API  ·  ' + model + '  ·  ' + calls + ' 次请求，按量计费\n' +
      '读取范围：' + scopeLine + '\n' +
      '复用项：' + reuseLine + '\n' +
      '包含题名、摘要和你的提示词。不会发送 Zotero 笔记或批注。已经印在正文里的笔迹也可能被发送。失败不会覆盖当前可用结果。\n\n确认发送并生成预览？';
    if (!recovered) {
      taskSetPhase(taskCtx, 'confirm', '等待确认 · ' + scopeLine);
      report('等待确认 · ' + scopeLine);
    }

    let key = '';
    if (!recovered && typeof taskCtx?.confirmFn === 'function') {
      const ok = await taskCtx.confirmFn({ title: 'PaperGuide · 确认发送', message: confirmText, calls, scope: scopeLine });
      if (!ok) return null;
      live();
    } else if (!recovered && transport === request) {
      const pWin = getPromptParentWindow(w);
      if (pWin && !pWin.closed && typeof pWin.focus === 'function') pWin.focus();
      const creds = credentials(provider);
      if (!creds.saved && !creds.legacy) {
        throw Error('请点击阅读设置，先保存 ' + provider + ' API Key。');
      }
      if (!Services.prompt.confirm(
        pWin,
        'PaperGuide · 确认发送',
        confirmText + (creds.legacy ? '\n将使用原模板已保存的 DeepSeek 凭据。' : '')
      )) {
        return null;
      }
      live();
      key = (creds.saved || creds.legacy).password;
    }

    const instructions = M().prompts.buildInstructions(cfg);
    let raw, attempts = 0;
    const ask = async (sys, content) => {
      live();
      guard(item, pdf);
      policy(item);
      const reqNum = ++attempts;
      const reqMsg = '等待服务端响应 · 请求 ' + reqNum + ' / ' + calls;
      taskBeginRequest(taskCtx, reqNum, calls, REQUEST_TIMEOUT_MS, reqMsg);
      report(reqMsg + '（单次超时上限 6 分）');
      const reqOpts = taskCtx?.token ? { token: taskCtx.token, timeoutMs: REQUEST_TIMEOUT_MS } : {};
      const resp = await transport(cfg, key, sys, content, usage, reqOpts);
      live();
      return resp;
    };

    if (recovered) {
      raw = recovered.raw;
      usage.push(...(Array.isArray(recovered.usage) ? recovered.usage : []));
    } else {
      let completedPartsCount = reusablePartsInit;
      for (const { a, b, checkpoint } of pending) {
        live();
        const blocks = [{ type: 'text', text: meta }];
        for (let n = a + 1; n <= b; n++) {
          live();
          const url = await IOUtils.readUTF8(PathUtils.join(tmp, n + '.jpg64'));
          blocks.push(
            { type: 'text', text: 'PDF page ' + n + '\n' + texts[n - 1] },
            { type: 'image_url', image_url: { url, ...(provider === 'Gemini' ? {} : { detail: 'high' }) } }
          );
        }
        if (!multi) {
          blocks.push({ type: 'text', text: '论文资料结束。现在生成完整中文阅读导引。' + M().prompts.shape });
          raw = await ask(instructions, blocks);
        } else {
          const batchSys = M().prompts.safe + '\n' + prompt + '\n本批只返回 {"notes":[{"page":1,"evidence":"本页章节、图表、公式、论据、反例和术语。保留用于定位的原文短引，含摘要的页面保留完整摘要。"}]}，每页一项。';
          const response = await ask(batchSys, blocks);
          live();
          if (!validBatch(response?.notes, a, b)) {
            throw Error('批次证据缺页，已停止。再次生成可复用成功批次。');
          }
          if (cache) {
            live();
            await write(checkpoint, response.notes, live);
          }
          pieces.push(...response.notes);
          completedPartsCount += 1;
          if (taskCtx && M().tasks) {
            taskUpdate(taskCtx, {
              retryPlan: M().tasks.buildRetryPlan({
                action: taskCtx.action || (fresh ? 'fresh' : (review ? 'review' : 'paper')),
                full,
                hasPending: false,
                totalParts: ranges.length,
                reusableParts: cache ? Math.min(ranges.length, completedPartsCount) : 0,
                totalPages: texts.length,
                reusablePages: cache ? pieces.length : 0,
              }),
            }, true);
          }
        }
      }
      if (multi) {
        raw = await ask(instructions, JSON.stringify({ meta, pageNotes: pieces.sort((x, y) => x.page - y.page) }));
      }
      if (!full) {
        raw = await ask(instructions, meta);
      }
    }

    live();
    taskSetPhase(taskCtx, 'parse', '正在解析返回并核对页码锚点…');
    let result;
    try {
      result = clean(raw, texts);
    } catch (e) {
      live();
      let saved = false;
      if (cache) {
        try {
          await write(recovery, { digest, raw, count: texts.length, usage, pageTexts: texts, parts: ranges.length }, live);
          saved = true;
        } catch (writeErr) {
          if (isCancelledError(writeErr) || isQuittingError(writeErr)) throw writeErr;
        }
      }
      throw Error(e.message + (saved ? ' 已在本机保留返回内容，可离线修复。' : ' 未保存返回内容。') + ' 请勿反复提交。');
    }

    live();
    const gaps = missing(result, JSON.parse(meta), full);
    let quality = sparse.length ? '第 ' + sparse.join('、') + ' 页文字层很少，主要依据图像。' : '';
    if (gaps.length) quality += (quality ? ' ' : '') + '本次未返回完整的' + gaps.join('、') + '，已保留其他内容。';

    const now = new Date().toISOString();
    const record = {
      cacheVersion: M().parse.CACHE_VERSION,
      promptVersion: cfg.promptVersion,
      digest,
      model,
      provider,
      itemKey: item.key,
      pdfKey: full && pdf ? pdf.key : null,
      review,
      parts: ranges.length,
      count: texts.length,
      quality,
      result,
      usage,
      fingerprint,
      pageTexts: texts,
      updatedAt: now,
    };

    live();
    if (cache) {
      try {
        await write(file, stripClipsForDisk(record), live);
        live();
        await updateIndex(item, pdf, review, record);
        live();
        await IOUtils.remove(recovery, { ignoreAbsent: true }).catch(() => {});
      } catch (err) {
        if (isCancelledError(err) || isQuittingError(err)) throw err;
        quality += (quality ? ' ' : '') + '本地缓存保存失败。';
        record.quality = quality;
      }
    }

    live();
    if (cfg.embedCrops && full && pdf) {
      await cropVisuals(pdf, record.result, settings, report, taskCtx);
    }
    live();

    report(
      recovered
        ? '已从本机恢复 · 未联网'
        : (gaps.length ? '部分导读 · ' + quality : '导读已生成') +
          ' · ' + calls + ' 次请求' +
          (usage.length === calls && usage.every(Boolean)
            ? ' · 本次 ' + usage.reduce((a, b) => a + b, 0) + ' tokens'
            : ' · 用量未知')
    );
    return record;
  } finally {
    if (full) await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true }).catch(() => {});
  }
}

function resolveTaskTarget(task) {
  if (!task || typeof Zotero === 'undefined' || !Zotero.Items) return { item: null, pdf: null };
  let item = null;
  if (task.itemID != null) {
    item = Zotero.Items.get(task.itemID);
  }
  if (
    (!item || item.deleted) &&
    task.itemKey &&
    task.libraryID != null &&
    typeof Zotero.Items.getByLibraryAndKey === 'function'
  ) {
    item = Zotero.Items.getByLibraryAndKey(task.libraryID, task.itemKey);
  }
  if (!item || !item.isRegularItem() || item.deleted) item = null;

  let pdf = null;
  if (item) {
    const atts = Zotero.Items.get(item.getAttachments()).filter(x => x?.isPDFAttachment() && !x.deleted);
    if (task.pdfID != null) pdf = atts.find(a => a.id === task.pdfID) || null;
    if (!pdf && task.pdfKey) pdf = atts.find(a => a.key === task.pdfKey) || null;
    if (!pdf && atts.length === 1) pdf = atts[0];
  }
  return { item, pdf };
}

function runBackgroundTask(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const mgr = o.manager || getTaskManager();
  if (!mgr || !M().tasks) throw Error('任务管理器未初始化。');

  const item = o.item;
  const pdf = o.pdf || null;
  const cfg = o.cfg;
  const action = o.action || (o.moduleName ? 'partial:' + o.moduleName : (o.fresh ? 'fresh' : (cfg?.review ? 'review' : 'paper')));
  const transport = typeof o.transport === 'function' ? o.transport : request;

  const { task, token } = mgr.beginTask({
    itemKey: item?.key || '',
    itemID: item?.id ?? null,
    libraryID: item?.libraryID ?? null,
    itemTitle: item?.getField ? item.getField('title') : '',
    pdfKey: pdf?.key || null,
    pdfID: pdf?.id ?? null,
    pdfName: pdf?.attachmentFilename || (pdf?.getField ? pdf.getField('title') : ''),
    action,
    model: cfg?.model || '',
    provider: cfg?.provider || '',
    full: cfg ? Boolean(cfg.full) : true,
    review: cfg ? Boolean(cfg.review) : false,
    cacheEnabled: cfg ? Boolean(cfg.cache) : true,
  });

  const taskId = task.id;
  currentTaskRun = {
    taskId,
    itemID: item?.id ?? null,
    itemKey: item?.key || '',
    libraryID: item?.libraryID ?? null,
    pdfID: pdf?.id ?? null,
    pdfKey: pdf?.key || null,
    action,
    review: Boolean(cfg?.review),
    fresh: Boolean(o.fresh),
    moduleName: o.moduleName || null,
    baseRecord: o.baseRecord || null,
  };

  persistActiveSnapshot();

  let lastStatusMsg = '';
  const statusCb = msg => {
    if (token.cancelled || !mgr.isCurrent(taskId)) return;
    lastStatusMsg = String(msg || '');
    if (typeof o.onStatus === 'function') {
      try { o.onStatus(lastStatusMsg); } catch {}
    }
  };

  const taskCtx = {
    taskId,
    token,
    manager: mgr,
    action,
    reuseParts: Boolean(o.reuseParts),
    preferPending: Boolean(o.preferPending),
    confirmFn: typeof o.confirmFn === 'function' ? o.confirmFn : null,
    persistSnapshot: () => persistActiveSnapshot(),
  };

  const promise = (async () => {
    try {
      let res;
      if (action === 'relayout') {
        res = await offlineRelayout(o.windowRef || null, item, pdf, cfg, statusCb, taskCtx);
      } else if (o.moduleName) {
        res = await analyzePartial(
          o.windowRef || null,
          item,
          pdf,
          cfg,
          o.moduleName,
          o.baseRecord || null,
          statusCb,
          transport,
          taskCtx
        );
      } else {
        res = await analyze(
          o.windowRef || null,
          item,
          pdf,
          cfg,
          Boolean(o.fresh),
          statusCb,
          transport,
          taskCtx
        );
      }

      if (appQuitting) return null;

      if (!res) {
        if (!token.cancelled && mgr.isCurrent(taskId)) {
          mgr.cancelTask(taskId, '确认前已取消，未发送请求');
          mgr.dismissTask(taskId);
        }
        await clearTaskSnapshot(taskId);
        return null;
      }

      if (token.cancelled || !mgr.isCurrent(taskId)) {
        return null;
      }

      mgr.completeTask(taskId, {
        record: res,
        summary: lastStatusMsg || '导读已生成',
      });
      await clearTaskSnapshot(taskId);
      return res;
    } catch (e) {
      if (appQuitting || isQuittingError(e)) {
        return null;
      }
      if (isCancelledError(e)) {
        if (mgr.isCurrent(taskId)) {
          mgr.cancelTask(taskId, e.message || '用户取消任务');
        }
        if (!mgr.isActive()) {
          await clearTaskSnapshot(taskId);
        }
        return null;
      }
      if (isTimeoutError(e)) {
        if (mgr.isCurrent(taskId)) {
          mgr.timeoutTask(taskId, e.message);
        }
        await clearTaskSnapshot(taskId);
        return null;
      }
      if (mgr.isCurrent(taskId)) {
        mgr.failTask(taskId, { error: e });
      }
      await clearTaskSnapshot(taskId);
      return null;
    } finally {
      if (activeRunPromise === promise) {
        activeRunPromise = null;
      }
    }
  })();

  activeRunPromise = promise;
  return { taskId, token, promise };
}

function openDialogWindow(item, picked, action) {
  const win = Zotero.getMainWindow();
  const w = panel = win.openDialog(
    'chrome://paperguide/content/window.xhtml',
    '_blank',
    'chrome,centerscreen,resizable,dialog=no,width=840,height=760'
  );
  w.__pgForceClosing = false;
  w.__pgItemID = item ? item.id : null;
  w.addEventListener('load', () => {
    setup(w, item, picked, action).catch(e => {
      const el = w.document.getElementById('status');
      if (el) {
        el.textContent = '无法打开 · ' + e.message;
        el.className = 'error';
      }
    });
  }, { once: true });
  return w;
}

function openTaskCenter() {
  const mgr = getTaskManager();
  const task = mgr ? mgr.getTask() : null;
  if (task && mgr.isActive()) {
    mgr.markForeground(task.id);
    persistActiveSnapshot();
  }

  const target = resolveTaskTarget(task);
  const targetItemID = target.item ? target.item.id : null;

  if (panel && !panel.closed) {
    const sameItem = !task || panel.__pgItemID === targetItemID;
    if (sameItem) {
      if (typeof panel.__pgFocusTask === 'function') {
        try { panel.__pgFocusTask(); } catch {}
      }
      panel.focus();
      return;
    }
    panel.__pgForceClosing = true;
    panel.close();
  }

  openDialogWindow(target.item, target.pdf, 'task-center');
}

function launch(action) {
  const win = Zotero.getMainWindow();
  const mgr = getTaskManager();
  if (mgr && mgr.isActive()) {
    openTaskCenter();
    return;
  }
  if (panel && !panel.closed) {
    panel.focus();
    if (action === 'settings') {
      panel.document.getElementById('settings')?.click();
      return;
    }
    if (!Services.prompt.confirm(panel, 'PaperGuide', '关闭当前预览并重新打开？未保存的预览和设置将丢失。')) return;
    panel.__pgForceClosing = true;
    panel.close();
  }
  const tab = win.Zotero_Tabs;
  const reader = Zotero.Reader.getByTabID(tab.selectedID);
  const selection = reader ? [Zotero.Items.get(reader.itemID)] : win.ZoteroPane.getSelectedItems();
  const picked = selection.length === 1 ? selection[0] : null;
  let item = picked?.isRegularItem() ? picked : picked?.parentItem;
  if (!item?.isRegularItem() || item.deleted) item = null;
  if (action === 'settings') item = null;
  if (!item && action !== 'settings') {
    win.alert('PaperGuide · 请只选中一篇文献或它的正文 PDF。游离附件需先关联父条目。');
    return;
  }
  openDialogWindow(item, picked, action);
}

async function setup(w, item, picked, action) {
  const d = w.document, $ = i => d.getElementById(i);
  const mgr = getTaskManager();
  const T = M().tasks;
  w.__pgItemID = item ? item.id : null;

  const status = (msg, err = false) => {
    if (!w.closed && $('status')) {
      $('status').textContent = msg;
      $('status').className = err ? 'error' : '';
    }
  };
  const files = item ? Zotero.Items.get(item.getAttachments()).filter(x => x?.isPDFAttachment() && !x.deleted) : [];
  const current = () => files[$('pdf').selectedIndex] || null;
  const isReview = () => $('kind').value === 'review';
  const settingsFile = join('settings.json');
  let raw = await IOUtils.exists(settingsFile) ? (await read(settingsFile)).raw : defaults;
  if (w.closed) return;
  let html = '', record = null, savable = false;
  let uiBusy = false;
  let inSettings = false;
  let taskCenterMode = action === 'task-center';
  let renderedTaskId = null;
  let tickTimer = null;
  let closePromptOpen = false;
  let lastCancelCloseAt = 0;

  const controls = [
    'generate', 'refresh', 'relayout', 'refreshScope',
    'settings', 'kind', 'pdf', 'local',
    'apply', 'key', 'back', 'reset', 'migratePrompts',
    'provider', 'model', 'config',
  ];

  w.__pgForceClosing = false;

  const closeWindowSafely = () => {
    w.__pgForceClosing = true;
    w.close();
  };

  const confirmCloseIfActive = () => {
    if (w.__pgForceClosing || appQuitting) return true;
    if (!mgr || !mgr.isActive()) return true;
    if (closePromptOpen) return false;
    if (Date.now() - lastCancelCloseAt < 300) return false;
    closePromptOpen = true;
    try {
      const t = mgr.getTask();
      const title = t?.itemTitle ? '《' + t.itemTitle + '》' : '当前文献';
      const ps = Services.prompt;
      // CRITICAL (Zotero 10 confirmed): Esc ALWAYS returns 1 (BUTTON_POS_1).
      // Slot 0 (default): 后台继续 | Slot 1 (Esc): 返回 | Slot 2 (destructive): 取消任务
      const flags =
        (ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING) +
        (ps.BUTTON_POS_1 * ps.BUTTON_TITLE_IS_STRING) +
        (ps.BUTTON_POS_2 * ps.BUTTON_TITLE_IS_STRING) +
        ps.BUTTON_POS_0_DEFAULT;
      const choice = ps.confirmEx(
        w,
        'PaperGuide · 任务进行中',
        '当前正在处理' + title + '。\n\n' +
        '「后台继续」将关闭此窗口并在后台继续运行，稍后可从 PaperGuide 菜单重新打开查看进度与结果。\n' +
        '「取消任务」将尝试中止当前请求并停止后续批次（已发送的请求仍可能计费）。',
        flags,
        '后台继续',
        '返回',
        '取消任务',
        null,
        { value: false }
      );
      if (choice === 0) {
        mgr.markBackground(t?.id);
        persistActiveSnapshot();
        return true;
      }
      if (choice === 2) {
        mgr.cancelTask(t?.id, '关闭窗口时取消任务');
        clearTaskSnapshot(t?.id);
        return true;
      }
      lastCancelCloseAt = Date.now();
      return false;
    } finally {
      closePromptOpen = false;
    }
  };

  const handleCloseEvent = ev => {
    if (w.__pgForceClosing || appQuitting) return;
    if (!mgr || !mgr.isActive()) return;
    ev.preventDefault();
    ev.stopPropagation?.();
    if (confirmCloseIfActive()) {
      closeWindowSafely();
    }
  };

  w.addEventListener('close', handleCloseEvent);
  w.addEventListener('DOMWindowClose', handleCloseEvent);
  w.addEventListener('keydown', ev => {
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && String(ev.key).toLowerCase() === 'w') {
      ev.preventDefault();
      ev.stopPropagation();
      if (confirmCloseIfActive()) {
        closeWindowSafely();
      }
    }
  }, true);

  const syncControlDisabled = () => {
    if (w.closed) return;
    const locked = uiBusy || Boolean(mgr && mgr.isActive());
    for (const c of controls) {
      const el = $(c);
      if (el) el.disabled = locked;
    }
    if ($('save')) $('save').disabled = locked || !savable || !item;
  };

  const setMode = prefs => {
    inSettings = Boolean(prefs);
    $('notes').hidden = inSettings;
    $('actions').hidden = inSettings || !item;
    $('rules').hidden = !inSettings;
    $('prefsActions').hidden = !inSettings;
    if ($('back')) {
      $('back').hidden = !item && !inSettings;
      $('back').textContent = item ? '笔记预览' : '任务状态';
    }
    $('main').scrollTop = 0;
  };

  const refreshMigrationBanner = text => {
    const banner = $('migrationBanner');
    if (banner) banner.hidden = !M().prompts.needsPromptMigration(text);
  };
  const fill = text => {
    const cfg = config(text, false);
    $('provider').value = cfg.provider;
    $('model').value = cfg.model;
    $('config').value = text.replace(/^(服务|模型)=.*\r?\n/gm, '');
  };
  const values = () => $('config').value.replace(
    '[设置]',
    '[设置]\n服务=' + $('provider').value + '\n模型=' + $('model').value.trim()
  );

  function renderNoItemPlaceholder(task) {
    if (w.closed || item) return;
    const msg = task && task.status !== T?.STATES?.IDLE
      ? '原文献条目不可用或已被删除，此处仅展示任务状态与说明；如需清理，可点击上方「清除状态」。'
      : '当前没有进行中的任务。请在 Zotero 文献列表中选中一篇文献或正文 PDF，然后从 PaperGuide 菜单选择生成论文笔记、综述笔记或离线重排。';
    const p = d.createElementNS('http://www.w3.org/1999/xhtml', 'p');
    p.textContent = msg;
    $('preview').replaceChildren(p);
    $('choose').hidden = true;
    $('actions').hidden = true;
    savable = false;
    html = '';
    record = null;
  }

  async function preview(r, enable) {
    if (!item) {
      renderNoItemPlaceholder(mgr?.getTask() || null);
      return;
    }
    const pdf = current(), cfg = config(raw, isReview());
    const text = await render(item, pdf, isReview(), r, cfg.settings);
    if (w.closed) return;
    const doc = new DOMParser().parseFromString('<!doctype html><body>' + text, 'text/html');
    $('preview').replaceChildren(...Array.from(doc.body.childNodes, n => d.importNode(n, true)));
    $('main').scrollTop = 0;
    record = r;
    html = text;
    savable = Boolean(enable);
    syncControlDisabled();
    $('who').textContent =
      cfg.provider + ' · ' + cfg.settings['阅读范围'] +
      (cfg.settings['论文结构'] && cfg.settings['论文结构'] !== '自动' ? ' · ' + cfg.settings['论文结构'] : '');
  }

  async function local(enable) {
    renderedTaskId = null;
    if (!item) {
      renderNoItemPlaceholder(mgr?.getTask() || null);
      return;
    }
    await preview(null, enable);
    if (w.closed) return;
    status(
      enable
        ? '本地版已就绪 · 不含 AI 导读，确认后新建子笔记。'
        : '本地排版预览 · 请核对正文和笔记类型。生成前会确认发送范围，旧笔记保持不变。'
    );
  }

  const runLocal = fn => async () => {
    if (uiBusy || (mgr && mgr.isActive())) return;
    uiBusy = true;
    syncControlDisabled();
    try {
      await fn();
    } catch (e) {
      status('PaperGuide · ' + String(e.message || '操作失败').slice(0, 240), true);
    } finally {
      uiBusy = false;
      syncControlDisabled();
    }
  };

  function startManagedAction({
    taskAction,
    fresh = false,
    moduleName = null,
    baseRecord = null,
    reuseParts = false,
    preferPending = false,
  }) {
    if (!item) {
      status('PaperGuide · 当前无关联文献条目，无法发起任务。', true);
      return;
    }
    if (uiBusy) return;
    if (mgr && mgr.isActive()) {
      taskCenterMode = true;
      syncTaskUI();
      return;
    }
    const prev = mgr ? mgr.getTask() : null;
    if (prev && prev.status === T?.STATES?.COMPLETED && prev.result && !prev.savedNoteId) {
      const prevTitle = prev.itemTitle ? '《' + prev.itemTitle + '》' : '上一篇文献';
      const noCacheWarn = prev.cacheEnabled === false
        ? '\n\n注意：该结果在“关闭本地缓存”模式下生成，仅保存在本次会话内存中，覆盖后将无法找回。'
        : '';
      const confirmMsg =
        '当前有未保存的已完成导读结果（' + prevTitle + '）。开始新任务将覆盖该会话结果。' +
        noCacheWarn +
        '\n\n确认继续开始新任务？';
      if (!Services.prompt.confirm(w, 'PaperGuide · 覆盖未保存结果', confirmMsg)) {
        return;
      }
    }
    let cfg;
    try {
      cfg = config(raw, isReview());
      if (files.length > 1 && !current() && cfg.full && taskAction !== 'partial:translation') {
        throw Error('请选择正文 PDF。');
      }
    } catch (e) {
      status('PaperGuide · ' + String(e.message || '操作失败').slice(0, 240), true);
      return;
    }

    renderedTaskId = null;
    try {
      const { promise } = runBackgroundTask({
        item,
        pdf: current(),
        cfg,
        action: taskAction,
        fresh,
        moduleName,
        baseRecord,
        reuseParts,
        preferPending,
        windowRef: w,
        onStatus: msg => {
          if (!w.closed) status(msg);
        },
      });
      promise.then(res => {
        if (w.closed) return;
        const latest = mgr?.getTask();
        if (!res && !latest) {
          status('已取消，未发送。');
        }
      });
    } catch (e) {
      status('PaperGuide · ' + String(e.message || '操作失败').slice(0, 240), true);
    }
  }

  const matchesCurrentItem = task => {
    if (!task || !item) return false;
    if (task.itemID != null && task.itemID === item.id) return true;
    if (task.itemKey && task.itemKey === item.key) return true;
    return false;
  };

  async function applyCompletedPreview(task, forceSwitchToNotes = false) {
    if (!task || task.status !== T?.STATES?.COMPLETED || !task.result) return;
    if (!matchesCurrentItem(task)) return;
    if (forceSwitchToNotes && inSettings) setMode(false);
    if (task.review !== undefined && $('kind')) {
      $('kind').value = task.review ? 'review' : 'paper';
    }
    if (task.pdfID != null || task.pdfKey) {
      const idx = files.findIndex(f =>
        (task.pdfID != null && f.id === task.pdfID) ||
        (task.pdfKey && f.key === task.pdfKey)
      );
      if (idx >= 0) $('pdf').selectedIndex = idx;
    }
    renderedTaskId = task.id;
    await preview(task.result, !task.savedNoteId);
    if (!w.closed) {
      const cacheNote = task.cacheEnabled === false ? '（未写本地缓存，仅在当前会话保留）' : '';
      const saveNote = task.savedNoteId ? '已保存子笔记。' : '请核对后点击「新建子笔记」确认保存。';
      status((task.lastMessage || '导读已生成') + ' · ' + saveNote + cacheNote);
    }
  }

  function updateTickTimer(active) {
    if (active && !w.closed) {
      if (!tickTimer) {
        tickTimer = w.setInterval(() => {
          if (w.closed) {
            if (tickTimer) {
              w.clearInterval(tickTimer);
              tickTimer = null;
            }
            return;
          }
          syncTaskUI();
        }, 1000);
      }
    } else if (tickTimer) {
      w.clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function syncTaskUI(ev) {
    if (w.closed || !T) return;
    const task = mgr ? mgr.getTask() : null;
    const active = Boolean(task && T.isActive(task));
    updateTickTimer(active);
    syncControlDisabled();

    const bar = $('taskBar');
    if (!bar) return;

    if (!task) {
      if (!taskCenterMode) {
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      bar.className = '';
      $('taskBadge').textContent = '空闲';
      $('taskBadge').className = '';
      $('taskTitle').textContent = '当前无进行中的任务';
      $('taskMeta').textContent = '';
      $('taskElapsed').textContent = '';
      $('taskPhase').hidden = true;
      $('taskDetail').hidden = false;
      $('taskDetail').textContent = '空闲状态 · 从 Zotero 菜单选择论文即可开始新任务。';
      $('taskBtns').hidden = true;
      for (const b of ['taskBg', 'taskCancel', 'taskPreview', 'taskRetry', 'taskDismiss']) {
        if ($(b)) $(b).hidden = true;
      }
      if (!item) renderNoItemPlaceholder(null);
      return;
    }

    bar.hidden = false;
    const nowMs = Date.now();
    const elapsedMs = task.startedAt ? Math.max(0, (task.finishedAt || nowMs) - task.startedAt) : 0;

    let barClass = '';
    let badgeClass = '';
    let badgeText = T.getStateLabel(task.status);
    if (active) {
      barClass = 'state-active';
      badgeClass = 'badge-active';
      badgeText = task.backgrounded ? '后台运行中' : T.getStateLabel(task.status);
    } else if (task.status === T.STATES.COMPLETED) {
      barClass = 'state-completed';
      badgeClass = 'badge-completed';
      badgeText = task.savedNoteId ? '已完成（已保存）' : '已完成（待保存）';
    } else if (task.status === T.STATES.CANCELLED || task.status === T.STATES.INTERRUPTED) {
      barClass = 'state-warn';
      badgeClass = 'badge-warn';
    } else if (task.status === T.STATES.FAILED || task.status === T.STATES.TIMED_OUT) {
      barClass = 'state-error';
      badgeClass = 'badge-error';
    }

    bar.className = barClass;
    $('taskBadge').className = badgeClass;
    $('taskBadge').textContent = badgeText;
    $('taskTitle').textContent = '《' + (task.itemTitle || task.pdfName || '当前文献') + '》';
    $('taskMeta').textContent =
      (task.actionLabel || T.getActionLabel(task.action)) +
      (task.model ? ' · ' + (task.provider ? task.provider + ' / ' : '') + task.model : '') +
      (task.cacheEnabled === false ? ' · 不写缓存' : '');
    $('taskElapsed').textContent = active
      ? '已用 ' + T.formatDuration(elapsedMs)
      : (elapsedMs > 0 ? '总用时 ' + T.formatDuration(elapsedMs) : '');

    // Phase & progress line (NO percentages, NO ETA)
    let phaseText = '';
    if (active) {
      if (task.phase === T.PHASES.REQUEST && task.requestProgress) {
        phaseText = '当前阶段：' + T.getPhaseLabel(task.phase) + ' · ' + T.formatRequestProgress(task.requestProgress, nowMs);
      } else if (
        (task.phase === T.PHASES.EXTRACT || task.phase === T.PHASES.CROP) &&
        task.pageProgress &&
        task.pageProgress.total > 0
      ) {
        phaseText = '当前阶段：' + T.getPhaseLabel(task.phase) + ' · ' + T.formatPageProgress(task.pageProgress);
      } else {
        phaseText = '当前阶段：' + (task.phaseLabel || T.getPhaseLabel(task.phase));
      }
    } else if (task.status === T.STATES.COMPLETED) {
      phaseText = task.savedNoteId
        ? '已保存为子笔记 · 如需再次查看可点下方预览'
        : '结果已就绪 · 无需再次请求，请核对预览后手动点击「新建子笔记」保存';
    } else if (task.status === T.STATES.INTERRUPTED) {
      phaseText = task.interruptedInfo?.hasPending
        ? '检测到本地待恢复结果（.pending），可离线恢复（0 次联网请求）'
        : '上次会话异常中断 · 未自动重发付费请求';
    } else if (task.status === T.STATES.TIMED_OUT) {
      phaseText = '单次请求等待超时 · 已释放占用，未自动重试';
    } else if (task.status === T.STATES.CANCELLED) {
      phaseText = '任务已中止 · 已释放占用，后续批次已停止';
    } else if (task.status === T.STATES.FAILED) {
      phaseText = '任务已失败 · 已释放占用，未自动重试';
    }
    $('taskPhase').hidden = !phaseText;
    $('taskPhase').textContent = phaseText;

    // Detail line (recent progress / billing notice / error / retry plan)
    const details = [];
    if (active) {
      if (str(task.lastMessage)) details.push('最近进展：' + task.lastMessage);
    } else if (task.status === T.STATES.INTERRUPTED) {
      if (str(task.interruptedInfo?.summary)) details.push(task.interruptedInfo.summary);
      if (str(task.retryPlan?.description) && !details.some(x => x.includes(task.retryPlan.description))) {
        details.push(task.retryPlan.description);
      }
    } else if (task.status === T.STATES.COMPLETED) {
      if (str(task.lastMessage)) details.push(task.lastMessage);
      if (task.cacheEnabled === false) {
        details.push('当前设置已关闭本地缓存，结果仅保存在本次会话内存中；关闭并重新打开本窗口前可随时找回。');
      }
    } else {
      if (str(task.error)) details.push('原因：' + task.error);
      if (str(task.notice) && (!task.error || !task.error.includes(task.notice))) {
        details.push(task.notice);
      }
      if (str(task.retryPlan?.description)) {
        details.push(task.retryPlan.description);
      }
    }
    $('taskDetail').hidden = !details.length;
    $('taskDetail').textContent = details.join('\n');

    // Action buttons visibility
    const showBg = active;
    const showCancel = active;
    const isSameItem = matchesCurrentItem(task);
    const showPreview = task.status === T.STATES.COMPLETED && Boolean(task.result);
    const canRetryState = [
      T.STATES.FAILED,
      T.STATES.CANCELLED,
      T.STATES.TIMED_OUT,
      T.STATES.INTERRUPTED,
    ].includes(task.status);
    const showRetry = canRetryState && isSameItem;
    const showDismiss = !active;

    $('taskBg').hidden = !showBg;
    $('taskCancel').hidden = !showCancel;
    $('taskPreview').hidden = !showPreview;
    if (showPreview) {
      $('taskPreview').textContent = isSameItem ? '查看结果预览' : '切换到该论文查看预览';
    }
    $('taskRetry').hidden = !showRetry;
    if (showRetry) {
      $('taskRetry').textContent = (
        task.status === T.STATES.INTERRUPTED &&
        task.interruptedInfo?.hasPending &&
        !(task.action && task.action.startsWith('partial:'))
      )
        ? '离线恢复（0 请求）'
        : (task.action === 'relayout' ? '重新离线重排' : '重试（先看范围）');
    }
    $('taskDismiss').hidden = !showDismiss;
    $('taskBtns').hidden = !(showBg || showCancel || showPreview || showRetry || showDismiss);

    // Sync status banner on terminal transitions or while active
    if (active) {
      status(T.formatStatusSummary(task, nowMs), false);
    } else if (ev && ['fail', 'timeout', 'cancel'].includes(ev.type)) {
      status(T.formatStatusSummary(task, nowMs), true);
    } else if (ev && ev.type === 'complete' && task.result) {
      if (isSameItem && renderedTaskId !== task.id) {
        applyCompletedPreview(task, false).catch(e => {
          status('PaperGuide · 渲染结果失败：' + e.message, true);
        });
      } else if (!isSameItem) {
        status(T.formatStatusSummary(task, nowMs), false);
      }
    }
  }

  if (w.closed) return;
  const unsub = mgr ? mgr.subscribe((_view, ev) => {
    if (!w.closed) syncTaskUI(ev);
  }) : () => {};

  w.addEventListener('unload', () => {
    if (tickTimer) {
      w.clearInterval(tickTimer);
      tickTimer = null;
    }
    try { unsub(); } catch {}
    if (panel === w) panel = null;
    w.__pgForceClosing = false;
    if (mgr && mgr.isActive() && !appQuitting) {
      mgr.markBackground();
      persistActiveSnapshot();
    }
  });

  w.__pgFocusTask = () => {
    taskCenterMode = true;
    const t = mgr ? mgr.getTask() : null;
    if (t && t.status === T?.STATES?.COMPLETED && t.result && matchesCurrentItem(t) && renderedTaskId !== t.id) {
      applyCompletedPreview(t, true).catch(() => {});
    } else if (inSettings && (!mgr || !mgr.isActive())) {
      setMode(false);
    }
    syncTaskUI();
  };

  // Task center action button handlers
  $('taskBg').onclick = () => {
    const t = mgr?.getTask();
    if (!t || !T.isActive(t)) return;
    mgr.markBackground(t.id);
    persistActiveSnapshot();
    closeWindowSafely();
  };

  $('taskCancel').onclick = () => {
    const t = mgr?.getTask();
    if (!t || !T.isActive(t)) return;
    mgr.cancelTask(t.id, '用户取消任务');
    clearTaskSnapshot(t.id);
    syncTaskUI();
  };

  $('taskPreview').onclick = runLocal(async () => {
    const t = mgr?.getTask();
    if (!t || t.status !== T.STATES.COMPLETED || !t.result) return;
    if (!matchesCurrentItem(t)) {
      openTaskCenter();
      return;
    }
    await applyCompletedPreview(t, true);
  });

  $('taskRetry').onclick = () => {
    const t = mgr?.getTask();
    if (!t || T.isActive(t)) return;
    if (!matchesCurrentItem(t)) {
      status('PaperGuide · 无法重试：原文献条目不可用。', true);
      return;
    }
    if (inSettings) setMode(false);
    if (t.review !== undefined && $('kind')) {
      $('kind').value = t.review ? 'review' : 'paper';
    }
    if (t.pdfID != null || t.pdfKey) {
      const idx = files.findIndex(f =>
        (t.pdfID != null && f.id === t.pdfID) ||
        (t.pdfKey && f.key === t.pdfKey)
      );
      if (idx >= 0) $('pdf').selectedIndex = idx;
    }

    if (t.action && t.action.startsWith('partial:')) {
      const mod = t.action.slice('partial:'.length);
      const baseRec = (currentTaskRun?.taskId === t.id && currentTaskRun.baseRecord)
        ? currentTaskRun.baseRecord
        : record;
      startManagedAction({ taskAction: t.action, moduleName: mod, baseRecord: baseRec });
      return;
    }
    if (t.action === 'relayout') {
      startManagedAction({ taskAction: 'relayout', fresh: false });
      return;
    }
    if (t.status === T.STATES.INTERRUPTED && t.interruptedInfo?.hasPending) {
      startManagedAction({
        taskAction: t.review ? 'review' : 'paper',
        fresh: false,
        preferPending: true,
      });
      return;
    }
    const hasReusableParts = Boolean(
      (t.interruptedInfo && t.interruptedInfo.reusableParts > 0) ||
      (t.retryPlan && t.retryPlan.reusableParts > 0)
    );
    startManagedAction({
      taskAction: t.action || (t.review ? 'review' : 'paper'),
      fresh: t.action === 'fresh',
      reuseParts: hasReusableParts,
    });
  };

  $('taskDismiss').onclick = () => {
    const t = mgr?.getTask();
    if (!t || T.isActive(t)) return;
    mgr.dismissTask(t.id);
    clearTaskSnapshot(t.id);
    renderedTaskId = null;
    syncTaskUI();
    status('已清除上次任务状态 · 当前空闲。');
  };

  $('preview').addEventListener('click', ev => {
    const link = ev.target.closest?.('a');
    if (!link) return;
    ev.preventDefault();
    const href = link.getAttribute('href');
    if (/^zotero:\/\/(open-pdf|select)\//.test(href)) Zotero.getMainWindow().ZoteroPane.loadURI(href);
    else if (/^https?:\/\//i.test(href)) Zotero.launchURL(href);
  });

  $('back').hidden = !item;
  $('back').onclick = () => {
    if (!item) {
      taskCenterMode = true;
      renderNoItemPlaceholder(mgr?.getTask() || null);
      setMode(false);
      syncTaskUI();
      status('已返回任务状态。未保存的设置不会生效。');
      return;
    }
    setMode(false);
    status('已返回预览。未保存的设置不会生效。');
  };
  $('settings').onclick = () => {
    fill(raw);
    refreshMigrationBanner(raw);
    setMode(true);
    status('PaperGuide · 本机设置，保存不联网，原模板不受影响。');
  };
  $('reset').onclick = () => {
    fill(defaults);
    refreshMigrationBanner(defaults);
    status('已载入默认值，保存后生效。');
  };
  if ($('migratePrompts')) {
    $('migratePrompts').onclick = () => {
      try {
        const migrated = M().prompts.migratePromptDefaults(values());
        fill(migrated);
        refreshMigrationBanner(migrated);
        status('已将默认提示词升级到 v2（保留服务、模型与开关），请点击“保存设置”生效。');
      } catch (e) {
        status('PaperGuide · ' + String(e.message || '升级失败').slice(0, 240), true);
      }
    };
  }
  $('provider').onchange = () => {
    $('model').value = ({ DeepSeek: 'deepseek-flash', OpenAI: 'gpt-4.1', Gemini: 'gemini-2.5-flash' })[$('provider').value];
  };
  $('key').onclick = runLocal(async () => {
    await editKey(w, $('provider').value);
    status('密钥管理已结束 · 未发出请求。');
  });
  $('apply').onclick = runLocal(async () => {
    const text = values();
    if (/(sk-[\w-]{12,}|AIza[\w-]{20,}|api[_ -]?key\s*[=:])/i.test(text)) {
      throw Error('规则中疑似包含密钥。请使用设置密钥按钮。');
    }
    config(text, false);
    config(text, true);
    await write(settingsFile, { raw: text });
    raw = text;
    refreshMigrationBanner(raw);
    if (item) {
      setMode(false);
      await local(false);
    }
    status('设置已保存 · 未联网。');
  });

  $('generate').onclick = () => startManagedAction({
    taskAction: isReview() ? 'review' : 'paper',
    fresh: false,
  });
  $('relayout').onclick = () => startManagedAction({
    taskAction: 'relayout',
    fresh: false,
  });
  $('refresh').onclick = () => {
    const scope = $('refreshScope')?.value || 'all';
    if (scope === 'all') {
      startManagedAction({ taskAction: 'fresh', fresh: true });
      return;
    }
    startManagedAction({
      taskAction: 'partial:' + scope,
      moduleName: scope,
      baseRecord: record,
    });
  };
  $('local').onclick = runLocal(() => local(true));
  $('save').onclick = runLocal(async () => {
    if (!savable || !html || !item) return;
    if (record?.fingerprint && record.fingerprint !== await targetFile(current())) {
      throw Error('PDF 已变更，请重新生成。');
    }
    const n = await save(item, current(), html);
    savable = false;
    const t = mgr?.getTask();
    if (
      t &&
      t.status === T?.STATES?.COMPLETED &&
      matchesCurrentItem(t) &&
      renderedTaskId === t.id &&
      record &&
      record === t.result
    ) {
      mgr.markSaved(t.id, n.id);
    }
    status('已新建子笔记。旧笔记未变。');
    try {
      await Zotero.getMainWindow().ZoteroPane.selectItem(n.id);
      closeWindowSafely();
    } catch {
      status('已保存，请在父条目下查看。');
    }
  });

  if (action === 'settings') {
    $('settings').click();
    syncTaskUI();
    return;
  }

  const existingTask = mgr ? mgr.getTask() : null;
  if (!item) {
    renderNoItemPlaceholder(existingTask);
    syncTaskUI();
    status(
      existingTask
        ? T.formatStatusSummary(existingTask, Date.now())
        : '空闲 · 当前无进行中的任务。',
      Boolean(existingTask && [T?.STATES?.FAILED, T?.STATES?.TIMED_OUT].includes(existingTask.status))
    );
    return;
  }

  $('kind').value = (
    action === 'review' ||
    (action === 'task-center' && existingTask?.review)
  ) ? 'review' : 'paper';

  for (const a of files) {
    const opt = d.createElementNS('http://www.w3.org/1999/xhtml', 'option');
    opt.textContent = (a.getField('title') || 'PDF') + ' · ' + a.attachmentFilename;
    $('pdf').appendChild(opt);
  }
  $('pdf').hidden = !files.length;
  if (files.length > 1 && !files.includes(picked)) {
    $('pdf').selectedIndex = -1;
    $('pdf').setAttribute('title', '请明确选择正文 PDF');
  } else if (files.includes(picked)) {
    $('pdf').selectedIndex = files.indexOf(picked);
  }
  $('pdf').onchange = $('kind').onchange = runLocal(() => local(false));

  if (
    action === 'task-center' &&
    existingTask &&
    existingTask.status === T?.STATES?.COMPLETED &&
    existingTask.result &&
    matchesCurrentItem(existingTask)
  ) {
    await applyCompletedPreview(existingTask, true);
    syncTaskUI();
    return;
  }

  await local(false);
  if (w.closed) return;
  syncTaskUI();

  if (action === 'task-center' && existingTask) {
    status(
      T.formatStatusSummary(existingTask, Date.now()),
      [T?.STATES?.FAILED, T?.STATES?.TIMED_OUT].includes(existingTask.status)
    );
    return;
  }

  if (files.length > 1 && !current()) {
    status('检测到多个 PDF，请在上方选择正文，避免选到补充材料。');
  } else if (action === 'relayout') {
    $('relayout').click();
  }
  if (action === 'fresh') {
    status('请核对笔记类型后点“重新生成”。新结果只会另存为子笔记。');
  }
}
