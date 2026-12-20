const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');

const LIB_FILES = [
  'src/lib/anchors.js',
  'src/lib/math.js',
  'src/lib/prompts.js',
  'src/lib/parse.js',
  'src/lib/render.js',
];

const FAKE_JPEG_DATA_URI =
  'data:image/jpeg;base64,' + Buffer.alloc(600, 0xab).toString('base64');

const plain = v => JSON.parse(JSON.stringify(v));

function createHarness() {
  const vfs = new Map(); // normalized path -> Uint8Array
  const dirs = new Set(['/mock', '/mock/profile', '/mock/pdfs']);
  const renderCalls = []; // { page, annotationMode, intent, background }
  const createdCanvases = []; // track every canvas created by pageData & cropVisuals
  const itemsById = new Map();
  const savedNotes = [];
  let nextId = 100;
  let randSeq = 0;

  // Embedded image import behavior (configurable per test)
  const embeddedImports = [];
  let failEmbeddedImport = false;

  const normPath = p => path.posix.normalize(String(p));

  const PathUtils = {
    profileDir: '/mock/profile',
    join(...args) {
      return normPath(path.posix.join(...args));
    },
  };

  const IOUtils = {
    async exists(p) {
      const np = normPath(p);
      return vfs.has(np) || dirs.has(np);
    },
    async read(p) {
      const np = normPath(p);
      if (!vfs.has(np)) throw Error('ENOENT: ' + np);
      return new Uint8Array(vfs.get(np));
    },
    async readUTF8(p) {
      const bytes = await IOUtils.read(p);
      return Buffer.from(bytes).toString('utf8');
    },
    async writeUTF8(p, data, opts) {
      const np = normPath(p);
      const dir = path.posix.dirname(np);
      dirs.add(dir);
      if (opts?.tmpPath) {
        const tp = normPath(opts.tmpPath);
        vfs.set(tp, new Uint8Array(Buffer.from(String(data), 'utf8')));
        vfs.delete(tp);
      }
      vfs.set(np, new Uint8Array(Buffer.from(String(data), 'utf8')));
    },
    async makeDirectory(p) {
      dirs.add(normPath(p));
    },
    async remove(p, opts) {
      const np = normPath(p);
      const existed = vfs.has(np) || dirs.has(np);
      if (!existed && !opts?.ignoreAbsent) {
        throw Error('ENOENT: ' + np);
      }
      vfs.delete(np);
      dirs.delete(np);
      if (opts?.recursive) {
        const prefix = np.endsWith('/') ? np : np + '/';
        for (const k of [...vfs.keys()]) {
          if (k.startsWith(prefix)) vfs.delete(k);
        }
        for (const d of [...dirs]) {
          if (d.startsWith(prefix)) dirs.delete(d);
        }
      }
    },
  };

  // Backing PDF documents map: pdf.id -> { filePath, pages: string[] }
  const pdfSpecs = new Map();

  function makeCanvas() {
    const canvas = {
      width: 0,
      height: 0,
      getContext() {
        return {
          fillStyle: '',
          fillRect() {},
          drawImage() {},
        };
      },
      toDataURL(mime) {
        assert.equal(mime, 'image/jpeg');
        return FAKE_JPEG_DATA_URI;
      },
    };
    createdCanvases.push(canvas);
    return canvas;
  }

  function makeReaderFor(pdfId) {
    const spec = pdfSpecs.get(pdfId);
    if (!spec) throw Error('No PDF spec for id ' + pdfId);
    const scope = {
      Object,
      document: {
        createElement(tag) {
          assert.equal(tag, 'canvas');
          return makeCanvas();
        },
      },
      PDFViewerApplication: {
        pdfDocument: {
          get numPages() {
            return spec.pages.length;
          },
          async getData() {
            return await IOUtils.read(spec.filePath);
          },
          async getPermissions() {
            return null;
          },
          async getPage(n) {
            const text = spec.pages[n - 1];
            if (text === undefined) throw Error('Invalid page ' + n);
            const lines = String(text).split('\n');
            const items = lines.map(line => ({ str: line, hasEOL: true }));
            return {
              async getTextContent() {
                return { items };
              },
              getViewport(args) {
                const scale = args?.scale || 1;
                return { width: 612 * scale, height: 792 * scale };
              },
              render(opts) {
                renderCalls.push({
                  page: n,
                  annotationMode: opts.annotationMode,
                  intent: opts.intent,
                  background: opts.background,
                });
                return {
                  promise: Promise.resolve(),
                  cancel() {},
                };
              },
            };
          },
        },
      },
    };
    return {
      itemID: pdfId,
      _isTabClosed: false,
      _internalReader: {
        _primaryView: {
          _iframeWindow: scope,
        },
      },
    };
  }

  class MockZoteroItem {
    constructor(type) {
      this.itemType = type;
      this.id = ++nextId;
      this.key = 'NOTE' + String(this.id).padStart(4, '0');
      this.libraryID = 1;
      this.parentID = null;
      this.deleted = false;
      this._note = '';
    }
    isNote() {
      return this.itemType === 'note';
    }
    isRegularItem() {
      return this.itemType !== 'note' && this.itemType !== 'attachment';
    }
    isPDFAttachment() {
      return false;
    }
    setNote(html) {
      this._note = String(html);
    }
    getNote() {
      return this._note;
    }
    async saveTx() {
      itemsById.set(this.id, this);
      if (this.itemType === 'note' && !savedNotes.includes(this)) {
        savedNotes.push(this);
      }
      return this.id;
    }
  }

  const Zotero = {
    Libraries: {
      userLibraryID: 1,
      get(libID) {
        return { editable: libID === 1, libraryType: libID === 1 ? 'user' : 'group' };
      },
    },
    Utilities: {
      randomString(n) {
        randSeq++;
        return ('R' + randSeq + 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789').slice(0, n);
      },
    },
    Promise: {
      async delay() {},
    },
    Item: MockZoteroItem,
    Items: {
      get(idOrIds) {
        if (Array.isArray(idOrIds)) {
          return idOrIds.map(id => itemsById.get(id)).filter(Boolean);
        }
        return itemsById.get(idOrIds) || null;
      },
      async getAsync(id) {
        return itemsById.get(id) || null;
      },
    },
    Attachments: {
      async importEmbeddedImage({ blob, parentItemID }) {
        if (failEmbeddedImport) {
          throw Error('Simulated importEmbeddedImage failure');
        }
        const key = 'ATT' + String(embeddedImports.length + 1).padStart(5, '0');
        embeddedImports.push({ key, parentItemID, type: blob.type, size: blob.size });
        return { key };
      },
    },
    Reader: {
      _readers: [],
      async open(pdfId) {
        const r = makeReaderFor(pdfId);
        Zotero.Reader._readers.push(r);
        return r;
      },
    },
    HTTP: {
      async request() {
        throw Error('Unexpected real HTTP request in offline/mock workflow test');
      },
    },
  };

  function addPaper({ key = 'ITEM0001', title, abstractNote, pdfKey = 'PDF00001', pdfBytes, pages }) {
    const itemId = ++nextId;
    const pdfId = pdfKey ? ++nextId : null;
    const item = {
      id: itemId,
      key,
      libraryID: 1,
      deleted: false,
      isRegularItem: () => true,
      isPDFAttachment: () => false,
      getField(name) {
        const fields = {
          title: title || 'Physics-informed neural networks',
          abstractNote: abstractNote !== undefined ? abstractNote : 'Original English abstract.',
          date: '2019-02-01',
          publicationTitle: 'Journal of Computational Physics',
          volume: '378',
          pages: '686-707',
          DOI: '10.1016/j.jcp.2018.10.045',
          extra: '',
        };
        return fields[name] || '';
      },
      getCreators: () => [{ creatorType: 'author', firstName: 'Maziar', lastName: 'Raissi' }],
      getTags: () => [{ tag: '#PINN', type: 0 }],
      getAttachments: () => (pdfId ? [pdfId] : []),
    };
    itemsById.set(itemId, item);

    let pdf = null;
    if (pdfId) {
      const filePath = `/mock/pdfs/${pdfKey}.pdf`;
      vfs.set(filePath, new Uint8Array(Buffer.from(pdfBytes || `PDF-CONTENT-${pdfKey}`)));
      pdfSpecs.set(pdfId, { filePath, pages: pages || [] });
      pdf = {
        id: pdfId,
        key: pdfKey,
        parentID: itemId,
        libraryID: 1,
        deleted: false,
        attachmentFilename: `${pdfKey}.pdf`,
        isRegularItem: () => false,
        isPDFAttachment: () => true,
        getField: name => (name === 'title' ? `${pdfKey}.pdf` : ''),
        getFilePathAsync: async () => filePath,
        getAnnotations: () => [],
      };
      itemsById.set(pdfId, pdf);
    }

    return { item, pdf, filePath: pdf ? `/mock/pdfs/${pdfKey}.pdf` : null };
  }

  function replacePdfBytes(pdf, newBytes, newPages) {
    const spec = pdfSpecs.get(pdf.id);
    vfs.set(spec.filePath, new Uint8Array(Buffer.from(newBytes)));
    if (newPages) spec.pages = newPages;
  }

  const sandbox = {
    Zotero,
    IOUtils,
    PathUtils,
    crypto: webcrypto,
    TextEncoder,
    Blob,
    Buffer,
    atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    URL,
    console,
    assert,
  };
  const ctx = vm.createContext(sandbox);

  for (const file of LIB_FILES) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  vm.runInContext(fs.readFileSync('src/bootstrap.js', 'utf8'), ctx, { filename: 'src/bootstrap.js' });

  const win = { closed: false, focus() {} };

  return {
    ctx,
    win,
    vfs,
    Zotero,
    IOUtils,
    PathUtils,
    renderCalls,
    createdCanvases,
    savedNotes,
    embeddedImports,
    setFailEmbeddedImport(flag) {
      failEmbeddedImport = Boolean(flag);
    },
    addPaper,
    replacePdfBytes,
  };
}

function makeRaissiPages() {
  const pad = 'This page contains detailed mathematical discussion and experimental analysis of nonlinear PDEs. ';
  return [
    'Page 1 Abstract and Introduction to Physics-informed neural networks. ' + pad,
    'Fig. 1. Schrodinger equation: predicted solution amplitude |h(t,x)| across spacetime. ' + pad,
    'Burgers equation setup and loss formulation:\nu_t + u u_x - (0.01/pi) u_xx = 0, (3)\nMSE = MSE_u + MSE_f, (4)\n' + pad,
    'Duplicate Caption Text\nDiscussion of first occurrence of repeated heading. ' + pad,
    'Implicit Runge-Kutta discrete time formulation part 1:\nu^{n+c_i} = u^n - dt sum_j a_ij N[u^{n+c_j}], (7)\nu^{n+1} = u^n - dt sum_j b_j N[u^{n+c_j}], (8)\n' + pad,
    'Implicit Runge-Kutta discrete time formulation part 2:\nSSE_n = sum |u_j^n - u_j^{n,i}|^2, (9)\nSSE_b = sum |u_b|^2, (10)\n' + pad,
    '3.2. Discrete time models\nHigh-order Runge-Kutta stages allow large time steps without losing stability. ' + pad,
    'Duplicate Caption Text\nSecond occurrence of repeated heading causing ambiguity. ' + pad,
    'Fig. 4. Navier–Stokes equation: predicted pressure and velocity field reconstruction. ' + pad,
    'Table A.1\nHyperparameter sweep across network depth and width in appendix. ' + pad,
  ];
}

function makeSampleRawV2() {
  return {
    paperType: 'numerical',
    title: '物理信息神经网络：求解非线性偏微分方程正反问题的深度学习框架',
    abstract: '本文提出物理信息神经网络（PINN），在损失函数中联合数据项 MSE_u 与控制方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$。',
    focus: '面向非线性偏微分方程求解与参数反演，提出将物理控制方程作为软约束融入深度学习的统一框架。',
    mechanism: '通过自动微分计算网络输出对时空坐标的偏导，构造物理残差 MSE_f，并与初边值数据损失 MSE_u 共同优化。',
    structure: {
      kind: 'table',
      caption: '连续时间与离散时间模型对比',
      headers: ['维度', '连续时间模型', '离散时间模型'],
      rows: [
        ['配置点', '时空域内随机配置点', '隐式 Runge-Kutta 节点'],
        ['时间步长', '连续表示', '支持大时间步长'],
      ],
    },
    features: [
      '利用自动微分直接施加 PDE 约束 [作者主张]',
      '少量观测数据下在多个基准方程上达到 10^-3 级相对误差 [实验观测]',
    ],
    terms: [
      { term: '物理信息神经网络（PINN）', meaning: '把控制方程残差写入损失函数的神经网络' },
      { term: '自动微分（AD）', meaning: '精确求取网络对输入时空变量的各阶偏导数' },
    ],
    route: [
      { label: '3.2 离散时间模型', page: 99, anchor: '3.2. Discrete time models', why: '理解大步长隐式 Runge-Kutta 离散设计' },
      { label: '重复锚点示例', page: 4, anchor: 'Duplicate Caption Text', why: '验证重复锚点不会被误标页码' },
    ],
    visuals: [
      {
        kind: 'equation',
        label: '式 (3)–(4)',
        page: 12,
        anchor: '(3)–(4)',
        why: 'Burgers 方程 $\\frac{\\partial u}{\\partial t} + u\\frac{\\partial u}{\\partial x} = 0$ 与总损失 MSE_u + MSE_f',
        reading: '左侧是偏微分方程，右侧拆分初边值误差 MSE_u 与残差 MSE_f',
        numbers: 'N_u = 100, N_f = 10000',
        supports: '说明物理残差如何正则化稀疏观测数据',
        bbox: [100, 120, 880, 320],
      },
      {
        kind: 'equation',
        label: '式 (7)–(10)',
        page: 12,
        anchor: '(7)–(10)',
        why: '隐式 Runge-Kutta 离散时间格式（跨第 5、6 页）',
        reading: 'q 阶隐式阶段更新与边界/初值损失项',
        numbers: 'q 最高可达 100 阶',
        supports: '支撑大时间步长下的高阶数值稳定推进',
        bbox: null,
      },
      {
        kind: 'figure',
        label: 'Fig. 1. Schrodinger equation',
        page: 12,
        anchor: 'Fig. 1. Schrodinger equation',
        why: '薛定谔方程复值解幅值热图与时刻切片',
        reading: '上行为时空幅值热图，下行为三个时刻真实解与预测解切片对比',
        numbers: '相对 L2 误差 1.97e-3',
        supports: '证明周期边界条件下的高精度重建',
        bbox: [80, 100, 920, 480],
      },
      {
        kind: 'figure',
        label: '重复锚点图',
        page: 4,
        anchor: 'Duplicate Caption Text',
        why: '测试重复锚点必须保持未验证',
        bbox: [100, 100, 500, 400],
      },
      {
        kind: 'figure',
        label: '不存在的图',
        page: 12,
        anchor: 'unknown999',
        why: '测试缺失锚点必须保持未验证',
        bbox: [100, 100, 500, 400],
      },
    ],
    questions: ['MSE_u 与 MSE_f 的权重若不平衡，会如何影响收敛？'],
    limits: '附录 Table A.1 显示不同网络深度与宽度下误差存在非单调波动。\n高维强对流问题中配置点采样成本仍较高。',
  };
}

async function runScenario1And2() {
  console.log('Scenario 1 & 2: Full single-batch analyze + cache hit + explicit offlineRelayout');
  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'RAISSI01',
    pdfKey: 'RAISSIPDF',
    pdfBytes: 'RAISSI-PDF-V1-BYTES',
    pages: makeRaissiPages(),
  });

  const cfg = h.ctx.config(h.ctx.defaults, false);
  let calls = 0;
  const mockTransport = async (c, k, sys, content, usage) => {
    calls++;
    usage.push(4321);
    return makeSampleRawV2();
  };

  // 1st analyze: 1 network call
  const r1 = await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, mockTransport);
  assert.equal(calls, 1, 'First analyze must make exactly 1 network call');
  assert.equal(r1.cacheVersion, 2);
  assert.equal(r1.count, 10);
  assert.equal(Array.isArray(r1.pageTexts), true);
  assert.equal(r1.pageTexts.length, 10);

  // Verify disk cache & index.json
  const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', r1.digest + '.json');
  const indexPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json');
  assert.equal(await h.IOUtils.exists(cachePath), true, 'Cache JSON file must exist on disk');
  assert.equal(await h.IOUtils.exists(indexPath), true, 'index.json must exist on disk');
  const diskRec = JSON.parse(await h.IOUtils.readUTF8(cachePath));
  assert.equal(diskRec.cacheVersion, 2);
  assert.equal(diskRec.pageTexts.length, 10);
  assert.equal(diskRec.result.visuals[0].anchor, '(3)–(4)');
  assert.equal(diskRec.result.visuals[1].anchor, '(7)–(10)');
  assert.equal(diskRec.result.route[0].anchor, '3.2. Discrete time models');

  // Verify Raissi compound equations & ambiguous/missing anchors
  const eq34 = r1.result.visuals.find(v => v.anchor === '(3)–(4)');
  const eq710 = r1.result.visuals.find(v => v.anchor === '(7)–(10)');
  const dupVis = r1.result.visuals.find(v => v.anchor === 'Duplicate Caption Text');
  const missingVis = r1.result.visuals.find(v => v.anchor === 'unknown999');
  const dupRoute = r1.result.route.find(v => v.anchor === 'Duplicate Caption Text');

  assert.equal(eq34.verified, true);
  assert.equal(eq34.page, 3);
  assert.equal(eq34.multiPage, false);

  assert.equal(eq710.verified, true);
  assert.equal(eq710.page, null);
  assert.equal(eq710.multiPage, true);
  assert.deepEqual(
    [...new Set(eq710.targets.filter(t => t.verified).map(t => t.page))],
    [5, 6]
  );

  assert.equal(dupVis.verified, false);
  assert.equal(dupVis.page, null);
  assert.equal(dupVis.ambiguous, true);
  assert.equal(dupRoute.verified, false);
  assert.equal(dupRoute.page, null);
  assert.equal(dupRoute.ambiguous, true);

  assert.equal(missingVis.verified, false);
  assert.equal(missingVis.page, null);
  assert.equal(missingVis.ambiguous, false);

  // 2nd analyze: cache hit -> 0 new network calls
  const r2 = await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, mockTransport);
  assert.equal(calls, 1, 'Second analyze must hit cache with 0 new network calls');
  assert.equal(r2.fromCache, true);

  // Scenario 2: Explicit offlineRelayout after changing toggles & prompt text (0 network calls)
  const alteredRaw = h.ctx.defaults
    .replace('关键术语=开启', '关键术语=关闭')
    .replace('论文结构=自动', '论文结构=数值计算')
    .replace('你是严谨、善于教学的学术阅读助教。', '你是严谨的学术阅读助教（已升级提示词）。');
  const alteredCfg = h.ctx.config(alteredRaw, false);

  const r3 = await h.ctx.offlineRelayout(h.win, item, pdf, alteredCfg, () => {});
  assert.equal(calls, 1, 'offlineRelayout must make 0 network calls');
  assert.equal(r3.offlineRelayout, true);
  assert.equal(r3.result.visuals.find(v => v.anchor === '(3)–(4)').page, 3);
  assert.equal(r3.result.visuals.find(v => v.anchor === '(7)–(10)').multiPage, true);

  const html = await h.ctx.render(item, pdf, false, r3, alteredCfg.settings);
  assert.equal(html.includes('关键术语'), false, 'Disabled 关键术语 toggle must hide terms section on offline relayout');
  assert.equal(html.includes('离线重排（未联网）'), true);
  assert.equal(html.includes('page=3'), true);
  assert.equal(html.includes('page=5'), true);
  assert.equal(html.includes('page=6'), true);
  console.log('  PASS: Scenario 1 & 2');
}

