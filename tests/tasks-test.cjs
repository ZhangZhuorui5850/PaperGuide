const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');

const TASKS_PATH = path.resolve(__dirname, '..', 'src', 'lib', 'tasks.js');
const TASKS_SRC = fs.readFileSync(TASKS_PATH, 'utf8');

function assertNoPercentOrEta(text, label) {
  assert.equal(typeof text, 'string', `${label}: expected string`);
  assert.equal(text.includes('%'), false, `${label}: must not contain '%' -> ${text}`);
  assert.equal(text.includes('％'), false, `${label}: must not contain '％' -> ${text}`);
  assert.equal(/预计剩余|剩余时间|\bETA\b/i.test(text), false, `${label}: must not contain ETA wording -> ${text}`);
}

function testModuleLoading() {
  console.log('1. Module loading (CommonJS + VM sandbox with & without AbortController)');

  // 1a. CommonJS require
  const cjs = require(TASKS_PATH);
  assert.equal(typeof cjs.createTaskManager, 'function');
  assert.equal(typeof cjs.serializeSnapshot, 'function');
  assert.equal(typeof cjs.restoreInterruptedSnapshot, 'function');
  assert.equal(globalThis.PG_Tasks, cjs, 'CommonJS load must also attach globalThis.PG_Tasks');

  // 1b. VM sandbox simulating Zotero loadSubScript WITHOUT AbortController
  const noAcSandbox = { Date, Math, Error, TypeError, Object, Array, Number, String, Boolean, Set, Map };
  const noAcCtx = vm.createContext(noAcSandbox);
  vm.runInContext(TASKS_SRC, noAcCtx, { filename: 'src/lib/tasks.js' });
  assert.ok(noAcCtx.PG_Tasks, 'VM sandbox must attach PG_Tasks on global root');
  assert.equal(typeof noAcCtx.PG_Tasks.createTaskManager, 'function');

  const fallbackMgr = noAcCtx.PG_Tasks.createTaskManager();
  const { task, token, abortController } = fallbackMgr.beginTask({ itemTitle: 'Sandbox Paper' });
  let listenerFired = false;
  abortController.signal.addEventListener('abort', () => { listenerFired = true; });
  assert.equal(abortController.signal.aborted, false);
  assert.equal(fallbackMgr.cancelTask(task.id, 'test-cancel'), true);
  assert.equal(abortController.signal.aborted, true);
  assert.equal(listenerFired, true);
  assert.equal(token.cancelled, true);

  // 1c. VM sandbox WITH native AbortController
  const withAcSandbox = { AbortController, Date, Math, Error, TypeError, Object, Array, Number, String, Boolean, Set, Map };
  const withAcCtx = vm.createContext(withAcSandbox);
  vm.runInContext(TASKS_SRC, withAcCtx, { filename: 'src/lib/tasks.js' });
  const nativeMgr = withAcCtx.PG_Tasks.createTaskManager();
  const started = nativeMgr.beginTask({ itemTitle: 'Native AC Paper' });
  assert.equal(started.abortController instanceof AbortController, true);
  nativeMgr.cancelTask(started.task.id);
  assert.equal(started.abortController.signal.aborted, true);

  console.log('  PASS: Module loading');
}

function testFullLifecycleAndSubscribers() {
  console.log('2. Full lifecycle (idle -> preparing -> confirming -> running -> completed -> idle) & subscribers');
  const PG_Tasks = require(TASKS_PATH);

  let clock = 1700000000000;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });
  const events = [];
  const unsub = mgr.subscribe((taskView, ev) => {
    events.push({ type: ev.type, status: ev.status, prevStatus: ev.prevStatus, id: ev.taskId, phase: taskView?.phase || null });
  });

  // Initial idle
  assert.equal(mgr.getStatus(), 'idle');
  assert.equal(mgr.isActive(), false);
  assert.equal(mgr.getTask(), null);
  assert.equal(PG_Tasks.isActive(null), false);
  assert.equal(PG_Tasks.formatMenuLabel(null).includes('空闲'), true);
  assert.equal(PG_Tasks.formatStatusSummary(null).includes('空闲'), true);
  assert.deepEqual(PG_Tasks.getAvailableActions(null), ['start']);

  // Begin task -> preparing
  const { task: t1, token } = mgr.beginTask({
    itemKey: 'ITEM0001',
    itemID: 101,
    libraryID: 1,
    itemTitle: 'Physics-informed neural networks',
    pdfKey: 'PDF00001',
    pdfID: 102,
    pdfName: 'pinn.pdf',
    action: 'paper',
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    full: true,
    review: false,
    cacheEnabled: true,
  });

  assert.equal(t1.status, 'preparing');
  assert.equal(t1.phase, 'init');
  assert.equal(t1.actionLabel, '生成论文笔记');
  assert.equal(t1.modeLabel, '论文笔记');
  assert.equal(mgr.isActive(), true);
  assert.equal(PG_Tasks.isActive(t1), true);
  assert.equal(mgr.isCurrent(t1.id), true);
  assert.equal(token.cancelled, false);

  // Starting another task while active must throw TASK_ACTIVE and NOT overwrite
  assert.throws(
    () => mgr.beginTask({ itemKey: 'ITEM0002', itemTitle: 'Conflicting Paper' }),
    err => err.code === 'TASK_ACTIVE' && err.activeTask.id === t1.id
  );
  assert.equal(mgr.getTask().id, t1.id);
  assert.equal(mgr.getTask().itemKey, 'ITEM0001');

  // Cannot dismiss an active task
  assert.equal(mgr.dismissTask(t1.id), false);
  assert.equal(mgr.clearCompleted(), false);

  // Preparing: cache -> extract with page progress
  clock += 2000;
  assert.equal(mgr.setPhase(t1.id, 'cache', '检查本地缓存…'), true);
  clock += 3000;
  assert.equal(mgr.setPhase(t1.id, 'extract', '正在提取正文与页图'), true);
  assert.equal(mgr.setPageProgress(t1.id, 4, 12, '提取正文与页图'), true);
  assert.deepEqual(mgr.getTask().pageProgress, { current: 4, total: 12, label: '提取正文与页图' });

  // Confirming
  clock += 5000;
  assert.equal(mgr.setPhase(t1.id, 'confirm', '等待用户确认发送', {
    digest: 'digest-abc',
    ranges: [[0, 12]],
  }), true);
  assert.equal(mgr.getStatus(), 'confirming');
  assert.equal(mgr.isActive(), true);
  assert.equal(mgr.getTask().totalParts, 1);
  assert.equal(mgr.getTask().totalPages, 12);

  // Running: request -> parse -> crop
  clock += 4000;
  assert.equal(mgr.beginRequest(t1.id, { current: 1, total: 1, timeoutMs: 360000 }), true);
  assert.equal(mgr.getStatus(), 'running');
  assert.equal(mgr.getTask().phase, 'request');
  assert.deepEqual(mgr.getTask().requestProgress, {
    current: 1,
    total: 1,
    startedAt: clock,
    timeoutMs: 360000,
  });

  clock += 15000;
  assert.equal(mgr.setPhase(t1.id, 'parse', '正在核对页码锚点…'), true);
  clock += 2000;
  assert.equal(mgr.setPhase(t1.id, 'crop', '本地裁切原图'), true);
  assert.equal(mgr.setPageProgress(t1.id, 2, 3, '裁切原图'), true);

  // Completed
  clock += 3000;
  const mockRecord = { digest: 'digest-abc', result: { title: '物理信息神经网络' } };
  assert.equal(mgr.completeTask(t1.id, {
    record: mockRecord,
    summary: '导读已生成 · 1 次请求',
    notice: '请核对后点击保存子笔记。',
  }), true);

  const done = mgr.getTask();
  assert.equal(done.status, 'completed');
  assert.equal(done.phase, 'done');
  assert.equal(done.finishedAt, clock);
  assert.equal(done.savedNoteId, null, 'Must never auto-save note');
  assert.equal(done.result, mockRecord);
  assert.equal(mgr.isActive(), false);
  assert.equal(mgr.isCurrent(t1.id), false);
  assert.deepEqual(PG_Tasks.getAvailableActions(done), ['open_preview', 'save_note', 'dismiss']);

  // Mark saved after user confirmation
  clock += 1000;
  assert.equal(mgr.markSaved(t1.id, 555), true);
  assert.equal(mgr.getTask().savedNoteId, 555);
  assert.deepEqual(PG_Tasks.getAvailableActions(mgr.getTask()), ['open_preview', 'dismiss']);

  // Dismiss -> idle
  assert.equal(mgr.dismissTask(t1.id), true);
  assert.equal(mgr.getStatus(), 'idle');
  assert.equal(mgr.getTask(), null);

  // Verify subscriber received events and unsubscribe works
  assert.ok(events.length >= 10);
  assert.equal(events[0].type, 'begin');
  assert.equal(events[events.length - 1].type, 'dismiss');
  assert.equal(events[events.length - 1].status, 'idle');

  const countBeforeUnsub = events.length;
  unsub();
  mgr.beginTask({ itemTitle: 'After Unsub' });
  assert.equal(events.length, countBeforeUnsub, 'Unsubscribed listener must not receive further events');

  console.log('  PASS: Full lifecycle & subscribers');
}

