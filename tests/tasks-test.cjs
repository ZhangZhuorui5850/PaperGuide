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

function main() {
  testModuleLoading();
  testFullLifecycleAndSubscribers();
  testFormattingAndNoPercentOrEta();
  testCancellationAbortHooksAndLateResponseIsolation();
  testTimeoutAndFailureHandling();
  testBackgroundAndNoCacheSessionRecovery();
  testSnapshotStripsSensitiveData();
  testInterruptedSnapshotRecovery();
  console.log('\nAll tasks-test.cjs checks PASSED.');
}

main();