async function runScenario3() {
  console.log('Scenario 3: Legacy v1 (0.1.1) cache offline relayout honesty');
  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'LEGACY01',
    pdfKey: 'LEGACYPDF',
    pdfBytes: 'LEGACY-V1-PDF-BYTES',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);
  const fp = await h.ctx.targetFile(pdf);

  // Seed legacy 0.1.1 cache record: NO cacheVersion, NO pageTexts, NO anchor fields on visuals/route!
  const legacyDigest = 'legacyv1digest00001111';
  const legacyRecord = {
    digest: legacyDigest,
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    itemKey: item.key,
    pdfKey: pdf.key,
    review: false,
    parts: 1,
    count: 10,
    quality: '',
    fingerprint: fp,
    result: {
      title: '旧版缓存题名',
      abstract: '旧版缓存摘要译文',
      focus: '旧版缓存核心定位',
      features: ['旧版要点一'],
      terms: [{ term: 'PINN', meaning: '物理信息神经网络' }],
      route: [
        { label: '3.2 节', why: '旧版阅读路线项（缺 anchor）', page: 7, verified: true },
      ],
      visuals: [
        { label: '式 (3)–(4)', why: '旧版公式项（缺 anchor）', page: 3, verified: true },
        { label: 'Fig. 1', why: '旧版插图项（缺 anchor）', page: 2, verified: true },
      ],
      papers: [],
      questions: ['旧版思考题'],
      limits: '',
    },
    usage: [999],
  };

  await h.IOUtils.makeDirectory(h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide'), { ignoreExisting: true });
  await h.IOUtils.writeUTF8(
    h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', legacyDigest + '.json'),
    JSON.stringify(legacyRecord)
  );
  await h.IOUtils.writeUTF8(
    h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json'),
    JSON.stringify({
      [`${item.libraryID}:${item.key}:${pdf.key}:0`]: {
        digest: legacyDigest,
        fingerprint: fp,
        updatedAt: '2025-01-01T00:00:00.000Z',
        model: 'deepseek-flash',
        provider: 'DeepSeek',
        cacheVersion: 1,
      },
    })
  );

  const relayout = await h.ctx.offlineRelayout(h.win, item, pdf, cfg, () => {});
  assert.equal(relayout.offlineRelayout, true);
  assert.equal(relayout.cacheVersion, 2);

  // Must NOT fabricate or keep unverifiable page links when anchors are missing
  for (const rItem of relayout.result.route) {
    assert.equal(rItem.verified, false);
    assert.equal(rItem.page, null);
    assert.equal(rItem.anchorMissing, true);
  }
  for (const vItem of relayout.result.visuals) {
    assert.equal(vItem.verified, false);
    assert.equal(vItem.page, null);
    assert.equal(vItem.anchorMissing, true);
  }

  // Must append honest missing-anchor warning (3 missing anchors: 1 route + 2 visuals)
  assert.equal(relayout.quality.includes('旧缓存缺少 3 条原始定位短引'), true, 'Expected honest missing-anchor notice in quality: ' + relayout.quality);

  const html = await h.ctx.render(item, pdf, false, relayout, cfg.settings);
  assert.equal(html.includes('?page=3'), false, 'Must not fabricate ?page=3 link for legacy cache without anchors');
  assert.equal(html.includes('?page=7'), false, 'Must not fabricate ?page=7 link for legacy cache without anchors');
  assert.equal(html.includes('待核对（缺原文短引）'), true);
  console.log('  PASS: Scenario 3');
}

