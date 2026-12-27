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
  'src/lib/tasks.js',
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

  // Configurable mock HTTP & Services behavior for PG-001 tests
  let httpRequestHandler = null;
  let confirmPromptResult = true;
  const confirmCalls = [];
  const apiKeysByProvider = new Map();

  const normPath = p => path.posix.normalize(String(p));
  const ensureDirs = dirPath => {
    let cur = normPath(dirPath);
    while (cur && cur !== '/' && cur !== '.' && !dirs.has(cur)) {
      dirs.add(cur);
      cur = path.posix.dirname(cur);
    }
  };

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
      ensureDirs(path.posix.dirname(np));
      if (opts?.tmpPath) {
        const tp = normPath(opts.tmpPath);
        vfs.set(tp, new Uint8Array(Buffer.from(String(data), 'utf8')));
        vfs.delete(tp);
      }
      vfs.set(np, new Uint8Array(Buffer.from(String(data), 'utf8')));
    },
    async makeDirectory(p) {
      ensureDirs(normPath(p));
    },
    async getChildren(p) {
      const np = normPath(p);
      if (!dirs.has(np)) throw Error('ENOENT: ' + np);
      const prefix = np.endsWith('/') ? np : np + '/';
      const children = new Set();
      for (const k of vfs.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length);
          if (rest) children.add(normPath(prefix + rest.split('/')[0]));
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          if (rest) children.add(normPath(prefix + rest.split('/')[0]));
        }
      }
      return [...children];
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

  class MockCancelledException extends Error {
    constructor(msg = 'Request cancelled') {
      super(msg);
      this.name = 'CancelledException';
    }
  }

  class MockTimeoutException extends Error {
    constructor(msg = 'Request timed out') {
      super(msg);
      this.name = 'TimeoutException';
    }
  }

  const win = { closed: false, focus() {} };

  const Services = {
    logins: {
      findLogins(_host, _formSubmitURL, realm) {
        if (realm !== 'PaperGuide') return [];
        const rows = [];
        for (const [provider, password] of apiKeysByProvider.entries()) {
          rows.push({ username: provider, password });
        }
        return rows;
      },
    },
    prompt: {
      confirm(_parent, title, message) {
        confirmCalls.push({ title, message });
        return confirmPromptResult;
      },
    },
  };

  const Zotero = {
    getMainWindow() {
      return win;
    },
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
      getByLibraryAndKey(libID, key) {
        for (const it of itemsById.values()) {
          if (it.libraryID === libID && it.key === key) return it;
        }
        return null;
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
      CancelledException: MockCancelledException,
      TimeoutException: MockTimeoutException,
      async request(method, url, options) {
        if (typeof httpRequestHandler === 'function') {
          return await httpRequestHandler(method, url, options);
        }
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
    Services,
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

  return {
    ctx,
    win,
    vfs,
    dirs,
    Zotero,
    Services,
    IOUtils,
    PathUtils,
    renderCalls,
    createdCanvases,
    savedNotes,
    embeddedImports,
    confirmCalls,
    setFailEmbeddedImport(flag) {
      failEmbeddedImport = Boolean(flag);
    },
    setHttpHandler(fn) {
      httpRequestHandler = fn;
    },
    setTestApiKey(provider, key) {
      apiKeysByProvider.set(provider, key);
    },
    setConfirmResult(flag) {
      confirmPromptResult = Boolean(flag);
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

function makeDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function make40Pages() {
  return Array.from({ length: 40 }, (_, i) => {
    const p = i + 1;
    if (p === 3) {
      return 'Burgers equation:\nu_t + u u_x = 0, (3)\nMSE = MSE_u + MSE_f, (4)\nLong enough page content to avoid sparse warning in multi-batch test.';
    }
    if (p === 38) {
      return 'Table B.1\nAppendix extended stability test results across 40 pages of comprehensive experiments and derivations.';
    }
    return `PDF Page ${p} detailed text content discussing physics-informed neural networks, numerical stability, and boundary conditions.`;
  });
}

function makeHttpJsonResponse(obj, totalTokens = 1234) {
  return {
    status: 200,
    responseText: JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(obj) } }],
      usage: { total_tokens: totalTokens },
    }),
  };
}

function assertNoPercentOrEta(text, label) {
  const s = String(text || '');
  assert.equal(s.includes('%') || s.includes('％'), false, `${label} must NOT contain percentage sign: ${s}`);
  assert.equal(
    /预计剩余|剩余时间|预计完成|\bETA\b/i.test(s),
    false,
    `${label} must NOT contain ETA/remaining-time phrasing: ${s}`
  );
}

async function runScenario10() {
  console.log('Scenario 10: Delayed response + close window background continuation + reopen recovery (cache ON & OFF)');

  for (const cacheEnabled of [true, false]) {
    const h = createHarness();
    const { item, pdf } = h.addPaper({
      key: cacheEnabled ? 'BGON0001' : 'BGOFF001',
      title: cacheEnabled ? 'Background Paper Cache ON' : 'Background Paper Cache OFF',
      pdfKey: cacheEnabled ? 'BGONPDF1' : 'BGOFFPDF',
      pdfBytes: cacheEnabled ? 'BG-CACHE-ON-BYTES' : 'BG-CACHE-OFF-BYTES',
      pages: makeRaissiPages(),
    });

    const rawCfg = cacheEnabled
      ? h.ctx.defaults
      : h.ctx.defaults.replace('缓存=开启', '缓存=关闭');
    const cfg = h.ctx.config(rawCfg, false);
    assert.equal(cfg.cache, cacheEnabled);

    const fp = await h.ctx.targetFile(pdf);
    const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
    const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', digest + '.json');
    const indexPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json');
    const activeTaskPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'active-task.json');

    const mgr = h.ctx.getTaskManager();
    const T = h.ctx.PG_Tasks;
    const reqStarted = makeDeferred();
    const reqRelease = makeDeferred();
    let calls = 0;

    const delayedTransport = async (_c, _k, _sys, _content, usage) => {
      calls++;
      reqStarted.resolve();
      const payload = await reqRelease.promise;
      usage.push(2222);
      return payload;
    };

    const previewWin = { closed: false, focus() {} };
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
      windowRef: previewWin,
      confirmFn: async () => true,
      transport: delayedTransport,
    });

    // Wait until the single network call is in-flight
    await reqStarted.promise;
    assert.equal(calls, 1, 'Exactly 1 network call should be in flight');
    assert.equal(mgr.getTask().status, 'running');
    assert.equal(mgr.isActive(), true);
    assert.equal(mgr.getTask().phase, 'request');

    // Close preview window and continue in background
    previewWin.closed = true;
    assert.equal(mgr.markBackground(run.taskId), true);
    h.ctx.persistActiveSnapshot();
    await h.ctx.flushSnapshotQueue();

    const bgTask = mgr.getTask();
    assert.equal(bgTask.status, 'running', 'Closing preview window must keep background task running');
    assert.equal(bgTask.backgrounded, true);
    assert.equal(await h.IOUtils.exists(activeTaskPath), true, 'active-task.json must exist while running in background');
    const bgSnap = JSON.parse(await h.IOUtils.readUTF8(activeTaskPath));
    assert.equal(bgSnap.status, 'running');
    assert.equal(bgSnap.backgrounded, true);

    // Duplicate launch attempt while active MUST be rejected with TASK_ACTIVE and add 0 calls
    assert.throws(
      () => h.ctx.runBackgroundTask({
        item,
        pdf,
        cfg,
        action: 'paper',
        windowRef: { closed: false, focus() {} },
        confirmFn: async () => true,
        transport: delayedTransport,
      }),
      err => err && err.code === 'TASK_ACTIVE'
    );
    assert.equal(calls, 1, 'Blocked duplicate task must NOT trigger any extra network call');
    assert.equal(h.savedNotes.length, 0, 'No note may be saved while task is running');

    // Release delayed server response
    reqRelease.resolve(makeSampleRawV2());
    await run.promise;
    await h.ctx.flushSnapshotQueue();

    const doneTask = mgr.getTask();
    assert.equal(doneTask.status, 'completed', 'Background task must complete after window closed');
    assert.equal(mgr.isActive(), false);
    assert.equal(calls, 1, 'Total network calls must remain strictly 1');
    assert.equal(h.savedNotes.length, 0, 'Background completion must NEVER auto-save a Zotero note');
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be removed after completion');

    assertNoPercentOrEta(T.formatStatusSummary(doneTask), `Scenario 10 (cache=${cacheEnabled}) completed summary`);
    assertNoPercentOrEta(T.formatMenuLabel(doneTask), `Scenario 10 (cache=${cacheEnabled}) completed menu`);
    assert.equal(T.formatMenuLabel(doneTask).includes('已完成（查看预览）'), true);

    if (cacheEnabled) {
      assert.equal(await h.IOUtils.exists(cachePath), true, 'Cache ON: .json cache file must be written to disk');
      assert.equal(await h.IOUtils.exists(indexPath), true, 'Cache ON: index.json must be written to disk');
    } else {
      assert.equal(await h.IOUtils.exists(cachePath), false, 'Cache OFF: .json cache file MUST NOT be written');
      assert.equal(await h.IOUtils.exists(indexPath), false, 'Cache OFF: index.json MUST NOT be written');
    }

    // Reopen preview directly from taskManager.getTask().result with 0 new network calls
    assert.ok(doneTask.result, `cache=${cacheEnabled}: completed result must stay available in taskManager`);
    assert.equal(doneTask.result.result.title, makeSampleRawV2().title);
    const previewHtml = await h.ctx.render(item, pdf, false, doneTask.result, cfg.settings);
    assert.equal(previewHtml.includes(makeSampleRawV2().title), true);
    assert.equal(previewHtml.includes('page=3'), true);
    assert.equal(calls, 1, `cache=${cacheEnabled}: reopening preview must NOT issue any new network call`);
    assert.equal(h.savedNotes.length, 0, `cache=${cacheEnabled}: previewing must NOT save any note`);
  }

  console.log('  PASS: Scenario 10');
}

