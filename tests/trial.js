let history = [];
async function report(x) {
  history.push(x);
  await IOUtils.writeUTF8(testDir + '/status', history.join('\n'));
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
async function trial() {
  await report('start ' + menus.length + ' ' + Zotero.DataDirectory.dir);
  if (Zotero.DataDirectory.dir !== testDir + '/data') throw Error('profile');
  await Zotero.uiReadyPromise;
  await Zotero.Promise.delay(3700);
  let item = new Zotero.Item('journalArticle');
  item.setField('title', 'Physics-informed neural networks: A deep learning framework for solving forward and inverse problems involving nonlinear partial differential equations');
  item.setField('date', '2019-02-01');
  item.setField('abstractNote', 'English abstract');
  await item.saveTx();
  const pdf = await Zotero.Attachments.importFromFile({ file: testDir + '/sample.pdf', parentItemID: item.id });
  await report('saved ' + pdf.id);
  await Zotero.Promise.delay(500);
  const win = Zotero.getMainWindow();
  await win.ZoteroPane.selectItem(item.id);
  launch('paper');
  await Zotero.Promise.delay(700);
  const d = panel.document;
  await report('ui ' + d.getElementById('status')?.textContent + ' ' + d.querySelectorAll('h3').length);
  d.getElementById('settings').click();
  await report('settings ' + d.getElementById('config').value.length);
  d.getElementById('apply').click();
  await Zotero.Promise.delay(350);
  await report(d.getElementById('status').textContent);
  const cfg = config(defaults.replace('嵌入关键原图=关闭', '嵌入关键原图=开启'), false);
  let calls = 0;
  async function mock(c, k, sys, content, u) {
    calls++;
    await report('body ' + content.length + ' ' + JSON.stringify(content).length + ' ' + content[2].image_url.url.slice(0, 22));
    if (content.length !== 46) throw Error('missing pages');
    return {
      paperType: 'numerical',
      title: '测试中文题名',
      abstract: '测试摘要：将控制方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 与数据损失 MSE_u 相结合。',
      focus: '定位：求解控制方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 并最小化误差项 MSE_u。',
      mechanism: '利用自动微分构造物理残差，并与初边值损失 MSE_u 联合优化。',
      structure: {
        kind: 'flow',
        caption: '核心流程',
        steps: ['网络近似解', '自动微分求残差', '联合优化 MSE_u 与物理残差']
      },
      features: [{ title: '研究特色', why: '兼顾数据损失 MSE_u 与方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$' }],
      terms: [{ term: 'PINN', meaning: '物理信息神经网络，最小化 MSE_u 与控制方程残差' }],
      route: [
        { label: '3.2 节', page: 6, anchor: '3.2. Discrete time models', why: '测试定位' },
        { label: '4.1 节', page: 8, anchor: '4.1. Continuous time models', why: '测试定位' }
      ],
      visuals: [
        { kind: 'equation', bbox: [0.1, 0.2, 0.9, 0.45], label: '式 (3)–(4)', anchor: '(3)–(4)', page: 12, why: 'Burgers 方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 与损失 MSE_u', reading: '核对第 3 页方程与 MSE_u 构成' },
        { kind: 'equation', label: '式 (7)–(10)', anchor: '(7)–(10)', page: 12, why: '隐式 Runge-Kutta 离散时间格式，跨页核对', reading: '覆盖第 5 页与第 6 页离散方程' },
        { kind: 'figure', label: 'Fig. 1. Schrodinger equation', anchor: 'Fig. 1. Schrodinger equation', page: 12, why: '回到原文' },
        { kind: 'figure', label: 'Fig. 4. Navier–Stokes equation', anchor: 'Fig. 4. Navier–Stokes equation', page: 12, why: '回到原文' },
        { kind: 'table', label: 'Table A.1', anchor: 'Table A.1', page: 12, why: '回到原文' },
        { kind: 'figure', label: 'unknown999', anchor: 'unknown999', page: 12, why: '回到原文' }
      ],
      questions: ['损失项 MSE_u 与物理残差有何联系？']
    };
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
  await win.ZoteroPane.selectItem(noteID);
  for (let i = 0; i < 60; i++) {
    for (const editor of win.document.querySelectorAll('note-editor')) {
      const doc = editor._iframe?.contentDocument;
      const math = doc?.querySelectorAll('.katex').length;
      const img = doc?.querySelector('.ProseMirror img');
      if (math && img?.naturalWidth) {
        await report('editor math=' + math + ' image=' + img.naturalWidth + 'x' + img.naturalHeight);
        return report('done');
      }
    }
    await Zotero.Promise.delay(200);
  }
  throw Error('Editor failed to display math or embedded image');
}