async function runScenario4() {
  console.log('Scenario 4: .pending offline recovery (0 network calls)');
  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'PEND0001',
    pdfKey: 'PENDPDF1',
    pdfBytes: 'PENDING-RECOVERY-PDF',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);
  const fp = await h.ctx.targetFile(pdf);
  const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
  const pendingPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', digest + '.pending');
  const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', digest + '.json');

  await h.IOUtils.makeDirectory(h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide'), { ignoreExisting: true });
  await h.IOUtils.writeUTF8(
    pendingPath,
    JSON.stringify({
      digest,
      raw: makeSampleRawV2(),
      count: 10,
      usage: [2048],
      pageTexts: makeRaissiPages(),
      parts: 1,
    })
  );

  // 4a: offlineRelayout can recover directly from .pending with 0 network calls
  const relayoutRec = await h.ctx.offlineRelayout(h.win, item, pdf, cfg, () => {});
  assert.equal(relayoutRec.offlineRelayout, true);
  assert.equal(relayoutRec.result.visuals.find(v => v.anchor === '(3)–(4)').page, 3);

  // 4b: analyze() recovers from .pending with 0 network calls, promotes to .json, and cleans up .pending
  let networkCalls = 0;
  const neverCalledTransport = async () => {
    networkCalls++;
    throw Error('Transport must NOT be called during .pending recovery');
  };
  const recovered = await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, neverCalledTransport);
  assert.equal(networkCalls, 0, '.pending recovery must make 0 network calls');
  assert.equal(recovered.result.visuals.find(v => v.anchor === '(3)–(4)').page, 3);
  assert.equal(await h.IOUtils.exists(cachePath), true, 'Recovered record must be persisted to .json');
  assert.equal(await h.IOUtils.exists(pendingPath), false, '.pending file must be cleaned up after recovery');
  console.log('  PASS: Scenario 4');
}