async function runScenario11() {
  console.log('Scenario 11: Cancel aborts native request, stops subsequent batches & isolates late responses');

  // 11A: Native request() path with Zotero.HTTP.request + cancellerReceiver + CancelledException
  {
    const h = createHarness();
    const { item, pdf } = h.addPaper({
      key: 'CANC001A',
      title: 'Cancel Native HTTP Paper',
      pdfKey: 'CANC1PDF',
      pdfBytes: 'CANCEL-NATIVE-HTTP-BYTES',
      pages: makeRaissiPages(),
    });
    const cfg = h.ctx.config(h.ctx.defaults, false);
    const fp = await h.ctx.targetFile(pdf);
    const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
    const cachePath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', digest + '.json');
    const pendingPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', digest + '.pending');
    const indexPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json');
    const activeTaskPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'active-task.json');

    h.setTestApiKey('DeepSeek', 'sk-test-secret-key-9999999999');

    let httpCalls = 0;
    let cancellerCalled = false;
    let capturedOpts = null;
    const reqStarted = makeDeferred();

    h.setHttpHandler((_method, _url, opts) => {
      httpCalls++;
      capturedOpts = opts;
      reqStarted.resolve();
      return new Promise((_resolve, reject) => {
        if (typeof opts?.cancellerReceiver === 'function') {
          opts.cancellerReceiver(() => {
            cancellerCalled = true;
            reject(new h.Zotero.HTTP.CancelledException('Cancelled via cancellerReceiver'));
          });
        }
      });
    });

    const mgr = h.ctx.getTaskManager();
    const T = h.ctx.PG_Tasks;
    // Omit transport and confirmFn so real credentials() + Services.prompt.confirm + request() run
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
    });

    await reqStarted.promise;
    assert.equal(httpCalls, 1, 'Native request must fire exactly once');
    assert.equal(h.confirmCalls.length, 1, 'Confirmation prompt must be invoked before sending');
    assert.equal(capturedOpts.timeout, 360000);
    assert.equal(capturedOpts.noRetryOnThrottle, true);
    assert.equal(capturedOpts.errorDelayMax, 0);
    assert.deepEqual(plain(capturedOpts.errorDelayIntervals), []);

    // Cancel task while HTTP request is pending
    assert.equal(mgr.cancelTask(run.taskId, '用户取消原生请求'), true);
    assert.equal(cancellerCalled, true, 'cancellerReceiver callback MUST be invoked on cancelTask');
    assert.equal(mgr.isActive(), false, 'Occupancy MUST be released immediately on cancel');
    assert.equal(mgr.getTask().status, 'cancelled');
    assert.equal(mgr.getTask().notice.includes('计费'), true, 'Cancelled task must include billing notice');
    assertNoPercentOrEta(T.formatStatusSummary(mgr.getTask()), 'Scenario 11A cancelled summary');
    assertNoPercentOrEta(T.formatMenuLabel(mgr.getTask()), 'Scenario 11A cancelled menu');

    await run.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(httpCalls, 1, 'Cancelled native request must NOT retry');
    assert.equal(mgr.getTask().status, 'cancelled');
    assert.equal(h.savedNotes.length, 0);
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be cleaned up');
    assert.equal(await h.IOUtils.exists(cachePath), false);
    assert.equal(await h.IOUtils.exists(pendingPath), false);
    assert.equal(await h.IOUtils.exists(indexPath), false);
  }

  // 11B: Multi-batch 40 pages cancel on batch 1 + immediate new Task B + late response isolation
  {
    const h = createHarness();
    const paperA = h.addPaper({
      key: 'CANCM01A',
      title: 'Multi-batch Cancelled Task A',
      pdfKey: 'CANCMPA1',
      pdfBytes: 'MULTI-BATCH-CANCEL-A-BYTES',
      pages: make40Pages(),
    });
    const paperB = h.addPaper({
      key: 'CANCM01B',
      title: 'Fresh Task B After Cancel',
      pdfKey: 'CANCMPB1',
      pdfBytes: 'FRESH-TASK-B-BYTES',
      pages: makeRaissiPages(),
    });
    const paperC = h.addPaper({
      key: 'CANCM01C',
      title: 'Single-batch Cancelled Task C',
      pdfKey: 'CANCMPC1',
      pdfBytes: 'SINGLE-BATCH-CANCEL-C-BYTES',
      pages: makeRaissiPages(),
    });

    const cfg = h.ctx.config(h.ctx.defaults, false);
    const fpA = await h.ctx.targetFile(paperA.pdf);
    const digestA = await h.ctx.digestOf(paperA.item, paperA.pdf, cfg, fpA, h.ctx.metaOf(paperA.item));
    const partA1 = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestA}-0-36.part`);
    const partA2 = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestA}-36-40.part`);
    const jsonA = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestA}.json`);
    const pendingA = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestA}.pending`);
    const indexPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json');
    const activeTaskPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'active-task.json');

    const mgr = h.ctx.getTaskManager();
    const batch1StartedA = makeDeferred();
    const batch1LateResolveA = makeDeferred();
    let callsA = 0;

    const transportA = async (_c, _k, _sys, _content, usage) => {
      callsA++;
      if (callsA === 1) {
        batch1StartedA.resolve();
        const res = await batch1LateResolveA.promise;
        usage.push(9999);
        return res;
      }
      throw Error('Batch 2 or synthesis MUST NEVER be called after Task A cancellation');
    };

    const runA = h.ctx.runBackgroundTask({
      item: paperA.item,
      pdf: paperA.pdf,
      cfg,
      action: 'paper',
      confirmFn: async () => true,
      transport: transportA,
    });

    await batch1StartedA.promise;
    assert.equal(callsA, 1);
    assert.equal(mgr.isActive(), true);

    // Cancel Task A while batch 1 is still pending
    assert.equal(mgr.cancelTask(runA.taskId, '取消多批次任务 A'), true);
    assert.equal(mgr.isActive(), false, 'Cancelling Task A must immediately release occupancy');
    assert.equal(mgr.getTask().status, 'cancelled');
    assert.equal(callsA, 1);

    // Immediately start new Task B before Task A's pending Promise settles
    const reqStartedB = makeDeferred();
    const reqReleaseB = makeDeferred();
    let callsB = 0;
    const transportB = async (_c, _k, _sys, _content, usage) => {
      callsB++;
      reqStartedB.resolve();
      const res = await reqReleaseB.promise;
      usage.push(1500);
      return res;
    };

    const runB = h.ctx.runBackgroundTask({
      item: paperB.item,
      pdf: paperB.pdf,
      cfg,
      action: 'paper',
      confirmFn: async () => true,
      transport: transportB,
    });

    await reqStartedB.promise;
    assert.equal(callsB, 1);
    assert.equal(mgr.getTask().id, runB.taskId);
    assert.equal(mgr.getTask().status, 'running');

    // Now let cancelled Task A's hung Promise resolve LATE with valid batch-1 payload!
    batch1LateResolveA.resolve({
      notes: Array.from({ length: 36 }, (_, idx) => ({
        page: idx + 1,
        evidence: `LATE-POLLUTION-BATCH-A page ${idx + 1}`,
      })),
    });
    await runA.promise;
    await h.ctx.flushSnapshotQueue();

    // Verify Task A's late response did NOT trigger batch 2/synthesis, did NOT write any disk files, and did NOT touch Task B or its active-task.json (B-1)
    assert.equal(callsA, 1, 'Task A must NEVER send batch 2 or synthesis after late resolve');
    assert.equal(await h.IOUtils.exists(partA1), false, 'Cancelled Task A late resolve must NOT write batch 1 .part');
    assert.equal(await h.IOUtils.exists(partA2), false, 'Cancelled Task A late resolve must NOT write batch 2 .part');
    assert.equal(await h.IOUtils.exists(jsonA), false, 'Cancelled Task A late resolve must NOT write .json');
    assert.equal(await h.IOUtils.exists(pendingA), false, 'Cancelled Task A late resolve must NOT write .pending');
    assert.equal(await h.IOUtils.exists(indexPath), false, 'Cancelled Task A late resolve must NOT write index.json');
    assert.equal(
      await h.IOUtils.exists(activeTaskPath),
      true,
      'B-1: Task A late settle MUST NOT delete active-task.json while Task B is still running'
    );
    const snapDuringB = JSON.parse(await h.IOUtils.readUTF8(activeTaskPath));
    assert.equal(snapDuringB.id, runB.taskId, 'B-1: active-task.json must still belong to active Task B');
    assert.equal(snapDuringB.status, 'running');

    assert.equal(mgr.getTask().id, runB.taskId, 'Task B must remain the active task');
    assert.equal(mgr.getTask().status, 'running', 'Task A late resolve must NOT alter Task B status');
    assert.equal(mgr.isActive(), true);
    assert.equal(h.savedNotes.length, 0);

    // Complete Task B normally and confirm its result is unpolluted
    const rawB = { ...makeSampleRawV2(), title: '任务 B 正常中文题名' };
    reqReleaseB.resolve(rawB);
    await runB.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(mgr.getTask().id, runB.taskId);
    assert.equal(mgr.getTask().status, 'completed');
    assert.equal(mgr.getTask().result.result.title, '任务 B 正常中文题名');
    assert.equal(callsA, 1);
    assert.equal(callsB, 1);
    assert.equal(h.savedNotes.length, 0);

    // Also test late single-batch response arriving while manager stays in cancelled state (no Task B)
    const fpC = await h.ctx.targetFile(paperC.pdf);
    const digestC = await h.ctx.digestOf(paperC.item, paperC.pdf, cfg, fpC, h.ctx.metaOf(paperC.item));
    const jsonC = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestC}.json`);
    const pendingC = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', `${digestC}.pending`);
    const indexBeforeC = await h.IOUtils.readUTF8(indexPath);

    const reqStartedC = makeDeferred();
    const reqLateResolveC = makeDeferred();
    let callsC = 0;
    const runC = h.ctx.runBackgroundTask({
      item: paperC.item,
      pdf: paperC.pdf,
      cfg,
      action: 'paper',
      confirmFn: async () => true,
      transport: async (_c, _k, _sys, _content, usage) => {
        callsC++;
        reqStartedC.resolve();
        const res = await reqLateResolveC.promise;
        usage.push(777);
        return res;
      },
    });

    await reqStartedC.promise;
    assert.equal(mgr.cancelTask(runC.taskId, '取消单批次任务 C'), true);
    assert.equal(mgr.getTask().status, 'cancelled');

    reqLateResolveC.resolve({ ...makeSampleRawV2(), title: 'LATE-POLLUTION-SINGLE-BATCH-C' });
    await runC.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(callsC, 1);
    assert.equal(mgr.getTask().status, 'cancelled', 'Late response must NOT turn cancelled task into completed');
    assert.equal(mgr.getTask().result, null, 'Late response must NOT attach result to cancelled task');
    assert.equal(await h.IOUtils.exists(jsonC), false, 'Late single-batch response must NOT write .json');
    assert.equal(await h.IOUtils.exists(pendingC), false, 'Late single-batch response must NOT write .pending');
    assert.equal(await h.IOUtils.readUTF8(indexPath), indexBeforeC, 'Late single-batch response must NOT modify index.json');
    assert.equal(h.savedNotes.length, 0);
  }

  console.log('  PASS: Scenario 11');
}

async function runScenario12() {
  console.log('Scenario 12: Timeout (360s) & HTTP 429/500 release occupancy, show reason & NEVER auto-retry');

  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'FAIL0001',
    title: 'Timeout & HTTP Failure Paper',
    pdfKey: 'FAILPDF1',
    pdfBytes: 'TIMEOUT-HTTP-FAIL-BYTES',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);
  const activeTaskPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'active-task.json');
  const mgr = h.ctx.getTaskManager();
  const T = h.ctx.PG_Tasks;

  h.setTestApiKey('DeepSeek', 'sk-test-secret-key-9999999999');

  // 12A: Zotero.HTTP.TimeoutException (360s timeout)
  {
    let httpCalls = 0;
    let capturedTimeout = null;
    h.setHttpHandler(async (_method, _url, opts) => {
      httpCalls++;
      capturedTimeout = opts.timeout;
      throw new h.Zotero.HTTP.TimeoutException('Timed out after 360000ms');
    });

    const run = h.ctx.runBackgroundTask({ item, pdf, cfg, action: 'paper' });
    await run.promise;
    await h.ctx.flushSnapshotQueue();

    const t = mgr.getTask();
    assert.equal(httpCalls, 1, 'Timeout MUST make strictly 1 request (zero auto-retry)');
    assert.equal(capturedTimeout, 360000);
    assert.equal(t.status, 'timed_out');
    assert.equal(mgr.isActive(), false, 'Timeout must release occupancy');
    assert.equal(t.error.includes('超时'), true, 'Timeout error must explain timeout: ' + t.error);
    assert.equal(t.error.includes('6 分'), true, 'Timeout error must display 6-minute cap: ' + t.error);
    assert.equal(t.error.includes('计费'), true, 'Timeout error must include billing notice: ' + t.error);
    assert.equal(t.error.includes('未自动重试'), true, 'Timeout error must state no auto-retry: ' + t.error);
    assert.equal(t.notice.includes('计费'), true);
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be cleaned up on timeout');
    assert.equal(h.savedNotes.length, 0);
    assertNoPercentOrEta(T.formatStatusSummary(t), 'Scenario 12A timed_out summary');
    assertNoPercentOrEta(T.formatMenuLabel(t), 'Scenario 12A timed_out menu');
  }

  // 12B: HTTP 429 directly after timeout (also verifies occupancy was released without dismiss)
  {
    let httpCalls = 0;
    h.setHttpHandler(async () => {
      httpCalls++;
      const err = new Error('Too Many Requests');
      err.status = 429;
      throw err;
    });

    const run = h.ctx.runBackgroundTask({ item, pdf, cfg, action: 'paper' });
    await run.promise;
    await h.ctx.flushSnapshotQueue();

    const t = mgr.getTask();
    assert.equal(httpCalls, 1, 'HTTP 429 MUST make strictly 1 request (zero auto-retry)');
    assert.equal(t.status, 'failed');
    assert.equal(mgr.isActive(), false, 'HTTP 429 must release occupancy');
    assert.equal(t.error.includes('HTTP 429'), true, 'Error must state HTTP 429: ' + t.error);
    assert.equal(t.error.includes('额度或速率受限'), true);
    assert.equal(t.error.includes('可能已计费'), true);
    assert.equal(t.error.includes('未自动重试'), true);
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be cleaned up on HTTP 429');
    assert.equal(h.savedNotes.length, 0);
    assertNoPercentOrEta(T.formatStatusSummary(t), 'Scenario 12B HTTP 429 summary');
    assertNoPercentOrEta(T.formatMenuLabel(t), 'Scenario 12B HTTP 429 menu');
  }

  // 12C: HTTP 500 directly after HTTP 429, followed by an immediate succeeding task
  {
    let httpCalls = 0;
    h.setHttpHandler(async () => {
      httpCalls++;
      const err = new Error('Internal Server Error');
      err.status = 500;
      throw err;
    });

    const run500 = h.ctx.runBackgroundTask({ item, pdf, cfg, action: 'paper' });
    await run500.promise;
    await h.ctx.flushSnapshotQueue();

    const t = mgr.getTask();
    assert.equal(httpCalls, 1, 'HTTP 500 MUST make strictly 1 request (zero auto-retry)');
    assert.equal(t.status, 'failed');
    assert.equal(mgr.isActive(), false, 'HTTP 500 must release occupancy');
    assert.equal(t.error.includes('HTTP 500'), true, 'Error must state HTTP 500: ' + t.error);
    assert.equal(t.error.includes('可能已计费'), true);
    assert.equal(t.error.includes('未自动重试'), true);
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be cleaned up on HTTP 500');
    assert.equal(h.savedNotes.length, 0);
    assertNoPercentOrEta(T.formatStatusSummary(t), 'Scenario 12C HTTP 500 summary');

    // Immediately launch a new task to verify lock is fully released
    let recoveryCalls = 0;
    h.setHttpHandler(async () => {
      recoveryCalls++;
      return makeHttpJsonResponse(makeSampleRawV2(), 1111);
    });
    const runOk = h.ctx.runBackgroundTask({ item, pdf, cfg, action: 'paper' });
    await runOk.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(recoveryCalls, 1);
    assert.equal(mgr.getTask().status, 'completed');
    assert.equal(h.savedNotes.length, 0);
  }

  console.log('  PASS: Scenario 12');
}

async function runScenario13() {
  console.log('Scenario 13: Crash & restart recovery (active-task.json + .part / .pending + orphan job-* cleanup)');

  // 13A: 40-page multi-batch crash during batch 2 -> restart recovery -> manual retry reusing batch 1 .part
  {
    const h = createHarness();
    const pages40 = make40Pages();
    const { item, pdf } = h.addPaper({
      key: 'CRASH40A',
      title: 'Forty Page Crash Recovery Paper',
      pdfKey: 'CRASHPDF',
      pdfBytes: 'CRASH-RECOVERY-40-PAGES-BYTES',
      pages: pages40,
    });
    const cfg = h.ctx.config(h.ctx.defaults, false);
    const fp = await h.ctx.targetFile(pdf);
    const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
    const pgDir = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide');
    const activeTaskPath = h.PathUtils.join(pgDir, 'active-task.json');
    const part1Path = h.PathUtils.join(pgDir, `${digest}-0-36.part`);
    const orphanDir = h.PathUtils.join(pgDir, 'job-orphan123');
    const orphanFile = h.PathUtils.join(orphanDir, '1.jpg64');

    const testSecretKey = 'sk-crash-secret-key-8888888888';
    h.setTestApiKey('DeepSeek', testSecretKey);

    let run1Calls = 0;
    const batch2Started = makeDeferred();
    const batch2HungForever = makeDeferred();

    h.setHttpHandler(async (_method, _url, _opts) => {
      run1Calls++;
      if (run1Calls === 1) {
        return makeHttpJsonResponse({
          notes: Array.from({ length: 36 }, (_, idx) => ({
            page: idx + 1,
            evidence: `Crash-test batch 1 evidence page ${idx + 1}`,
          })),
        }, 4000);
      }
      batch2Started.resolve();
      // Never resolves: simulates abrupt process termination while batch 2 is in flight
      return await batch2HungForever.promise;
    });

    // Seed an additional orphan temp directory on disk
    await h.IOUtils.makeDirectory(orphanDir);
    await h.IOUtils.writeUTF8(orphanFile, FAKE_JPEG_DATA_URI);

    // Start run 1 (native request() path so real API key & payload flow through)
    h.ctx.runBackgroundTask({ item, pdf, cfg, action: 'paper' });
    await batch2Started.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(run1Calls, 2, 'Run 1 should finish batch 1 and hang in batch 2');
    assert.equal(await h.IOUtils.exists(part1Path), true, 'Batch 1 .part must exist on disk before crash');
    assert.equal(await h.IOUtils.exists(activeTaskPath), true, 'active-task.json must exist on disk before crash');
    assert.equal(await h.IOUtils.exists(orphanDir), true);

    // Strictly verify active-task.json contains ZERO secrets, page texts, page images, or request bodies
    const rawSnapText = await h.IOUtils.readUTF8(activeTaskPath);
    assert.equal(rawSnapText.includes(testSecretKey), false, 'active-task.json MUST NOT contain API key');
    assert.equal(/\bsk-[A-Za-z0-9_-]{8,}/.test(rawSnapText), false, 'active-task.json MUST NOT contain any sk- API key');
    assert.equal(/Bearer\s+\S+/i.test(rawSnapText), false, 'active-task.json MUST NOT contain Bearer token');
    assert.equal(rawSnapText.includes('PDF Page 1 detailed text'), false, 'active-task.json MUST NOT contain PDF text');
    assert.equal(rawSnapText.includes('data:image/jpeg'), false, 'active-task.json MUST NOT contain page image data');
    assert.equal(rawSnapText.includes('image_url'), false, 'active-task.json MUST NOT contain request image_url blocks');
    const parsedSnap = JSON.parse(rawSnapText);
    for (const forbidden of ['apiKey', 'key', 'password', 'pageTexts', 'images', 'messages', 'body', 'prompt', 'raw', 'result']) {
      assert.equal(Object.hasOwn(parsedSnap, forbidden), false, `active-task.json MUST NOT contain field: ${forbidden}`);
    }
    assert.equal(parsedSnap.status, 'running');
    assert.equal(parsedSnap.phase, 'request');
    assert.deepEqual(plain(parsedSnap.ranges), [[0, 36], [36, 40]]);

    // Simulate Zotero restart: resetTaskManager() + recoverInterruptedTask() with HTTP strictly blocked!
    let restartHttpCalls = 0;
    h.setHttpHandler(async () => {
      restartHttpCalls++;
      throw Error('Restart recovery MUST NOT issue any network request');
    });

    const mgrAfterRestart = h.ctx.resetTaskManager();
    const T = h.ctx.PG_Tasks;
    const restored = await h.ctx.recoverInterruptedTask();

    assert.equal(restartHttpCalls, 0, 'recoverInterruptedTask MUST make 0 network calls');
    assert.ok(restored, 'recoverInterruptedTask must return restored interrupted task');
    assert.equal(restored.status, 'interrupted');
    assert.equal(mgrAfterRestart.isActive(), false, 'Interrupted state must NOT hold active lock');
    assert.equal(restored.interruptedInfo.reusableParts, 1);
    assert.equal(restored.interruptedInfo.totalParts, 2);
    assert.equal(restored.interruptedInfo.reusablePages, 36);
    assert.equal(restored.interruptedInfo.totalPages, 40);
    assert.equal(restored.interruptedInfo.remainingCalls, 2);
    assert.equal(restored.interruptedInfo.hasPending, false);
    assert.equal(restored.retryPlan.estimatedCalls, 2);
    assert.equal(restored.retryPlan.scope.includes('40 页'), true, 'retryPlan scope must mention page count: ' + restored.retryPlan.scope);
    assert.equal(restored.retryPlan.scope.includes('1 批'), true, 'retryPlan scope must mention reusable batch: ' + restored.retryPlan.scope);
    assert.equal(restored.retryPlan.description.includes('2 次请求'), true, 'retryPlan description must state 2 estimated calls: ' + restored.retryPlan.description);
    assert.equal(await h.IOUtils.exists(orphanDir), false, 'Orphan job-orphan123/ directory MUST be cleaned up');
    assert.equal(await h.IOUtils.exists(orphanFile), false, 'Files inside orphan directory MUST be cleaned up');
    const remainingChildren = await h.IOUtils.getChildren(pgDir);
    assert.equal(
      remainingChildren.some(p => /^job-/.test(p.split('/').pop())),
      false,
      'No orphan job-* directories should remain after recovery: ' + JSON.stringify(remainingChildren)
    );
    assert.equal(h.savedNotes.length, 0);
    assertNoPercentOrEta(T.formatStatusSummary(restored), 'Scenario 13A interrupted summary');
    assertNoPercentOrEta(T.formatMenuLabel(restored), 'Scenario 13A interrupted menu');

    // Manual retry by user: must reuse batch 1 .part and make ONLY 2 requests (batch 2 + synthesis)
    let retryCalls = 0;
    let synthesisPageCount = 0;
    let confirmSawCalls = null;

    const retryRun = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
      fresh: false,
      reuseParts: true,
      confirmFn: async info => {
        confirmSawCalls = info.calls;
        return true;
      },
      transport: async (_c, _k, _sys, content, usage) => {
        retryCalls++;
        usage.push(1800);
        if (retryCalls === 1) {
          return {
            notes: [37, 38, 39, 40].map(p => ({
              page: p,
              evidence: `Retry batch 2 evidence page ${p}`,
            })),
          };
        }
        const parsed = JSON.parse(content);
        synthesisPageCount = parsed.pageNotes.length;
        return {
          paperType: 'numerical',
          title: '重启恢复后合并完成的 40 页论文',
          abstract: '复用第 1 批缓存并补齐第 2 批后的摘要译文。',
          focus: '验证重启恢复与批次复用。',
          mechanism: '复用 36 页本地证据后仅补跑 4 页与汇总。',
          features: ['仅 2 次请求完成恢复'],
          route: [],
          visuals: [
            { kind: 'equation', label: '式 (3)–(4)', page: 99, anchor: '(3)–(4)', why: '第 3 页方程' },
            { kind: 'table', label: 'Table B.1', page: 1, anchor: 'Table B.1', why: '第 38 页附录表' },
          ],
          questions: ['第 38 页稳定性如何？'],
        };
      },
    });

    await retryRun.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(confirmSawCalls, 2, 'Manual retry confirmation must show 2 estimated calls');
    assert.equal(retryCalls, 2, 'Manual retry must reuse batch 1 .part and make ONLY 2 calls (batch 2 + synthesis)');
    assert.equal(synthesisPageCount, 40, 'Synthesis must combine all 40 page notes (36 reused + 4 newly fetched)');
    assert.equal(mgrAfterRestart.getTask().status, 'completed');
    assert.equal(mgrAfterRestart.getTask().result.result.visuals[0].page, 3);
    assert.equal(mgrAfterRestart.getTask().result.result.visuals[1].page, 38);
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be removed after retry completes');
    assert.equal(h.savedNotes.length, 0, 'Manual retry completion must NOT auto-save any note');
  }

  // 13B: .pending crash & restart recovery -> hasPending=true, remainingCalls=0 -> manual recovery makes 0 calls
  {
    const h = createHarness();
    const { item, pdf } = h.addPaper({
      key: 'CRASHPND',
      title: 'Pending Crash Recovery Paper',
      pdfKey: 'CRASHPPF',
      pdfBytes: 'CRASH-PENDING-RECOVERY-BYTES',
      pages: makeRaissiPages(),
    });
    const cfg = h.ctx.config(h.ctx.defaults, false);
    const fp = await h.ctx.targetFile(pdf);
    const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
    const pgDir = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide');
    const activeTaskPath = h.PathUtils.join(pgDir, 'active-task.json');
    const pendingPath = h.PathUtils.join(pgDir, `${digest}.pending`);
    const cachePath = h.PathUtils.join(pgDir, `${digest}.json`);
    const orphanDir = h.PathUtils.join(pgDir, 'job-orphanPending9');

    await h.IOUtils.makeDirectory(pgDir);
    await h.IOUtils.makeDirectory(orphanDir);
    await h.IOUtils.writeUTF8(h.PathUtils.join(orphanDir, '1.jpg64'), FAKE_JPEG_DATA_URI);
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
    await h.IOUtils.writeUTF8(
      activeTaskPath,
      JSON.stringify({
        schemaVersion: 1,
        id: 'task-9',
        status: 'running',
        itemKey: item.key,
        itemID: item.id,
        libraryID: item.libraryID,
        itemTitle: item.getField('title'),
        pdfKey: pdf.key,
        pdfID: pdf.id,
        pdfName: pdf.attachmentFilename,
        action: 'paper',
        phase: 'parse',
        digest,
        model: cfg.model,
        provider: cfg.provider,
        full: true,
        review: false,
        cacheEnabled: true,
        backgrounded: false,
        ranges: [[0, 10]],
        totalParts: 1,
        totalPages: 10,
        startedAt: 1700000000000,
        updatedAt: 1700000015000,
        lastMessage: '正在解析返回并核对页码锚点…',
      })
    );

    let netCalls = 0;
    const neverCalledTransport = async () => {
      netCalls++;
      throw Error('Pending recovery MUST make 0 network requests');
    };
    h.setHttpHandler(neverCalledTransport);

    const mgr = h.ctx.resetTaskManager();
    const T = h.ctx.PG_Tasks;
    const restored = await h.ctx.recoverInterruptedTask();

    assert.equal(netCalls, 0);
    assert.ok(restored);
    assert.equal(restored.status, 'interrupted');
    assert.equal(restored.interruptedInfo.hasPending, true);
    assert.equal(restored.interruptedInfo.remainingCalls, 0);
    assert.equal(restored.retryPlan.estimatedCalls, 0);
    assert.equal(restored.retryPlan.requiresNetwork, false);
    assert.equal(await h.IOUtils.exists(orphanDir), false, 'Orphan job dir must be cleaned on pending restart');
    assert.equal(T.formatMenuLabel(restored).includes('可离线恢复'), true);
    assertNoPercentOrEta(T.formatStatusSummary(restored), 'Scenario 13B pending interrupted summary');
    assertNoPercentOrEta(T.formatMenuLabel(restored), 'Scenario 13B pending interrupted menu');
    assert.equal(h.savedNotes.length, 0);

    // User manually recovers from .pending even if an older digest.json also exists -> strictly 0 network calls (M-4)
    await h.IOUtils.writeUTF8(
      cachePath,
      JSON.stringify({
        cacheVersion: 2,
        digest,
        model: cfg.model,
        provider: cfg.provider,
        itemKey: item.key,
        pdfKey: pdf.key,
        review: false,
        parts: 1,
        count: 10,
        result: { ...makeSampleRawV2(), title: 'OLD-STALE-JSON-TITLE' },
        pageTexts: makeRaissiPages(),
      })
    );
    const recRun = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
      fresh: false,
      preferPending: true,
      transport: neverCalledTransport,
    });
    await recRun.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(netCalls, 0, 'Manual .pending recovery must make strictly 0 network calls');
    assert.equal(mgr.getTask().status, 'completed');
    assert.equal(mgr.getTask().result.result.title, makeSampleRawV2().title, 'M-4: preferPending must recover .pending instead of stale .json');
    assert.equal(mgr.getTask().result.result.visuals.find(v => v.anchor === '(3)–(4)').page, 3);
    assert.equal(await h.IOUtils.exists(cachePath), true, 'Recovered result must be persisted to .json');
    assert.equal(await h.IOUtils.exists(pendingPath), false, '.pending must be cleaned up after recovery');
    assert.equal(await h.IOUtils.exists(activeTaskPath), false, 'active-task.json must be cleaned up');
    assert.equal(h.savedNotes.length, 0);
  }

  // 13C: Partial refresh (partial:visuals) & cacheEnabled=false crash recovery MUST NOT probe full-guide .part/.pending (H-1)
  {
    const h = createHarness();
    const pages40 = make40Pages();
    const { item, pdf } = h.addPaper({
      key: 'CRASHPV1',
      title: 'Partial Visuals & No-Cache Crash Paper',
      pdfKey: 'CRASHPVP',
      pdfBytes: 'CRASH-PARTIAL-VISUALS-40-BYTES',
      pages: pages40,
    });
    const cfg = h.ctx.config(h.ctx.defaults, false);
    const fp = await h.ctx.targetFile(pdf);
    const digest = await h.ctx.digestOf(item, pdf, cfg, fp, h.ctx.metaOf(item));
    const pgDir = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide');
    const activeTaskPath = h.PathUtils.join(pgDir, 'active-task.json');
    const part1Path = h.PathUtils.join(pgDir, `${digest}-0-36.part`);
    const pendingPath = h.PathUtils.join(pgDir, `${digest}.pending`);

    await h.IOUtils.makeDirectory(pgDir);
    // Seed BOTH valid full-guide .part AND .pending files on disk for the same digest!
    await h.IOUtils.writeUTF8(
      part1Path,
      JSON.stringify(Array.from({ length: 36 }, (_, idx) => ({ page: idx + 1, evidence: `Full batch 1 p${idx + 1}` })))
    );
    await h.IOUtils.writeUTF8(
      pendingPath,
      JSON.stringify({ digest, raw: makeSampleRawV2(), count: 40, usage: [1000], pageTexts: pages40, parts: 2 })
    );

    // Case 1: partial:visuals interrupted snapshot
    await h.IOUtils.writeUTF8(
      activeTaskPath,
      JSON.stringify({
        schemaVersion: 1,
        id: 'task-21',
        status: 'running',
        itemKey: item.key,
        itemID: item.id,
        libraryID: item.libraryID,
        itemTitle: item.getField('title'),
        pdfKey: pdf.key,
        pdfID: pdf.id,
        pdfName: pdf.attachmentFilename,
        action: 'partial:visuals',
        phase: 'request',
        digest,
        model: cfg.model,
        provider: cfg.provider,
        full: true,
        review: false,
        cacheEnabled: true,
        backgrounded: false,
        ranges: [[0, 36], [36, 40]],
        totalParts: 2,
        totalPages: 40,
        startedAt: 1700000000000,
        updatedAt: 1700000020000,
        lastMessage: '等待服务端响应（局部刷新） · 请求 1 / 3',
      })
    );

    h.ctx.resetTaskManager();
    const restoredPartial = await h.ctx.recoverInterruptedTask();
    assert.ok(restoredPartial);
    assert.equal(restoredPartial.status, 'interrupted');
    assert.equal(restoredPartial.interruptedInfo.hasPending, false, 'H-1: partial:visuals must NOT report full-guide .pending');
    assert.equal(restoredPartial.interruptedInfo.reusableParts, 0, 'H-1: partial:visuals must NOT report full-guide .part reuse');
    assert.equal(restoredPartial.interruptedInfo.reusablePages, 0);
    assert.equal(restoredPartial.interruptedInfo.remainingCalls, 3, 'H-1: 2 batches + 1 synthesis = 3 calls');
    assert.equal(restoredPartial.retryPlan.estimatedCalls, 3);
    assert.equal(restoredPartial.retryPlan.requiresNetwork, true);

    // Case 2: cacheEnabled = false interrupted snapshot
    await h.IOUtils.writeUTF8(
      activeTaskPath,
      JSON.stringify({
        schemaVersion: 1,
        id: 'task-22',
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
        digest,
        model: cfg.model,
        provider: cfg.provider,
        full: true,
        review: false,
        cacheEnabled: false,
        backgrounded: false,
        ranges: [[0, 36], [36, 40]],
        totalParts: 2,
        totalPages: 40,
        startedAt: 1700000000000,
        updatedAt: 1700000025000,
        lastMessage: '等待服务端响应 · 请求 2 / 3',
      })
    );

    h.ctx.resetTaskManager();
    const restoredNoCache = await h.ctx.recoverInterruptedTask();
    assert.ok(restoredNoCache);
    assert.equal(restoredNoCache.status, 'interrupted');
    assert.equal(restoredNoCache.interruptedInfo.hasPending, false, 'H-1: cacheEnabled=false must NOT report .pending');
    assert.equal(restoredNoCache.interruptedInfo.reusableParts, 0, 'H-1: cacheEnabled=false must NOT report .part reuse');
    assert.equal(restoredNoCache.interruptedInfo.reusablePages, 0);
    assert.equal(restoredNoCache.interruptedInfo.remainingCalls, 3, 'H-1: cacheEnabled=false 2 batches + 1 synthesis = 3 calls');
    assert.equal(restoredNoCache.retryPlan.estimatedCalls, 3);
  }

  console.log('  PASS: Scenario 13');
}

async function runScenario14() {
  console.log('Scenario 14: Progress honesty check (page counts, request index/total/waited/timeout, zero % or ETA)');

  const h = createHarness();
  const pages40 = make40Pages();
  const { item, pdf } = h.addPaper({
    key: 'HONEST01',
    title: 'Honest Progress Verification Paper',
    pdfKey: 'HONESTPF',
    pdfBytes: 'HONEST-PROGRESS-40-PAGES-BYTES',
    pages: pages40,
  });

  // Enable embedCrops so we also verify crop phase page progress
  const cfg = h.ctx.config(h.ctx.defaults.replace('嵌入关键原图=关闭', '嵌入关键原图=开启'), false);
  let fakeNow = 1700000000000;
  const mgr = h.ctx.resetTaskManager({ now: () => fakeNow });
  const T = h.ctx.PG_Tasks;

  const allCapturedTexts = [];
  const statusMessages = [];
  const summaryMessages = [];
  const menuMessages = [];

  const recordText = (bucket, text, label) => {
    if (typeof text !== 'string' || !text) return;
    bucket.push(text);
    allCapturedTexts.push({ label, text });
    assertNoPercentOrEta(text, label);
  };

  // Check idle state first
  const idleSummary = T.formatStatusSummary(mgr.getTask(), fakeNow);
  const idleMenu = h.ctx.formatTaskMenuLabel(mgr.getTask(), fakeNow);
  const idleParent = h.ctx.getParentMenuLabel(mgr.getTask());
  assert.equal(idleMenu, '任务状态：空闲');
  assert.equal(idleSummary.includes('空闲'), true);
  assert.equal(idleParent, 'PaperGuide');
  recordText(summaryMessages, idleSummary, 'idle summary');
  recordText(menuMessages, idleMenu, 'idle menu');
  recordText(menuMessages, idleParent, 'idle parent menu');

  const unsub = mgr.subscribe((view, ev) => {
    fakeNow += 500;
    const summary = T.formatStatusSummary(view, fakeNow);
    const menu = h.ctx.formatTaskMenuLabel(view, fakeNow);
    const parent = h.ctx.getParentMenuLabel(view);
    recordText(summaryMessages, summary, `sub(${ev.type}) summary`);
    recordText(menuMessages, menu, `sub(${ev.type}) menu`);
    recordText(menuMessages, parent, `sub(${ev.type}) parent menu`);
    if (view?.lastMessage) recordText(statusMessages, view.lastMessage, `sub(${ev.type}) lastMessage`);
    if (view?.retryPlan?.description) recordText(statusMessages, view.retryPlan.description, `sub(${ev.type}) retryPlan`);

    // When waiting on server, also sample elapsed wait times (+12s and +75s)
    if (view?.phase === 'request' && view.requestProgress) {
      const t12 = view.requestProgress.startedAt + 12000;
      const t75 = view.requestProgress.startedAt + 75000;
      recordText(summaryMessages, T.formatStatusSummary(view, t12), `request ${view.requestProgress.current}/${view.requestProgress.total} +12s summary`);
      recordText(menuMessages, h.ctx.formatTaskMenuLabel(view, t12), `request ${view.requestProgress.current}/${view.requestProgress.total} +12s menu`);
      recordText(summaryMessages, T.formatStatusSummary(view, t75), `request ${view.requestProgress.current}/${view.requestProgress.total} +75s summary`);
      recordText(menuMessages, h.ctx.formatTaskMenuLabel(view, t75), `request ${view.requestProgress.current}/${view.requestProgress.total} +75s menu`);
    }
  });

  let calls = 0;
  const run = h.ctx.runBackgroundTask({
    item,
    pdf,
    cfg,
    action: 'paper',
    confirmFn: async () => true,
    onStatus: msg => recordText(statusMessages, msg, 'onStatus'),
    transport: async (_c, _k, _sys, _content, usage) => {
      calls++;
      usage.push(1500);
      if (calls === 1) {
        return { notes: Array.from({ length: 36 }, (_, idx) => ({ page: idx + 1, evidence: `p${idx + 1}` })) };
      }
      if (calls === 2) {
        return { notes: [37, 38, 39, 40].map(p => ({ page: p, evidence: `p${p}` })) };
      }
      return {
        paperType: 'numerical',
        title: '进度诚实性测试论文',
        abstract: '验证提取按页显示与服务端等待显示。',
        focus: '全程不含百分比与预计剩余时间。',
        mechanism: '展示真实页数、请求序号、等待时长和超时上限。',
        features: ['无虚假进度条'],
        route: [],
        visuals: [
          { kind: 'equation', label: '式 (3)–(4)', page: 3, anchor: '(3)–(4)', why: '第 3 页方程', bbox: [100, 100, 900, 400] },
          { kind: 'table', label: 'Table B.1', page: 38, anchor: 'Table B.1', why: '第 38 页附录表', bbox: [100, 100, 900, 400] },
        ],
        questions: ['是否存在虚假百分比？'],
      };
    },
  });

  await run.promise;
  await h.ctx.flushSnapshotQueue();
  unsub();

  assert.equal(calls, 3, '40-page fresh run must make 3 calls (2 batches + 1 synthesis)');
  assert.equal(mgr.getTask().status, 'completed');
  assert.equal(h.savedNotes.length, 0, 'Must never save notes automatically');

  // 1. Extract/render phase shows page-by-page progress (1 / 40 页 ... 40 / 40 页)
  assert.equal(summaryMessages.some(s => s.includes('1 / 40 页')), true, 'Extract summary must show 1 / 40 页');
  assert.equal(summaryMessages.some(s => s.includes('40 / 40 页')), true, 'Extract summary must show 40 / 40 页');
  assert.equal(menuMessages.some(s => s.includes('1/40 页')), true, 'Extract menu must show 1/40 页');
  assert.equal(menuMessages.some(s => s.includes('40/40 页')), true, 'Extract menu must show 40/40 页');

  // 2. Local crop phase shows page-by-page progress (1 / 2 页, 2 / 2 页)
  assert.equal(summaryMessages.some(s => s.includes('本地裁切关键原图 1 / 2 页')), true, 'Crop summary must show 1 / 2 页');
  assert.equal(summaryMessages.some(s => s.includes('本地裁切关键原图 2 / 2 页')), true, 'Crop summary must show 2 / 2 页');

  // 3. Server waiting phase shows request index, total calls, waited duration, and timeout cap
  for (const reqIdx of [1, 2, 3]) {
    assert.equal(
      summaryMessages.some(s =>
        s.includes(`请求 ${reqIdx} / 3`) &&
        s.includes('本次已等待 12 秒') &&
        s.includes('超时上限 6 分')
      ),
      true,
      `Request ${reqIdx}/3 summary must include index/total, waited duration (12 秒), and timeout cap (6 分)`
    );
    assert.equal(
      summaryMessages.some(s =>
        s.includes(`请求 ${reqIdx} / 3`) &&
        s.includes('本次已等待 1 分 15 秒') &&
        s.includes('超时上限 6 分')
      ),
      true,
      `Request ${reqIdx}/3 summary must format multi-minute wait duration (1 分 15 秒)`
    );
    assert.equal(
      menuMessages.some(s =>
        s.includes(`请求 ${reqIdx}/3`) &&
        s.includes('已等 12 秒') &&
        s.includes('上限 6 分')
      ),
      true,
      `Request ${reqIdx}/3 menu must include index/total, waited duration, and timeout cap`
    );
  }

  // 4. Confirm substantial sample size was verified with zero % and zero ETA
  assert.ok(allCapturedTexts.length >= 100, `Expected >= 100 captured status/menu strings, got ${allCapturedTexts.length}`);
  for (const { label, text } of allCapturedTexts) {
    assertNoPercentOrEta(text, label);
  }

  console.log('  PASS: Scenario 14');
}

// =========================================================================
// Scenario 15: PG-002 End-to-End Standard Math Nodes, Safety & Offline Relayout
// =========================================================================
async function runScenario15() {
  console.log('Scenario 15: PG-002 standard math nodes ($/\\(/$$/\\[), safety, offline relayout & schema v9 save');
  const h = createHarness();
  const pages = [
    'Introduction\nBurgers equation u_t + u u_x = 0\n(1)',
    'Method\nLoss function MSE = MSE_u + MSE_f\n(2)',
  ];
  const { item, pdf } = h.addPaper({
    key: 'ITEM1501',
    pdfKey: 'PDF15001',
    title: 'PG-002 Math Rendering Benchmark',
    abstractNote: 'We solve u_t + u u_x = 0 with cost under $100.',
    pages,
  });

  const cfg = h.ctx.config(h.ctx.defaults, false);
  let calls = 0;
  const transport = async (_cfg, _key, _sys, _content, usage) => {
    calls++;
    usage.push(1500);
    return {
      paperType: 'numerical',
      title: '标准数学公式渲染验证论文',
      abstract: '我们在预算 $100 内求解 $u_t + u u_x = 0$，函数关系为 \\(f(x) = ax + b\\)。',
      focus: '检验简单行内公式 $L^2$ 与多行块级公式在预览和 Zotero 笔记中的标准渲染，同时保护 my_var_name。',
      mechanism: '核心控制方程如下：\n$$\n\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = 0\n$$\n此外离散损失满足 \\[\\mathcal{L}(\\theta) = MSE_u + MSE_f\\]，异常公式 $\\frac{1}{\\text{broken}$ 安全降级。',
      features: ['支持 $x_1 + x_2 = y$ 行内公式与 <script>alert(1)</script> 转义防护'],
      terms: [{ term: '偏微分方程（PDE）', meaning: '满足 \\(u(t, x)\\) 演化律，变量名 my_var_name 不被误改。' }],
      route: [{ page: 1, label: '第 1 节', anchor: 'Introduction', why: '核对式 (1)' }],
      visuals: [
        {
          kind: 'equation',
          page: 1,
          label: '式 (1)',
          anchor: '(1)',
          why: 'Burgers 方程 $u_t + u u_x = 0$',
          reading: '变量 $u(t, x)$ 在 \\(t \\ge 0\\) 上演化，成本约 $50–$100。',
          numbers: '误差 $10^{-3}$',
          supports: '验证简单行内公式与复杂公式均输出原生节点',
        },
      ],
      questions: ['若修改 $\\lambda_1$ 会如何影响解？'],
      limits: '边界条件 $u(t, -1) = 0$ 需精确给定。',
    };
  };

  const rec = await h.ctx.analyze(null, item, pdf, cfg, false, null, transport);
  assert.equal(calls, 1);

  const html = await h.ctx.render(item, pdf, false, rec, cfg.settings);
  assert.ok(html.includes('<span class="math">$u_t + u u_x = 0$</span>'), 'Simple inline equation must emit native <span class="math">');
  assert.ok(html.includes('<span class="math">$f(x) = ax + b$</span>'), '\\(...\\) must emit native <span class="math">');
  assert.ok(html.includes('<span class="math">$L^2$</span>'), 'Simple superscript math must emit native <span class="math">');
  assert.ok(html.includes('<pre class="math">$$'), 'Block $$...$$ / \\[...\\] must emit native <pre class="math">');
  assert.ok(html.includes('\\mathcal{L}(\\theta) = \\mathrm{MSE}_u + \\mathrm{MSE}_f'), '\\[...\\] block math content must normalize MSE to \\mathrm{MSE}');
  assert.equal(/<p[^>]*>\s*<pre class="math">/i.test(html), false, 'Must not nest <pre class="math"> directly inside <p>');
  assert.ok(html.includes('$100'), 'Currency $100 must remain plain text');
  assert.equal(html.includes('<span class="math">$100'), false, 'Currency must never become math node');
  assert.ok(html.includes('my_var_name'), 'Snake_case identifier must stay intact');
  assert.equal(html.includes('<script>'), false, 'XSS payload must be escaped');
  assert.equal(html.includes('<span class="math">$\\frac{1}{\\text{broken}$</span>'), false, 'Malformed LaTeX must fall back instead of emitting invalid math node');

  // Offline relayout uses 0 network calls and preserves native math rendering
  const relayoutRec = await h.ctx.offlineRelayout(null, item, pdf, cfg, null);
  assert.equal(calls, 1, 'Offline relayout must make 0 network calls');
  const relayoutHtml = await h.ctx.render(item, pdf, false, relayoutRec, cfg.settings);
  assert.ok(relayoutHtml.includes('<span class="math">$u_t + u u_x = 0$</span>'));

  // save() preserves Zotero 10 schema v9 and native math nodes verbatim
  const note = await h.ctx.save(item, pdf, relayoutHtml);
  assert.equal(h.savedNotes.length, 1);
  const savedHtml = note.getNote();
  assert.ok(savedHtml.includes('data-schema-version="9"'));
  assert.ok(savedHtml.includes('<span class="math">$u_t + u u_x = 0$</span>'));
  assert.ok(savedHtml.includes('<pre class="math">$$'));

  console.log('  PASS: Scenario 15');
}

// =========================================================================
// Scenario 16: PG-001 P1 Serial Queue, Background Notification & No-Cache Guard
// =========================================================================
async function runScenario16() {
  console.log('Scenario 16: PG-001 P1 serial queue, background notifications & unsaved no-cache guard');
  const h = createHarness();
  const paperA = h.addPaper({
    key: 'ITEM1601',
    pdfKey: 'PDF16001',
    title: 'Queue Paper A',
    abstractNote: 'Abstract A',
    pages: ['Page 1 A\nSection 1 A'],
  });
  const paperB = h.addPaper({
    key: 'ITEM1602',
    pdfKey: 'PDF16002',
    title: 'Queue Paper B',
    abstractNote: 'Abstract B',
    pages: ['Page 1 B\nSection 1 B'],
  });
  const paperC = h.addPaper({
    key: 'ITEM1603',
    pdfKey: 'PDF16003',
    title: 'Queue Paper C',
    abstractNote: 'Abstract C',
    pages: ['Page 1 C\nSection 1 C'],
  });

  const mgr = h.ctx.resetTaskManager();
  const notifications = [];
  h.ctx.setNotificationHook(n => notifications.push(n));

  // Part A: cache=OFF background task completes while queue has items -> MUST NOT auto-overwrite unsaved no-cache result
  const cfgNoCache = h.ctx.config(h.ctx.defaults.replace('本地缓存=开启', '本地缓存=关闭'), false);
  const startedA = makeDeferred();
  const gateA = makeDeferred();
  let callsA = 0;

  const runA = h.ctx.runBackgroundTask({
    item: paperA.item,
    pdf: paperA.pdf,
    cfg: cfgNoCache,
    action: 'paper',
    transport: async (_cfg, _key, _sys, _content, usage) => {
      callsA++;
      usage.push(900);
      startedA.resolve();
      return await gateA.promise;
    },
  });

  await startedA.promise;
  mgr.markBackground(runA.taskId);

  // Enqueue Paper B and Paper C while Paper A is active
  const qB = h.ctx.enqueuePaperTask({ item: paperB.item, pdf: paperB.pdf, action: 'paper', manager: mgr });
  assert.equal(qB.added, true);
  assert.equal(qB.duplicate, false);

  const qBDup = h.ctx.enqueuePaperTask({ item: paperB.item, pdf: paperB.pdf, action: 'paper', manager: mgr });
  assert.equal(qBDup.added, false);
  assert.equal(qBDup.duplicate, true);
  assert.equal(qBDup.reason, 'queued');

  const qADup = h.ctx.enqueuePaperTask({ item: paperA.item, pdf: paperA.pdf, action: 'paper', manager: mgr });
  assert.equal(qADup.added, false);
  assert.equal(qADup.duplicate, true);
  assert.equal(qADup.reason, 'active');

  const qC = h.ctx.enqueuePaperTask({ item: paperC.item, pdf: paperC.pdf, action: 'relayout', manager: mgr });
  assert.equal(qC.added, true);
  assert.equal(mgr.getQueueLength(), 2);

  // Menu & summary labels reflect queue count without % or ETA
  const menuDuringQueue = h.ctx.formatTaskMenuLabel(mgr.getTask(), Date.now(), mgr.getQueueLength());
  assert.ok(menuDuringQueue.includes('另有 2 篇排队'), 'Menu label must show queue count');
  assertNoPercentOrEta(menuDuringQueue, 'queue menu label');

  // Remove Paper C from queue
  assert.equal(mgr.removeQueuedTask(qC.item.queueId), true);
  assert.equal(mgr.getQueueLength(), 1);

  // Finish Paper A in background (cache=OFF)
  gateA.resolve({
    paperType: 'general',
    title: '队列论文 A 中文导读',
    abstract: 'A 摘要译文',
    focus: 'A 定位说明，用于验证无缓存后台完成保护。',
    route: [{ page: 1, label: 'Section 1', anchor: 'Section 1 A', why: '查看 A' }],
    questions: ['A 的问题？'],
  });
  await runA.promise;
  await h.ctx.flushHistoryQueue();

  assert.equal(callsA, 1);
  assert.equal(h.savedNotes.length, 0, 'Background completion must never auto-save notes');
  assert.equal(mgr.getTask().status, 'completed');
  assert.ok(mgr.getTask().result, 'No-cache background result must remain in session memory');
  assert.equal(h.ctx.isBlockedByUnsavedNoCache(mgr.getTask()), true);

  // Notification hook fired with completed payload & no-auto-save notice
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].payload.status, 'completed');
  assert.ok(notifications[0].description.includes('未自动保存'), 'Notification must remind user note was not auto-saved');

  // advanceQueueIfReady without force MUST refuse to overwrite unsaved no-cache result
  const blocked = h.ctx.advanceQueueIfReady({ manager: mgr, runner: () => { throw Error('Should not advance'); } });
  assert.equal(blocked.advanced, false);
  assert.equal(blocked.reason, 'unsaved_no_cache');
  assert.equal(mgr.getQueueLength(), 1, 'Paper B must remain queued');

  // Once user saves Paper A (markSaved), queue can advance cleanly to Paper B
  mgr.markSaved(runA.taskId, 999);
  let popped = null;
  const adv = h.ctx.advanceQueueIfReady({
    manager: mgr,
    runner: (queued, target) => {
      popped = { queued, target };
    },
  });
  assert.equal(adv.advanced, true);
  assert.equal(popped.queued.itemKey, paperB.item.key);
  assert.equal(popped.target.item.id, paperB.item.id);
  assert.equal(mgr.getQueueLength(), 0);
  assert.equal(h.savedNotes.length, 0);

  h.ctx.setNotificationHook(null);
  console.log('  PASS: Scenario 16');
}

// =========================================================================
// Scenario 17: PG-001 P1 Clearable Local History (Privacy, Toggle & Clearing)
// =========================================================================
async function runScenario17() {
  console.log('Scenario 17: PG-001 P1 local history privacy allowlist, savedNoteId update, toggle OFF & clear');
  const h = createHarness();
  const paper = h.addPaper({
    key: 'ITEM1701',
    pdfKey: 'PDF17001',
    title: 'History Privacy Paper',
    abstractNote: 'Sensitive abstract content MUST NOT leak to history.json',
    pages: ['TOP_SECRET_PAGE_BODY_TEXT_987654\nSection 1'],
  });
  const mgr = h.ctx.resetTaskManager();
  const historyPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'history.json');

  // 1. Completed run records non-sensitive metadata + actual token usage
  const cfgOn = h.ctx.config(h.ctx.defaults, false);
  const runOk = h.ctx.runBackgroundTask({
    item: paper.item,
    pdf: paper.pdf,
    cfg: cfgOn,
    action: 'paper',
    transport: async (_cfg, _key, _sys, _content, usage) => {
      usage.push(2345);
      return {
        paperType: 'general',
        title: '历史记录验证论文',
        abstract: '译文摘要',
        focus: '定位',
        route: [{ page: 1, label: 'Section 1', anchor: 'Section 1', why: '查看' }],
        questions: ['问题？'],
      };
    },
  });
  await runOk.promise;
  await h.ctx.flushHistoryQueue();

  // 2. Failed run with secret-like error text must redact key/Bearer before writing history.json
  const runFail = h.ctx.runBackgroundTask({
    item: paper.item,
    pdf: paper.pdf,
    cfg: cfgOn,
    action: 'fresh',
    fresh: true,
    transport: async () => {
      throw Error('Auth failed for sk-supersecretkey123456789 and Bearer tok_abcdefgh12345');
    },
  });
  await runFail.promise;
  await h.ctx.flushHistoryQueue();

  assert.equal(await h.IOUtils.exists(historyPath), true, 'history.json must exist when enabled');
  const rawHistoryText = await h.IOUtils.readUTF8(historyPath);
  assert.equal(rawHistoryText.includes('sk-supersecretkey123456789'), false, 'API key must be redacted in history.json');
  assert.equal(rawHistoryText.includes('tok_abcdefgh12345'), false, 'Bearer token must be redacted in history.json');
  assert.equal(rawHistoryText.includes('TOP_SECRET_PAGE_BODY_TEXT_987654'), false, 'PDF body text must NEVER appear in history.json');
  assert.equal(rawHistoryText.includes('data:image/jpeg'), false, 'Page images must NEVER appear in history.json');
  assert.equal(rawHistoryText.includes('Sensitive abstract content'), false, 'Paper abstract must NEVER appear in history.json');

  const entries = await h.ctx.readTaskHistory();
  assert.equal(entries.length, 2);
  const okEntry = entries.find(e => e.id === runOk.taskId);
  const failEntry = entries.find(e => e.id === runFail.taskId);
  assert.ok(okEntry && okEntry.status === 'completed');
  assert.equal(okEntry.usage.totalTokens, 2345, 'Actual token usage must be preserved');
  assert.equal(okEntry.model, cfgOn.model);
  assert.ok(failEntry && failEntry.status === 'failed');
  assert.ok(failEntry.error.includes('[REDACTED]'), 'Secret in error reason must be redacted');

  // 3. Updating savedNoteId reflects in history.json
  await h.ctx.updateTaskHistorySaved(runOk.taskId, 777);
  await h.ctx.flushHistoryQueue();
  const afterSave = await h.ctx.readTaskHistory();
  assert.equal(afterSave.find(e => e.id === runOk.taskId).savedNoteId, 777);

  // 4. Setting 任务历史=关闭 prevents writing new entries
  const cfgOff = h.ctx.config(h.ctx.defaults.replace('任务历史=开启', '任务历史=关闭'), false);
  const runOff = h.ctx.runBackgroundTask({
    item: paper.item,
    pdf: paper.pdf,
    cfg: cfgOff,
    action: 'fresh',
    fresh: true,
    transport: async (_cfg, _key, _sys, _content, usage) => {
      usage.push(111);
      return {
        paperType: 'general',
        title: '关闭历史不应记录',
        abstract: '译文',
        focus: '定位',
        route: [{ page: 1, label: 'Section 1', anchor: 'Section 1', why: '查看' }],
        questions: ['问题？'],
      };
    },
  });
  await runOff.promise;
  await h.ctx.flushHistoryQueue();
  const afterOff = await h.ctx.readTaskHistory();
  assert.equal(afterOff.length, 2, 'No history entry may be recorded when 任务历史=关闭');
  assert.equal(afterOff.some(e => e.id === runOff.taskId), false);

  // 5. clearTaskHistory() deletes history.json completely
  await h.ctx.clearTaskHistory();
  await h.ctx.flushHistoryQueue();
  assert.equal(await h.IOUtils.exists(historyPath), false, 'history.json must be removed on clear');
  assert.equal((await h.ctx.readTaskHistory()).length, 0);

  console.log('  PASS: Scenario 17');
}

// =========================================================================
// Scenario 18: PG-004 Real Raissi 0.3.0 Cache Offline Relayout & v3 Formula Polish
// =========================================================================
async function runScenario18() {
  console.log('Scenario 18: PG-004 Raissi 0.3.0 cache offline relayout polish, v3 formula block & CommonMark guard');
  const h = createHarness();
  const pages = makeRaissiPages();
  const { item, pdf } = h.addPaper({
    key: 'ITEM1801',
    pdfKey: 'PDF18001',
    title: 'Physics-informed neural networks: A deep learning framework for solving forward and inverse problems involving nonlinear partial differential equations',
    abstractNote: 'We introduce physics-informed neural networks for forward and inverse PDE problems.',
    pages,
  });

  // 1. Simulate an existing 0.3.0 (promptVersion=2) cache saved in index.json with real exported blemishes
  const cfgV3 = h.ctx.config(h.ctx.defaults, false);
  const fp = await h.ctx.targetFile(pdf);
  const legacyDigest = 'legacy030raissidigest00001111222233334444555566667777888899990000';
  const legacyRecord = {
    cacheVersion: 2,
    promptVersion: 2,
    digest: legacyDigest,
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    itemKey: item.key,
    pdfKey: pdf.key,
    review: false,
    parts: 1,
    count: pages.length,
    quality: '',
    fingerprint: fp,
    pageTexts: pages,
    updatedAt: '2026-12-20T05:00:00.000Z',
    result: {
      paperType: '数值计算 + 机器学习',
      title: '物理信息神经网络',
      abstract: '我们用 1%的数据在 $MSE=MSE_u+MSE_f$ 下求解，误差 $6.7\\mathrm{e}{-4}$，复数幅值 $Re^{i\\theta}$ 保持不变。',
      focus: '本文求解非线性 PDE 正反问题，误差可至 $1.2\\mathrm{e}{+0}$ 或 $6.7\\mathrm{e}{-4}$。',
      mechanism: '构造残差 $f:=u_t+\\mathcal{N}[u]$ 与损失 $MSE_u+MSE_f$，对 10%噪声稳健。',
      features: [
        '[作者主张] 物理残差 $MSE_f$ 起到正则化作用。',
        '[实验观测] 仅用 1%的数据即可重建流场。',
        '[AI 推断] 缺少全局收敛证明。',
      ],
      route: [
        {
          page: 15,
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '这有助于判断作者“数据高效”主张的适用条件与不确定性（见下方图表公式详析）',
        },
      ],
      visuals: [
        {
          kind: 'table',
          page: 15,
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '配点敏感性测试',
          reading: '上图展示不同 $N_u$ 与 $N_f$ 的相对 $L^2$ 误差。',
          numbers: '$N_u=100, N_f=10000$ 误差 $6.7\\mathrm{e}{-4}$',
          supports: '展示配点数量对误差的非单调影响。',
        },
      ],
      questions: ['残差权重如何设定？'],
      limits: '高维配点数增长较快。',
    },
  };
  await h.IOUtils.writeUTF8(h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', legacyDigest + '.json'), JSON.stringify(legacyRecord));
  await h.IOUtils.writeUTF8(
    h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'index.json'),
    JSON.stringify({
      [`${item.libraryID}:${item.key}:${pdf.key}:0`]: {
        digest: legacyDigest,
        fingerprint: fp,
        updatedAt: legacyRecord.updatedAt,
        model: 'deepseek-flash',
        provider: 'DeepSeek',
        cacheVersion: 2,
      },
    })
  );

  // Offline relayout hits index.json with 0 network calls and fixes rendering immediately
  const relayoutRec = await h.ctx.offlineRelayout(null, item, pdf, cfgV3, null);
  assert.equal(relayoutRec.offlineRelayout, true);
  assert.equal(relayoutRec.result.paperType, 'interdisciplinary', 'Compound type must normalize to interdisciplinary');
  assert.equal(
    /^这有助于/.test(relayoutRec.result.route[0].why),
    false,
    'Dangling half-sentence from 0.3.0 cache must be cleaned during upgradeCacheRecord'
  );

  const relayoutHtml = await h.ctx.render(item, pdf, false, relayoutRec, cfgV3.settings);
  // Zero CommonMark §6.2 right-flanking conflict (prevents &#x4E0A; in Zotero Markdown export)
  assert.equal(
    /<strong>[^<]*[：:)\]】〕»”’]<\/strong>[\u4e00-\u9fffA-Za-z0-9]/.test(relayoutHtml),
    false,
    'Must not emit CommonMark right-flanking conflict that causes &#xXXXX; entities'
  );
  assert.ok(relayoutHtml.includes('<strong>读法</strong>：'), 'Colon must sit outside <strong>');
  assert.ok(relayoutHtml.includes('<strong>结论与边界</strong>：'), 'Figure/table label must use 结论与边界');
  assert.ok(relayoutHtml.includes('\\mathrm{MSE}_u'), '$MSE_u$ must render upright \\mathrm{MSE}_u');
  assert.ok(relayoutHtml.includes('6.7 \\times 10^{-4}'), '6.7\\mathrm{e}{-4} must prettify to 6.7 \\times 10^{-4}');
  assert.ok(relayoutHtml.includes('$Re^{i\\theta}$'), 'Complex amplitude $Re^{i\\theta}$ must NOT be rewritten to \\mathrm{Re}');
  assert.ok(relayoutHtml.includes('1% 的'), 'Percent before CJK must gain a space');
  assert.ok(relayoutHtml.includes('10% 噪声'), 'Percent before CJK must gain a space');
  assert.ok(relayoutHtml.includes('〔作者主张〕'), 'Epistemic tags must render as clean soft badges without \\[ noise');
  assert.ok(relayoutHtml.includes('〔实验观测〕'));
  assert.ok(relayoutHtml.includes('〔AI 推断〕'));
  assert.ok(/<h2[^>]*>(?:§\s*)?摘要原文<\/h2>/.test(relayoutHtml), 'Original abstract must be an independent <h2>');
  assert.equal(relayoutHtml.includes('<h3>摘要原文</h3>'), false);
  // Compact hands by default (fewer h3 headings than full 15-heading template)
  const compactH3Count = (relayoutHtml.match(/<h3\b/gi) || []).length;
  const fullSettings = { ...cfgV3.settings, 手写区模板: '完整' };
  const fullHtml = await h.ctx.render(item, pdf, false, relayoutRec, fullSettings);
  const fullH3Count = (fullHtml.match(/<h3\b/gi) || []).length;
  assert.ok(compactH3Count < fullH3Count, `Compact hands (${compactH3Count} h3) must be trimmer than full (${fullH3Count} h3)`);

  // 2. Verify v3 fresh generation with dedicated equation visual + standalone formula block
  let calls = 0;
  const v3Rec = await h.ctx.analyze(null, item, pdf, cfgV3, true, null, async (_c, _k, _sys, _content, usage) => {
    calls++;
    usage.push(2000);
    return {
      paperType: 'interdisciplinary',
      title: '物理信息神经网络（v3）',
      abstract: '我们提出物理信息神经网络（Physics-Informed Neural Networks, PINN）。',
      focus: '以偏微分方程残差作为软约束。',
      mechanism: '采用光滑激活函数保证高阶自动微分不消失。',
      features: ['[作者主张] 少数据下嵌入物理约束。'],
      route: [{ page: 3, label: '3.1 Continuous time models', anchor: '3.1. Continuous time models', why: '先看连续时间残差与损失构造。' }],
      visuals: [
        {
          kind: 'equation',
          page: 3,
          label: '式 (3)–(4) 连续时间损失函数',
          anchor: '(3)–(4)',
          formula: 'MSE = MSE_u + MSE_f',
          why: '定义连续时间 PINN 的总训练目标',
          reading: '$MSE_u$ 约束初边值观测，$MSE_f$ 约束配点残差。',
          numbers: '配点数 $N_f=10000$，雷诺数 $Re = 100$',
          supports: '两项等权相加缺少自适应平衡，在刚性方程中可能失衡。',
        },
      ],
      questions: ['如何自适应平衡两项损失？'],
      limits: '高维配点数增长过快。',
    };
  });
  assert.equal(calls, 1);
  assert.equal(v3Rec.result.visuals[0].formula, 'MSE = MSE_u + MSE_f');
  const v3Html = await h.ctx.render(item, pdf, false, v3Rec, cfgV3.settings);
  assert.ok(v3Html.includes('<pre class="math">$$\\mathrm{MSE} = \\mathrm{MSE}_u + \\mathrm{MSE}_f$$</pre>'), 'Equation formula must render as standalone block <pre class="math"> with upright \\mathrm{MSE}');
  assert.ok(v3Html.includes('<strong>变量与含义</strong>：'), 'Equation item must use equation-specific sublabels');
  assert.ok(v3Html.includes('<strong>条件与参数</strong>：'));
  assert.ok(v3Html.includes('<strong>作用与边界</strong>：'));
  assert.ok(v3Html.includes('\\mathrm{Re} = 100'), 'Dimensionless Re = 100 must render upright \\mathrm{Re}');
  assert.equal(/<p\b[^>]*>(?:(?!<\/p>).)*<pre class="math">/is.test(v3Html), false, 'Formula <pre class="math"> must never nest inside <p>');

  console.log('  PASS: Scenario 18');
}

async function runScenario19() {
  console.log('Scenario 19: PG-005 non-modal confirmation lifecycle (decline, accept, cancel-while-confirming, partial)');

  const h = createHarness();
  const { item, pdf } = h.addPaper({
    key: 'PG005NMC',
    title: 'Non-Modal Confirmation Test Paper',
    pdfKey: 'PG005PDF',
    pdfBytes: 'NON-MODAL-CONFIRM-TEST-BYTES',
    pages: makeRaissiPages(),
  });
  const cfg = h.ctx.config(h.ctx.defaults, false);
  const activeTaskPath = h.PathUtils.join(h.PathUtils.profileDir, 'PaperGuide', 'active-task.json');
  const mgr = h.ctx.getTaskManager();
  const T = h.ctx.PG_Tasks;

  const waitUntil = async (fn, msg) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const val = fn();
      if (val) return val;
      await new Promise(r => setTimeout(r, 10));
    }
    throw Error('Timeout waiting for: ' + msg);
  };

  // 19A: Hang in confirming -> 0 calls -> menu shows 待确认发送 / PaperGuide（待确认） -> decline -> idle & 0 calls
  {
    const toasts = [];
    h.ctx.setNotificationHook(info => toasts.push(info));
    let calls = 0;
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
      useNonModalConfirm: true,
      transport: async () => {
        calls++;
        return makeSampleRawV2();
      },
    });

    const pc = await waitUntil(() => h.ctx.getPendingConfirm(), '19A pendingConfirm');
    assert.equal(calls, 0, '19A: must make 0 network calls while awaiting non-modal confirm');
    assert.equal(pc.taskId, run.taskId);
    assert.equal(pc.calls, 1);
    assert.equal(pc.title, 'PaperGuide · 确认发送');
    assert.equal(pc.message.includes('1 次请求'), true);
    assert.equal(mgr.getTask().status, 'confirming');
    assert.equal(mgr.isActive(), true);

    const parentLbl = h.ctx.getParentMenuLabel(mgr.getTask(), 0);
    const statusLbl = h.ctx.formatTaskMenuLabel(mgr.getTask(), Date.now(), 0);
    assert.equal(parentLbl, 'PaperGuide（待确认）', 'Parent menu must show PaperGuide（待确认）: ' + parentLbl);
    assert.equal(statusLbl.startsWith('待确认发送：'), true, 'Menu status must start with 待确认发送：: ' + statusLbl);
    assertNoPercentOrEta(statusLbl, '19A confirming menu');
    assert.equal(toasts.some(t => t.payload?.type === 'confirm' && t.payload?.taskId === run.taskId), true, 'Must emit confirm toast when panel is absent/not front');

    assert.equal(h.ctx.resolvePendingConfirm(false, run.taskId), true);
    await run.promise;
    await h.ctx.flushSnapshotQueue();
    h.ctx.setNotificationHook(null);

    assert.equal(calls, 0, '19A: declining confirmation must make 0 network calls');
    assert.equal(h.ctx.getPendingConfirm(), null);
    assert.equal(mgr.isActive(), false);
    assert.equal(mgr.getTask(), null, '19A: declining confirmation resets cleanly to idle');
    assert.equal(await h.IOUtils.exists(activeTaskPath), false);
    assert.equal(h.savedNotes.length, 0);
  }

  // 19B: Accept non-modal confirm -> executes strictly 1 call and completes
  let baseRecord = null;
  {
    let calls = 0;
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'paper',
      useNonModalConfirm: true,
      transport: async (_c, _k, _sys, _content, usage) => {
        calls++;
        usage.push(1500);
        return makeSampleRawV2();
      },
    });

    const pc = await waitUntil(() => h.ctx.getPendingConfirm(), '19B pendingConfirm');
    assert.equal(calls, 0);
    assert.equal(pc.taskId, run.taskId);

    assert.equal(h.ctx.resolvePendingConfirm(true, run.taskId), true);
    baseRecord = await run.promise;
    await h.ctx.flushSnapshotQueue();

    assert.equal(calls, 1, '19B: accepting confirmation must execute 1 call');
    assert.equal(h.ctx.getPendingConfirm(), null);
    assert.equal(mgr.getTask().status, 'completed');
    assert.ok(baseRecord && baseRecord.result);
    assert.equal(h.savedNotes.length, 0);
  }

  // 19C: Cancelling task while waiting for confirm immediately clears pendingConfirm & releases occupancy
  {
    let calls = 0;
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'fresh',
      fresh: true,
      useNonModalConfirm: true,
      transport: async () => {
        calls++;
        return makeSampleRawV2();
      },
    });

    const pc = await waitUntil(() => h.ctx.getPendingConfirm(), '19C pendingConfirm');
    assert.equal(pc.taskId, run.taskId);
    assert.equal(calls, 0);

    assert.equal(mgr.cancelTask(run.taskId, '确认期间用户取消'), true);
    assert.equal(h.ctx.getPendingConfirm(), null, '19C: cancelTask must immediately clear pendingConfirm');
    assert.equal(mgr.isActive(), false);

    await run.promise;
    await h.ctx.flushSnapshotQueue();
    assert.equal(calls, 0);
    assert.equal(mgr.getTask().status, 'cancelled');
    assert.equal(await h.IOUtils.exists(activeTaskPath), false);
  }

  // 19D: analyzePartial non-modal confirmation -> decline makes 0 calls
  {
    let calls = 0;
    const run = h.ctx.runBackgroundTask({
      item,
      pdf,
      cfg,
      action: 'partial:translation',
      moduleName: 'translation',
      baseRecord,
      useNonModalConfirm: true,
      transport: async () => {
        calls++;
        return { title: '不应执行', abstract: '不应执行' };
      },
    });

    const pc = await waitUntil(() => h.ctx.getPendingConfirm(), '19D partial pendingConfirm');
    assert.equal(pc.title, 'PaperGuide · 确认局部刷新');
    assert.equal(pc.calls, 1);
    assert.equal(calls, 0);

    assert.equal(h.ctx.resolvePendingConfirm(false, run.taskId), true);
    await run.promise;
    await h.ctx.flushSnapshotQueue();
    assert.equal(calls, 0);
    assert.equal(h.ctx.getPendingConfirm(), null);
    assert.equal(mgr.getTask(), null);
  }

  assertNoPercentOrEta(T.formatMenuLabel(mgr.getTask(), Date.now(), 0), '19 final idle menu');
  console.log('  PASS: Scenario 19');
}

function figureRegression(c) {
  const f = {id:'3',page:9};
  const pages = Array(13).fill('Fig. 30 and Fig. 3.2 should not match.');
  pages[7] = 'padding '.repeat(90)+'domain [-15,25] x [-8,8]\n'+'context '.repeat(22)+'Fig. 3(a) sample wake';
  pages[8] = 'Fig. 3. Cylinder wake';
  pages[9] = 'Reference to Figure 3.';
  pages[10] = '见图 3，后续讨论。';
  pages[11] = 'Fig. 3 irrelevant fourth hit';
  const refs = c.PG_Render.figureReferences(pages,f);
  assert.deepEqual(plain(refs.map(x=>x.page)),[8,10,11]);
  assert(refs[0].text.includes('[-8,8]') && refs.every(r=>r.text.length<=450));
  const raw = {id:'3',page:9,visible:true,question:'采样在哪里？',design:'减少观测数量',
    panels:[{name:'上图',ticks:'−5,0,5',range:'−5,0,5',scale:'蓝负红正 −3 至 3',observation:'交替涡结构'},
      {name:'下图',scale:'',observation:'红色为正速度',estimate:'约1至8'}],
    evidence:{page:8,quote:'domain [-15,25] x [-8,8]',conditions:'计算域已标明'},
    inference:'存在相位差',connections:'图4再验证',conclusion:'训练点分布',limits:'没有定量误差'};
  const read = changes=>c.figureAnswer({...raw,...changes},f,'test',refs).reading;
  const result = read({});
  for (const s of ['交替涡结构','蓝负红正','不沿用','暂不判定正负','缺少连续时间','PDF 第 8 页','计算域已标明','图4再验证','非精确值']) assert(result.includes(s),s);
  for (const s of ['存在相位差','红色为正速度','图示范围']) assert(!result.includes(s));
  for (const e of [{...raw.evidence,page:10},{...raw.evidence,quote:'fabricated quote'},null]) {
    const fallback=read({evidence:e});
    assert(fallback.includes('未找到可核验') && !fallback.includes('计算域已标明'));
  }
  assert(read({panels:[{...raw.panels[0],range:'−5 到 5'}]}).includes('未确认端点'));
  assert(read({panels:[{...raw.panels[0],range:'−8 到 8',rangeExplicit:true}]}).includes('−8 到 8'));
  const plotted = {name:'流场',observation:'尾迹涡街。',estimate:'尾迹涡街',ticks:'−5,0,5',
    range:'x 轴约 [−15,25]，y 轴约 [−5,5]',rangeExplicit:true};
  const body = 'The rectangle marks the wake. N = 5 , 000, corresponding to 1% of all samples. '+
    '9 layers with 20 neurons in each layer. In the absence of any training data on the pressure itself. '+
    'Identify the unknown parameters λ 1 and λ 2.';
  const sample = {page:9,quote:'N = 5 , 000, corresponding to 1%',conditions:'采样 5,000 点，占 1%'};
  const sources = [...refs,{page:9,text:body}];
  const checked = (evidence,src=sources)=>c.figureAnswer({...raw,panels:[plotted],evidence,
    design:'随机采样',inference:'随机采样。'},f,'test',src).reading;
  const good = checked([sample,sample,{page:9,quote:'9 layers with 20 neurons in each layer',conditions:'9 层，每层 20 个神经元'}]);
  for (const s of ['范围待核对','y ∈ [-8, 8]','采样 5,000 点','每层 20 个','监督限制','待识别量']) assert(good.includes(s),s);
  for (const s of ['尾迹涡街','随机采样','N = 5 , 000','9 layers']) assert.equal(good.split(s).length,2);
  assert(!good.includes('y 轴约'));
  for (const bad of [{quote:'The rectangle marks the wake.'},{conditions:'占 1，5000 点'},{conditions:'50%'}]) {
    const text = checked([{...sample,...bad}]);
    assert(text.includes('数字待核对') && !text.includes('采样 5,000 点'));
  }
  assert(!checked([sample],sources.slice(-1)).includes('范围待核对'));
  assert(!checked([sample],[...sources,{page:10,text:'[0,3] × [1,6] domain'}]).includes('范围待核对'));
  assert(!checked([], [{page:9,text:body+' N = 280 samples.'}]).includes('同页核对线索 · 采样'));
  const legacy = [{label:'正文条件 · PDF 第 9 页',text:'训练 5000 点，占 1%'},
    {label:'原文短引',text:'The rectangle marks the wake.'}];
  assert(c.PG_Render.auditFigureSections(legacy,sources,9).some(x=>x.label==='数字待核对'));
  const crossPage = (source,quote,page=2) => {
    const refs=c.PG_Render.figureReferences(['Fig. 1', 'Fig. 1 shows '+source],{id:'1',page:1});
    return checked([{page,quote,conditions:'跨页预测结果'}],refs).includes('跨页预测结果');
  };
  const gain = (conditions,quote='AP and AP50 gain +8.2/9.5 AP',page=2) =>
    checked([{page,quote,conditions}],[{page:2,text:quote}]).includes(conditions);
  assert(gain('AP 与 AP50 分别累计提高 8.2 和 9.5'));
  for (const bad of ['降低 8.2','未提高 8.2','提高 8.2%','提高 8.3','提高 -8.2','提高 9.5，基准为 8.2','提高 8.2 和 8.2'])
    assert(!gain(bad),bad);
  assert(!gain('提高 8.2','AP change −8.2'));
  assert(!gain('提高 8.2','AP change +8.2',3));
  const context = 'Fig. 1 '+ 'a'.repeat(440)+' results. Next result. Third result. Fourth result.';
  const expanded = c.PG_Render.figureReferences(['',context],{page:1,id:'1'});
  assert(expanded[0].text.endsWith('Third result.'));
  const overlap = 'Fig. 1 '+'x'.repeat(450)+' Fig. 1 '+ 'z'.repeat(550);
  const merged = c.PG_Render.figureReferences(['',overlap,context],{page:1,id:'1'});
  assert.equal(merged.length,2);
  assert(merged[0].text.includes('z'.repeat(150)));
  assert(merged.reduce((n,x)=>n+x.text.length,0)<=1350);
  assert(crossPage('make predic-\ntions ahead','make predictions ahead'));
  assert(crossPage('long-\nterm forecasts','long-term forecasts'));
  for(const args of [['long-term forecasts','longterm forecasts'],['long- term forecasts','longterm forecasts'],
    ['loss -2 units','loss 2 units'],['loss 12 units','loss 2 units'],
    ['make predic-\ntions ahead','make predictions later'],['make predic-\ntions ahead','make predictions ahead',3]])
    assert(!crossPage(...args));
  assert.equal(legacy[0].text,'训练 5000 点，占 1%');
  const rich = read({route:'比较左右',contrast:'观察颜色变化',implication:'考虑采样条件',
    panels:[{name:'顶部',observation:'左蓝右红；红色为正速度',ticks:'y 轴 -5、0、5',
      range:'y 轴明确标注 -5 至 5',rangeExplicit:true}]});
  for (const term of ['比较左右','观察颜色变化','考虑采样条件','左蓝右红','范围待核对']) assert(rich.includes(term));
  assert(!rich.includes('红色为正速度'));
  for (const range of ['$y$ 从 −5 到 5','纵轴明确显示 −5 至 5','y 轴 ±5']) {
    const answer = read({panels:[{...plotted,ticks:'纵轴 −5、0、5',range}]});
    assert(answer.includes('y ∈ [-8, 8]') && answer.includes('范围待核对'),range);
    assert(!answer.includes('图示范围'));
  }
  const withoutRange = read({panels:[{...plotted,ticks:'纵轴 −5、0、5',range:''}]});
  assert(withoutRange.includes('正文计算域') && withoutRange.includes('y ∈ [-8, 8]'));
  const radar = {name:'成本',scale:'橙色为 meta-learning PINN，蓝色为 baseline',
    observation:'蓝色在 Time 方向更靠外，橙色在 Energy 方向更靠外。'};
  const reverse = '元学习在 Time 和 Energy 轴上更靠近中心。';
  const guarded = read({panels:[radar],contrast:reverse,conclusion:'损失下降。'+reverse});
  assert(guarded.includes('结论待核对') && guarded.includes('损失下降') && !guarded.includes(reverse));
  assert(guarded.includes(radar.observation));
  assert(!read({panels:[radar],conclusion:'橙色在 Energy 方向更靠外。'}).includes('结论待核对'));
  const continued = 'meta-learning PINN 的损失低于 baseline，并在 Energy 轴上更靠近中心；其他面板可见。';
  const note = read({panels:[radar],conclusion:continued});
  assert(note.includes('结论待核对') && !note.includes('更靠近中心') && note.includes('其他面板可见'));
  const costs = {name:'雷达图',scale:'蓝色为 vanilla PINN，橙色为 meta-learning PINN',
    observation:'蓝色多边形在 Avg. Time、Model Parameters 轴上比橙色多边形更靠外；橙色在 MACs 轴上更靠外。'};
  const claims = {
    panels:[costs],
    contrast:'vanilla PINN 在 Model Parameters 和 MACs 轴上更靠近中心；右图有两个场。',
    conclusion:'元学习 PINN 的损失低于 vanilla PINN；同时其模型参数和 MACs 指标更高。',
    inference:'支持元学习 PINN 降低损失；雷达图还表明其优势伴随更高的模型参数和 MACs 指标。',
    implication:'若关注时间，元学习适应策略可能更有效；但雷达图同时显示其在模型参数和 MACs 上更高，因此需权衡。'
  };
  const revised=read(claims);
  assert(!revised.includes('模型参数和 MACs') && !revised.includes('Model Parameters 和 MACs'),revised);
  for (const term of ['结论待核对','右图有两个场','其 MACs 指标更高','损失低于','降低损失','若关注时间','橙色在 MACs 轴上更靠外']) assert(revised.includes(term),term);
  for (const field of ['design','inference','implication','connections','route','contrast','conclusion']) {
    const wrong='元学习 PINN 的模型参数更多。';
    assert(!read({panels:[costs],[field]:wrong}).includes(wrong),field);
  }
  for (const ok of ['元学习模型的参数量更少。','元学习 PINN 的 MACs 更高。','不能判断元学习模型参数更高。','蓝色在 Model Parameters 方向更靠外。','另一实验的模型参数更高。','元学习的模型参数并不更多。','模型参数和 MACs 等成本信息。']) {
    assert(read({panels:[costs],conclusion:ok}).includes(ok),ok);
  }
  const reversed={...costs,observation:'橙色在 Model Parameters 轴上更靠外，蓝色在 MACs 轴上更靠外。'};
  for (const panels of [[costs,reversed],[{...costs,scale:costs.scale+'；反向刻度'}]]) {
    assert(read({panels,conclusion:'元学习模型参数更多。'}).includes('元学习模型参数更多'));
  }
  assert(read({panels:[reversed],conclusion:'元学习模型参数更多。'}).includes('元学习模型参数更多'));
  assert(!read({panels:[reversed],conclusion:'元学习模型参数更少。'}).includes('元学习模型参数更少'));
  assert(!read({panels:[{name:'场图',observation:'两侧边界标记相同。'}],implication:'边界条件相反。'}).includes('边界条件相反'));
  const boundary = read({panels:[{name:'左右',observation:'两图外侧标记相同。'}],
    contrast:'左右主色不同。边界条件相反。'});
  assert(boundary.includes('左右主色不同') && !boundary.includes('边界条件相反') && boundary.includes('结论待核对'));
  const long = 'The pro-\nposed method uses λ 1 and the gain list 600, 600, 250. '+'Evidence '.repeat(24);
  const check = (quote,conditions) => checked([{page:9,quote,conditions}],[{page:9,text:long}]);
  assert(check(long.replace('pro-\nposed','proposed').replace('λ 1','λ₁'),'增益 600、600、250').includes('增益 600'));
  assert(check(long,'增益 600600').includes('数字待核对'));
  assert(check('gain list 60','60').includes('未找到可核验'));
  for (const word of ['fine-tuning','finetuning']) {
    const entry = {page:9,quote:'A '+word+' example',conditions:'示例条件'};
    assert(checked([entry],[{page:9,text:'A fine-\ntuning example'}]).includes('示例条件'));
  }
  // Structural pointers (figure/table/page labels) in Chinese claims must not be falsely flagged as uncovered data numbers.
  const metaSrc = [{page:8,text:'(b): Reconstructions and extrapolations by a latent neural ODE. (Note that the curves use different scaling on the y-axis.) Right: the learning curves on Navier-Stokes ν = 1e-3 with different benchmarks. Our proposed method obtains the lowest relative error.'}];
  for (const [quote,conditions] of [
    ['(b): Reconstructions and extrapolations by a latent neural ODE.','作者报告：图8(b)由潜在神经ODE进行重建与外推。'],
    ['(Note that the curves use different scaling on the y-axis.)','作者报告：Figure 5 的纵轴采用不同作图缩放。'],
    ['Right: the learning curves on Navier-Stokes ν = 1e-3 with different benchmarks.','p.8：Navier-Stokes学习曲线的黏度参数为ν=1e−3。'],
    ['作者报告：Our proposed method obtains the lowest relative error.','在基准中FNO相对误差最低。'],
  ]) {
    const out = checked([{page:8,quote,conditions}],metaSrc);
    assert(!out.includes('数字待核对') && !out.includes('未找到可核验'),conditions+' -> '+out);
  }
  // Actual fabricated data numbers alongside a figure pointer must STILL be caught!
  assert(checked([{page:8,quote:'(b): Reconstructions and extrapolations by a latent neural ODE.',conditions:'图8(b)的相对误差低至 0.5%。'}],metaSrc).includes('数字待核对'));

  // Broken ligatures & plural figure references must be matched without matching unrelated numbers.
  const refPages = [
    'As shown in F ig. 5 and Figs. 6 and 7, accuracy rises. Ignore Figs. 10 and Fig. 50.',
    'Fig. 5. Target five.\nFig. 6. Target six.\nFig. 7. Target seven.'
  ];
  assert.equal(c.PG_Render.figureReferences(refPages,{id:'5',page:2}).length,1);
  assert.equal(c.PG_Render.figureReferences(refPages,{id:'6',page:2}).length,1);
  assert.equal(c.PG_Render.figureReferences(refPages,{id:'7',page:2}).length,1);
  assert.equal(c.PG_Render.figureReferences(refPages,{id:'1',page:2}).length,0);

  // Caption catalog must recover two-line captions, resolve caption vs body-wrap collisions, and parse mid-line colon captions.
  const capPages = [
    'FIGURE 1\nOn-orbit satellite servicing market overview.',
    'Figure 2. Graphical overview of the article.\nFig. 2. After describing the soft-robot platform, we continue.',
    'Figure 3: Test RMSE averaged over five seeds.\nFigure 3. ResNet and FT-Transformer perform similarly well.',
    'Figure 4: First valid four.\nFigure 4: Duplicate four at same tier.',
    'Figure 5: LSUN Church samples.   Figure 6: LSUN Bedroom samples.\nLoss   NFEs   Figure 10: Training losses for augmented models.'
  ];
  const cat = c.PG_Render.figureCatalog(capPages,capPages.length);
  const catIds = plain(cat.map(x=>x.id));
  assert.deepEqual(catIds,['1','2','3','5','6','10'],JSON.stringify(catIds));
  assert(cat.find(x=>x.id==='1').caption.includes('On-orbit satellite servicing'));
  assert(cat.find(x=>x.id==='2').caption.startsWith('Figure 2. Graphical overview'));
  assert(cat.find(x=>x.id==='3').caption.startsWith('Figure 3: Test RMSE'));
  assert(cat.find(x=>x.id==='6').caption.startsWith('Figure 6: LSUN Bedroom'));
  assert(cat.find(x=>x.id==='10').caption.startsWith('Figure 10: Training losses'));

  const table = 'Table 2: transport errors\nModels s = 10 s = 20\nAA 0 . 01 0.02\nBB 0.03 0.04';
  const fig = {page:1,id:'1',caption:'Figure 1: transport'};
  const input = [{label:'图中观察 · transport',text:'曲线'},
    {label:'估读（非精确值）',text:'AA 3×10^{-2} 至 4×10^{-2}；BB 1×10^{-2} 至 2×10^{-2}'},
    {label:'本面板色标或图例',text:'AA BB'},{label:'本图能支持',text:'比较'}];
  const layout = (tables,sections=input)=>c.PG_Render.arrangeFigure(sections,['See Table 2.\n'+fig.caption,...tables],fig);
  const ranked = layout([table]);
  assert.equal(ranked[0].text,'比较');
  assert(ranked.some(x=>x.text.includes('排序与表格冲突') && x.text.includes('AA 0.01–0.02')));
  assert(!ranked.some(x=>x.label.startsWith('估读')));
  for (const out of [layout([table,table]),layout([table],input.slice(0,2)),layout([table.replace('transport','reaction')])]) {
    assert(out.some(x=>x.label.startsWith('估读')) && !out.some(x=>x.label.startsWith('原表对照')));
  }
  const grouped = c.PG_Render.arrangeFigure(['a','b'].flatMap(id=>[
    {label:'图中观察 · '+id,text:id},{label:'轴与刻度',text:'0、5、10'}]),[],f);
  assert.equal(grouped.filter(x=>x.label.includes('轴与刻度')).length,1);
  assert.throws(()=>read({panels:'旧版格式'}),/图号/);
}

async function runScenario20() {
  const h = createHarness(), c = h.ctx;
  figureRegression(c);
  // DeepSeek thinking mode raises max_tokens to 32000 and surfaces length truncation clearly.
  {
    const seenPayloads = [];
    h.setHttpHandler(async (_method, _url, opts) => {
      const body = JSON.parse(opts.body);
      seenPayloads.push(body);
      if (seenPayloads.length === 2) {
        return { responseText: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"partial":' } }], usage: { total_tokens: 32000 } }) };
      }
      return { responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }], usage: { total_tokens: 100 } }) };
    });
    const cfgOff = c.config(c.defaults, false);
    await c.request(cfgOff, 'sk-test-dummy', 'sys', 'user', []);
    assert.equal(seenPayloads[0].max_tokens, 15000);
    assert.equal(seenPayloads[0].thinking.type, 'disabled');
    const cfgOn = c.config(c.defaults, false);
    cfgOn.settings['思考模式'] = '开启';
    await assert.rejects(() => c.request(cfgOn, 'sk-test-dummy', 'sys', 'user', []), /长度上限被截断.*思考模式/);
    assert.equal(seenPayloads[1].max_tokens, 32000);
    assert.equal(seenPayloads[1].thinking.type, 'enabled');
    h.setHttpHandler(null);
  }
  // A caption above a blank band must not cause a bogus zoom. A verified
  // rectangle is re-rendered with a translated viewport, never scaled from JPEG.
  const renders=[];
  const pixels=new Uint8ClampedArray(400*500*4).fill(255);
  const scope={Object,document:{createElement:()=>({
    getContext:()=>({getImageData:()=>({data:pixels})}),
    toDataURL:()=>FAKE_JPEG_DATA_URI
  })}};
  const caption='Figure 8: Multiple panels';
  const source={scope,doc:{getPage:async()=>({
    getTextContent:async()=>({items:[{str:caption,transform:[1,0,0,1,0,420],height:10}]}),
    getViewport:args=>({width:400,height:500,scale:1,convertToViewportPoint:(x,y)=>[x,y],...args}),
    render:opts=>{renders.push(opts);return {promise:Promise.resolve()};}
  })}};
  const send=async current=>c.pageData(source,1,{caption,current});
  assert(!(await send(null)).cropped);
  assert.equal(renders.length,1);
  for (let y=230;y<390;y++) pixels.fill(0,(400*y+60)*4,(400*y+340)*4);
  assert((await send(null)).cropped);
  assert.equal(renders.length,3);
  assert((await send({bbox:[.2,.2,.8,.6]})).cropped);
  assert(renders.at(-1).viewport.offsetX<0 && renders.at(-1).viewport.offsetY<0);
  assert(renders.every(r=>r.annotationMode===0 && r.intent==='print'));

  const pages = ['Fig. 1. Network architecture.\nDiscussed in Fig. 2.', 'Fig. 2. Predicted solution.', 'Fig. 3. Measurements.'];
  const {item,pdf} = h.addPaper({key:'FIGPAPER',pdfKey:'FIGPDF01',pages});
  const cfg = c.config(c.defaults,false);
  assert.equal(c.PG_Render.figureCatalog(['Fig. 1.2 Nested caption','图 2：独立完整标题'],2).length,1);
  const fingerprint = await c.targetFile(pdf);
  const base = {count:3,itemKey:item.key,pdfKey:pdf.key,review:false,fingerprint,
    digest:'original',pageTexts:pages,result:{visuals:[{kind:'table',label:'Table 1',why:'original table'}]}};
  const v = {kind:'figure',page:1,verified:true,anchor:'Fig. 1',label:'Fig. 1',reading:'旧解读'};
  const old = {...base,digest:'a'.repeat(64),promptVersion:4,model:'old',result:{visuals:[v]}};
  const put = x => c.write('/mock/profile/PaperGuide/'+old.digest+'.json',x);
  const scan = () => c.historicalFigures(item,pdf,base,()=>{});
  for (const change of [{libraryID:2},{fingerprint:'other'},{itemKey:'other'},{pdfKey:'other'},
    {pageTexts:['Fig. 1. Not this caption.']},{result:{visuals:[{...v,ambiguous:true}]}}]) {
    await put({...old,...change});
    assert.equal(Object.keys(await scan()).length,0);
  }
  await put(old);
  assert.deepEqual(Object.keys(await scan()),['1']);
  let calls=0;
  const reply = async (cfg,key,system,content,usage) => {
    calls++;
    const {id,page} = JSON.parse(content[0].text);
    assert.equal(content.length,2);
    assert.match(content[1].image_url.url,/^data:image\/jpeg/);
    usage.push(45);
    return {id,page,visible:true,question:'问题',panels:[{name:'面板',observation:'观察'}],design:'设计理由',conclusion:'论证',limits:'边界'};
  };
  const run = (choice,transport=reply,confirmFn=async()=>true) =>
    c.analyzeFigures(item,pdf,cfg,base,choice,()=>{},transport,{confirmFn});
  const samePage = {...base,pageTexts:['Fig. 1. Network architecture.\nFig. 2. Predicted solution.', '', 'Fig. 3. Measurements.']};
  await c.analyzeFigures(item,pdf,{...cfg,cache:false},samePage,'1',()=>{},async (...args)=>{
    assert(args[2].includes('关键观察与作者'));
    assert(args[2].includes('只解读图 1 及其子图。图 2 有独立图注'));
    return reply(...args);
  },{confirmFn:async()=>true});
  assert.equal(calls,1);
  calls=0;
  const reused = await run('offline');
  assert.equal(calls,0);
  assert.equal(reused.figureNotes['1'].reading,'旧解读');
  assert.equal(await run('batch',reply,async info=>{assert.equal(info.calls,2);assert(info.scope.includes("另引第 1 页文字"));return false;}),null);
  assert.equal(calls,0);
  await assert.rejects(run('batch',async (...args)=>{
    const raw = await reply(...args);
    return raw.id==='3'?{...raw,id:'2'}:raw;
  }),/图号/);
  assert.equal(calls,2);
  const result = await run('batch');
  assert.equal(calls,3);
  assert.equal(result.offlineRelayout,false);
  assert.throws(()=>c.figureAnswer({id:'3',page:3,visible:false},{id:'3',page:3},'model'),/图号/);
  assert.deepEqual(Object.keys(result.figureNotes),['1','2','3']);
  assert.equal((await run('batch')).fromCache,true);
  assert.equal(calls,3);
  assert.equal(base.figureNotes,undefined);
  const html = await c.render(item,pdf,false,result,cfg.settings);
  for (const s of ['历史解读 v4','旧解读','逐图解读','original table','边界']) assert(html.includes(s),s);
  const cached={...result.figureNotes['2'],auditVersion:3,sections:[
    {label:'图中观察 · 资源',text:'蓝色在 Model Parameters 方向更靠外，橙色在 MACs 方向更靠外。'},
    {label:'本面板色标或图例',text:'蓝色为 baseline，橙色为 variant'},
    {label:'本图能支持',text:'variant 的参数量更多。其他结论保持。'},
    {label:'研究启发（AI）',text:'variant 在模型参数和 MACs 上更高。'}
  ]};
  const before=JSON.stringify(cached);
  const rechecked=await c.render(item,pdf,false,{...base,figureNotes:{2:cached}},cfg.settings);
  assert(!rechecked.includes('参数量更多') && !rechecked.includes('模型参数和 MACs'));
  assert(rechecked.includes('其他结论保持') && rechecked.includes('MACs 上更高'));
  assert.equal(JSON.stringify(cached),before);
  const oldFigure = {...result.figureNotes['2'],sections:undefined,reading:'旧版逐图回答'};
  const legacy = await c.render(item,pdf,false,{...base,figureNotes:{2:oldFigure}},cfg.settings);
  assert(legacy.includes('旧版逐图回答'));
  const mgr = c.getTaskManager();
  const started = makeDeferred();
  const wait = makeDeferred();
  const opts = {item,pdf,cfg,baseRecord:base,figureChoice:'2',action:'partial:figures',
    confirmFn:async()=>true,transport:async(...args)=>{started.resolve();await wait.promise;return {...await reply(...args),panels:[{name:'面板',observation:'迟到结果'}]};}};
  const task = c.runBackgroundTask(opts);
  await started.promise;
  assert.throws(()=>c.runBackgroundTask(opts));
  mgr.cancelTask(task.taskId,'取消测试');
  wait.resolve();
  await task.promise;
  assert(!(await run('batch')).figureNotes['2'].reading.includes('迟到'));
  assert.equal(h.savedNotes.length,0);
  console.log('  PASS: Scenario 20 · figure supplement isolation, coverage, recovery and cancellation');
}

(async () => {
  await runScenario20();
  await runScenario1And2();
  await runScenario3();
  await runScenario4();
  await runScenario5();
  await runScenario6();
  await runScenario7();
  await runScenario8();
  await runScenario9();
  await runScenario10();
  await runScenario11();
  await runScenario12();
  await runScenario13();
  await runScenario14();
  await runScenario15();
  await runScenario16();
  await runScenario17();
  await runScenario18();
  await runScenario19();
  console.log('workflow-test: ALL 20 scenarios passed!');
})().catch(err => {
  console.error('workflow-test FAILED:', err);
  process.exitCode = 1;
});