function testFormattingAndNoPercentOrEta() {
  console.log('3. Progress & duration formatting (strictly no % or ETA)');
  const PG_Tasks = require(TASKS_PATH);

  // formatDuration
  assert.equal(PG_Tasks.formatDuration(0), '0 秒');
  assert.equal(PG_Tasks.formatDuration(-500), '0 秒');
  assert.equal(PG_Tasks.formatDuration(NaN), '0 秒');
  assert.equal(PG_Tasks.formatDuration(12900), '12 秒');
  assert.equal(PG_Tasks.formatDuration(60000), '1 分');
  assert.equal(PG_Tasks.formatDuration(65000), '1 分 5 秒');
  assert.equal(PG_Tasks.formatDuration(360000), '6 分');
  assert.equal(PG_Tasks.formatDuration(3665000), '1 小时 1 分 5 秒');

  // formatPageProgress
  const pageText = PG_Tasks.formatPageProgress({ current: 7, total: 24, label: '渲染页图' });
  assert.equal(pageText, '渲染页图 7 / 24 页');
  assertNoPercentOrEta(pageText, 'formatPageProgress');

  // formatRequestProgress
  const reqStart = 1700000000000;
  const reqNow = reqStart + 75000;
  const reqText = PG_Tasks.formatRequestProgress(
    { current: 2, total: 4, startedAt: reqStart, timeoutMs: 360000 },
    reqNow
  );
  assert.equal(reqText.includes('请求 2 / 4'), true);
  assert.equal(reqText.includes('1 分 15 秒'), true);
  assert.equal(reqText.includes('6 分'), true);
  assertNoPercentOrEta(reqText, 'formatRequestProgress');

  // Test across all states in manager
  let clock = reqStart;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });

  const outputs = [
    ['idle summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)],
    ['idle menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)],
  ];

  const { task: t } = mgr.beginTask({
    itemTitle: 'Attention Is All You Need',
    action: 'review',
  });
  clock += 5000;
  mgr.setPhase(t.id, 'extract');
  mgr.setPageProgress(t.id, 3, 15, '提取正文与页图');
  outputs.push(['extract summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)]);
  outputs.push(['extract menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)]);
  assert.equal(outputs[outputs.length - 2][1].includes('3 / 15 页'), true);
  assert.equal(outputs[outputs.length - 1][1].includes('3/15 页'), true);

  clock += 10000;
  mgr.setPhase(t.id, 'confirm', '等待发送确认');
  const confirmSummary = PG_Tasks.formatStatusSummary(mgr.getTask(), clock);
  const confirmMenu = PG_Tasks.formatMenuLabel(mgr.getTask(), clock);
  assert.equal(mgr.getTask().pageProgress, null, 'Leaving extract phase must clear stale pageProgress');
  assert.equal(mgr.getTask().totalPages, 15, 'Leaving extract phase must preserve totalPages');
  assert.equal(confirmSummary.includes('3 / 15 页'), false, 'Confirm summary must not show stale page progress: ' + confirmSummary);
  assert.equal(confirmMenu.includes('3/15 页'), false, 'Confirm menu must not show stale page progress: ' + confirmMenu);
  assert.equal(confirmMenu.startsWith('待确认发送：'), true, 'Confirm menu must show 待确认发送： prefix: ' + confirmMenu);
  outputs.push(['confirm summary', confirmSummary]);
  outputs.push(['confirm menu', confirmMenu]);

  mgr.markBackground(t.id);
  mgr.beginRequest(t.id, { current: 2, total: 3, timeoutMs: 360000 });
  clock += 42000;
  const runSummary = PG_Tasks.formatStatusSummary(mgr.getTask(), clock);
  const runMenu = PG_Tasks.formatMenuLabel(mgr.getTask(), clock);
  outputs.push(['running summary', runSummary]);
  outputs.push(['running menu', runMenu]);
  assert.equal(runSummary.includes('后台运行中'), true);
  assert.equal(runSummary.includes('请求 2 / 3'), true);
  assert.equal(runSummary.includes('42 秒'), true);
  assert.equal(runSummary.includes('6 分'), true);
  assert.equal(runMenu.includes('2/3'), true);
  assert.equal(runMenu.includes('42 秒'), true);
  assert.equal(runMenu.includes('6 分'), true);

  clock += 10000;
  mgr.completeTask(t.id, { record: { ok: true }, summary: '综述导读完成' });
  outputs.push(['completed summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)]);
  outputs.push(['completed menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)]);

  const { task: t2 } = mgr.beginTask({ itemTitle: 'Paper Cancel Test', action: 'partial:translation' });
  mgr.cancelTask(t2.id);
  outputs.push(['cancelled summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)]);
  outputs.push(['cancelled menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)]);

  const { task: t3 } = mgr.beginTask({ itemTitle: 'Paper Timeout Test', action: 'fresh' });
  mgr.timeoutTask(t3.id);
  outputs.push(['timed_out summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)]);
  outputs.push(['timed_out menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)]);

  const { task: t4 } = mgr.beginTask({ itemTitle: 'Paper Fail Test', action: 'partial:visuals' });
  mgr.failTask(t4.id, 'HTTP 429 · 额度受限');
  outputs.push(['failed summary', PG_Tasks.formatStatusSummary(mgr.getTask(), clock)]);
  outputs.push(['failed menu', PG_Tasks.formatMenuLabel(mgr.getTask(), clock)]);

  const restored = PG_Tasks.restoreInterruptedSnapshot({
    id: 'task-99',
    status: 'running',
    itemTitle: 'Interrupted Paper',
    action: 'paper',
    phase: 'request',
    full: true,
    ranges: [[0, 36], [36, 72]],
    totalParts: 2,
    totalPages: 72,
    startedAt: reqStart,
    updatedAt: reqStart + 30000,
  }, { hasPending: false, parts: [{ a: 0, b: 36, valid: true }] }, clock);
  outputs.push(['interrupted summary', PG_Tasks.formatStatusSummary(restored, clock)]);
  outputs.push(['interrupted menu', PG_Tasks.formatMenuLabel(restored, clock)]);

  for (const [label, text] of outputs) {
    assertNoPercentOrEta(text, label);
  }

  console.log('  PASS: Progress & duration formatting');
}

function testCancellationAbortHooksAndLateResponseIsolation() {
  console.log('4. Cancellation releases lock immediately, triggers abort hooks & isolates late responses');
  const PG_Tasks = require(TASKS_PATH);

  let clock = 1700001000000;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });
  const { task: t1, token: tok1, abortController: ac1 } = mgr.beginTask({
    itemKey: 'PAPER_A',
    itemTitle: 'Paper A',
    action: 'paper',
  });

  const hookCalls = [];
  // Replaceable HTTP hook: first hook should be replaced and NEVER called.
  tok1.setAbortHook(() => hookCalls.push('http-1-stale'));
  tok1.setAbortHook(reason => hookCalls.push('http-2-current:' + reason));
  // Additional independent hooks including one that throws.
  tok1.onCancel(() => {
    hookCalls.push('throwing-hook');
    throw new Error('simulated XHR abort error');
  });
  mgr.registerAbortHook(t1.id, reason => hookCalls.push('extra-hook:' + reason));

  let acAborted = false;
  ac1.signal.addEventListener('abort', () => { acAborted = true; });

  clock += 8000;
  assert.equal(mgr.cancelTask(t1.id, '用户点击取消'), true);

  // Immediately released & hooks triggered
  assert.equal(mgr.isActive(), false, 'isActive() must be false immediately after cancel');
  assert.equal(mgr.isCurrent(t1.id), false, 'isCurrent(oldId) must be false immediately after cancel');
  assert.equal(tok1.cancelled, true);
  assert.throws(() => tok1.throwIfCancelled(), err => err.code === 'TASK_CANCELLED');
  assert.equal(acAborted, true);
  assert.equal(ac1.signal.aborted, true);
  assert.equal(hookCalls.includes('http-1-stale'), false, 'Replaced HTTP abort hook must not be called');
  assert.equal(hookCalls.includes('http-2-current:用户点击取消'), true);
  assert.equal(hookCalls.includes('throwing-hook'), true);
  assert.equal(hookCalls.includes('extra-hook:用户点击取消'), true);

  const cancelledTask = mgr.getTask();
  assert.equal(cancelledTask.status, 'cancelled');
  assert.equal(cancelledTask.cancelled, true);
  assert.equal(cancelledTask.notice, '已取消任务，已发送的请求仍可能产生计费。');

  // Late response from cancelled task MUST be silently ignored
  assert.equal(mgr.updateTask(t1.id, { lastMessage: 'late update' }), false);
  assert.equal(mgr.setPhase(t1.id, 'parse', 'late parse'), false);
  assert.equal(mgr.setPageProgress(t1.id, 10, 10, 'late page'), false);
  assert.equal(mgr.beginRequest(t1.id, { current: 2, total: 2 }), false);
  assert.equal(mgr.completeTask(t1.id, { record: { poisoned: true }, summary: 'late complete' }), false);
  assert.equal(mgr.failTask(t1.id, 'late failure'), false);
  assert.equal(mgr.getTask().status, 'cancelled');
  assert.equal(mgr.getTask().result, null);

  // Immediately start a new task B while late responses from A keep arriving
  clock += 1000;
  const { task: t2, token: tok2 } = mgr.beginTask({
    itemKey: 'PAPER_B',
    itemTitle: 'Paper B',
    action: 'review',
  });
  assert.notEqual(t2.id, t1.id);
  assert.equal(mgr.isActive(), true);
  assert.equal(mgr.isCurrent(t2.id), true);
  assert.equal(mgr.isCurrent(t1.id), false);
  assert.equal(tok2.cancelled, false);

  // Late responses from A must NOT pollute or cancel task B
  assert.equal(mgr.updateTask(t1.id, { itemTitle: 'CORRUPTED', lastMessage: 'stale' }), false);
  assert.equal(mgr.completeTask(t1.id, { record: { from: 'A' }, summary: 'stale A' }), false);
  assert.equal(mgr.failTask(t1.id, 'stale A error'), false);
  assert.equal(mgr.cancelTask(t1.id), false);

  assert.equal(mgr.getTask().id, t2.id);
  assert.equal(mgr.getTask().itemTitle, 'Paper B');
  assert.equal(mgr.getTask().status, 'preparing');

  // Task B completes normally with its own result
  const recB = { from: 'B', result: { title: '论文 B 综述' } };
  assert.equal(mgr.completeTask(t2.id, { record: recB, summary: '论文 B 完成' }), true);
  assert.equal(mgr.getTask().id, t2.id);
  assert.equal(mgr.getTask().result, recB);

  // Duplicate late completion on B is also rejected
  assert.equal(mgr.completeTask(t2.id, { record: { from: 'B-dup' } }), false);
  assert.equal(mgr.getTask().result, recB);

  console.log('  PASS: Cancellation, abort hooks & late response isolation');
}

function testTimeoutAndFailureHandling() {
  console.log('5. Timeout and failure release occupancy & preserve error reasons');
  const PG_Tasks = require(TASKS_PATH);

  let clock = 1700002000000;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });

  // Timeout scenario
  const { task: t1 } = mgr.beginTask({ itemTitle: 'Slow Paper' });
  mgr.beginRequest(t1.id, { current: 1, total: 2, timeoutMs: 360000 });
  clock += 360000;
  assert.equal(mgr.timeoutTask(t1.id, '请求 1 / 2 等待超过 360 秒超时'), true);
  assert.equal(mgr.isActive(), false);
  assert.equal(mgr.isCurrent(t1.id), false);
  assert.equal(mgr.getStatus(), 'timed_out');
  assert.equal(mgr.getTask().error, '请求 1 / 2 等待超过 360 秒超时');
  assert.equal(mgr.getTask().notice, PG_Tasks.TIMEOUT_BILLING_NOTICE);
  // Late response after timeout is blocked
  assert.equal(mgr.completeTask(t1.id, { record: { late: true } }), false);
  assert.equal(mgr.getTask().result, null);

  // Failure scenario (Error object)
  const { task: t2 } = mgr.beginTask({ itemTitle: 'Rate-limited Paper' });
  assert.equal(mgr.failTask(t2.id, new Error('HTTP 429 · 额度或速率受限。可能已计费，未自动重试。')), true);
  assert.equal(mgr.isActive(), false);
  assert.equal(mgr.getStatus(), 'failed');
  assert.equal(mgr.getTask().error.includes('HTTP 429'), true);
  assert.equal(mgr.completeTask(t2.id, { record: { late: true } }), false);

  // Can dismiss failed state back to idle
  assert.equal(mgr.clearCompleted(), true);
  assert.equal(mgr.getStatus(), 'idle');

  console.log('  PASS: Timeout and failure handling');
}

function testBackgroundAndNoCacheSessionRecovery() {
  console.log('6. Background continuation & in-session result recovery when cacheEnabled = false');
  const PG_Tasks = require(TASKS_PATH);

  let clock = 1700003000000;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });

  const { task: t } = mgr.beginTask({
    itemKey: 'NOCACHE1',
    itemTitle: 'Confidential-free No-Cache Paper',
    pdfKey: 'NCPDF001',
    action: 'paper',
    cacheEnabled: false,
  });

  mgr.beginRequest(t.id, { current: 1, total: 1 });
  // User closes preview window and picks "后台继续"
  assert.equal(mgr.markBackground(t.id), true);
  assert.equal(mgr.getTask().backgrounded, true);
  assert.equal(mgr.isActive(), true);

  // Task finishes in background without disk cache
  clock += 20000;
  const sessionRecord = {
    digest: 'no-cache-digest',
    result: { title: '关闭缓存时的会话结果', focus: '验证可找回' },
    pageTexts: ['Private text that must stay in memory only'],
  };
  assert.equal(mgr.completeTask(t.id, {
    record: sessionRecord,
    summary: '后台生成完成（未写磁盘缓存）',
  }), true);

  // User reopens PaperGuide in same session -> result is intact and unsaved
  const recovered = mgr.getTask();
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.cacheEnabled, false);
  assert.equal(recovered.backgrounded, true);
  assert.equal(recovered.savedNoteId, null);
  assert.equal(recovered.result, sessionRecord);
  assert.equal(recovered.result.result.title, '关闭缓存时的会话结果');

  // Snapshot MUST NOT include result or pageTexts
  const snap = mgr.getSnapshot();
  assert.equal(Object.hasOwn(snap, 'result'), false);
  assert.equal(Object.hasOwn(snap, 'pageTexts'), false);
  assert.equal(JSON.stringify(snap).includes('Private text that must stay in memory only'), false);

  console.log('  PASS: Background continuation & no-cache session recovery');
}

function testSnapshotStripsSensitiveData() {
  console.log('7. Snapshot serialization strips all sensitive fields');
  const PG_Tasks = require(TASKS_PATH);

  assert.equal(PG_Tasks.serializeSnapshot(null), null);
  assert.equal(PG_Tasks.serializeSnapshot({ status: 'idle' }), null);

  const pollutedTask = {
    id: 'task-42',
    status: 'running',
    itemKey: 'ITEM4242',
    itemID: 420,
    libraryID: 1,
    itemTitle: 'Deep Learning Theory',
    pdfKey: 'PDF42424',
    pdfID: 421,
    pdfName: 'dl-theory.pdf',
    action: 'paper',
    phase: 'request',
    digest: 'sha256-digest-0042',
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    full: true,
    review: false,
    cacheEnabled: true,
    backgrounded: true,
    ranges: [[0, 36], [36, 60]],
    totalParts: 2,
    totalPages: 60,
    pageProgress: { current: 60, total: 60, label: '提取正文', secret: 'leak-page' },
    requestProgress: {
      current: 2,
      total: 3,
      startedAt: 1700004000000,
      timeoutMs: 360000,
      body: 'FULL-REQUEST-BODY-LEAK',
      headers: { Authorization: 'Bearer sk-secret-header-token-99999' },
    },
    startedAt: 1700003990000,
    updatedAt: 1700004010000,
    lastMessage: 'Request error with accidental key sk-1234567890abcdef and AIzaSyDummySecretKey123456',
    // Forbidden sensitive fields injected at top level:
    key: 'sk-top-level-key-1234567890',
    apiKey: 'sk-api-key-9876543210',
    password: 'super-secret-password',
    token: 'secret-bearer-token',
    pageTexts: ['Page 1 full manuscript text...'],
    texts: ['Another full text copy'],
    image: 'data:image/jpeg;base64,AAAAABBBBB',
    images: ['data:image/jpeg;base64,CCCCC'],
    result: { title: '敏感译文正文', abstract: '完整摘要' },
    raw: { rawModelOutput: 'raw json output' },
    body: '{"messages":[{"role":"user","content":"entire paper"}]}',
    prompt: 'Custom private prompt instructions',
  };

  const snap = PG_Tasks.serializeSnapshot(pollutedTask);
  assert.ok(snap);

  const forbiddenKeys = [
    'key', 'apiKey', 'password', 'token', 'secret', 'authorization', 'headers',
    'pageTexts', 'texts', 'image', 'images', 'result', 'raw', 'body', 'payload', 'prompt',
  ];
  for (const k of forbiddenKeys) {
    assert.equal(Object.hasOwn(snap, k), false, `Snapshot must NOT contain key '${k}'`);
  }
  assert.equal(Object.hasOwn(snap.requestProgress, 'body'), false);
  assert.equal(Object.hasOwn(snap.requestProgress, 'headers'), false);
  assert.equal(Object.hasOwn(snap.pageProgress, 'secret'), false);

  const serialized = JSON.stringify(snap);
  for (const leak of [
    'sk-top-level-key',
    'sk-api-key',
    'super-secret-password',
    'secret-bearer-token',
    'Page 1 full manuscript text',
    'Another full text copy',
    'data:image/jpeg;base64',
    '敏感译文正文',
    'raw json output',
    'FULL-REQUEST-BODY-LEAK',
    'Custom private prompt',
    'sk-1234567890abcdef',
    'AIzaSyDummySecretKey123456',
    'sk-secret-header-token',
    'leak-page',
  ]) {
    assert.equal(serialized.includes(leak), false, `Snapshot JSON must NOT leak '${leak}'`);
  }

  // Verify safe metadata preserved
  assert.equal(snap.id, 'task-42');
  assert.equal(snap.itemKey, 'ITEM4242');
  assert.equal(snap.itemID, 420);
  assert.equal(snap.itemTitle, 'Deep Learning Theory');
  assert.equal(snap.pdfKey, 'PDF42424');
  assert.equal(snap.pdfName, 'dl-theory.pdf');
  assert.equal(snap.action, 'paper');
  assert.equal(snap.phase, 'request');
  assert.equal(snap.digest, 'sha256-digest-0042');
  assert.equal(snap.model, 'deepseek-flash');
  assert.equal(snap.provider, 'DeepSeek');
  assert.equal(snap.full, true);
  assert.equal(snap.review, false);
  assert.deepEqual(snap.ranges, [[0, 36], [36, 60]]);
  assert.equal(snap.totalParts, 2);
  assert.equal(snap.totalPages, 60);
  assert.deepEqual(snap.requestProgress, {
    current: 2,
    total: 3,
    startedAt: 1700004000000,
    timeoutMs: 360000,
  });
  assert.equal(snap.lastMessage.includes('[REDACTED]'), true);

  console.log('  PASS: Snapshot strips sensitive data');
}

function testInterruptedSnapshotRecovery() {
  console.log('8. Interrupted snapshot recovery (.part multi-batch, all-parts, .pending, single-batch, early exit)');
  const PG_Tasks = require(TASKS_PATH);
  const now = 1700005000000;

  // 8a. Terminal snapshots return null
  for (const status of ['idle', 'completed', 'cancelled', 'failed', 'timed_out', 'interrupted']) {
    assert.equal(PG_Tasks.restoreInterruptedSnapshot({ id: 't', status }, {}, now), null);
  }

  // 8b. Multi-batch partial completion (3 batches, 1 valid .part)
  const multiSnap = {
    id: 'task-10',
    status: 'running',
    itemKey: 'MULTI001',
    itemID: 200,
    libraryID: 1,
    itemTitle: 'A Very Long Monograph',
    pdfKey: 'MULTIPDF',
    pdfName: 'monograph.pdf',
    action: 'paper',
    phase: 'request',
    digest: 'digest-multi-90',
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    full: true,
    review: false,
    cacheEnabled: true,
    ranges: [[0, 36], [36, 72], [72, 90]],
    totalParts: 3,
    totalPages: 90,
    requestProgress: { current: 2, total: 4, startedAt: now - 50000, timeoutMs: 360000 },
    startedAt: now - 120000,
    updatedAt: now - 20000,
  };

  const rPartial = PG_Tasks.restoreInterruptedSnapshot(
    multiSnap,
    {
      hasPending: false,
      parts: [
        { a: 0, b: 36, valid: true },
        { a: 36, b: 72, valid: false },
      ],
    },
    now
  );
  assert.equal(rPartial.status, 'interrupted');
  assert.equal(PG_Tasks.isActive(rPartial), false);
  assert.equal(rPartial.interruptedInfo.reusableParts, 1);
  assert.equal(rPartial.interruptedInfo.totalParts, 3);
  assert.equal(rPartial.interruptedInfo.reusablePages, 36);
  assert.equal(rPartial.interruptedInfo.totalPages, 90);
  assert.equal(rPartial.interruptedInfo.remainingCalls, 3, '2 remaining batches + 1 synthesis = 3 calls');
  assert.equal(rPartial.interruptedInfo.hasPending, false);
  assert.equal(rPartial.interruptedInfo.parts.length, 3);
  assert.equal(rPartial.interruptedInfo.parts[0].valid, true);
  assert.equal(rPartial.interruptedInfo.parts[1].valid, false);
  assert.equal(rPartial.interruptedInfo.parts[2].valid, false);
  assert.equal(rPartial.interruptedInfo.summary.includes('不会自动重发付费请求'), true);
  assert.equal(rPartial.interruptedInfo.summary.includes('1 / 3 批'), true);
  assert.equal(rPartial.interruptedInfo.summary.includes('3 次请求'), true);
  assert.equal(rPartial.retryPlan.estimatedCalls, 3);
  assert.equal(rPartial.retryPlan.requiresNetwork, true);
  assert.deepEqual(PG_Tasks.getAvailableActions(rPartial), ['retry', 'dismiss']);

  // 8c. Multi-batch all 3 parts completed, crashed during synthesis call -> 1 call remaining
  const rAllParts = PG_Tasks.restoreInterruptedSnapshot(
    multiSnap,
    {
      hasPending: false,
      parts: [
        { a: 0, b: 36, valid: true },
        { a: 36, b: 72, valid: true },
        { a: 72, b: 90, valid: true },
      ],
    },
    now
  );
  assert.equal(rAllParts.interruptedInfo.reusableParts, 3);
  assert.equal(rAllParts.interruptedInfo.reusablePages, 90);
  assert.equal(rAllParts.interruptedInfo.remainingCalls, 1, 'All 3 batches reusable -> only 1 synthesis call left');
  assert.equal(rAllParts.retryPlan.estimatedCalls, 1);

  // 8d. .pending exists -> offline recovery with 0 calls
  const rPending = PG_Tasks.restoreInterruptedSnapshot(
    multiSnap,
    {
      hasPending: true,
      parts: [
        { a: 0, b: 36, valid: true },
        { a: 36, b: 72, valid: true },
        { a: 72, b: 90, valid: true },
      ],
    },
    now
  );
  assert.equal(rPending.status, 'interrupted');
  assert.equal(rPending.interruptedInfo.hasPending, true);
  assert.equal(rPending.interruptedInfo.remainingCalls, 0);
  assert.equal(rPending.retryPlan.estimatedCalls, 0);
  assert.equal(rPending.retryPlan.requiresNetwork, false);
  assert.equal(rPending.interruptedInfo.summary.includes('0 次联网请求'), true);
  assert.equal(rPending.interruptedInfo.summary.includes('不会自动重发付费请求'), true);
  assert.deepEqual(PG_Tasks.getAvailableActions(rPending), ['recover_offline', 'dismiss']);

  // 8e. Single-batch interruption -> 0 reusable parts, 1 call remaining
  const singleSnap = {
    id: 'task-11',
    status: 'running',
    itemTitle: 'Short 10-Page Paper',
    action: 'paper',
    phase: 'request',
    digest: 'digest-single-10',
    full: true,
    ranges: [[0, 10]],
    totalParts: 1,
    totalPages: 10,
    startedAt: now - 30000,
    updatedAt: now - 10000,
  };
  const rSingle = PG_Tasks.restoreInterruptedSnapshot(singleSnap, { hasPending: false, parts: [] }, now);
  assert.equal(rSingle.interruptedInfo.reusableParts, 0);
  assert.equal(rSingle.interruptedInfo.totalParts, 1);
  assert.equal(rSingle.interruptedInfo.remainingCalls, 1);

  // 8f. Early preparing interruption before ranges known -> remainingCalls is null (honest unknown)
  const earlySnap = {
    id: 'task-12',
    status: 'preparing',
    itemTitle: 'Early Interrupted Paper',
    action: 'paper',
    phase: 'extract',
    full: true,
    ranges: [],
    totalParts: 0,
    totalPages: 0,
    startedAt: now - 5000,
    updatedAt: now - 1000,
  };
  const rEarly = PG_Tasks.restoreInterruptedSnapshot(earlySnap, {}, now);
  assert.equal(rEarly.status, 'interrupted');
  assert.equal(rEarly.interruptedInfo.remainingCalls, null);
  assert.equal(rEarly.retryPlan.estimatedCalls, null);
  assert.equal(rEarly.interruptedInfo.summary.includes('不会自动重发付费请求'), true);

  // 8g. Partial visuals & cacheEnabled=false MUST NOT reuse full-guide .part/.pending artifacts (H-1)
  const partialVisualsSnap = {
    id: 'task-13',
    status: 'running',
    itemTitle: 'Partial Visuals Paper',
    action: 'partial:visuals',
    phase: 'request',
    digest: 'digest-partial-vis',
    full: true,
    cacheEnabled: true,
    ranges: [[0, 36], [36, 72], [72, 90]],
    totalParts: 3,
    totalPages: 90,
    startedAt: now - 40000,
    updatedAt: now - 10000,
  };
  const rPartialVis = PG_Tasks.restoreInterruptedSnapshot(
    partialVisualsSnap,
    {
      hasPending: true,
      parts: [
        { a: 0, b: 36, valid: true },
        { a: 36, b: 72, valid: true },
      ],
    },
    now
  );
  assert.equal(rPartialVis.status, 'interrupted');
  assert.equal(rPartialVis.interruptedInfo.hasPending, false, 'partial:visuals must ignore full-guide .pending');
  assert.equal(rPartialVis.interruptedInfo.reusableParts, 0, 'partial:visuals must not reuse full-guide .part');
  assert.equal(rPartialVis.interruptedInfo.reusablePages, 0);
  assert.equal(rPartialVis.interruptedInfo.remainingCalls, 4, '3 batches + 1 synthesis = 4 calls');
  assert.equal(rPartialVis.retryPlan.estimatedCalls, 4);
  assert.equal(rPartialVis.retryPlan.requiresNetwork, true);
  assert.deepEqual(PG_Tasks.getAvailableActions(rPartialVis), ['retry', 'dismiss']);

  const partialVisPlanSingle = PG_Tasks.buildRetryPlan({
    action: 'partial:visuals',
    full: true,
    hasPending: true,
    totalParts: 1,
    reusableParts: 1,
    totalPages: 12,
    reusablePages: 12,
  });
  assert.equal(partialVisPlanSingle.hasPending, false);
  assert.equal(partialVisPlanSingle.reusableParts, 0);
  assert.equal(partialVisPlanSingle.estimatedCalls, 1);

  const noCacheSnap = {
    ...multiSnap,
    id: 'task-14',
    cacheEnabled: false,
  };
  const rNoCache = PG_Tasks.restoreInterruptedSnapshot(
    noCacheSnap,
    {
      hasPending: true,
      parts: [
        { a: 0, b: 36, valid: true },
        { a: 36, b: 72, valid: true },
      ],
    },
    now
  );
  assert.equal(rNoCache.interruptedInfo.hasPending, false, 'cacheEnabled=false must ignore .pending');
  assert.equal(rNoCache.interruptedInfo.reusableParts, 0, 'cacheEnabled=false must ignore .part');
  assert.equal(rNoCache.interruptedInfo.reusablePages, 0);
  assert.equal(rNoCache.interruptedInfo.remainingCalls, 4, '3 batches + 1 synthesis = 4 calls');
  assert.equal(rNoCache.retryPlan.estimatedCalls, 4);

  // 8h. Manager restoreInterrupted integrates smoothly and avoids taskId collision
  const mgr = PG_Tasks.createTaskManager({ now: () => now });
  const restoredInMgr = mgr.restoreInterrupted(multiSnap, {
    hasPending: false,
    parts: [{ a: 0, b: 36, valid: true }],
  });
  assert.ok(restoredInMgr);
  assert.equal(mgr.getStatus(), 'interrupted');
  assert.equal(mgr.isActive(), false);

  // Starting a fresh task after restore gets strictly higher non-colliding ID (> task-10)
  const { task: nextTask } = mgr.beginTask({ itemTitle: 'Retry Paper' });
  assert.equal(nextTask.id, 'task-11', 'Next task ID must advance past restored task-10');

  // Cannot restoreInterrupted while another task is active
  assert.equal(mgr.restoreInterrupted(multiSnap, {}), null);

  console.log('  PASS: Interrupted snapshot recovery');
}

function testSerialQueueAndQueueFormatting() {
  console.log('9. Serial queue (enqueue, dedupe, remove, clear, shift when idle, queue count labels)');
  const PG_Tasks = require(TASKS_PATH);

  let clock = 1700010000000;
  const mgr = PG_Tasks.createTaskManager({ now: () => clock });
  const queueEvents = [];
  mgr.subscribe((_view, ev) => {
    if (ev.type.startsWith('queue_')) {
      queueEvents.push({ type: ev.type, queueId: ev.queueId || null, queueLength: ev.queueLength });
    }
  });

  // Initially empty
  assert.equal(mgr.getQueueLength(), 0);
  assert.deepEqual(mgr.getQueue(), []);
  assert.equal(mgr.shiftNextQueuedTask(), null);
  assert.equal(mgr.clearQueue(), 0);
  assert.equal(queueEvents.length, 0);

  // Start active task A
  const { task: activeA } = mgr.beginTask({
    libraryID: 1,
    itemKey: 'ITEM_A',
    itemID: 10,
    itemTitle: 'Active Paper A',
    pdfKey: 'PDF_A',
    pdfID: 11,
    pdfName: 'a.pdf',
    action: 'paper',
    review: false,
  });

  // Enqueuing identical (libraryID, itemKey, pdfKey, action, review) while active -> duplicate
  const dupActive = mgr.enqueueTask({
    libraryID: 1,
    itemKey: 'ITEM_A',
    pdfKey: 'PDF_A',
    itemTitle: 'Active Paper A',
    action: 'paper',
    review: false,
  });
  assert.equal(dupActive.added, false);
  assert.equal(dupActive.duplicate, true);
  assert.equal(dupActive.reason, 'active');
  assert.equal(dupActive.item.id, activeA.id);
  assert.equal(mgr.getQueueLength(), 0);
  assert.equal(queueEvents.length, 0, 'Duplicate against active must not fire queue_add');

  // Same paper with different action/review IS allowed
  clock += 1000;
  const addReviewA = mgr.enqueueTask({
    libraryID: 1,
    itemKey: 'ITEM_A',
    itemID: 10,
    itemTitle: 'Active Paper A',
    pdfKey: 'PDF_A',
    pdfID: 11,
    pdfName: 'a.pdf',
    action: 'review',
    review: true,
    full: true,
    fresh: false,
    scope: 'full',
  });
  assert.equal(addReviewA.added, true);
  assert.equal(addReviewA.duplicate, false);
  assert.equal(addReviewA.item.queueId, 'queue-1');
  assert.equal(addReviewA.item.addedAt, clock);
  assert.equal(addReviewA.item.modeLabel, '综述笔记');
  assert.equal(mgr.getQueueLength(), 1);

  // Enqueue paper B and paper C
  clock += 1000;
  const addB = mgr.enqueueTask({
    libraryID: 1,
    itemKey: 'ITEM_B',
    itemID: 20,
    itemTitle: 'Queued Paper B',
    pdfKey: 'PDF_B',
    pdfID: 21,
    pdfName: 'b.pdf',
    action: 'paper',
    review: false,
    full: true,
  });
  assert.equal(addB.added, true);
  assert.equal(addB.item.queueId, 'queue-2');

  clock += 1000;
  const addC = mgr.enqueueTask({
    libraryID: 1,
    itemKey: 'ITEM_C',
    itemID: 30,
    itemTitle: 'Queued Paper C',
    pdfKey: 'PDF_C',
    pdfID: 31,
    pdfName: 'c.pdf',
    action: 'fresh',
    review: false,
    fresh: true,
  });
  assert.equal(addC.added, true);
  assert.equal(addC.item.queueId, 'queue-3');
  assert.equal(mgr.getQueueLength(), 3);

  // Duplicate against queued item B
  const dupQueued = mgr.enqueueTask({
    libraryID: 1,
    itemKey: 'ITEM_B',
    pdfKey: 'PDF_B',
    action: 'paper',
    review: false,
  });
  assert.equal(dupQueued.added, false);
  assert.equal(dupQueued.duplicate, true);
  assert.equal(dupQueued.reason, 'queued');
  assert.equal(dupQueued.item.queueId, 'queue-2');
  assert.equal(mgr.getQueueLength(), 3);

  // getQueue() returns deep copy: external mutation must not affect internal queue
  const snapshotQ = mgr.getQueue();
  snapshotQ[0].itemTitle = 'MUTATED';
  snapshotQ.push({ queueId: 'fake' });
  assert.equal(mgr.getQueueLength(), 3);
  assert.equal(mgr.getQueue()[0].itemTitle, 'Active Paper A');

  // Cannot shift while active
  assert.equal(mgr.shiftNextQueuedTask(), null);
  assert.equal(mgr.getQueueLength(), 3);

  // Formatting with queueCount (and backward-compatible without queueCount)
  mgr.beginRequest(activeA.id, { current: 1, total: 2, timeoutMs: 360000 });
  clock += 15000;
  const activeMenuNoQ = PG_Tasks.formatMenuLabel(mgr.getTask(), clock);
  const activeMenuZeroQ = PG_Tasks.formatMenuLabel(mgr.getTask(), clock, 0);
  const activeMenuWithQ = PG_Tasks.formatMenuLabel(mgr.getTask(), clock, mgr.getQueueLength());
  assert.equal(activeMenuNoQ, activeMenuZeroQ);
  assert.equal(activeMenuNoQ.includes('排队'), false);
  assert.equal(activeMenuWithQ.includes('另有 3 篇排队'), true);
  assertNoPercentOrEta(activeMenuWithQ, 'active menu with queue');

  const activeSumNoQ = PG_Tasks.formatStatusSummary(mgr.getTask(), clock);
  const activeSumWithQ = PG_Tasks.formatStatusSummary(mgr.getTask(), clock, mgr.getQueueLength());
  assert.equal(activeSumNoQ.includes('排队'), false);
  assert.equal(activeSumWithQ.includes('另有 3 篇排队'), true);
  assertNoPercentOrEta(activeSumWithQ, 'active summary with queue');

  const idleMenuWithQ = PG_Tasks.formatMenuLabel(null, clock, 2);
  const idleSumWithQ = PG_Tasks.formatStatusSummary(null, clock, 2);
  assert.equal(idleMenuWithQ.includes('2 篇排队'), true);
  assert.equal(idleSumWithQ.includes('2 篇排队'), true);
  assertNoPercentOrEta(idleMenuWithQ, 'idle menu with queue');
  assertNoPercentOrEta(idleSumWithQ, 'idle summary with queue');

  // Remove specific queued item B
  assert.equal(mgr.removeQueuedTask('queue-999'), false);
  assert.equal(mgr.removeQueuedTask('queue-2'), true);
  assert.equal(mgr.getQueueLength(), 2);
  assert.deepEqual(mgr.getQueue().map(q => q.queueId), ['queue-1', 'queue-3']);

  // Complete active task A -> now !isActive() -> shiftNextQueuedTask pops head ('queue-1')
  clock += 5000;
  mgr.completeTask(activeA.id, { record: { ok: true }, summary: 'A 完成' });
  const doneMenuWithQ = PG_Tasks.formatMenuLabel(mgr.getTask(), clock, mgr.getQueueLength());
  const doneSumWithQ = PG_Tasks.formatStatusSummary(mgr.getTask(), clock, mgr.getQueueLength());
  assert.equal(doneMenuWithQ.includes('另有 2 篇排队'), true);
  assert.equal(doneSumWithQ.includes('另有 2 篇排队'), true);
  assertNoPercentOrEta(doneMenuWithQ, 'completed menu with queue');
  assertNoPercentOrEta(doneSumWithQ, 'completed summary with queue');

  const shifted = mgr.shiftNextQueuedTask();
  assert.ok(shifted);
  assert.equal(shifted.queueId, 'queue-1');
  assert.equal(shifted.action, 'review');
  assert.equal(mgr.getQueueLength(), 1);

  // Clear remaining queue
  const cleared = mgr.clearQueue();
  assert.equal(cleared, 1);
  assert.equal(mgr.getQueueLength(), 0);
  assert.equal(mgr.clearQueue(), 0);

  // Verify subscriber queue event types
  assert.deepEqual(
    queueEvents.map(e => e.type),
    ['queue_add', 'queue_add', 'queue_add', 'queue_remove', 'queue_shift', 'queue_clear']
  );

  console.log('  PASS: Serial queue & queue formatting');
}

function testHistoryAllowlistAndSensitiveStripping() {
  console.log('10. Local history entry allowlist, sensitive stripping & one-line formatting');
  const PG_Tasks = require(TASKS_PATH);
  const failed = PG_Tasks.createHistoryEntry({
    id: 'fixture', status: 'failed', error: '{"api_key":"fixture-value","access_token":"fixture-token"}',
  });
  assert.ok(failed.error && !failed.error.includes('fixture-'));


  // Constants check
  assert.equal(PG_Tasks.HISTORY_SCHEMA_VERSION, 1);
  assert.equal(PG_Tasks.DEFAULT_HISTORY_LIMIT, 30);
  assert.equal(PG_Tasks.DEFAULT_HISTORY_MAX_AGE_DAYS, 30);

  // Rejects null & non-terminal statuses
  assert.equal(PG_Tasks.createHistoryEntry(null), null);
  for (const st of ['idle', 'preparing', 'confirming', 'running', 'unknown']) {
    assert.equal(PG_Tasks.createHistoryEntry({ id: 't', status: st }), null, `Must reject status=${st}`);
  }

  // Polluted failed task with every forbidden field
  const pollutedFailed = {
    id: 'task-88',
    itemKey: 'HIST0001',
    itemID: 880,
    libraryID: 1,
    itemTitle: 'Transformer Interpretability',
    pdfKey: 'HPDF0001',
    pdfName: 'interp.pdf',
    action: 'paper',
    status: 'failed',
    provider: 'DeepSeek',
    model: 'deepseek-chat',
    startedAt: 1700020000000,
    finishedAt: 1700020035000,
    calls: 2,
    usage: {
      totalTokens: 4500,
      perCall: [2000, 2500, -10, 0, 12.5, '999', null],
      rawResponse: 'SECRET_USAGE_RAW',
      apiKey: 'sk-usage-secret-999999',
    },
    error: 'HTTP 401 failed with Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload and sk-1234567890abcdef and ?key=AIzaSySecretKey123456789&x=1 apiKey=my_top_secret password="pw123"',
    savedNoteId: null,
    // Forbidden fields:
    key: 'sk-forbidden-key-123456',
    apiKey: 'sk-forbidden-apikey-654321',
    password: 'forbidden-password',
    pageTexts: ['Confidential manuscript page 1 text'],
    texts: ['Another confidential text'],
    image: 'data:image/jpeg;base64,LEAKEDIMG1',
    images: ['data:image/png;base64,LEAKEDIMG2'],
    result: { title: 'LEAKED_RESULT_BODY' },
    raw: { rawText: 'LEAKED_RAW_OUTPUT' },
    body: '{"messages":[{"role":"user","content":"LEAKED_REQUEST_BODY"}]}',
    prompt: 'LEAKED_PROMPT_CONTENT',
    messages: [{ role: 'user', content: 'LEAKED_MESSAGES' }],
    content: 'LEAKED_CONTENT_FIELD',
  };

  const entry = PG_Tasks.createHistoryEntry(pollutedFailed, {
    extraForbidden: 'SHOULD_NOT_APPEAR',
    messages: ['EXTRA_LEAK'],
  });
  assert.ok(entry);

  // Strict allowlist check
  const expectedKeys = [
    'schemaVersion', 'id', 'itemKey', 'itemID', 'libraryID', 'itemTitle',
    'pdfKey', 'pdfName', 'action', 'actionLabel', 'modeLabel', 'status',
    'provider', 'model', 'startedAt', 'finishedAt', 'durationMs', 'calls',
    'usage', 'error', 'savedNoteId',
  ].sort();
  assert.deepEqual(Object.keys(entry).sort(), expectedKeys);
  assert.deepEqual(Object.keys(entry.usage).sort(), ['perCall', 'totalTokens']);

  // Verify no sensitive strings appear anywhere in JSON
  const json = JSON.stringify(entry);
  for (const forbidden of [
    'sk-forbidden-key',
    'sk-forbidden-apikey',
    'sk-usage-secret',
    'sk-1234567890abcdef',
    'AIzaSySecretKey123456789',
    'eyJhbGciOiJIUzI1NiJ9.secretpayload',
    'my_top_secret',
    'pw123',
    'forbidden-password',
    'Confidential manuscript',
    'Another confidential text',
    'LEAKEDIMG1',
    'LEAKEDIMG2',
    'LEAKED_RESULT_BODY',
    'LEAKED_RAW_OUTPUT',
    'LEAKED_REQUEST_BODY',
    'LEAKED_PROMPT_CONTENT',
    'LEAKED_MESSAGES',
    'LEAKED_CONTENT_FIELD',
    'SECRET_USAGE_RAW',
    'SHOULD_NOT_APPEAR',
    'EXTRA_LEAK',
  ]) {
    assert.equal(json.includes(forbidden), false, `History JSON must NOT contain '${forbidden}'`);
  }

  assert.equal(entry.schemaVersion, 1);
  assert.equal(entry.durationMs, 35000);
  assert.equal(entry.calls, 2);
  assert.deepEqual(entry.usage, { totalTokens: 4500, perCall: [2000, 2500] });
  assert.equal(entry.error.includes('[REDACTED]'), true);
  assert.equal(entry.error.includes('Bearer [REDACTED]'), true);

  // Completed entry forces error = null and handles missing/invalid usage gracefully
  const completedEntry = PG_Tasks.createHistoryEntry({
    id: 'task-89',
    itemKey: 'HIST0002',
    itemTitle: 'Completed Paper',
    action: 'review',
    status: 'completed',
    provider: 'OpenAI',
    model: 'gpt-5',
    startedAt: 1700020100000,
    finishedAt: 1700020145000,
    error: 'stale warning must be ignored on completed',
    usage: { totalTokens: 0, perCall: [0, -5] },
    savedNoteId: null,
  });
  assert.equal(completedEntry.error, null);
  assert.deepEqual(completedEntry.usage, { totalTokens: null, perCall: [] });
  assert.equal(completedEntry.durationMs, 45000);

  // Usage totalTokens derived from valid perCall when totalTokens omitted
  const derivedUsageEntry = PG_Tasks.createHistoryEntry({
    id: 'task-90',
    itemTitle: 'Derived Usage Paper',
    status: 'completed',
    finishedAt: 1700020200000,
    usage: { perCall: [1200, 800] },
  });
  assert.deepEqual(derivedUsageEntry.usage, { totalTokens: 2000, perCall: [1200, 800] });

  // formatHistoryEntry checks
  const failedLine = PG_Tasks.formatHistoryEntry(entry);
  assert.equal(failedLine.includes('\n'), false);
  assert.equal(failedLine.includes('已失败'), true);
  assert.equal(failedLine.includes('Transformer Interpretability'), true);
  assert.equal(failedLine.includes('DeepSeek/deepseek-chat'), true);
  assert.equal(failedLine.includes('35 秒'), true);
  assert.equal(failedLine.includes('4500 tokens'), true);
  assert.equal(failedLine.includes('sk-1234567890abcdef'), false);
  assertNoPercentOrEta(failedLine, 'formatHistoryEntry failed');

  const completedLine = PG_Tasks.formatHistoryEntry(completedEntry);
  assert.equal(completedLine.includes('已完成'), true);
  assert.equal(completedLine.includes('Completed Paper'), true);
  assert.equal(completedLine.includes('OpenAI/gpt-5'), true);
  assert.equal(completedLine.includes('45 秒'), true);
  assert.equal(completedLine.includes('tokens'), false, 'Must not fabricate token usage when absent');
  assertNoPercentOrEta(completedLine, 'formatHistoryEntry completed');

  console.log('  PASS: Local history allowlist & sensitive stripping');
}

function testHistoryPruningAndUpdating() {
  console.log('11. Local history pruning (maxAgeDays, limit, dedupe) & appendHistory savedNoteId update');
  const PG_Tasks = require(TASKS_PATH);

  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = 1705000000000;

  // Build mixed valid, expired, illegal, and duplicate entries
  const rawEntries = [
    null,
    'not-an-object',
    { id: '', status: 'completed', finishedAt: now },
    { id: 'bad-active', status: 'running', finishedAt: now },
    { id: 'bad-ts', status: 'completed', finishedAt: 0 },
    { id: 'expired-31d', status: 'completed', itemTitle: 'Too Old', finishedAt: now - 31 * DAY_MS },
    { id: 'edge-29d', status: 'completed', itemTitle: 'Still Valid', finishedAt: now - 29 * DAY_MS, apiKey: 'sk-disk-leak-999999' },
    { id: 'dup-1', status: 'completed', itemTitle: 'Old Dup', finishedAt: now - 5 * DAY_MS, savedNoteId: null },
    { id: 'dup-1', status: 'completed', itemTitle: 'Newer Dup', finishedAt: now - 2 * DAY_MS, savedNoteId: 42 },
    { id: 'recent-fail', status: 'failed', itemTitle: 'Failed Paper', finishedAt: now - 1 * DAY_MS, error: 'HTTP 500' },
  ];

  const pruned = PG_Tasks.pruneHistory(rawEntries, { limit: 30, maxAgeDays: 30, now });
  assert.deepEqual(pruned.map(e => e.id), ['recent-fail', 'dup-1', 'edge-29d']);
  assert.equal(pruned[1].itemTitle, 'Newer Dup');
  assert.equal(pruned[1].savedNoteId, 42);
  assert.equal(Object.hasOwn(pruned[2], 'apiKey'), false, 'pruneHistory must re-strip polluted stored entries');

  // Limit truncation (default 30 with 35 entries)
  const many = [];
  for (let i = 1; i <= 35; i++) {
    many.push({
      id: 'task-' + i,
      status: 'completed',
      itemTitle: 'Paper ' + i,
      finishedAt: now - (36 - i) * 1000,
    });
  }
  const defaultPruned = PG_Tasks.pruneHistory(many, { now });
  assert.equal(defaultPruned.length, 30);
  assert.equal(defaultPruned[0].id, 'task-35');
  assert.equal(defaultPruned[29].id, 'task-6');

  const smallPruned = PG_Tasks.pruneHistory(many, { limit: 3, now });
  assert.deepEqual(smallPruned.map(e => e.id), ['task-35', 'task-34', 'task-33']);
  assert.deepEqual(PG_Tasks.pruneHistory(many, { limit: 0, now }), []);

  // appendHistory: append new entry then update savedNoteId by same id
  let history = [];
  const t1 = PG_Tasks.createHistoryEntry({
    id: 'task-101',
    itemKey: 'ITEM101',
    itemTitle: 'Paper 101',
    status: 'completed',
    provider: 'DeepSeek',
    model: 'deepseek-chat',
    startedAt: now - 60000,
    finishedAt: now - 20000,
    calls: 1,
    usage: { totalTokens: 3000, perCall: [3000] },
    savedNoteId: null,
  });
  history = PG_Tasks.appendHistory(history, t1, { limit: 30, maxAgeDays: 30, now });
  assert.equal(history.length, 1);
  assert.equal(history[0].savedNoteId, null);

  // Add second entry
  const t2 = PG_Tasks.createHistoryEntry({
    id: 'task-102',
    itemKey: 'ITEM102',
    itemTitle: 'Paper 102',
    status: 'timed_out',
    startedAt: now - 400000,
    finishedAt: now - 10000,
    error: '请求超时',
  });
  history = PG_Tasks.appendHistory(history, t2, { limit: 30, maxAgeDays: 30, now });
  assert.deepEqual(history.map(e => e.id), ['task-102', 'task-101']);

  // User later saves note for task-101 -> partial update by id preserves metadata & updates savedNoteId without duplicating
  history = PG_Tasks.appendHistory(history, { id: 'task-101', savedNoteId: 9001 }, { limit: 30, maxAgeDays: 30, now });
  assert.equal(history.length, 2);
  const updated101 = history.find(e => e.id === 'task-101');
  assert.ok(updated101);
  assert.equal(updated101.savedNoteId, 9001);
  assert.equal(updated101.itemTitle, 'Paper 101');
  assert.deepEqual(updated101.usage, { totalTokens: 3000, perCall: [3000] });
  assert.equal(PG_Tasks.formatHistoryEntry(updated101).includes('已存笔记'), true);

  console.log('  PASS: Local history pruning & updating');
}

function testBackgroundNotificationPayload() {
  console.log('12. Background notification payload (completed / failed / timed_out & VM compatibility)');
  const PG_Tasks = require(TASKS_PATH);

  // Non-notifiable states return null
  assert.equal(PG_Tasks.buildNotificationPayload(null), null);
  for (const st of ['idle', 'preparing', 'confirming', 'running', 'cancelled']) {
    assert.equal(PG_Tasks.buildNotificationPayload({ id: 't', status: st }), null);
  }

  // Completed (unsaved) -> explicitly mentions not auto-saved & manual confirmation
  const doneNote = PG_Tasks.buildNotificationPayload({
    id: 'task-201',
    itemKey: 'ITEM201',
    itemTitle: 'Scaling Laws for Neural Language Models',
    action: 'paper',
    status: 'completed',
    startedAt: 1700030000000,
    finishedAt: 1700030065000,
    savedNoteId: null,
    result: { secretGuide: 'DO_NOT_LEAK_RESULT' },
    pageTexts: ['DO_NOT_LEAK_PAGE_TEXT'],
    apiKey: 'sk-notif-secret-123456',
  });
  assert.ok(doneNote);
  assert.equal(doneNote.status, 'completed');
  assert.equal(doneNote.taskId, 'task-201');
  assert.equal(doneNote.title.includes('已完成'), true);
  assert.equal(doneNote.body.includes('Scaling Laws'), true);
  assert.equal(doneNote.body.includes('1 分 5 秒'), true);
  assert.equal(doneNote.body.includes('未自动保存'), true);
  assert.equal(doneNote.body.includes('手动保存'), true);
  assert.equal(JSON.stringify(doneNote).includes('DO_NOT_LEAK'), false);
  assert.equal(JSON.stringify(doneNote).includes('sk-notif-secret'), false);
  assertNoPercentOrEta(doneNote.title, 'notification completed title');
  assertNoPercentOrEta(doneNote.body, 'notification completed body');

  // Failed -> redacted error reason, no auto-save
  const failNote = PG_Tasks.buildNotificationPayload({
    id: 'task-202',
    itemKey: 'ITEM202',
    itemTitle: 'Failed Study',
    action: 'review',
    status: 'failed',
    startedAt: 1700030100000,
    finishedAt: 1700030112000,
    error: 'HTTP 401 invalid token Bearer secretTokenValue99999 key sk-fail-secret-987654321',
  });
  assert.ok(failNote);
  assert.equal(failNote.status, 'failed');
  assert.equal(failNote.title.includes('失败'), true);
  assert.equal(failNote.body.includes('Failed Study'), true);
  assert.equal(failNote.body.includes('未自动保存'), true);
  assert.equal(failNote.body.includes('Bearer [REDACTED]'), true);
  assert.equal(failNote.body.includes('secretTokenValue99999'), false);
  assert.equal(failNote.body.includes('sk-fail-secret-987654321'), false);
  assertNoPercentOrEta(failNote.title, 'notification failed title');
  assertNoPercentOrEta(failNote.body, 'notification failed body');

  // Timed out -> clear timeout message, no auto-save, no % / ETA
  const timeoutNote = PG_Tasks.buildNotificationPayload({
    id: 'task-203',
    itemKey: 'ITEM203',
    itemTitle: 'Slow Monograph',
    action: 'paper',
    status: 'timed_out',
    startedAt: 1700030200000,
    finishedAt: 1700030560000,
    error: '请求 1 / 2 等待超过 360 秒超时',
  });
  assert.ok(timeoutNote);
  assert.equal(timeoutNote.status, 'timed_out');
  assert.equal(timeoutNote.title.includes('超时'), true);
  assert.equal(timeoutNote.body.includes('Slow Monograph'), true);
  assert.equal(timeoutNote.body.includes('未自动保存'), true);
  assert.equal(timeoutNote.body.includes('360 秒超时'), true);
  assertNoPercentOrEta(timeoutNote.title, 'notification timeout title');
  assertNoPercentOrEta(timeoutNote.body, 'notification timeout body');

  // Verify minimal VM sandbox (no AbortController, no Intl) runs all P1 APIs cleanly
  const minSandbox = { Date, Math, Error, TypeError, Object, Array, Number, String, Boolean, Set, Map };
  const minCtx = vm.createContext(minSandbox);
  vm.runInContext(TASKS_SRC, minCtx, { filename: 'src/lib/tasks.js' });
  const vmApi = minCtx.PG_Tasks;
  const vmMgr = vmApi.createTaskManager();
  assert.equal(vmMgr.enqueueTask({ itemKey: 'VM1', itemTitle: 'VM Paper' }).added, true);
  const vmHist = vmApi.appendHistory([], vmApi.createHistoryEntry({
    id: 'vm-1',
    itemTitle: 'VM Paper',
    status: 'completed',
    startedAt: 1700030000000,
    finishedAt: 1700030010000,
    model: 'deepseek-chat',
    usage: { totalTokens: 500, perCall: [500] },
  }), { now: 1700030020000 });
  assert.equal(vmHist.length, 1);
  assert.equal(vmApi.formatHistoryEntry(vmHist[0]).includes('500 tokens'), true);
  assert.ok(vmApi.buildNotificationPayload(vmHist[0]).body.includes('未自动保存'));

  console.log('  PASS: Background notification payload & VM compatibility');
}

function main() {
  testModuleLoading();
  testFullLifecycleAndSubscribers();
  testFormattingAndNoPercentOrEta();
  testCancellationAbortHooksAndLateResponseIsolation();
  testTimeoutAndFailureHandling();
  testBackgroundAndNoCacheSessionRecovery();
  testSnapshotStripsSensitiveData();
  testInterruptedSnapshotRecovery();
  testSerialQueueAndQueueFormatting();
  testHistoryAllowlistAndSensitiveStripping();
  testHistoryPruningAndUpdating();
  testBackgroundNotificationPayload();
  console.log('\nAll tasks-test.cjs checks PASSED.');
}

main();