async function runScenario5() {
  console.log('Scenario 5: Partial module refresh (translation, visuals, guide) + atomic failure preservation');
  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'PART0001',
    pdfKey: 'PARTPDF1',
    pdfBytes: 'PARTIAL-REFRESH-PDF',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);

  // Initial full generation
  const baseRec = await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, async (_c, _k, _s, _cnt, u) => {
    u.push(3000);
    return makeSampleRawV2();
  });

  // 5a: Refresh 'translation'
  let tCalls = 0;
  const afterTrans = await h.ctx.analyzePartial(
    h.win, item, pdf, cfg, 'translation', baseRec, () => {},
    async (_c, _k, _s, _cnt, u) => {
      tCalls++;
      u.push(420);
      return {
        title: '精译新题名：物理信息神经网络',
        abstract: '精译新摘要：忠实保留所有物理前提与精度限定。',
      };
    }
  );
  assert.equal(tCalls, 1);
  assert.equal(afterTrans.result.title, '精译新题名：物理信息神经网络');
  assert.equal(afterTrans.result.abstract, '精译新摘要：忠实保留所有物理前提与精度限定。');
  assert.equal(afterTrans.result.focus, baseRec.result.focus);
  assert.equal(afterTrans.result.mechanism, baseRec.result.mechanism);
  assert.deepEqual(plain(afterTrans.result.visuals), plain(baseRec.result.visuals));
  assert.deepEqual(plain(afterTrans.result.route), plain(baseRec.result.route));
  assert.deepEqual(plain(afterTrans.result.terms), plain(baseRec.result.terms));
  assert.deepEqual(plain(afterTrans.result.questions), plain(baseRec.result.questions));
  assert.equal(afterTrans.result.limits, baseRec.result.limits);
  assert.ok(afterTrans.modules.translation);

  // 5b: Refresh 'visuals'
  let vCalls = 0;
  const afterVis = await h.ctx.analyzePartial(
    h.win, item, pdf, cfg, 'visuals', afterTrans, () => {},
    async (_c, _k, _s, _cnt, u) => {
      vCalls++;
      u.push(1500);
      return {
        visuals: [
          {
            kind: 'figure',
            label: 'Fig. 4. Navier–Stokes equation',
            page: 1, // deliberately wrong; local verifier must correct to 9
            anchor: 'Fig. 4. Navier–Stokes equation',
            why: '流体速度与压力反演',
            reading: '对比预测流场与真实参考解',
            numbers: '压力场重建误差低于 1%',
            supports: '验证无需压力观测即可反演压力场',
            bbox: [100, 150, 900, 600],
          },
          {
            kind: 'table',
            label: 'Table A.1',
            page: 1,
            anchor: 'Table A.1',
            why: '附录超参数敏感性表',
            bbox: null,
          },
        ],
        limits: '局部刷新补充：Table A.1 显示层数增加时误差并非严格单调下降。',
      };
    }
  );
  assert.equal(vCalls, 1);
  assert.equal(afterVis.result.visuals.length, 2);
  assert.equal(afterVis.result.visuals[0].verified, true);
  assert.equal(afterVis.result.visuals[0].page, 9);
  assert.equal(afterVis.result.visuals[1].verified, true);
  assert.equal(afterVis.result.visuals[1].page, 10);
  // Preserved modules
  assert.equal(afterVis.result.title, afterTrans.result.title);
  assert.equal(afterVis.result.abstract, afterTrans.result.abstract);
  assert.deepEqual(plain(afterVis.result.route), plain(afterTrans.result.route));
  assert.deepEqual(plain(afterVis.result.terms), plain(afterTrans.result.terms));
  assert.equal(afterVis.result.focus, afterTrans.result.focus);
  assert.ok(afterVis.modules.visuals);

  // 5c: Refresh 'guide'
  let gCalls = 0;
  const afterGuide = await h.ctx.analyzePartial(
    h.win, item, pdf, cfg, 'guide', afterVis, () => {},
    async (_c, _k, _s, _cnt, u) => {
      gCalls++;
      u.push(1100);
      return {
        paperType: 'numerical',
        focus: '刷新后的核心定位：聚焦离散时间与连续时间双框架。',
        mechanism: '刷新后的直观机制：利用隐式 Runge-Kutta 突破时间步长瓶颈。',
        structure: {
          kind: 'flow',
          caption: '新核心流程',
          steps: ['构建网络', '施加物理残差', '联合优化'],
        },
        features: ['刷新后的关注点 1', '刷新后的关注点 2'],
        terms: [{ term: '隐式 Runge-Kutta（IRK）', meaning: '高阶稳定时间离散格式' }],
        route: [
          { label: '3.2 离散时间模型', page: 1, anchor: '3.2. Discrete time models', why: '重点阅读离散时间推导' },
        ],
        questions: ['刷新后的思考问题：q 阶增大为何计算代价增加很小？'],
        limits: '刷新后的局限说明：长时积分误差累积。',
      };
    }
  );
  assert.equal(gCalls, 1);
  assert.equal(afterGuide.result.focus, '刷新后的核心定位：聚焦离散时间与连续时间双框架。');
  assert.equal(afterGuide.result.mechanism, '刷新后的直观机制：利用隐式 Runge-Kutta 突破时间步长瓶颈。');
  assert.equal(afterGuide.result.structure.kind, 'flow');
  assert.deepEqual(plain(afterGuide.result.features), ['刷新后的关注点 1', '刷新后的关注点 2']);
  assert.equal(afterGuide.result.terms[0].term, '隐式 Runge-Kutta（IRK）');
  assert.equal(afterGuide.result.route[0].verified, true);
  assert.equal(afterGuide.result.route[0].page, 7);
  assert.equal(afterGuide.result.questions[0], '刷新后的思考问题：q 阶增大为何计算代价增加很小？');
  assert.equal(afterGuide.result.limits, '刷新后的局限说明：长时积分误差累积。');
  // Preserved title, abstract, visuals!
  assert.equal(afterGuide.result.title, afterVis.result.title);
  assert.equal(afterGuide.result.abstract, afterVis.result.abstract);
  assert.deepEqual(plain(afterGuide.result.visuals), plain(afterVis.result.visuals));

  // 5d: Failure atomicity (HTTP 429 + empty/invalid JSON {})
  const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', afterGuide.digest + '.json');
  const diskSnapshot = await h.IOUtils.readUTF8(cachePath);
  const memSnapshot = JSON.stringify(afterGuide);

  // HTTP 429 during partial refresh
  await assert.rejects(
    () => h.ctx.analyzePartial(h.win, item, pdf, cfg, 'guide', afterGuide, () => {}, async () => {
      throw Error('HTTP 429 · 额度或速率受限。可能已计费，未自动重试。');
    }),
    /HTTP 429/
  );
  assert.equal(await h.IOUtils.readUTF8(cachePath), diskSnapshot, 'Disk cache must be 100% unchanged after HTTP 429');
  assert.equal(JSON.stringify(afterGuide), memSnapshot, 'In-memory record must be 100% unchanged after HTTP 429');

  // Empty JSON {} during translation refresh
  await assert.rejects(
    () => h.ctx.analyzePartial(h.win, item, pdf, cfg, 'translation', afterGuide, () => {}, async () => ({})),
    /已保留原结果/
  );
  assert.equal(await h.IOUtils.readUTF8(cachePath), diskSnapshot, 'Disk cache must be 100% unchanged after empty {} translation');
  assert.equal(JSON.stringify(afterGuide), memSnapshot, 'In-memory record must be 100% unchanged after empty {} translation');

  // Empty JSON {} during visuals refresh
  await assert.rejects(
    () => h.ctx.analyzePartial(h.win, item, pdf, cfg, 'visuals', afterGuide, () => {}, async () => ({})),
    /已保留原结果/
  );
  assert.equal(await h.IOUtils.readUTF8(cachePath), diskSnapshot, 'Disk cache must be 100% unchanged after empty {} visuals');
  assert.equal(JSON.stringify(afterGuide), memSnapshot, 'In-memory record must be 100% unchanged after empty {} visuals');

  console.log('  PASS: Scenario 5');
}

