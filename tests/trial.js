let history = [];
async function report(x) {
  history.push(x);
  await IOUtils.writeUTF8(testDir + '/status', history.join('\n'));
}
function assert(cond, msg) {
  if (!cond) throw Error(msg || 'assertion failed');
}
function assertNoPercentOrEta(text, label) {
  const s = String(text || '');
  if (/[%％]/.test(s)) throw Error('Unexpected percent sign in ' + label + ': ' + s);
  if (/预计剩余|剩余时间|\bETA\b/i.test(s)) throw Error('Unexpected ETA text in ' + label + ': ' + s);
}
function makeDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + (timeoutMs || 15000);
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await Zotero.Promise.delay(60);
  }
  throw Error('Timeout waiting for ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
}
async function listJsonFiles() {
  const dir = join();
  if (!await IOUtils.exists(dir)) return [];
  const children = await IOUtils.getChildren(dir);
  return children
    .map(p => String(p).split(/[\\/]/).pop() || '')
    .filter(name => name.endsWith('.json') && name !== HISTORY_FILE)
    .sort();
}
async function readToolsMenuState(win) {
  const doc = win.document;
  const toolsPopup = doc.getElementById('menu_ToolsPopup');
  assert(toolsPopup, 'menu_ToolsPopup not found');
  toolsPopup.dispatchEvent(new win.Event('popupshowing', { bubbles: true, cancelable: true }));
  await Zotero.Promise.delay(80);
  const pgMenu = Array.from(toolsPopup.children || []).find(el =>
    el.localName === 'menu' && (
      String(el.id || '').includes('pg-tools') ||
      String(el.getAttribute('label') || '').startsWith('PaperGuide')
    )
  );
  assert(pgMenu, 'PaperGuide submenu not found in Tools menu');
  assert(pgMenu.style.getPropertyValue('--custom-menu-icon-light').includes('icons/icon-32.png'), 'PaperGuide menu icon');
  const subPopup = pgMenu.menupopup || pgMenu.querySelector('menupopup');
  assert(subPopup, 'PaperGuide submenu menupopup not found');
  subPopup.dispatchEvent(new win.Event('popupshowing', { bubbles: true, cancelable: true }));
  await Zotero.Promise.delay(80);
  const firstItem = subPopup.querySelector('menuitem');
  assert(firstItem, 'PaperGuide submenu first menuitem not found');
  return {
    parentLabel: String(pgMenu.getAttribute('label') || ''),
    statusLabel: String(firstItem.getAttribute('label') || ''),
  };
}
async function withStubbedConfirmEx(stubFn, fn) {
  const origPrompt = Services.prompt;
  const proxyPrompt = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'confirmEx') return stubFn;
      const v = origPrompt[prop];
      return typeof v === 'function' ? v.bind(origPrompt) : v;
    },
  });
  let mode = 'none';
  const origServices = globalThis.Services;
  const origPromptDesc = Object.getOwnPropertyDescriptor(Services, 'prompt');
  try {
    Object.defineProperty(Services, 'prompt', {
      value: proxyPrompt,
      writable: true,
      configurable: true,
    });
    if (Services.prompt.confirmEx === stubFn) {
      mode = 'prop';
    }
  } catch {}
  if (mode === 'none') {
    const proxyServices = new Proxy({}, {
      get(_target, prop) {
        if (prop === 'prompt') return proxyPrompt;
        const v = origServices[prop];
        return typeof v === 'function' ? v.bind(origServices) : v;
      },
    });
    Object.defineProperty(globalThis, 'Services', {
      value: proxyServices,
      writable: true,
      configurable: true,
    });
    mode = 'global';
  }
  assert(Services.prompt.confirmEx === stubFn, 'Failed to stub Services.prompt.confirmEx (mode=' + mode + ')');
  try {
    return await fn();
  } finally {
    if (mode === 'prop') {
      if (origPromptDesc) Object.defineProperty(Services, 'prompt', origPromptDesc);
      else Object.defineProperty(Services, 'prompt', { value: origPrompt, writable: true, configurable: true });
    } else if (mode === 'global') {
      Object.defineProperty(globalThis, 'Services', { value: origServices, writable: true, configurable: true });
    }
  }
}
async function withStubbedHttpRequest(stubFn, fn) {
  const origReq = Zotero.HTTP.request;
  Zotero.HTTP.request = stubFn;
  try {
    return await fn();
  } finally {
    Zotero.HTTP.request = origReq;
  }
}
function makeMockGuidePayload(customTitle) {
  return {
    paperType: 'numerical',
    title: customTitle || '测试中文题名',
    abstract: '测试摘要：将控制方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 与数据损失 MSE_u 相结合。',
    focus: '定位：求解控制方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 并最小化误差项 MSE_u。',
    mechanism: '利用自动微分构造物理残差，并与初边值损失 MSE_u 联合优化。',
    structure: {
      kind: 'flow',
      caption: '核心流程',
      steps: ['网络近似解', '自动微分求残差', '联合优化 MSE_u 与物理残差'],
    },
    features: [{ title: '研究特色', why: '兼顾数据损失 MSE_u 与方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$' }],
    terms: [{ term: 'PINN', meaning: '物理信息神经网络，最小化 MSE_u 与控制方程残差' }],
    route: [
      { label: '3.2 节', page: 6, anchor: '3.2. Discrete time models', why: '测试定位' },
      { label: '4.1 节', page: 8, anchor: '4.1. Continuous time models', why: '测试定位' },
    ],
    visuals: [
      { kind: 'equation', bbox: [0.1, 0.2, 0.9, 0.45], label: '式 (3)–(4)', anchor: '(3)–(4)', page: 12, why: 'Burgers 方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 与损失 MSE_u', reading: '核对第 3 页方程与 MSE_u 构成' },
      { kind: 'equation', label: '式 (7)–(10)', anchor: '(7)–(10)', page: 12, why: '隐式 Runge-Kutta 离散时间格式，跨页核对', reading: '覆盖第 5 页与第 6 页离散方程' },
      { kind: 'figure', label: 'Fig. 1. Schrodinger equation', anchor: 'Fig. 1. Schrodinger equation', page: 12, why: '回到原文' },
      { kind: 'figure', label: 'Fig. 4. Navier–Stokes equation', anchor: 'Fig. 4. Navier–Stokes equation', page: 12, why: '回到原文' },
      { kind: 'table', label: 'Table A.1', anchor: 'Table A.1', page: 12, why: '回到原文' },
      { kind: 'figure', label: 'unknown999', anchor: 'unknown999', page: 12, why: '回到原文' },
    ],
    questions: ['损失项 MSE_u 与物理残差有何联系？'],
  };
}
async function runOfflineRelayout(w, item, pdf, cfg, record, status) {
  if (typeof offlineRelayout !== 'function') throw Error('offlineRelayout missing');
  const sig = (Function.prototype.toString.call(offlineRelayout).match(/\(([^)]*)\)/) || ['', ''])[1];
  const params = sig.split(',').map(s => s.split('=')[0].trim().toLowerCase()).filter(Boolean);
  if (!params.length) return offlineRelayout(w, item, pdf, cfg, status);
  const args = params.map(p => {
    if (/^(?:w|win|window|panel)$/.test(p)) return w;
    if (/item/.test(p)) return item;
    if (/pdf|attach/.test(p)) return pdf;
    if (/cfg|config/.test(p)) return cfg;
    if (/status|progress|cb|callback/.test(p)) return status;
    if (/record|prior|cache|exist|^r$/.test(p)) return record;
    if (/opts|options/.test(p)) return { record, status };
    return undefined;
  });
  return offlineRelayout(...args);
}
async function runRestartPhase2(win) {
  await report('restart-phase2-start');
  const mgr = getTaskManager();
  const task = mgr?.getTask();
  assert(task && task.status === 'interrupted', 'real startup() did not restore interrupted task: ' + JSON.stringify(task));
  assert(mgr.isActive() === false, 'interrupted task after real startup() must not be active');
  assert(task.interruptedInfo?.reusableParts === 1, 'reusableParts expected 1, got ' + task.interruptedInfo?.reusableParts);
  assert(task.interruptedInfo?.totalParts === 2, 'totalParts expected 2, got ' + task.interruptedInfo?.totalParts);
  assert(task.interruptedInfo?.reusablePages === 36, 'reusablePages expected 36, got ' + task.interruptedInfo?.reusablePages);
  assert(task.interruptedInfo?.totalPages === 40, 'totalPages expected 40, got ' + task.interruptedInfo?.totalPages);
  assert(task.interruptedInfo?.remainingCalls === 2, 'remainingCalls expected 2, got ' + task.interruptedInfo?.remainingCalls);
  assert(!(await IOUtils.exists(join('job-orphan-restart'))), 'orphan job-orphan-restart dir not cleaned on real startup()');

  const menuState = await readToolsMenuState(win);
  assert(menuState.parentLabel === 'PaperGuide（上次中断）', 'restart parent menu mismatch: ' + menuState.parentLabel);
  assert(menuState.statusLabel.startsWith('上次异常中断：'), 'restart status menu mismatch: ' + menuState.statusLabel);
  assertNoPercentOrEta(menuState.statusLabel, 'restart menu');

  let netCalls = 0;
  await withStubbedHttpRequest(async () => {
    netCalls++;
    throw Error('Restart task center MUST NOT make network calls');
  }, async () => {
    openTaskCenter();
    const doc = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const d = panel.document;
      const bar = d?.getElementById('taskBar');
      if (!bar || bar.hidden) return null;
      if (d.getElementById('taskBadge')?.textContent !== '上次异常中断') return null;
      return d;
    }, 10000, 'restart taskBar UI');
    const barText = doc.getElementById('taskBar').textContent || '';
    const detailText = doc.getElementById('taskDetail').textContent || '';
    assert(detailText.includes('1 / 2 批'), 'restart detail missing batch info: ' + detailText);
    assert(detailText.includes('2 次请求'), 'restart detail missing remaining calls: ' + detailText);
    assert(!doc.getElementById('taskRetry').hidden, 'restart taskRetry button must be visible');
    assertNoPercentOrEta(barText, 'restart taskBar');
    assert(netCalls === 0, 'restart task center made network calls: ' + netCalls);
    panel.__pgForceClosing = true;
    panel.close();
    await waitFor(() => !panel || panel.closed, 5000, 'restart panel close');
  });

  await IOUtils.remove(testDir + '/phase2-restart', { ignoreAbsent: true }).catch(() => {});
  await report('restart-phase2-ok reusable=1/2 remainingCalls=2 orphanCleaned=true netCalls=0');
  return report('done');
}
async function trial() {
  await report('start ' + menus.length + ' ' + Zotero.DataDirectory.dir);
  if (Zotero.DataDirectory.dir !== testDir + '/data') throw Error('profile');
  await Zotero.uiReadyPromise;
  await Zotero.Promise.delay(3700);
  const win = Zotero.getMainWindow();
  if (await IOUtils.exists(testDir + '/phase2-restart')) {
    return await runRestartPhase2(win);
  }

  let item = new Zotero.Item('journalArticle');
  item.setField('title', 'Physics-informed neural networks: A deep learning framework for solving forward and inverse problems involving nonlinear partial differential equations');
  item.setField('date', '2019-02-01');
  item.setField('abstractNote', 'English abstract');
  await item.saveTx();
  const pdf = await Zotero.Attachments.importFromFile({ file: testDir + '/sample.pdf', parentItemID: item.id });
  await report('saved ' + pdf.id);
  if (await IOUtils.exists(testDir + '/picker-only')) {
    await win.ZoteroPane.selectItem(item.id);
    await win.ZoteroPane.buildItemContextMenu();
    const popup = win.document.getElementById('zotero-itemmenu');
    popup.dispatchEvent(new win.Event('popupshowing', { bubbles: true, cancelable: true }));
    await Zotero.Promise.delay(300);
    const parent = popup.querySelector('menu[label="PaperGuide"]');
    assert(parent, 'PaperGuide item menu missing');
    const image = win.getComputedStyle(parent).listStyleImage;
    assert(image.includes('icons/icon-32.png'), 'Item menu computed image: ' + image);
    const menu = await readToolsMenuState(win);
    assert(menu.statusLabel === '任务状态：空闲', 'PaperGuide menu status');
    for (let i = 1; i < 7; i++) {
      const path = testDir + '/' + 'LongFilename'.repeat(14) + i + '.pdf';
      await IOUtils.copy(testDir + '/sample.pdf', path);
      const other = await Zotero.Attachments.importFromFile({ file: path, parentItemID: item.id });
      other.setField('title', 'ScienceDirect Full Text PDF');
      await other.saveTx();
    }
    const w = openDialogWindow(item, null, 'paper');
    const get = id => w.document.getElementById(id);
    await waitFor(() => get('pdfCount')?.textContent === '7 份' && !get('pdf').disabled, 8000, 'picker');
    const logo = w.document.querySelector(".brand img");
    assert(logo?.naturalWidth === 64 && logo.clientWidth === 32, "PaperGuide logo");
    assert(w.document.documentElement.scrollWidth <= w.innerWidth, "window overflow");
    const button = get('pdf'), list = get('pdfList');
    assert(button.title === '请选择正文 PDF', 'ambiguous selection');
    button.click();
    assert(list.scrollWidth <= list.clientWidth && list.scrollHeight > list.clientHeight, 'list overflow');
    const last = list.lastElementChild;
    last.scrollIntoView({ block: 'center' });
    await Zotero.Promise.delay(200);
    const rect = last.getBoundingClientRect();
    const hit = w.document.elementFromPoint(rect.x + 30, rect.y + rect.height / 2);
    assert(last.contains(hit), 'last row obstructed');
    hit.click();
    await waitFor(() => !button.disabled && list.hidden, 5000, 'pick');
    assert(last.textContent.endsWith(button.title), 'wrong file');
    button.click();
    assert(last.getAttribute('aria-pressed') === 'true', 'selection lost');
    list.firstElementChild.click();
    await waitFor(() => !button.disabled && list.hidden, 5000, 'switch');
    assert(last.getAttribute('aria-pressed') === 'false', 'stale selection');
    w.close();
    return report('PG-006 done');
  }
  await Zotero.Promise.delay(500);
  await win.ZoteroPane.selectItem(item.id);

  // PG-001 Check 1: Initial idle menu state
  const idleMenu = await readToolsMenuState(win);
  assert(idleMenu.parentLabel === 'PaperGuide', 'Idle parent menu expected PaperGuide, got ' + idleMenu.parentLabel);
  assert(idleMenu.statusLabel === '任务状态：空闲', 'Idle menu expected 任务状态：空闲, got ' + idleMenu.statusLabel);
  assertNoPercentOrEta(idleMenu.statusLabel, 'idle menu');
  await report('pg001-menu-idle ' + idleMenu.parentLabel + ' | ' + idleMenu.statusLabel);

  // --- Existing 0.2.0 regression suite (preserved) ---
  launch('paper');
  await Zotero.Promise.delay(700);
  const d = panel.document;
  await report('ui ' + d.getElementById('status')?.textContent + ' ' + d.querySelectorAll('h3').length);
  d.getElementById('settings').click();
  await report('settings ' + d.getElementById('config').value.length);
  d.getElementById('config').value = d.getElementById('config').value
    .replace('提示词版本=6', '提示词版本=3').replace('[论文提示词]', '[论文提示词]\n自定义规则保留');
  d.getElementById('migratePrompts').click();
  assert(d.getElementById('config').value.includes('提示词版本=6') &&
    d.getElementById('config').value.includes('自定义规则保留'), 'v6 migration');
  d.getElementById('apply').click();
  await Zotero.Promise.delay(350);
  await report(d.getElementById('status').textContent);
  const cfg = config(defaults.replace('嵌入关键原图=关闭', '嵌入关键原图=开启'), false);
  let calls = 0;
  async function mock(c, k, sys, content, u) {
    calls++;
    await report('body ' + content.length + ' ' + JSON.stringify(content).length + ' ' + content[2].image_url.url.slice(0, 22));
    if (content.length !== 46) throw Error('missing pages');
    return makeMockGuidePayload('测试中文题名');
  }
  const summarizeAnchor = i => {
    if (Number.isInteger(i.page)) return i.page;
    if (Array.isArray(i.targets) && i.targets.length) {
      const ps = [...new Set(i.targets.filter(t => t.verified && Number.isInteger(t.page)).map(t => t.page))];
      if (ps.length) return ps;
    }
    return null;
  };
  const r = await analyze(panel, item, pdf, cfg, false, () => {}, mock);
  await report('anchors ' + JSON.stringify([...r.result.route, ...r.result.visuals].map(summarizeAnchor)));
  const eq34 = r.result.visuals.find(v => v.anchor === '(3)–(4)');
  const eq710 = r.result.visuals.find(v => v.anchor === '(7)–(10)');
  const unknownItem = r.result.visuals.find(v => v.anchor === 'unknown999');
  if (!eq34?.verified || eq34.page !== 3) throw Error('eq34 verify failed: ' + JSON.stringify(eq34));
  const eq710Pages = [...new Set((eq710?.targets || []).filter(t => t.verified && Number.isInteger(t.page)).map(t => t.page))];
  if (!eq710?.verified || !eq710Pages.includes(5) || !eq710Pages.includes(6)) {
    throw Error('eq710 multi-page verify failed: ' + JSON.stringify(eq710));
  }
  if (unknownItem?.verified || unknownItem?.page !== null) {
    throw Error('unknown anchor should stay unverified: ' + JSON.stringify(unknownItem));
  }
  const r2 = await analyze(panel, item, pdf, cfg, false, () => {}, mock);
  await report('calls ' + calls);
  if (calls !== 1) throw Error('cache hit failed: calls=' + calls);
  const r3 = await runOfflineRelayout(panel, item, pdf, cfg, r2, () => {});
  if (!r3?.result) throw Error('offlineRelayout returned empty result');
  if (calls !== 1) throw Error('offlineRelayout made network call: calls=' + calls);
  await report('relayout ' + calls + ' ' + Boolean(r3.offlineRelayout) + ' ' + JSON.stringify(r3.result.visuals.map(summarizeAnchor)));
  let noteID;
  for (const review of [false, true]) {
    const text = await render(item, pdf, review, r3, cfg.settings);
    const note = await save(item, pdf, text);
    noteID = note.id;
    const restored = await Zotero.Items.getAsync(note.id);
    const html = restored.getNote();
    const first = html.indexOf(review ? '研究范围与领域脉络' : '核心方法与直观理解');
    const evidence = html.indexOf('重点图表与公式');
    assert(first >= 0 && evidence > first && html.indexOf('推荐阅读路线') > evidence, 'PG-004 section order');
    await report('PG-004 v6 order ok review=' + review);
    const key = html.match(/data-attachment-key="([A-Z0-9]{8})"/)?.[1];
    const image = key && await Zotero.Items.getByLibraryAndKeyAsync(item.libraryID, key);
    const checks = {
      image: image?.parentID === note.id && await image.fileExists(),
      schema9: html.includes('data-schema-version="9"'),
      math: html.includes('<span class="math">'),
      mse: html.includes('MSE<sub>u</sub>'),
      page3: html.includes('page=3'),
      page5: html.includes('page=5'),
      page6: html.includes('page=6'),
      origAbs: html.includes('摘要原文'),
      core: html.includes(review ? '综述核心' : '研究核心')
    };
    await report([
      review,
      restored.parentID,
      html.length,
      checks.core,
      checks.page3,
      checks.page5,
      checks.page6,
      checks.origAbs,
      checks.schema9,
      checks.math,
      checks.mse
    ].join(' '));
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    if (failed.length) throw Error('note assertions failed (' + review + '): ' + failed.join(','));
  }
  panel.close();
  await waitFor(() => !panel || panel.closed, 5000, '0.2.0 panel close');
  await win.ZoteroPane.selectItem(noteID);
  let editorOk = false;
  for (let i = 0; i < 60; i++) {
    for (const editor of win.document.querySelectorAll('note-editor')) {
      const doc = editor._iframe?.contentDocument;
      const math = doc?.querySelectorAll('.katex').length;
      const img = doc?.querySelector('.ProseMirror img');
      if (math && img?.naturalWidth) {
        await report('editor math=' + math + ' image=' + img.naturalWidth + 'x' + img.naturalHeight);
        editorOk = true;
        break;
      }
    }
    if (editorOk) break;
    await Zotero.Promise.delay(200);
  }
  if (!editorOk) throw Error('Editor failed to display math or embedded image');

  // --- PG-001 Real Zotero 10 E2E Checks ---
  await win.ZoteroPane.selectItem(item.id);
  await Zotero.Promise.delay(250);

  // PG-001 Check 2: Delayed response + #taskBar + dynamic menu + close confirmEx & #taskBg + duplicate launch no new request + no-cache completion & preview recovery
  {
    const mgr = getTaskManager();
    const notesBefore = item.getNotes().length;
    const jsonBefore = await listJsonFiles();
    const noCacheCfg = config(defaults.replace('本地缓存=开启', '本地缓存=关闭'), false);
    assert(noCacheCfg.cache === false, 'noCacheCfg must disable cache');

    launch('paper');
    await waitFor(() => panel && !panel.closed && panel.document?.getElementById('taskBar') && panel.document?.getElementById('status')?.textContent !== '准备中…', 10000, 'PG-001 test 2 panel open');

    let delayedCalls = 0;
    const reqStarted = makeDeferred();
    const releaseDelayed = makeDeferred();
    const delayedTitle = 'PG001延迟后台无缓存测试题名';

    const delayedRun = runBackgroundTask({
      item,
      pdf,
      cfg: noCacheCfg,
      action: 'paper',
      confirmFn: async () => true,
      transport: async (_c, _k, _sys, _content, usage) => {
        delayedCalls++;
        reqStarted.resolve();
        const payload = await releaseDelayed.promise;
        usage.push(1234);
        return payload;
      },
    });

    await reqStarted.promise;
    const activeDoc = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const doc = panel.document;
      const bar = doc?.getElementById('taskBar');
      const phase = doc?.getElementById('taskPhase')?.textContent || '';
      if (!bar || bar.hidden) return null;
      if (!phase.includes('请求 1 / 1')) return null;
      return doc;
    }, 10000, 'taskBar in REQUEST phase');

    const phaseText = activeDoc.getElementById('taskPhase').textContent || '';
    const barText = activeDoc.getElementById('taskBar').textContent || '';
    const statusText = activeDoc.getElementById('status').textContent || '';
    assert(phaseText.includes('请求 1 / 1'), 'taskPhase missing request index: ' + phaseText);
    assert(phaseText.includes('本次已等待'), 'taskPhase missing waited time: ' + phaseText);
    assert(phaseText.includes('超时上限 6 分'), 'taskPhase missing timeout cap: ' + phaseText);
    assertNoPercentOrEta(barText, 'active taskBar');
    assertNoPercentOrEta(statusText, 'active status');

    const activeMenu = await readToolsMenuState(win);
    assert(activeMenu.parentLabel === 'PaperGuide（进行中）', 'Active parent menu mismatch: ' + activeMenu.parentLabel);
    assert(activeMenu.statusLabel.startsWith('进行中：'), 'Active status menu mismatch: ' + activeMenu.statusLabel);
    assert(activeMenu.statusLabel.includes('请求 1/1'), 'Active menu missing request index: ' + activeMenu.statusLabel);
    assertNoPercentOrEta(activeMenu.statusLabel, 'active menu');
    await report('pg001-delayed-active ' + activeMenu.parentLabel + ' | ' + activeMenu.statusLabel);

    // 2A: Close event via Services.prompt.confirmEx -> first test choice=1 (返回 stays open), then choice=0 (后台继续 closes & keeps running)
    const confirmExLog = [];
    let nextChoice = 1;
    await withStubbedConfirmEx((_win, title, text, _flags, b0, b1, b2) => {
      confirmExLog.push({ title, text, b0, b1, b2, returned: nextChoice });
      return nextChoice;
    }, async () => {
      panel.dispatchEvent(new panel.Event('close', { cancelable: true }));
      await Zotero.Promise.delay(150);
      assert(confirmExLog.length === 1, 'confirmEx not called on first close');
      assert(confirmExLog[0].b0 === '后台继续' && confirmExLog[0].b1 === '返回' && confirmExLog[0].b2 === '取消任务',
        'confirmEx button labels mismatch: ' + JSON.stringify(confirmExLog[0]));
      assert(panel && !panel.closed, 'Window should stay open when confirmEx returns 1 (返回)');
      assert(mgr.isActive() === true && mgr.getTask().backgrounded === false, 'Task should stay foreground active');

      // Wait past 300ms close debounce, then return 0 (后台继续)
      await Zotero.Promise.delay(350);
      nextChoice = 0;
      panel.dispatchEvent(new panel.Event('close', { cancelable: true }));
      await waitFor(() => !panel || panel.closed, 5000, 'panel close on confirmEx=0');
    });

    assert(confirmExLog.length === 2, 'confirmEx should have been called twice');
    assert(mgr.isActive() === true && mgr.getTask().status === 'running', 'Task must remain running after confirmEx=0');
    assert(mgr.getTask().backgrounded === true, 'Task must be marked backgrounded after confirmEx=0');
    assert(delayedCalls === 1, 'No extra requests allowed after close confirmEx=0: ' + delayedCalls);
    await report('pg001-close-confirmex ok labels=' + [confirmExLog[1].b0, confirmExLog[1].b1, confirmExLog[1].b2].join('/') + ' bg=true calls=' + delayedCalls);

    // 2B: Duplicate entry via launch('paper') while running in background -> reattaches to same task with 0 new requests
    launch('paper');
    const reattachedDoc = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const doc = panel.document;
      const bar = doc?.getElementById('taskBar');
      const phase = doc?.getElementById('taskPhase')?.textContent || '';
      if (!bar || bar.hidden || !phase.includes('请求 1 / 1')) return null;
      return doc;
    }, 10000, 'reattached panel taskBar');
    assert(mgr.getTask().id === delayedRun.taskId, 'Reattached task ID mismatch');
    assert(mgr.getTask().backgrounded === false, 'Reattached task should be foreground');
    assert(delayedCalls === 1, 'Duplicate launch must NOT issue new request: calls=' + delayedCalls);
    await report('pg001-reattach-launch ok taskId=' + delayedRun.taskId + ' calls=' + delayedCalls);

    // 2C: Click #taskBg button -> closes window and keeps running in background
    reattachedDoc.getElementById('taskBg').click();
    await waitFor(() => !panel || panel.closed, 5000, 'panel close via #taskBg');
    assert(mgr.isActive() === true && mgr.getTask().status === 'running' && mgr.getTask().backgrounded === true,
      'Task must remain running & backgrounded after #taskBg click');
    assert(delayedCalls === 1, 'No new request after #taskBg: calls=' + delayedCalls);
    await report('pg001-taskbg-close ok calls=' + delayedCalls);

    // 2D: Release delayed response while window is closed -> completed, no new .json, no new note
    releaseDelayed.resolve(makeMockGuidePayload(delayedTitle));
    await delayedRun.promise;
    await flushSnapshotQueue();

    const completedTask = mgr.getTask();
    assert(completedTask?.status === 'completed', 'Delayed task should be completed, got ' + completedTask?.status);
    assert(mgr.isActive() === false, 'Completed task must release active lock');
    assert(delayedCalls === 1, 'Delayed task calls should remain 1: ' + delayedCalls);
    assert(!(await IOUtils.exists(join(ACTIVE_TASK_FILE))), 'active-task.json should be removed on completion');
    const jsonAfter = await listJsonFiles();
    assert(JSON.stringify(jsonAfter) === JSON.stringify(jsonBefore),
      'cache=关闭 must NOT write new .json file: before=' + JSON.stringify(jsonBefore) + ' after=' + JSON.stringify(jsonAfter));
    assert(item.getNotes().length === notesBefore, 'Background completion must NOT auto-create note');
    const doneMenu = await readToolsMenuState(win);
    assert(doneMenu.parentLabel === 'PaperGuide（已完成）', 'Completed parent menu mismatch: ' + doneMenu.parentLabel);
    assert(doneMenu.statusLabel.startsWith('已完成（查看预览）：'), 'Completed status menu mismatch: ' + doneMenu.statusLabel);
    await report('pg001-bg-complete-nocache ok jsonSame=true notesAdded=0 calls=' + delayedCalls);

    // 2E: Open via openTaskCenter(), verify preview & #save enabled; close window, re-open via openTaskCenter() again to recover no-cache preview
    for (let attempt = 1; attempt <= 2; attempt++) {
      openTaskCenter();
      const recDoc = await waitFor(() => {
        if (!panel || panel.closed) return null;
        const doc = panel.document;
        const prevText = doc?.getElementById('preview')?.textContent || '';
        const saveBtn = doc?.getElementById('save');
        if (!prevText.includes(delayedTitle)) return null;
        if (!saveBtn || saveBtn.disabled) return null;
        return doc;
      }, 10000, 'no-cache preview recovery attempt ' + attempt);
      assert(delayedCalls === 1, 'openTaskCenter preview recovery must NOT re-request: calls=' + delayedCalls);
      assert(recDoc.getElementById('taskBar') && !recDoc.getElementById('taskBar').hidden, 'taskBar must be visible on completed preview');
      assertNoPercentOrEta(recDoc.getElementById('taskBar').textContent, 'completed taskBar');
      if (attempt === 1) {
        panel.close();
        await waitFor(() => !panel || panel.closed, 5000, 'close preview before 2nd recovery');
      }
    }
    assert(item.getNotes().length === notesBefore, 'Preview recovery must NOT auto-create note');
    await report('pg001-nocache-recover ok saveEnabled=true calls=' + delayedCalls);
  }

  // PG-001 Check 3: Cancel + late response isolation
  {
    const mgr = getTaskManager();
    const doc = panel.document;
    doc.getElementById('taskDismiss').click();
    await waitFor(() => mgr.getTask() === null, 3000, 'taskDismiss');

    const notesBefore = item.getNotes().length;
    const jsonBefore = await listJsonFiles();
    const cancelCfg = config(
      defaults.replace('阅读范围=全文图文', '阅读范围=仅摘要').replace('温度=0.2', '温度=0.37'),
      false
    );
    assert(cancelCfg.cache === true, 'cancelCfg should have cache=true to prove late response does not write disk');

    let cancelCalls = 0;
    let abortHookFired = false;
    const cancelStarted = makeDeferred();
    const releaseLate = makeDeferred();

    const cancelRun = runBackgroundTask({
      item,
      pdf,
      cfg: cancelCfg,
      action: 'paper',
      fresh: true,
      confirmFn: async () => true,
      transport: async (_c, _k, _sys, _content, usage, reqOpts) => {
        cancelCalls++;
        if (reqOpts?.token?.setAbortHook) {
          reqOpts.token.setAbortHook('trial-cancel', () => { abortHookFired = true; });
        }
        cancelStarted.resolve();
        const payload = await releaseLate.promise;
        usage.push(777);
        return payload;
      },
    });

    await cancelStarted.promise;
    await waitFor(() => !panel.closed && !panel.document.getElementById('taskCancel').hidden, 5000, 'taskCancel visible');
    panel.document.getElementById('taskCancel').click();

    await waitFor(() => mgr.isActive() === false && mgr.getTask()?.status === 'cancelled', 3000, 'immediate cancel state');
    assert(abortHookFired === true, 'Cancel must trigger abort hook');
    const cancelBarText = panel.document.getElementById('taskBar').textContent || '';
    assert(cancelBarText.includes('计费'), 'Cancelled taskBar must display billing notice: ' + cancelBarText);
    assertNoPercentOrEta(cancelBarText, 'cancelled taskBar');

    // Now resolve the late response and ensure it is strictly isolated
    releaseLate.resolve(makeMockGuidePayload('LATE_RESPONSE_MUST_BE_IGNORED'));
    await cancelRun.promise;
    await Zotero.Promise.delay(250);
    await flushSnapshotQueue();

    assert(mgr.getTask()?.status === 'cancelled', 'Late response MUST NOT overwrite cancelled status: ' + mgr.getTask()?.status);
    assert(mgr.getTask()?.result === null, 'Late response MUST NOT populate task result');
    assert(cancelCalls === 1, 'Cancelled task calls mismatch: ' + cancelCalls);
    const jsonAfter = await listJsonFiles();
    assert(JSON.stringify(jsonAfter) === JSON.stringify(jsonBefore),
      'Late response MUST NOT write cache .json: before=' + JSON.stringify(jsonBefore) + ' after=' + JSON.stringify(jsonAfter));
    assert(item.getNotes().length === notesBefore, 'Late response MUST NOT add note');
    assert(!(await IOUtils.exists(join(ACTIVE_TASK_FILE))), 'active-task.json must be cleaned after cancel');
    await report('pg001-cancel-late-isolated ok abortHook=' + abortHookFired + ' calls=' + cancelCalls);
  }

  // PG-001 Check 4: Timeout release via real request() + Zotero.HTTP.TimeoutException
  {
    const mgr = getTaskManager();
    assert(typeof Zotero.HTTP?.TimeoutException === 'function', 'Zotero.HTTP.TimeoutException missing in Zotero 10');
    const timeoutCfg = config(defaults.replace('阅读范围=全文图文', '阅读范围=仅摘要').replace('本地缓存=开启', '本地缓存=关闭'), false);
    const notesBefore = item.getNotes().length;
    let timeoutHttpCalls = 0;

    await withStubbedHttpRequest(async () => {
      timeoutHttpCalls++;
      throw new Zotero.HTTP.TimeoutException('Request timed out after 360000 ms');
    }, async () => {
      const timeoutRun = runBackgroundTask({
        item,
        pdf,
        cfg: timeoutCfg,
        action: 'paper',
        confirmFn: async () => true,
      });
      await timeoutRun.promise;
      await flushSnapshotQueue();
    });

    const t = mgr.getTask();
    assert(timeoutHttpCalls === 1, 'Timeout MUST NOT auto-retry: calls=' + timeoutHttpCalls);
    assert(mgr.isActive() === false, 'Timeout must release active lock');
    assert(t?.status === 'timed_out', 'Task status expected timed_out, got ' + t?.status);
    assert(String(t.error || '').includes('超时') && String(t.error || '').includes('未自动重试'),
      'Timeout error missing reason/no-retry: ' + t.error);
    assert(item.getNotes().length === notesBefore, 'Timeout must not create note');
    assert(!(await IOUtils.exists(join(ACTIVE_TASK_FILE))), 'active-task.json must be cleaned on timeout');

    const timeoutDoc = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const doc = panel.document;
      if (doc.getElementById('taskBadge')?.textContent !== '已超时') return null;
      return doc;
    }, 5000, 'timeout taskBar UI');
    const timeoutBarText = timeoutDoc.getElementById('taskBar').textContent || '';
    assert(timeoutBarText.includes('超时'), 'Timeout taskBar missing reason: ' + timeoutBarText);
    assertNoPercentOrEta(timeoutBarText, 'timeout taskBar');

    panel.__pgForceClosing = true;
    panel.close();
    await waitFor(() => !panel || panel.closed, 5000, 'close panel after timeout check');
    await report('pg001-timeout-release ok calls=' + timeoutHttpCalls);
  }

  // PG-001 Check 5: Crash & restart interrupted recovery + reusable batch count + orphan job-* cleanup + openTaskCenter() UI
  {
    const crashDigest = 'pg001trialcrashdigest0000111122223333';
    const partPath = join(crashDigest + '-0-36.part');
    const orphanDir = join('job-orphan-trial');
    const orphanFile = PathUtils.join(orphanDir, '1.jpg64');
    const activePath = join(ACTIVE_TASK_FILE);

    await IOUtils.makeDirectory(orphanDir, { permissions: 448, ignoreExisting: true });
    await IOUtils.writeUTF8(orphanFile, 'data:image/jpeg;base64,orphan-trial-placeholder');
    const partRows = Array.from({ length: 36 }, (_, idx) => ({
      page: idx + 1,
      evidence: 'Trial crash batch 1 evidence page ' + (idx + 1),
    }));
    await write(partPath, partRows);
    await write(activePath, {
      schemaVersion: 1,
      id: 'task-crash-trial',
      status: 'running',
      itemKey: item.key,
      itemID: item.id,
      libraryID: item.libraryID,
      itemTitle: item.getField('title'),
      pdfKey: pdf.key,
      pdfID: pdf.id,
      pdfName: pdf.attachmentFilename,
      action: 'paper',
      phase: 'request',
      digest: crashDigest,
      model: 'deepseek-flash',
      provider: 'DeepSeek',
      full: true,
      review: false,
      cacheEnabled: true,
      backgrounded: true,
      ranges: [[0, 36], [36, 40]],
      totalParts: 2,
      totalPages: 40,
      startedAt: Date.now() - 45000,
      updatedAt: Date.now() - 5000,
      lastMessage: '等待服务端响应 · 请求 2 / 3',
    });

    let recoverNetCalls = 0;
    await withStubbedHttpRequest(async () => {
      recoverNetCalls++;
      throw Error('Interrupted recovery MUST make 0 network requests');
    }, async () => {
      resetTaskManager();
      const restored = await recoverInterruptedTask();
      assert(recoverNetCalls === 0, 'recoverInterruptedTask must make 0 calls');
      assert(restored && restored.status === 'interrupted', 'Expected interrupted status, got ' + restored?.status);
      assert(getTaskManager().isActive() === false, 'Interrupted task must not be active');
      assert(restored.interruptedInfo.reusableParts === 1, 'Expected reusableParts=1, got ' + restored.interruptedInfo.reusableParts);
      assert(restored.interruptedInfo.totalParts === 2, 'Expected totalParts=2, got ' + restored.interruptedInfo.totalParts);
      assert(restored.interruptedInfo.reusablePages === 36, 'Expected reusablePages=36, got ' + restored.interruptedInfo.reusablePages);
      assert(restored.interruptedInfo.totalPages === 40, 'Expected totalPages=40, got ' + restored.interruptedInfo.totalPages);
      assert(restored.interruptedInfo.remainingCalls === 2, 'Expected remainingCalls=2, got ' + restored.interruptedInfo.remainingCalls);
      assert(!(await IOUtils.exists(orphanDir)), 'Orphan job-orphan-trial/ must be removed');

      const intMenu = await readToolsMenuState(win);
      assert(intMenu.parentLabel === 'PaperGuide（上次中断）', 'Interrupted parent menu mismatch: ' + intMenu.parentLabel);
      assert(intMenu.statusLabel.startsWith('上次异常中断：'), 'Interrupted status menu mismatch: ' + intMenu.statusLabel);
      assertNoPercentOrEta(intMenu.statusLabel, 'interrupted menu');

      openTaskCenter();
      const intDoc = await waitFor(() => {
        if (!panel || panel.closed) return null;
        const doc = panel.document;
        const bar = doc?.getElementById('taskBar');
        if (!bar || bar.hidden) return null;
        if (doc.getElementById('taskBadge')?.textContent !== '上次异常中断') return null;
        return doc;
      }, 10000, 'interrupted taskBar UI');

      const barText = intDoc.getElementById('taskBar').textContent || '';
      const phaseText = intDoc.getElementById('taskPhase').textContent || '';
      const detailText = intDoc.getElementById('taskDetail').textContent || '';
      assert(phaseText.includes('异常中断') && phaseText.includes('未自动重发'), 'Interrupted phase mismatch: ' + phaseText);
      assert(detailText.includes('1 / 2 批'), 'Interrupted detail missing reusable batches: ' + detailText);
      assert(detailText.includes('2 次请求'), 'Interrupted detail missing remaining calls: ' + detailText);
      assert(!intDoc.getElementById('taskRetry').hidden, 'Interrupted taskRetry button must be visible');
      assertNoPercentOrEta(barText, 'interrupted taskBar');
      assert(recoverNetCalls === 0, 'openTaskCenter on interrupted task must make 0 calls');

      panel.__pgForceClosing = true;
      panel.close();
      await waitFor(() => !panel || panel.closed, 5000, 'close panel after interrupted UI check');
    });

    // Clean up synthetic crash fixtures & dismiss task so profile ends clean
    await IOUtils.remove(activePath, { ignoreAbsent: true }).catch(() => {});
    await IOUtils.remove(partPath, { ignoreAbsent: true }).catch(() => {});
    getTaskManager().dismissTask();
    await report('pg001-crash-recover ok reusable=1/2 remainingCalls=2 orphanCleaned=true netCalls=0');
  }

  // PG-002 Check 6: Live offline KaTeX rendering in preview window (inline + block + fallback + plain button untouched)
  {
    const mgr = resetTaskManager();
    const cfgMath = config(defaults, false);
    const runMath = runBackgroundTask({
      item,
      pdf,
      cfg: cfgMath,
      action: 'paper',
      fresh: true,
      transport: async (_c, _k, _sys, _content, usage) => {
        usage.push(1800);
        return {
          paperType: 'numerical',
          title: 'PG-002 预览窗口标准公式真机测试',
          abstract: '在预算 $100 内求解 $u_t + u u_x = 0$ 与 \\(f(x) = ax + b\\)。',
          focus: '核验行内公式 $L^2$ 与块级公式在预览窗的离线 KaTeX 渲染，变量 my_var_name 不被误改。',
          mechanism: '控制方程如下：\n$$\n\\frac{\\partial u}{\\partial t} + \\lambda_1 u \\frac{\\partial u}{\\partial x} = 0\n$$\n此外受损公式 $\\frac{1}{$ 安全降级。',
          route: [{ page: 5, label: '第 2 节', anchor: '2. Problem setup', why: '核对问题定义' }],
          visuals: [
            {
              kind: 'equation',
              page: 3,
              label: '式 (3)',
              anchor: '(3)',
              formula: 'MSE = MSE_u + MSE_f',
              why: '方程 $u_t + u u_x = 0$',
              reading: '变量 $u(t, x)$ 的物理意义，对 10%噪声稳健',
              numbers: '误差 $6.7\\mathrm{e}{-4}$',
              supports: '明确指出两项损失等权相加的适用边界',
            },
          ],
          questions: ['检查 $\\lambda_1$ 的作用？'],
        };
      },
    });
    await runMath.promise;
    await flushHistoryQueue();

    openTaskCenter();
    const katexInfo = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const doc = panel.document;
      const styleEl = doc.getElementById('pg-katex-css');
      const rendered = doc.querySelectorAll('#preview .pg-katex-rendered .katex');
      const displayRendered = doc.querySelectorAll('#preview pre.math.pg-katex-rendered .katex-display');
      if (!styleEl || rendered.length < 3 || displayRendered.length < 1) return null;
      const rect = rendered[0].getBoundingClientRect();
      if (!rect || rect.height <= 0 || rect.width <= 0) return null;
      const localBtn = doc.getElementById('local');
      const btnBg = localBtn ? panel.getComputedStyle(localBtn).backgroundColor : '';
      return {
        renderedCount: rendered.length,
        displayCount: displayRendered.length,
        firstSize: Math.round(rect.width) + 'x' + Math.round(rect.height),
        btnBg,
        hasCurrency: (doc.getElementById('preview').textContent || '').includes('$100'),
        hasSnake: (doc.getElementById('preview').textContent || '').includes('my_var_name'),
        hasKatexError: doc.querySelectorAll('#preview .katex-error').length,
      };
    }, 15000, 'PG-002 preview offline KaTeX render');

    assert(katexInfo.renderedCount >= 3, 'Expected >= 3 KaTeX rendered nodes in preview');
    assert(katexInfo.displayCount >= 1, 'Expected >= 1 KaTeX display block in preview');
    assert(katexInfo.btnBg && katexInfo.btnBg !== 'rgba(0, 0, 0, 0)', 'editor.css must NOT clobber #local button: ' + katexInfo.btnBg);
    assert(katexInfo.hasCurrency, 'Currency $100 must remain intact in preview');
    assert(katexInfo.hasSnake, 'Snake_case my_var_name must remain intact in preview');
    assert(katexInfo.hasKatexError === 0, 'Broken LaTeX must fall back without leaving .katex-error');

    panel.__pgForceClosing = true;
    panel.close();
    await waitFor(() => !panel || panel.closed, 5000, 'close panel after PG-002 KaTeX check');
    await report('pg002-preview-katex ok count=' + katexInfo.renderedCount + ' display=' + katexInfo.displayCount + ' size=' + katexInfo.firstSize + ' btnBg=' + katexInfo.btnBg);
  }

  // PG-001 P1 Check 7: Live serial queue UI, real Zotero.ProgressWindow background toast, and clearable history panel
  {
    const item2 = new Zotero.Item('journalArticle');
    item2.setField('title', 'Queued Second Paper for PG-001 P1');
    item2.setField('abstractNote', 'Second paper abstract for serial queue live verification.');
    await item2.saveTx();

    const mgr = resetTaskManager();
    const toasts = [];
    setNotificationHook(info => toasts.push(info));

    const gateQ = makeDeferred();
    const startedQ = makeDeferred();
    const cfgQ = config(defaults, false);
    const runQ = runBackgroundTask({
      item,
      pdf,
      cfg: cfgQ,
      action: 'paper',
      fresh: true,
      transport: async (_c, _k, _sys, _content, usage) => {
        usage.push(2100);
        startedQ.resolve();
        return await gateQ.promise;
      },
    });
    await startedQ.promise;
    mgr.markBackground(runQ.taskId);

    const enq = enqueuePaperTask({ item: item2, action: 'paper', manager: mgr });
    assert(enq.added === true && enq.duplicate === false, 'Enqueue second paper failed');
    const enqDup = enqueuePaperTask({ item: item2, action: 'paper', manager: mgr });
    assert(enqDup.added === false && enqDup.duplicate === true, 'Duplicate enqueue must be rejected');

    const qMenu = await readToolsMenuState(win);
    assert(qMenu.parentLabel.includes('排队 1'), 'Parent menu must reflect queue count: ' + qMenu.parentLabel);
    assert(qMenu.statusLabel.includes('另有 1 篇排队'), 'Status menu must reflect queue count: ' + qMenu.statusLabel);
    assertNoPercentOrEta(qMenu.statusLabel, 'queued menu');

    // Release background task -> triggers real Zotero.ProgressWindow toast & writes history.json
    gateQ.resolve({
      paperType: 'general',
      title: '队列与通知测试完成',
      abstract: '译文摘要',
      focus: '验证后台通知与历史记录。',
      route: [{ page: 5, label: '第 2 节', anchor: '2. Problem setup', why: '核对' }],
      questions: ['问题？'],
    });
    await runQ.promise;
    await flushHistoryQueue();
    setNotificationHook(null);

    assert(toasts.length >= 1 && toasts[0].payload?.status === 'completed', 'Background notification hook must fire');
    // Clean any auto-advanced window or open fresh task center to inspect history UI
    if (panel && !panel.closed) {
      panel.__pgForceClosing = true;
      panel.close();
      await waitFor(() => !panel || panel.closed, 5000, 'close panel before history UI check');
    }
    mgr.clearQueue();

    const histPath = join(HISTORY_FILE);
    assert(await IOUtils.exists(histPath), 'history.json must exist after completed tasks');
    const histRaw = await IOUtils.readUTF8(histPath);
    assert(!histRaw.includes('data:image/jpeg'), 'history.json must never contain page images');
    assert(!histRaw.includes('2. Problem setup'), 'history.json must never contain PDF body text');

    openTaskCenter();
    const histDoc = await waitFor(() => {
      if (!panel || panel.closed) return null;
      const doc = panel.document;
      if (typeof doc?.getElementById('historyToggle')?.onclick !== 'function') return null;
      return doc;
    }, 10000, 'historyToggle button ready');

    histDoc.getElementById('historyToggle').click();
    await waitFor(() => {
      const box = histDoc.getElementById('historyBox');
      if (!box || box.hidden) return false;
      return histDoc.querySelectorAll('#historyList .historyRow').length >= 1;
    }, 5000, 'historyBox rows rendered');
    const rowCountBeforeClear = histDoc.querySelectorAll('#historyList .historyRow').length;

    await clearTaskHistory();
    await flushHistoryQueue();
    assert(!(await IOUtils.exists(histPath)), 'history.json must be deleted after clearTaskHistory()');
    await waitFor(() => {
      return (histDoc.getElementById('historyList')?.textContent || '').includes('暂无任务历史记录');
    }, 5000, 'historyBox updated after clear');

    panel.__pgForceClosing = true;
    panel.close();
    await waitFor(() => !panel || panel.closed, 5000, 'close panel after P1 queue/history check');
    await report('pg001-p1-queue-toast-history ok toasts=' + toasts.length + ' rowsBeforeClear=' + rowCountBeforeClear + ' cleared=true');
  }

  // PG-005 Check 8: Real Zotero 10 non-modal confirmation (zero modal freeze when win covers panel)
  {
    const mgr = resetTaskManager();
    const countCommonDialogs = () => {
      let n = 0;
      const en = Services.wm.getEnumerator(null);
      while (en.hasMoreElements()) {
        const w = en.getNext();
        const href = String(w?.location?.href || '');
        if (href.includes('commonDialog')) n++;
      }
      return n;
    };

    // Provision a temporary dummy key in this disposable test profile so the REAL request() + non-modal confirm path executes
    const { host, saved: existingLogin } = credentials('DeepSeek');
    let addedDummyLogin = null;
    if (!existingLogin) {
      const login = Components.classes['@mozilla.org/login-manager/loginInfo;1'].createInstance(Components.interfaces.nsILoginInfo);
      login.init(host, null, 'PaperGuide', 'DeepSeek', 'sk-pg005-isolated-dummy-key', '', '');
      await Services.logins.addLoginAsync(login);
      addedDummyLogin = login;
    }

    let httpCalls = 0;
    let winTicks = 0;
    let panelTicks = 0;
    let maxWinGap = 0;
    let lastWinTs = Date.now();
    const winHb = win.setInterval(() => {
      const now = Date.now();
      const gap = now - lastWinTs;
      if (gap > maxWinGap) maxWinGap = gap;
      lastWinTs = now;
      winTicks++;
    }, 50);

    let panelHb = null;
    try {
      await withStubbedHttpRequest(async () => {
        httpCalls++;
        return {
          status: 200,
          responseText: JSON.stringify({
            usage: { total_tokens: 1600 },
            choices: [{
              finish_reason: 'stop',
              message: { content: JSON.stringify(makeMockGuidePayload('PG-005 非模态确认完成')) },
            }],
          }),
        };
      }, async () => {
        await win.ZoteroPane.selectItem(item.id);
        launch('paper');
        await waitFor(() => panel && !panel.closed && typeof panel.document?.getElementById('confirmOk')?.onclick === 'function', 10000, 'PG-005 panel ready');

        panelHb = panel.setInterval(() => { panelTicks++; }, 50);
        // Simulate main window covering preview window (exact user freeze path)
        win.focus();
        await Zotero.Promise.delay(100);

        const nmCfg = config(defaults.replace('本地缓存=开启', '本地缓存=关闭'), false);
        const runConfirm = runBackgroundTask({
          item,
          pdf,
          cfg: nmCfg,
          action: 'paper',
          fresh: true,
          windowRef: panel,
        });

        await waitFor(() => getPendingConfirm() && getPendingConfirm().taskId === runConfirm.taskId, 30000, 'PG-005 pendingConfirm');
        await Zotero.Promise.delay(300);

        // Core PG-005 invariants: ZERO modal state on win & panel, ZERO commonDialog windows, active heartbeats!
        assert(win.windowUtils.isInModalState() === false, 'win MUST NOT be in modal state during confirm');
        assert(panel.windowUtils.isInModalState() === false, 'panel MUST NOT be in modal state during confirm');
        assert(countCommonDialogs() === 0, 'commonDialog count MUST be 0, got ' + countCommonDialogs());
        assert(httpCalls === 0, 'HTTP must NOT fire before user clicks #confirmOk: ' + httpCalls);
        assert(winTicks >= 3 && panelTicks >= 3, 'Heartbeats must keep ticking without freeze: win=' + winTicks + ' panel=' + panelTicks);

        const confirmMenu = await readToolsMenuState(win);
        assert(confirmMenu.parentLabel === 'PaperGuide（待确认）', 'Confirm parent menu mismatch: ' + confirmMenu.parentLabel);
        assert(confirmMenu.statusLabel.startsWith('待确认发送：'), 'Confirm status menu mismatch: ' + confirmMenu.statusLabel);
        assertNoPercentOrEta(confirmMenu.statusLabel, 'PG-005 confirming menu');

        // Re-activate via openTaskCenter() while covered by win -> must NOT freeze and #confirmBox must be visible
        openTaskCenter();
        const confirmDoc = await waitFor(() => {
          if (!panel || panel.closed) return null;
          const box = panel.document.getElementById('confirmBox');
          if (!box || box.hidden) return null;
          return panel.document;
        }, 5000, 'PG-005 #confirmBox visible');
        assert(win.windowUtils.isInModalState() === false, 'win must remain non-modal after openTaskCenter()');
        assert(panel.windowUtils.isInModalState() === false, 'panel must remain non-modal after openTaskCenter()');
        assert(countCommonDialogs() === 0, 'commonDialog count must remain 0 after openTaskCenter()');
        assert((confirmDoc.getElementById('confirmBody').textContent || '').includes('1 次请求'), 'confirmBody missing call count');

        // Click #confirmOk -> immediately proceeds and completes with 1 HTTP call
        confirmDoc.getElementById('confirmOk').click();
        await runConfirm.promise;
        await flushSnapshotQueue();
        await flushHistoryQueue();

        assert(httpCalls === 1, 'Clicking #confirmOk must trigger strictly 1 HTTP call, got ' + httpCalls);
        assert(getPendingConfirm() === null, 'pendingConfirm must clear after confirmOk');
        assert(mgr.getTask()?.status === 'completed', 'Task must complete after confirmOk, got ' + mgr.getTask()?.status);

        // 8B: Close preview window during CONFIRMING -> reopen via openTaskCenter() -> #confirmBox restored -> #confirmCancel releases with 0 extra calls
        const absCfg = config(defaults.replace('阅读范围=全文图文', '阅读范围=仅摘要').replace('本地缓存=开启', '本地缓存=关闭'), false);
        const runDecline = runBackgroundTask({
          item,
          pdf,
          cfg: absCfg,
          action: 'paper',
          fresh: true,
          windowRef: panel,
        });
        await waitFor(() => getPendingConfirm() && getPendingConfirm().taskId === runDecline.taskId, 5000, 'PG-005 8B pendingConfirm');
        await withStubbedConfirmEx(() => 0, async () => {
          panel.dispatchEvent(new panel.Event('close', { cancelable: true }));
          await waitFor(() => !panel || panel.closed, 5000, 'PG-005 8B close panel during confirming');
        });
        assert(getPendingConfirm()?.taskId === runDecline.taskId, 'Closing panel with 后台继续 must keep pendingConfirm alive');

        openTaskCenter();
        const reopenedConfirmDoc = await waitFor(() => {
          if (!panel || panel.closed) return null;
          const box = panel.document.getElementById('confirmBox');
          if (!box || box.hidden) return null;
          return panel.document;
        }, 10000, 'PG-005 8B reopened #confirmBox visible');
        assert(countCommonDialogs() === 0, '8B reopened confirm must have 0 commonDialogs');
        reopenedConfirmDoc.getElementById('confirmCancel').click();
        await runDecline.promise;
        await flushSnapshotQueue();
        assert(httpCalls === 1, 'Clicking #confirmCancel must add 0 HTTP calls, got ' + httpCalls);
        assert(mgr.isActive() === false && mgr.getTask() === null, 'Declining confirm must release occupancy back to idle');
      });
    } finally {
      win.clearInterval(winHb);
      if (panelHb && panel && !panel.closed) {
        try { panel.clearInterval(panelHb); } catch {}
      }
      if (addedDummyLogin) {
        try { Services.logins.removeLogin(addedDummyLogin); } catch {}
      }
      if (panel && !panel.closed) {
        panel.__pgForceClosing = true;
        panel.close();
        await waitFor(() => !panel || panel.closed, 5000, 'close panel after PG-005 check');
      }
    }

    await report('pg005-nonmodal-confirm ok httpCalls=' + httpCalls + ' winTicks=' + winTicks + ' panelTicks=' + panelTicks + ' maxWinGap=' + maxWinGap + 'ms');
  }

  return report('done');
}
