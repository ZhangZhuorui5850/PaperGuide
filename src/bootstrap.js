var registration, menus = [], panel = null, closed = false;
const id = 'paperguide@local.zotero';
const LIB_FILES = ['lib/anchors.js', 'lib/math.js', 'lib/prompts.js', 'lib/parse.js', 'lib/render.js'];
const MAX_CLIPS = 4;

var defaults, providers, safe, shape, hands, CACHE_VERSION, PROMPT_VERSION;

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
}

function loadModules(rootURI) {
  if (typeof Services !== 'undefined' && Services.scriptloader && rootURI) {
    for (const f of LIB_FILES) {
      Services.scriptloader.loadSubScript(rootURI + f, globalThis);
    }
  } else if (typeof require === 'function' && !globalThis.PG_Prompts) {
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
});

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

function install() {}
function uninstall() {}

async function startup({ rootURI }) {
  loadModules(rootURI);
  await Zotero.initializationPromise;
  const registrar = Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup);
  registration = registrar.registerChrome(
    Services.io.newURI(rootURI + 'manifest.json'),
    [['content', 'paperguide', rootURI]]
  );
  const entry = (label, action) => ({
    menuType: 'menuitem',
    onShowing: (e, c) => c.menuElem.setAttribute('label', label),
    onCommand: () => launch(action),
  });
  for (const target of ['main/library/item', 'main/menubar/tools']) {
    const key = Zotero.MenuManager.registerMenu({
      menuID: target.endsWith('item') ? 'pg-item' : 'pg-tools',
      pluginID: id,
      target,
      menus: [{
        menuType: 'submenu',
        onShowing: (e, c) => c.menuElem.setAttribute('label', 'PaperGuide'),
        menus: [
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
  for (const k of menus) Zotero.MenuManager.unregisterMenu(k);
  if (panel && !panel.closed) panel.close();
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

async function extractPageTexts(pdf, fingerprint, maxPages = 0) {
  if (!pdf || typeof Zotero === 'undefined' || !Zotero.Reader) return [];
  const src = await documentOf(pdf);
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
  for (let i = 1; i <= limit; i++) {
    const raw = await src.doc.getPage(i), page = raw.wrappedJSObject || raw;
    const d = await page.getTextContent(), data = d.wrappedJSObject || d;
    texts.push(Array.from(data.items, t => (t.str || '') + (t.hasEOL ? '\n' : ' ')).join('').trim());
  }
  return texts;
}

async function cropVisuals(pdf, result, settings, status) {
  if (settings?.['嵌入关键原图'] !== '开启' || !pdf || !Array.isArray(result?.visuals)) return;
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
  const totalPages = src.doc?.numPages || 0;
  if (!totalPages) return;

  const byPage = new Map();
  for (const v of candidates) {
    if (v.page > totalPages) continue;
    if (!byPage.has(v.page)) byPage.set(v.page, []);
    byPage.get(v.page).push(v);
  }

  for (const [pageNum, items] of byPage.entries()) {
    let canvas = null;
    try {
      if (typeof status === 'function') status('正在本地裁切关键原图 · PDF 第 ' + pageNum + ' 页…');
      const rawPage = await src.doc.getPage(pageNum);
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

      for (const v of items) {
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

          v.clip = {
            dataURI,
            page: v.page,
            width: cropW,
            height: cropH,
            caption: '来源：PDF 第 ' + v.page + ' 页 · 原文裁片（不含私人标注）',
          };
        } catch {
          // Skip failed clip gracefully without breaking note rendering.
        } finally {
          if (cropCanvas) cropCanvas.width = cropCanvas.height = 0;
        }
      }
    } catch {
      // Skip failed page crop gracefully without breaking note rendering.
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
    }
  }
}

const join = (...args) => PathUtils.join(PathUtils.profileDir, 'PaperGuide', ...args);
const read = async path => JSON.parse(await IOUtils.readUTF8(path));
async function write(path, data) {
  await IOUtils.makeDirectory(join(), { permissions: 448, ignoreExisting: true });
  await IOUtils.writeUTF8(path, JSON.stringify(data), { permissions: 384, tmpPath: path + '.tmp' });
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

async function request(cfg, key, system, content, usage) {
  const map = providers || M().prompts.providers;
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
  let res;
  try {
    res = await Zotero.HTTP.request('POST', map[cfg.provider], {
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body,
      logBodyLength: 0,
      timeout: 360000,
      errorDelayMax: 0,
      errorDelayIntervals: [],
      noRetryOnThrottle: true,
      followRedirects: false,
      debug: false,
    });
  } catch (e) {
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
  }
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
  if (!parent?.isRegularItem() || parent.deleted || parent.key !== item.key || !Zotero.Libraries.get(parent.libraryID).editable) {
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

async function offlineRelayout(w, item, pdf, cfg, status) {
  guard(item, pdf);
  const report = typeof status === 'function' ? status : () => {};
  report('正在查找本地缓存（离线重排，不联网）…');
  const meta = metaOf(item);
  const fingerprint = cfg.full && pdf ? await targetFile(pdf) : '';
  const found = await findLocalCache(item, pdf, cfg, fingerprint, meta);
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
        texts = await extractPageTexts(pdf, fingerprint);
      } catch {
        texts = [];
      }
    }
    if (texts.length > 0 && (!record.count || record.count === texts.length)) {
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

  if (cfg.embedCrops && cfg.full && pdf) {
    await cropVisuals(pdf, record.result, cfg.settings, report);
  }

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

async function readPdfBatches(w, pdf, fingerprint, status, tmp) {
  const live = () => { if (w?.closed || closed) throw Error('任务已关闭'); };
  await IOUtils.makeDirectory(join(), { permissions: 448, ignoreExisting: true });
  await IOUtils.makeDirectory(tmp, { permissions: 448 });
  status('正在打开本地 PDF…');
  const src = await documentOf(pdf);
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
    status('本地解析正文和页图　' + i + ' / ' + count);
    let d;
    try { d = await pageData(src, i); } catch {
      throw Error('第 ' + i + ' 页无法渲染，请重新打开原文。未发送。');
    }
    const bytes = d.image.length + new TextEncoder().encode(d.text).length;
    if (bytes > 32000000 || d.text.length > 180000) throw Error('第 ' + i + ' 页过大，未上传。');
    if (i - 1 - start >= 36 || size + bytes > 32000000 || chars + d.text.length > 180000) part();
    texts.push(d.text);
    size += bytes;
    chars += d.text.length;
    if (d.text.length < 60) sparse.push(i);
    await IOUtils.writeUTF8(PathUtils.join(tmp, i + '.jpg64'), d.image, { permissions: 384 });
  }
  part();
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

async function analyzePartial(w, item, pdf, cfg, moduleName, baseRecord, status, transport = request) {
  if (!['translation', 'visuals', 'guide'].includes(moduleName)) {
    throw Error('不支持的局部刷新模块：' + String(moduleName));
  }
  guard(item, pdf);
  policy(item);

  const report = typeof status === 'function' ? status : () => {};
  const { model, provider, review, full, cache, settings } = cfg;
  const meta = metaOf(item);
  if (moduleName === 'visuals' && (!full || !pdf)) {
    throw Error('仅重析图表公式需要开启“全文图文”并选择正文 PDF。');
  }
  if (!full && !item.getField('abstractNote') && moduleName === 'translation') {
    throw Error('该条目没有摘要，请使用全文图文。');
  }

  report('检查本地基础缓存…');
  const fingerprint = full && pdf ? await targetFile(pdf) : '';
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
  const live = () => { if (w?.closed || closed) throw Error('任务已关闭'); };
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
          try { texts = await extractPageTexts(pdf, fingerprint, 2); } catch { texts = []; }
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
        texts = await extractPageTexts(pdf, fingerprint);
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
      const batchInfo = await readPdfBatches(w, pdf, fingerprint, report, tmp);
      texts = batchInfo.texts;
      ranges = batchInfo.ranges;
      const multi = ranges.length > 1;
      calls = multi ? ranges.length + 1 : 1;
      scopeLabel = scopeLabel || (
        texts.length + ' 页正文与页面图像' + (multi ? '（分 ' + ranges.length + ' 批提取图表公式后综合）' : '')
      );
    }

    live();
    const confirmText =
      '《' + item.getField('title') + '》\n\n' +
      provider + ' API  ·  ' + model + '  ·  ' + calls + ' 次请求，按量计费\n' +
      '读取范围：' + scopeLabel + '\n' +
      '复用本地模块：' + reuseLabel + '\n' +
      '不会发送 Zotero 笔记或批注。失败不会覆盖当前可用结果。\n\n确认发送？';
    report('等待确认 · ' + scopeLabel);

    let key = '';
    if (transport === request) {
      w.focus();
      const creds = credentials(provider);
      if (!creds.saved && !creds.legacy) {
        throw Error('请点击阅读设置，先保存 ' + provider + ' API Key。');
      }
      if (!Services.prompt.confirm(
        w,
        'PaperGuide · 确认局部刷新',
        confirmText + (creds.legacy ? '\n将使用原模板已保存的 DeepSeek 凭据。' : '')
      )) {
        return null;
      }
      key = (creds.saved || creds.legacy).password;
    }

    let attempts = 0;
    const ask = async (sys, content) => {
      live();
      guard(item, pdf);
      policy(item);
      report('正在局部刷新 · 请求 ' + (++attempts) + ' / ' + calls + '　关闭将停止后续批次');
      return transport(cfg, key, sys, content, usage);
    };

    let raw;
    if (moduleName === 'visuals') {
      const multi = ranges.length > 1;
      if (!multi) {
        const [a, b] = ranges[0];
        const blocks = [{ type: 'text', text: meta }];
        for (let n = a + 1; n <= b; n++) {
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
          const blocks = [{ type: 'text', text: meta }];
          for (let n = a + 1; n <= b; n++) {
            const url = await IOUtils.readUTF8(PathUtils.join(tmp, n + '.jpg64'));
            blocks.push(
              { type: 'text', text: 'PDF page ' + n + '\n' + texts[n - 1] },
              { type: 'image_url', image_url: { url, ...(provider === 'Gemini' ? {} : { detail: 'high' }) } }
            );
          }
          const batchSys = M().prompts.safe + '\n本批只提取每页的关键图、表、公式、定量数值、反例及原文短引/坐标框，返回 {"notes":[{"page":1,"evidence":"..."}]}，每页一项。';
          const resp = await ask(batchSys, blocks);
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

    // Merge without mutating baseRecord or disk cache if merging fails.
    const mergedResult = M().parse.mergePartialResult(
      base.result,
      moduleName,
      raw,
      texts,
      M().anchors.verify
    );

    const now = new Date().toISOString();
    const digest = await digestOf(item, pdf, cfg, fingerprint, meta);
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

    if (cache) {
      try {
        await write(join(digest + '.json'), stripClipsForDisk(nextRecord));
        await updateIndex(item, pdf, review, nextRecord);
      } catch {
        nextRecord.quality = (nextRecord.quality ? nextRecord.quality + ' ' : '') + '本地缓存保存失败。';
      }
    }

    if (cfg.embedCrops && full && pdf) {
      await cropVisuals(pdf, nextRecord.result, settings, report);
    }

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

async function analyze(w, item, pdf, cfg, fresh, status, transport = request) {
  guard(item, pdf);
  policy(item);
  const report = typeof status === 'function' ? status : () => {};
  const { model, provider, review, full, cache, prompt, settings } = cfg;
  const meta = metaOf(item);
  if (!full && !item.getField('abstractNote')) throw Error('该条目没有摘要，请使用全文图文。');
  if (full && !pdf) throw Error('未找到 PDF 正文。可先仅本地建卡。');

  report('检查原文版本与本地缓存…');
  const fingerprint = full ? await targetFile(pdf) : '';
  const digest = await digestOf(item, pdf, cfg, fingerprint, meta);
  const file = join(digest + '.json'), recovery = join(digest + '.pending');
  const live = () => { if (w?.closed || closed) throw Error('任务已关闭'); };

  if (!fresh && cache && await IOUtils.exists(file)) {
    let prior;
    try { prior = await read(file); } catch {}
    if (prior?.digest === digest && valid(prior.result) && (!full || prior.count > 0)) {
      const upgraded = M().parse.upgradeCacheRecord(prior);
      if (cfg.embedCrops && full && pdf) {
        await cropVisuals(pdf, upgraded.result, settings, report);
      }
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
      const batchInfo = await readPdfBatches(w, pdf, fingerprint, report, tmp);
      texts = batchInfo.texts;
      ranges = batchInfo.ranges;
      sparse = batchInfo.sparse;
    }

    const multi = ranges.length > 1;
    let recovered = null;
    if (cache && !fresh && await IOUtils.exists(recovery)) {
      recovered = await read(recovery);
      if (recovered.digest !== digest || recovered.count !== texts.length) {
        throw Error('待恢复结果与本次文档不一致。');
      }
    }

    const pieces = [], pending = [];
    for (const [a, b] of ranges) {
      const checkpoint = join(digest + '-' + a + '-' + b + '.part');
      const done = multi && !fresh && cache && await IOUtils.exists(checkpoint) ? await read(checkpoint) : null;
      if (validBatch(done, a, b)) pieces.push(...done);
      else pending.push({ a, b, checkpoint });
    }

    const calls = pending.length + Number(multi || !full);
    live();
    const scopeLine = full
      ? texts.length + ' 页正文及页面图像' + (multi ? '（分批阅读后汇总）' : '')
      : '仅题名与摘要';
    const reuseLine = pieces.length > 0
      ? '已复用本地 ' + pieces.length + ' 页批次证据'
      : '无（全新生成）';
    const confirmText =
      '《' + item.getField('title') + '》\n\n' +
      provider + ' API  ·  ' + model + '  ·  ' + calls + ' 次请求，按量计费\n' +
      '读取范围：' + scopeLine + '\n' +
      '复用项：' + reuseLine + '\n' +
      '包含题名、摘要和你的提示词。不会发送 Zotero 笔记或批注。已经印在正文里的笔迹也可能被发送。失败不会覆盖当前可用结果。\n\n确认发送并生成预览？';
    report('等待确认 · ' + scopeLine);

    let key = '';
    if (!recovered && transport === request) {
      w.focus();
      const creds = credentials(provider);
      if (!creds.saved && !creds.legacy) {
        throw Error('请点击阅读设置，先保存 ' + provider + ' API Key。');
      }
      if (!Services.prompt.confirm(
        w,
        'PaperGuide · 确认发送',
        confirmText + (creds.legacy ? '\n将使用原模板已保存的 DeepSeek 凭据。' : '')
      )) {
        return null;
      }
      key = (creds.saved || creds.legacy).password;
    }

    const instructions = M().prompts.buildInstructions(cfg);
    let raw, attempts = 0;
    const ask = async (sys, content) => {
      live();
      guard(item, pdf);
      policy(item);
      report('正在生成导读 · 请求 ' + (++attempts) + ' / ' + calls + '　关闭将停止后续批次');
      return transport(cfg, key, sys, content, usage);
    };

    if (recovered) {
      raw = recovered.raw;
      usage.push(...(Array.isArray(recovered.usage) ? recovered.usage : []));
    } else {
      for (const { a, b, checkpoint } of pending) {
        const blocks = [{ type: 'text', text: meta }];
        for (let n = a + 1; n <= b; n++) {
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
          if (!validBatch(response?.notes, a, b)) {
            throw Error('批次证据缺页，已停止。再次生成可复用成功批次。');
          }
          if (cache) await write(checkpoint, response.notes);
          pieces.push(...response.notes);
        }
      }
      if (multi) {
        raw = await ask(instructions, JSON.stringify({ meta, pageNotes: pieces.sort((x, y) => x.page - y.page) }));
      }
      if (!full) {
        raw = await ask(instructions, meta);
      }
    }

    let result;
    try {
      result = clean(raw, texts);
    } catch (e) {
      let saved = false;
      if (cache) {
        try {
          await write(recovery, { digest, raw, count: texts.length, usage, pageTexts: texts, parts: ranges.length });
          saved = true;
        } catch {}
      }
      throw Error(e.message + (saved ? ' 已在本机保留返回内容，可离线修复。' : ' 未保存返回内容。') + ' 请勿反复提交。');
    }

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

    if (cache) {
      try {
        await write(file, stripClipsForDisk(record));
        await updateIndex(item, pdf, review, record);
        await IOUtils.remove(recovery, { ignoreAbsent: true }).catch(() => {});
      } catch {
        quality += (quality ? ' ' : '') + '本地缓存保存失败。';
        record.quality = quality;
      }
    }

    if (cfg.embedCrops && full && pdf) {
      await cropVisuals(pdf, record.result, settings, report);
    }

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

let busy = false;
function launch(action) {
  const win = Zotero.getMainWindow();
  if (busy) {
    if (panel && !panel.closed) panel.focus();
    else win.alert('PaperGuide 正在等待上一请求结束。');
    return;
  }
  if (panel && !panel.closed) {
    panel.focus();
    if (action === 'settings') {
      panel.document.getElementById('settings').click();
      return;
    }
    if (!Services.prompt.confirm(panel, 'PaperGuide', '关闭当前预览并重新打开？未保存的预览和设置将丢失。')) return;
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
  const w = panel = win.openDialog(
    'chrome://paperguide/content/window.xhtml',
    '_blank',
    'chrome,centerscreen,resizable,dialog=no,width=840,height=760'
  );
  w.addEventListener('load', () => {
    setup(w, item, picked, action).catch(e => {
      w.document.getElementById('status').textContent = '无法打开 · ' + e.message;
    });
  }, { once: true });
}

async function setup(w, item, picked, action) {
  const d = w.document, $ = i => d.getElementById(i);
  const status = (msg, err = false) => {
    if (!w.closed) {
      $('status').textContent = msg;
      $('status').className = err ? 'error' : '';
    }
  };
  const files = item ? Zotero.Items.get(item.getAttachments()).filter(x => x.isPDFAttachment() && !x.deleted) : [];
  const current = () => files[$('pdf').selectedIndex] || null;
  const isReview = () => $('kind').value === 'review';
  const settingsFile = join('settings.json');
  let raw = await IOUtils.exists(settingsFile) ? (await read(settingsFile)).raw : defaults;
  let html = '', record = null, savable = false;

  const controls = [
    'generate', 'refresh', 'relayout', 'refreshScope',
    'settings', 'kind', 'pdf', 'local',
    'apply', 'key', 'back', 'reset', 'migratePrompts',
    'provider', 'model', 'config',
  ];
  const run = fn => async () => {
    if (busy) return;
    busy = true;
    try {
      for (const c of [...controls, 'save']) {
        const el = $(c);
        if (el) el.disabled = true;
      }
      await fn();
    } catch (e) {
      status('PaperGuide · ' + String(e.message || '操作失败').slice(0, 240), true);
    } finally {
      busy = false;
      if (!w.closed) {
        for (const c of controls) {
          const el = $(c);
          if (el) el.disabled = false;
        }
        $('save').disabled = !savable;
      }
    }
  };

  const setMode = prefs => {
    $('notes').hidden = $('actions').hidden = prefs;
    $('rules').hidden = $('prefsActions').hidden = !prefs;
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

  async function preview(r, enable) {
    const pdf = current(), cfg = config(raw, isReview());
    const text = await render(item, pdf, isReview(), r, cfg.settings);
    const doc = new DOMParser().parseFromString('<!doctype html><body>' + text, 'text/html');
    $('preview').replaceChildren(...Array.from(doc.body.childNodes, n => d.importNode(n, true)));
    $('main').scrollTop = 0;
    record = r;
    html = text;
    savable = enable;
    $('save').disabled = !enable;
    $('who').textContent =
      cfg.provider + ' · ' + cfg.settings['阅读范围'] +
      (cfg.settings['论文结构'] && cfg.settings['论文结构'] !== '自动' ? ' · ' + cfg.settings['论文结构'] : '');
  }

  async function local(enable) {
    await preview(null, enable);
    status(
      enable
        ? '本地版已就绪 · 不含 AI 导读，确认后新建子笔记。'
        : '本地排版预览 · 请核对正文和笔记类型。生成前会确认发送范围，旧笔记保持不变。'
    );
  }

  async function generate(fresh) {
    const cfg = config(raw, isReview());
    if (files.length > 1 && !current() && cfg.full) throw Error('请选择正文 PDF。');
    const r = await analyze(w, item, current(), cfg, fresh, status);
    if (w.closed) return;
    w.focus();
    if (!r) {
      status('已取消，未发送。');
      return;
    }
    await preview(r, true);
  }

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
  $('key').onclick = run(async () => {
    await editKey(w, $('provider').value);
    status('密钥管理已结束 · 未发出请求。');
  });
  $('apply').onclick = run(async () => {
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

  $('generate').onclick = run(() => generate(false));
  $('relayout').onclick = run(async () => {
    const cfg = config(raw, isReview());
    if (files.length > 1 && !current() && cfg.full) throw Error('请选择正文 PDF。');
    const r = await offlineRelayout(w, item, current(), cfg, status);
    if (w.closed || !r) return;
    await preview(r, true);
  });
  $('refresh').onclick = run(async () => {
    const scope = $('refreshScope')?.value || 'all';
    if (scope === 'all') {
      await generate(true);
      return;
    }
    const cfg = config(raw, isReview());
    if (files.length > 1 && !current() && cfg.full) throw Error('请选择正文 PDF。');
    const r = await analyzePartial(w, item, current(), cfg, scope, record, status);
    if (w.closed) return;
    w.focus();
    if (!r) {
      status('已取消，未发送。');
      return;
    }
    await preview(r, true);
  });
  $('local').onclick = run(() => local(true));
  $('save').onclick = run(async () => {
    if (!savable || !html) return;
    if (record?.fingerprint && record.fingerprint !== await targetFile(current())) {
      throw Error('PDF 已变更，请重新生成。');
    }
    const n = await save(item, current(), html);
    savable = false;
    status('已新建子笔记。旧笔记未变。');
    try {
      await Zotero.getMainWindow().ZoteroPane.selectItem(n.id);
      w.close();
    } catch {
      status('已保存，请在父条目下查看。');
    }
  });

  if (action === 'settings') {
    $('settings').click();
    return;
  }
  $('kind').value = action === 'review' ? 'review' : 'paper';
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
  $('pdf').onchange = $('kind').onchange = run(() => local(false));
  await local(false);
  if (files.length > 1 && !current()) {
    status('检测到多个 PDF，请在上方选择正文，避免选到补充材料。');
  } else if (action === 'relayout') {
    $('relayout').click();
  }
  if (action === 'fresh') {
    status('请核对笔记类型后点“重新生成”。新结果只会另存为子笔记。');
  }
}