async function runScenario6() {
  console.log('Scenario 6: Multi-batch interruption & .part checkpoint resume');
  const h = createHarness();
  const pages40 = Array.from({ length: 40 }, (_, i) => {
    const p = i + 1;
    if (p === 3) return 'Burgers equation:\nu_t + u u_x = 0, (3)\nMSE = MSE_u + MSE_f, (4)\nLong enough page content to avoid sparse warning in multi-batch test.';
    if (p === 38) return 'Table B.1\nAppendix extended stability test results across 40 pages of comprehensive experiments and derivations.';
    return `PDF Page ${p} detailed text content discussing physics-informed neural networks, numerical stability, and boundary conditions.`;
  });

  const { item, pdf } = h.addPaper({
    key: 'MULTI001',
    pdfKey: 'MULTIPDF',
    pdfBytes: 'FORTY-PAGE-PDF-BYTES',
    pages: pages40,
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);
  const fp = await h.ctx.targetFile(pdf);
  const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));

  // Run 1: Batch 1 (pages 1..36) succeeds and saves .part; Batch 2 (pages 37..40) fails!
  let run1Calls = 0;
  const run1Transport = async (_c, _k, _sys, content, u) => {
    run1Calls++;
    if (run1Calls === 1) {
      u.push(5000);
      return {
        notes: Array.from({ length: 36 }, (_, idx) => ({
          page: idx + 1,
          evidence: `Evidence summary for page ${idx + 1}`,
        })),
      };
    }
    throw Error('HTTP 429 · 额度或速率受限。可能已计费，未自动重试。');
  };

  await assert.rejects(
    () => h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, run1Transport),
    /HTTP 429/
  );
  assert.equal(run1Calls, 2, 'Run 1 should attempt batch 1 (ok) and batch 2 (fail)');

  const part1Path = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digest}-0-36.part`);
  const part2Path = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digest}-36-40.part`);
  assert.equal(await h.IOUtils.exists(part1Path), true, 'Batch 1 .part checkpoint must be saved');
  assert.equal(await h.IOUtils.exists(part2Path), false, 'Failed batch 2 must NOT have a .part checkpoint');

  // Run 2: Reuses batch 1 .part checkpoint -> ONLY 2 calls (batch 2 + final synthesis, NOT 3)!
  let run2Calls = 0;
  let synthesisPageCount = 0;
  const run2Transport = async (_c, _k, _sys, content, u) => {
    run2Calls++;
    u.push(2000);
    if (run2Calls === 1) {
      // Batch 2: pages 37..40
      return {
        notes: [37, 38, 39, 40].map(p => ({
          page: p,
          evidence: `Evidence summary for page ${p}`,
        })),
      };
    }
    // Final synthesis call receives JSON string with { meta, pageNotes }
    const parsed = JSON.parse(content);
    synthesisPageCount = parsed.pageNotes.length;
    return {
      paperType: 'numerical',
      title: '40 页多批次论文中文题名',
      abstract: '40 页多批次论文摘要译文。',
      focus: '分批综合后的核心定位。',
      mechanism: '分批综合后的直观机制。',
      features: ['分批综合要点'],
      route: [],
      visuals: [
        { kind: 'equation', label: '式 (3)–(4)', page: 99, anchor: '(3)–(4)', why: '第 3 页方程' },
        { kind: 'table', label: 'Table B.1', page: 1, anchor: 'Table B.1', why: '第 38 页附录表' },
      ],
      questions: ['第 38 页附录表的收敛趋势如何？'],
    };
  };

  const r2 = await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, run2Transport);
  assert.equal(run2Calls, 2, 'Run 2 must reuse batch 1 checkpoint and make ONLY 2 calls (batch 2 + synthesis)');
  assert.equal(synthesisPageCount, 40, 'Final synthesis must receive all 40 page notes');
  assert.equal(r2.parts, 2);
  assert.equal(r2.count, 40);
  assert.equal(r2.result.visuals[0].page, 3);
  assert.equal(r2.result.visuals[1].page, 38);
  console.log('  PASS: Scenario 6');
}

async function runScenario7() {
  console.log('Scenario 7: Scanned PDF (sparse pages) & Empty Abstract edge cases');
  const h = createHarness();

  // 7a: Scanned PDF with sparse pages (< 60 chars)
  const { item: scanItem, pdf: scanPdf } = h.addPaper({
    key: 'SCAN0001',
    pdfKey: 'SCANPDF1',
    pdfBytes: 'SCANNED-PDF-BYTES',
    pages: [
      'scan p1', // < 60 chars
      'p2 img only', // < 60 chars
      'Page 3 has full OCR text layer with sufficient length to exceed sixty characters.\nTable 1 benchmark results across all tested configurations.',
    ],
  });
  const fullCfg = h.ctx.config(h.ctx.defaults, false);
  const scanRec = await h.ctx.analyze(h.win, scanItem, scanPdf, fullCfg, false, () => {}, async (_c, _k, _s, _cnt, u) => {
    u.push(800);
    return {
      paperType: 'empirical',
      title: '扫描版论文',
      abstract: '扫描版摘要译文。',
      focus: '测试稀疏文字层质量提示。',
      features: ['图像识别要点'],
      visuals: [
        { kind: 'figure', label: 'Fig. 1', page: 1, verified: true, anchor: 'Fig. 1. Missing on sparse scan', why: '扫描页图' },
        { kind: 'table', label: 'Table 1', page: 1, anchor: 'Table 1 benchmark results', why: '第 3 页文字层表' },
      ],
    };
  });
  assert.equal(scanRec.quality.includes('第 1、2 页文字层很少，主要依据图像。'), true, 'Must warn about sparse pages 1 & 2');
  assert.equal(scanRec.result.visuals[0].verified, false, 'Sparse page unfound anchor must NOT claim verified');
  assert.equal(scanRec.result.visuals[0].page, null);
  assert.equal(scanRec.result.visuals[1].verified, true);
  assert.equal(scanRec.result.visuals[1].page, 3);

  // 7b: Empty abstract in abstract-only mode
  const { item: noAbsItem } = h.addPaper({
    key: 'NOABS001',
    abstractNote: '',
    pdfKey: null,
  });
  const absOnlyCfg = h.ctx.config(h.ctx.defaults.replace('阅读范围=全文图文', '阅读范围=仅摘要'), false);
  let netCalls = 0;
  await assert.rejects(
    () => h.ctx.analyze(h.win, noAbsItem, null, absOnlyCfg, false, () => {}, async () => {
      netCalls++;
      return {};
    }),
    /该条目没有摘要，请使用全文图文。/
  );
  assert.equal(netCalls, 0);
  console.log('  PASS: Scenario 7');
}

async function runScenario8() {
  console.log('Scenario 8: PDF Replacement (Fingerprint Mismatch)');
  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'REPL0001',
    pdfKey: 'REPLPDF1',
    pdfBytes: 'ORIGINAL-PDF-BYTES-V1',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);

  await h.ctx.analyze(h.win, item, pdf, cfg, false, () => {}, async (_c, _k, _s, _cnt, u) => {
    u.push(1000);
    return makeSampleRawV2();
  });

  // Replace PDF bytes on disk -> SHA-256 fingerprint changes
  h.replacePdfBytes(pdf, 'COMPLETELY-DIFFERENT-PDF-BYTES-V2', ['New PDF page 1 completely unrelated content.']);

  await assert.rejects(
    () => h.ctx.offlineRelayout(h.win, item, pdf, cfg, () => {}),
    /未找到可离线重排的本地缓存/
  );
  console.log('  PASS: Scenario 8');
}

async function runScenario9() {
  console.log('Scenario 9: Opt-in Key Visual Cropping (annotationMode=0) & Zotero 10 Native save()');
  const h = createHarness();
  const pages = [
    'Fig. 1. First visual on page 1 with detailed caption and enough text for full OCR validation in test.',
    'Fig. 2. Second visual on page 2 with detailed caption and enough text for full OCR validation in test.',
    'Fig. 3. Third visual on page 3 with detailed caption and enough text for full OCR validation in test.',
    'Fig. 4. Fourth visual on page 4 with detailed caption and enough text for full OCR validation in test.',
    'Fig. 5. Fifth visual on page 5 with detailed caption and enough text for full OCR validation in test.',
    'Fig. 6. Sixth visual on page 6 with detailed caption and enough text for full OCR validation in test.',
  ];
  const { item, pdf } = h.addPaper({
    key: 'CROP0001',
    pdfKey: 'CROPPDF1',
    pdfBytes: 'CROP-TEST-PDF-BYTES',
    pages,
  });

  const cropCfg = h.ctx.config(h.ctx.defaults.replace('嵌入关键原图=关闭', '嵌入关键原图=开启'), false);
  assert.equal(cropCfg.embedCrops, true);

  const rawWith6Visuals = {
    paperType: 'numerical',
    title: '原图裁切与原生保存测试论文',
    abstract: '摘要包含公式 $\\frac{\\partial u}{\\partial t} = 0$ 与 MSE_u。',
    focus: '测试裁图上限、无私人标注渲染与 Zotero 10 嵌入式图片保存。',
    mechanism: '结合控制方程残差与初边值损失 MSE_u。',
    features: ['最多裁切 4 张关键原图'],
    visuals: [
      { kind: 'figure', label: 'Fig. 1', anchor: 'Fig. 1. First visual', why: '图 1 说明，涉及 MSE_u', bbox: [100, 100, 900, 450] },
      { kind: 'figure', label: 'Fig. 2', anchor: 'Fig. 2. Second visual', why: '图 2 说明', bbox: [100, 100, 900, 450] },
      { kind: 'figure', label: 'Fig. 3', anchor: 'Fig. 3. Third visual', why: '图 3 说明', bbox: [100, 100, 900, 450] },
      { kind: 'figure', label: 'Fig. 4', anchor: 'Fig. 4. Fourth visual', why: '图 4 说明', bbox: [100, 100, 900, 450] },
      { kind: 'figure', label: 'Fig. 5', anchor: 'Fig. 5. Fifth visual', why: '图 5 超出上限不应裁切', bbox: [100, 100, 900, 450] },
      { kind: 'figure', label: 'Fig. 6 (no bbox)', anchor: 'Fig. 6. Sixth visual', why: '无 bbox 不应裁切', bbox: null },
      { kind: 'figure', label: 'Unverified Fig', anchor: 'Nonexistent Fig. 99', why: '未验证不应裁切', bbox: [100, 100, 900, 450] },
    ],
  };

  const rec = await h.ctx.analyze(h.win, item, pdf, cropCfg, false, () => {}, async (_c, _k, _s, _cnt, u) => {
    u.push(2500);
    return rawWith6Visuals;
  });

  // 9a: Max 4 clips cropped on verified visuals with valid bbox
  const clipped = rec.result.visuals.filter(v => v.clip && v.clip.dataURI);
  assert.equal(clipped.length, 4, 'cropVisuals must cap embedded clips at MAX_CLIPS = 4');
  assert.deepEqual(clipped.map(v => v.label), ['Fig. 1', 'Fig. 2', 'Fig. 3', 'Fig. 4']);
  assert.equal(rec.result.visuals[4].clip, undefined, '5th verified visual must NOT be clipped');
  assert.equal(rec.result.visuals[5].clip, undefined, 'bbox=null visual must NOT be clipped');
  assert.equal(rec.result.visuals[6].clip, undefined, 'unverified visual must NOT be clipped');

  // 9b: Every single PDF.js render call used annotationMode === 0
  assert.ok(h.renderCalls.length >= 10, 'Expected page renders for pageData + cropVisuals');
  for (const rc of h.renderCalls) {
    assert.equal(rc.annotationMode, 0, `Page ${rc.page} render MUST enforce annotationMode === 0`);
  }

  // 9c: Every single created canvas was cleaned up (width === 0 && height === 0)
  assert.ok(h.createdCanvases.length >= 10);
  for (const c of h.createdCanvases) {
    assert.equal(c.width, 0, 'Canvas width must be reset to 0 after use');
    assert.equal(c.height, 0, 'Canvas height must be reset to 0 after use');
  }

  // 9d: Clips MUST be stripped before writing disk JSON cache
  const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', rec.digest + '.json');
  const diskJson = JSON.parse(await h.IOUtils.readUTF8(cachePath));
  for (const v of diskJson.result.visuals) {
    assert.equal(Object.hasOwn(v, 'clip'), false, 'Disk JSON cache must NOT store base64 clip data');
  }
  assert.equal(JSON.stringify(diskJson).includes('data:image/'), false);

  // 9e: Native Zotero 10 save() for both paper & review notes
  const paperHtml = await h.ctx.render(item, pdf, false, rec, cropCfg.settings);
  const reviewHtml = await h.ctx.render(item, pdf, true, rec, cropCfg.settings);

  assert.equal(paperHtml.includes('data:image/jpeg;base64,'), true, 'Preview HTML should include clip data URI before save()');
  const paperNote = await h.ctx.save(item, pdf, paperHtml);
  const reviewNote = await h.ctx.save(item, pdf, reviewHtml);

  const savedPaperHtml = (await h.Zotero.Items.getAsync(paperNote.id)).getNote();
  const savedReviewHtml = (await h.Zotero.Items.getAsync(reviewNote.id)).getNote();

  for (const [label, savedHtml, expectedSection] of [
    ['paper', savedPaperHtml, '研究核心'],
    ['review', savedReviewHtml, '综述核心'],
  ]) {
    assert.equal(savedHtml.startsWith('<div data-schema-version="9">'), true, `${label} note must start with schema v9 wrapper`);
    assert.equal(savedHtml.endsWith('</div>'), true, `${label} note must end with closing </div>`);
    assert.equal(savedHtml.includes('data:image/'), false, `${label} saved note must NOT retain raw data:image/ URIs`);
    assert.equal(savedHtml.includes('data-attachment-key="ATT'), true, `${label} saved note must reference native attachment keys`);
    assert.equal(savedHtml.includes('<span class="math">'), true, `${label} saved note must preserve native math spans`);
    assert.equal(savedHtml.includes('MSE<sub>u</sub>'), true, `${label} saved note must preserve MSE<sub>u</sub>`);
    assert.equal(savedHtml.includes(expectedSection), true, `${label} saved note must include ${expectedSection}`);
  }

  // Exact saved child note count: paper + review = 2 distinct child notes, neither overwriting the other
  const childNotes = h.savedNotes.filter(n => n.parentID === item.id);
  assert.equal(childNotes.length, 2, 'Paper and review notes must be saved as 2 distinct child notes');
  assert.notEqual(paperNote.id, reviewNote.id);
  assert.equal(h.embeddedImports.length, 8, '4 clips x 2 notes = 8 native embedded image imports');

  // 9f: importEmbeddedImage failure fallback: note still saves cleanly with fallback text & zero data:image/ bloat
  h.setFailEmbeddedImport(true);
  const fallbackNote = await h.ctx.save(item, pdf, paperHtml);
  const fallbackHtml = (await h.Zotero.Items.getAsync(fallbackNote.id)).getNote();
  assert.equal(fallbackHtml.startsWith('<div data-schema-version="9">'), true);
  assert.equal(fallbackHtml.includes('data:image/'), false, 'Fallback saved note must contain ZERO raw data:image/ bloat');
  assert.equal(fallbackHtml.includes('（原图裁片附加失败，已保留文字说明）'), true, 'Fallback saved note must contain failure notice');
  assert.equal(fallbackHtml.includes('<span class="math">'), true);
  console.log('  PASS: Scenario 9');
}

(async () => {
  await runScenario1And2();
  await runScenario3();
  await runScenario4();
  await runScenario5();
  await runScenario6();
  await runScenario7();
  await runScenario8();
  await runScenario9();
  console.log('workflow-test: ALL 9 scenarios passed!');
})().catch(err => {
  console.error('workflow-test FAILED:', err);
  process.exitCode = 1;
});
