'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
const P = require(path.join(rootDir, 'src/lib/pdf-preview.js'));
const R = require(path.join(rootDir, 'src/lib/render.js'));

async function run() {
  console.log('Running PG-011 pdf-preview test suite...');

  // 1. VM sandbox loading (simulating Zotero Services.scriptloader.loadSubScript)
  {
    const sandbox = { globalThis: null };
    sandbox.globalThis = sandbox;
    const src = fs.readFileSync(path.join(rootDir, 'src/lib/pdf-preview.js'), 'utf8');
    vm.runInNewContext(src, sandbox, { filename: 'src/lib/pdf-preview.js' });
    assert.ok(sandbox.PG_PdfPreview, 'PG_PdfPreview exposed on globalThis');
    assert.strictEqual(typeof sandbox.PG_PdfPreview.parseOpenPdfUrl, 'function');
    assert.strictEqual(typeof sandbox.PG_PdfPreview.detectAnchorContext, 'function');
    assert.strictEqual(typeof sandbox.PG_PdfPreview.createPreviewCache, 'function');
    assert.strictEqual(typeof sandbox.PG_PdfPreview.computeBubblePlacement, 'function');
    assert.ok(sandbox.PG_PdfPreview.PREVIEW_POPUP_CSS.includes('#pg-pdf-preview-bubble'));
    console.log('  PASS: 1. VM sandbox & CommonJS loading');
  }

  // 2. parseOpenPdfUrl & isPreviewablePdfLink
  {
    const u1 = P.parseOpenPdfUrl('zotero://open-pdf/library/items/ABCD1234?page=5');
    assert.deepStrictEqual(u1, {
      href: 'zotero://open-pdf/library/items/ABCD1234?page=5',
      libraryType: 'user',
      groupID: null,
      itemKey: 'ABCD1234',
      page: 5,
      hasPage: true,
      invalidPage: false,
      annotation: null,
    });
    assert.strictEqual(P.isPreviewablePdfLink('zotero://open-pdf/library/items/ABCD1234?page=5'), true);

    const u2 = P.parseOpenPdfUrl('zotero://open-pdf/groups/543210/items/EFGH5678?annotation=ANN99&page=12#zoom=100');
    assert.strictEqual(u2.libraryType, 'group');
    assert.strictEqual(u2.groupID, 543210);
    assert.strictEqual(u2.itemKey, 'EFGH5678');
    assert.strictEqual(u2.page, 12);
    assert.strictEqual(u2.hasPage, true);
    assert.strictEqual(u2.annotation, 'ANN99');

    // Frontmatter link without ?page= must NOT be intercepted for popup preview
    const uNoPage = P.parseOpenPdfUrl('zotero://open-pdf/library/items/ABCD1234');
    assert.strictEqual(uNoPage.hasPage, false);
    assert.strictEqual(uNoPage.page, null);
    assert.strictEqual(uNoPage.invalidPage, false);
    assert.strictEqual(P.isPreviewablePdfLink('zotero://open-pdf/library/items/ABCD1234'), false);

    // Invalid pages & non open-pdf URLs
    for (const badPageUrl of [
      'zotero://open-pdf/library/items/ABCD1234?page=0',
      'zotero://open-pdf/library/items/ABCD1234?page=-2',
      'zotero://open-pdf/library/items/ABCD1234?page=abc',
      'zotero://open-pdf/library/items/ABCD1234?page=3.5',
      'zotero://open-pdf/library/items/ABCD1234?page=9999999',
    ]) {
      const parsed = P.parseOpenPdfUrl(badPageUrl);
      assert.ok(parsed, 'parsed object returned for ' + badPageUrl);
      assert.strictEqual(parsed.hasPage, false);
      assert.strictEqual(parsed.invalidPage, true);
      assert.strictEqual(P.isPreviewablePdfLink(badPageUrl), false);
    }

    for (const nonPdf of [
      '',
      null,
      'zotero://select/library/items/ABCD1234',
      'https://example.com/?page=5',
      'zotero://open-pdf/library/items/../etc/passwd?page=1',
      'zotero://open-pdf/groups/0/items/ABCD1234?page=1',
      'zotero://open-pdf/groups/abc/items/ABCD1234?page=1',
    ]) {
      assert.strictEqual(P.parseOpenPdfUrl(nonPdf), null);
      assert.strictEqual(P.isPreviewablePdfLink(nonPdf), false);
    }
    console.log('  PASS: 2. parseOpenPdfUrl & isPreviewablePdfLink');
  }

  // 3. detectAnchorContext & extractLinkContext (figures, tables, equations, routes, papers, cross-page)
  {
    const figCtx = P.detectAnchorContext({
      codeBadgeText: '图',
      linkText: 'PDF 第 5 页',
      strongText: 'Fig. 1: Continuous-time Burgers equation',
      headingText: '重点图表与公式',
      page: 5,
    });
    assert.strictEqual(figCtx.kind, 'figure');
    assert.strictEqual(figCtx.preferredMode, 'crop');
    assert.strictEqual(figCtx.figureId, '1');
    assert.strictEqual(figCtx.figureLabel, 'Fig. 1');

    const figSuppCtx = P.detectAnchorContext({
      codeBadgeText: '',
      linkText: 'PDF 第 14 页',
      strongText: 'Fig. S2 · Ablation study',
      headingText: '逐图解读',
      page: 14,
    });
    assert.strictEqual(figSuppCtx.kind, 'figure');
    assert.strictEqual(figSuppCtx.preferredMode, 'crop');
    assert.strictEqual(figSuppCtx.figureId, 'S2');

    const cnFigCtx = P.detectAnchorContext({
      codeBadgeText: '架构图',
      linkText: 'PDF 第 4 页',
      strongText: '图 3 网络结构示意',
      headingText: '重点图表与公式',
      page: 4,
    });
    assert.strictEqual(cnFigCtx.kind, 'figure');
    assert.strictEqual(cnFigCtx.preferredMode, 'crop');
    assert.strictEqual(cnFigCtx.figureId, '3');

    const tblCtx = P.detectAnchorContext({
      codeBadgeText: '表',
      linkText: 'PDF 第 7 页',
      strongText: 'Table 1 · Relative L2 error',
      headingText: '重点图表与公式',
      page: 7,
    });
    assert.strictEqual(tblCtx.kind, 'table');
    assert.strictEqual(tblCtx.preferredMode, 'page');
    assert.strictEqual(tblCtx.figureId, null);

    const eqSamePageCtx = P.detectAnchorContext({
      codeBadgeText: '公式',
      linkText: 'PDF 第 3 页（(3)、(4)）',
      strongText: '式 (3)–(4) 物理信息损失函数',
      headingText: '重点图表与公式',
      page: 3,
    });
    assert.strictEqual(eqSamePageCtx.kind, 'equation');
    assert.strictEqual(eqSamePageCtx.preferredMode, 'page');
    assert.strictEqual(eqSamePageCtx.title, '式 (3)–(4) 物理信息损失函数', 'avoid duplicate equation prefix in title');

    const eqCrossPageCtx = P.detectAnchorContext({
      codeBadgeText: '公式',
      prevText: ' · 式 (10) → ',
      linkText: 'PDF 第 6 页',
      strongText: 'Runge-Kutta 离散时间形式',
      headingText: '重点图表与公式',
      page: 6,
    });
    assert.strictEqual(eqCrossPageCtx.kind, 'equation');
    assert.strictEqual(eqCrossPageCtx.preferredMode, 'page');
    assert.strictEqual(eqCrossPageCtx.refLabel, '式 (10)');
    assert.ok(eqCrossPageCtx.title.includes('式 (10)'));

    const routeCtx = P.detectAnchorContext({
      codeBadgeText: '',
      linkText: 'PDF 第 2 页',
      strongText: '2.1 Continuous-time models',
      headingText: '推荐阅读路线',
      page: 2,
    });
    assert.strictEqual(routeCtx.kind, 'route');
    assert.strictEqual(routeCtx.preferredMode, 'page');
    assert.strictEqual(routeCtx.kindLabel, '阅读路线');

    const paperCtx = P.detectAnchorContext({
      codeBadgeText: '',
      linkText: 'PDF 第 11 页',
      strongText: 'Raissi et al. (2019)',
      headingText: '代表性文献线索',
      page: 11,
    });
    assert.strictEqual(paperCtx.kind, 'paper');
    assert.strictEqual(paperCtx.preferredMode, 'page');

    const fallbackCtx = P.detectAnchorContext({
      linkText: 'PDF 第 9 页',
      page: 9,
    });
    assert.strictEqual(fallbackCtx.kind, 'page');
    assert.strictEqual(fallbackCtx.preferredMode, 'page');
    assert.strictEqual(fallbackCtx.title, 'PDF 第 9 页');

    // DOM extraction with sibling heading traversal & previousSibling ref extraction
    const heading = { tagName: 'H3', textContent: '重点图表与公式', previousElementSibling: null };
    const codeNode = { textContent: '公式' };
    const strongNode = { textContent: '离散时间演化方程' };
    const prevTextNode = { textContent: ' · 式 (10) → ', previousSibling: null };
    const headP = {
      tagName: 'P',
      textContent: '公式 式 (7) → PDF 第 5 页 · 式 (10) → PDF 第 6 页　离散时间演化方程',
      querySelector: sel => (sel === 'code' ? codeNode : sel === 'strong' ? strongNode : null),
    };
    const liNode = {
      tagName: 'LI',
      querySelector: sel => (sel === ':scope > p' ? headP : null),
      previousElementSibling: null,
      parentElement: {
        tagName: 'OL',
        previousElementSibling: heading,
        parentElement: { tagName: 'DIV', id: 'preview' },
      },
    };
    const linkNode = {
      textContent: 'PDF 第 6 页',
      previousSibling: prevTextNode,
      closest: sel => (sel === 'li' ? liNode : sel === 'p' ? headP : null),
    };
    const domCtx = P.extractLinkContext(linkNode, 6);
    assert.strictEqual(domCtx.kind, 'equation');
    assert.strictEqual(domCtx.preferredMode, 'page');
    assert.strictEqual(domCtx.refLabel, '式 (10)');
    assert.strictEqual(domCtx.heading, '重点图表与公式');
    console.log('  PASS: 3. detectAnchorContext & extractLinkContext');
  }

  // 4. findCaptionForFigureOnPage (integrated with PG_Render.figureCatalog)
  {
    const samplePage = [
      'Some body paragraph referencing Fig. 1 briefly.',
      'Fig. 1. Burgers equation: Top: Predicted solution u(t, x) along with training data.',
      'More discussion text.',
    ].join('\n');
    const found1 = P.findCaptionForFigureOnPage(samplePage, '1', R.figureCatalog);
    assert.ok(found1 && found1.id === '1');
    assert.ok(found1.caption.startsWith('Fig. 1. Burgers equation'));

    // Sub-panel '1a' resolves back to Fig. 1
    const found1a = P.findCaptionForFigureOnPage(samplePage, '1a', R.figureCatalog);
    assert.ok(found1a && found1a.id === '1');

    // Appendix / supplement figure fallback
    const suppPage = 'Figure S2: Convergence rate across network depths.\nDetails follow.';
    const foundS2 = P.findCaptionForFigureOnPage(suppPage, 'S2', R.figureCatalog);
    assert.ok(foundS2 && foundS2.caption.includes('Figure S2'));

    // Missing figureId falls back ONLY when page has a unique figure caption
    const uniqueFound = P.findCaptionForFigureOnPage(samplePage, null, R.figureCatalog);
    assert.ok(uniqueFound && uniqueFound.id === '1');

    const twoFigsPage = [
      'Fig. 1: First plot overview.',
      'Fig. 2: Second plot comparison.',
    ].join('\n');
    assert.strictEqual(P.findCaptionForFigureOnPage(twoFigsPage, null, R.figureCatalog), null);
    assert.strictEqual(P.findCaptionForFigureOnPage(twoFigsPage, '9', R.figureCatalog), null);
    console.log('  PASS: 4. findCaptionForFigureOnPage');
  }

  // 5. createPreviewCache (LRU hit/eviction, byte cap, inflight dedupe, failure non-cache, clear isolation)
  {
    const makeUri = len => 'data:image/jpeg;base64,' + 'A'.repeat(len);
    const cache = P.createPreviewCache({ maxEntries: 3, maxBytes: 1000 });

    const k1 = P.makeCacheKey({ itemKey: 'ITEM1111', page: 1, mode: 'page' });
    const k2 = P.makeCacheKey({ itemKey: 'ITEM1111', page: 2, mode: 'crop', figureId: '1' });
    const k3 = P.makeCacheKey({ itemKey: 'ITEM1111', page: 3, mode: 'page' });
    const k4 = P.makeCacheKey({ itemKey: 'ITEM1111', page: 4, mode: 'page' });

    assert.strictEqual(cache.set(k1, { dataURI: makeUri(100) }), true);
    assert.strictEqual(cache.set(k2, { dataURI: makeUri(100) }), true);
    assert.strictEqual(cache.set(k3, { dataURI: makeUri(100) }), true);
    // Touch k1 so k2 becomes least-recently-used
    assert.ok(cache.get(k1));
    assert.strictEqual(cache.set(k4, { dataURI: makeUri(100) }), true);
    assert.strictEqual(cache.peek(k2), null, 'LRU evicted k2');
    assert.ok(cache.peek(k1), 'k1 retained after hit');
    assert.strictEqual(cache.stats().evictions, 1);

    // Byte cap eviction
    assert.strictEqual(cache.set('big1', { dataURI: makeUri(600) }), true);
    assert.ok(cache.stats().bytes <= 1000);

    // Invalid / oversized entries are rejected safely
    assert.strictEqual(cache.set('bad1', { dataURI: 'not-a-data-uri' }), false);
    assert.strictEqual(cache.set('huge', { dataURI: makeUri(1200) }), false);

    // In-flight deduplication
    cache.clear();
    let loads = 0;
    let resolveLoad;
    const loader = () => {
      loads++;
      return new Promise(r => { resolveLoad = r; });
    };
    const p1 = cache.getOrLoad(k1, loader);
    const p2 = cache.getOrLoad(k1, loader);
    assert.strictEqual(loads, 1, 'concurrent requests share one loader');
    resolveLoad({ dataURI: makeUri(120), mode: 'page' });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1, r2);
    assert.strictEqual(cache.stats().size, 1);
    assert.strictEqual(cache.stats().inflight, 0);

    // Failure is never cached and releases inflight
    let failCount = 0;
    await assert.rejects(
      cache.getOrLoad('fail-key', async () => {
        failCount++;
        throw new Error('render boom');
      }),
      /render boom/
    );
    assert.strictEqual(cache.peek('fail-key'), null);
    assert.strictEqual(cache.stats().inflight, 0);
    const recovered = await cache.getOrLoad('fail-key', async () => {
      failCount++;
      return { dataURI: makeUri(100) };
    });
    assert.strictEqual(failCount, 2);
    assert.ok(recovered.dataURI);

    // clear() prevents late-resolving promises from polluting cache
    let resolveLate;
    const lateP = cache.getOrLoad('late-key', () => new Promise(r => { resolveLate = r; }));
    cache.clear();
    resolveLate({ dataURI: makeUri(100) });
    await lateP;
    assert.strictEqual(cache.peek('late-key'), null, 'late write after clear() ignored');
    assert.strictEqual(cache.stats().size, 0);
    console.log('  PASS: 5. createPreviewCache LRU, dedupe, error release & clear isolation');
  }

  // 6. classifyLinkClick (Scheme A)
  {
    assert.strictEqual(P.classifyLinkClick({ button: 0 }, true), 'preview');
    assert.strictEqual(P.classifyLinkClick({ button: 0 }, false), 'preview');
    assert.strictEqual(P.classifyLinkClick({ button: 0, metaKey: true }, true), 'open-pdf');
    assert.strictEqual(P.classifyLinkClick({ button: 0, ctrlKey: true }, false), 'open-pdf');
    assert.strictEqual(P.classifyLinkClick({ button: 0, ctrlKey: true }, true), 'open-pdf');
    assert.strictEqual(P.classifyLinkClick({ button: 2 }, true), 'ignore');
    assert.strictEqual(P.classifyLinkClick({ button: 1 }, true), 'ignore');
    assert.strictEqual(P.classifyLinkClick({ button: 0, altKey: true }, true), 'ignore');
    assert.strictEqual(P.classifyLinkClick({ button: 0, shiftKey: true }, true), 'ignore');
    console.log('  PASS: 6. classifyLinkClick (Scheme A)');
  }

  // 6b. computeBubblePlacement (Scheme 3 anchored bubble positioning)
  {
    // Right sidebar scenario -> pops to LEFT of link with right-pointing arrow
    const rightPane = P.computeBubblePlacement({
      anchorRect: { left: 980, top: 260, right: 1060, bottom: 282, width: 80, height: 22 },
      hostWidth: 1360,
      hostHeight: 880,
      bubbleWidth: 460,
      bubbleHeight: 380,
    });
    assert.strictEqual(rightPane.placement, 'left');
    assert.strictEqual(rightPane.arrowSide, 'right');
    assert.ok(rightPane.left + rightPane.width <= 980, 'stays completely left of sidebar link');

    // Center-top link -> pops below with top arrow
    const below = P.computeBubblePlacement({
      anchorRect: { left: 320, top: 140, right: 410, bottom: 162, width: 90, height: 22 },
      hostWidth: 1100,
      hostHeight: 800,
      bubbleWidth: 460,
      bubbleHeight: 360,
    });
    assert.strictEqual(below.placement, 'bottom');
    assert.strictEqual(below.arrowSide, 'top');
    assert.ok(below.top >= 162);

    // Near-bottom link -> flips above with bottom arrow
    const above = P.computeBubblePlacement({
      anchorRect: { left: 320, top: 680, right: 410, bottom: 702, width: 90, height: 22 },
      hostWidth: 1100,
      hostHeight: 800,
      bubbleWidth: 460,
      bubbleHeight: 360,
    });
    assert.strictEqual(above.placement, 'top');
    assert.strictEqual(above.arrowSide, 'bottom');
    assert.ok(above.top + above.height <= 680);

    // No anchor rect -> centered safely inside viewport
    const centered = P.computeBubblePlacement({
      anchorRect: null,
      hostWidth: 800,
      hostHeight: 600,
      bubbleWidth: 460,
      bubbleHeight: 380,
    });
    assert.strictEqual(centered.placement, 'center');
    assert.strictEqual(centered.arrowSide, 'none');
    assert.ok(centered.left >= 12 && centered.top >= 12);
    console.log('  PASS: 6b. computeBubblePlacement (right-pane left pop, top/bottom flip, clamping)');
  }

  // 7. End-to-end bootstrap.js VM integration test (rendering, annotationMode=0, error fallback, editor intercept & teardown)
  {
    const renderCalls = [];
    const openedUris = [];
    const jpegFixture = 'data:image/jpeg;base64,' + 'B'.repeat(700);
    const cropFixture = 'data:image/jpeg;base64,' + 'C'.repeat(700);

    function makeMockElement(tag, ownerDoc) {
      const attrs = new Map();
      const children = [];
      const listeners = new Map();
      const el = {
        nodeType: 1,
        tagName: String(tag).toUpperCase(),
        ownerDocument: ownerDoc,
        parentNode: null,
        parentElement: null,
        children,
        dataset: {},
        style: {
          setProperty(k, v) { this[k] = v; },
        },
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          contains(c) { return this._set.has(c); },
          toggle(c, force) {
            const on = force === undefined ? !this._set.has(c) : Boolean(force);
            if (on) this._set.add(c); else this._set.delete(c);
            return on;
          },
        },
        get id() { return attrs.get('id') || ''; },
        set id(v) { attrs.set('id', String(v)); },
        get className() { return attrs.get('class') || ''; },
        set className(v) { attrs.set('class', String(v)); },
        textContent: '',
        hidden: false,
        disabled: false,
        setAttribute(k, v) { attrs.set(String(k), String(v)); },
        getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
        hasAttribute(k) { return attrs.has(String(k)); },
        removeAttribute(k) { attrs.delete(String(k)); },
        appendChild(child) {
          child.parentNode = el;
          child.parentElement = el;
          children.push(child);
          return child;
        },
        append(...nodes) {
          for (const n of nodes) if (n && typeof n === 'object') el.appendChild(n);
        },
        remove() {
          if (el.parentNode) {
            const idx = el.parentNode.children.indexOf(el);
            if (idx >= 0) el.parentNode.children.splice(idx, 1);
            el.parentNode = null;
            el.parentElement = null;
          }
        },
        contains(target) {
          if (target === el) return true;
          return children.some(c => c.contains && c.contains(target));
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        dispatch(type, ev) {
          for (const fn of [...(listeners.get(type) || [])]) fn(ev);
        },
        focus() { ownerDoc.activeElement = el; },
        querySelector(sel) {
          if (sel.startsWith('#')) return ownerDoc.getElementById(sel.slice(1));
          const all = [];
          const walk = node => {
            for (const c of node.children) {
              all.push(c);
              walk(c);
            }
          };
          walk(el);
          if (sel === 'img.pg-pv-img') return all.find(c => c.tagName === 'IMG' && c.className.includes('pg-pv-img')) || null;
          if (sel === '.pg-pv-btn-pin') return all.find(c => c.className.includes('pg-pv-btn-pin')) || null;
          if (sel === 'code') return all.find(c => c.tagName === 'CODE') || null;
          if (sel === 'strong') return all.find(c => c.tagName === 'STRONG') || null;
          if (sel === ':scope > p') return children.find(c => c.tagName === 'P') || null;
          if (sel === '.primary-editor') return all.find(c => c.className.includes('primary-editor')) || null;
          if (sel.includes('a[href')) return all.find(c => c.tagName === 'A' && c.hasAttribute('href')) || null;
          return null;
        },
        closest(sel) {
          let cur = el;
          while (cur) {
            if (sel === 'a[href]' && cur.tagName === 'A' && cur.hasAttribute('href')) return cur;
            if (sel === 'a' && cur.tagName === 'A') return cur;
            if (sel === 'li' && cur.tagName === 'LI') return cur;
            if (sel === 'p' && cur.tagName === 'P') return cur;
            if (sel === 'table' && cur.tagName === 'TABLE') return cur;
            cur = cur.parentElement;
          }
          return null;
        },
      };
      return el;
    }

    function makeMockDoc(url, hostWin) {
      const docListeners = new Map();
      const doc = {
        URL: url,
        readyState: 'complete',
        activeElement: null,
        defaultView: null,
        createElementNS(_ns, tag) { return makeMockElement(tag, doc); },
        createElement(tag) { return makeMockElement(tag, doc); },
        addEventListener(type, fn, capture) {
          const key = type + ':' + Boolean(capture);
          if (!docListeners.has(key)) docListeners.set(key, new Set());
          docListeners.get(key).add(fn);
        },
        removeEventListener(type, fn, capture) {
          const key = type + ':' + Boolean(capture);
          docListeners.get(key)?.delete(fn);
        },
        listenerCount(type, capture) {
          return (docListeners.get(type + ':' + Boolean(capture)) || new Set()).size;
        },
        dispatchDocEvent(type, capture, ev) {
          const key = type + ':' + Boolean(capture);
          for (const fn of [...(docListeners.get(key) || [])]) fn(ev);
        },
        getElementById(id) {
          const walk = node => {
            if (node.id === id) return node;
            for (const c of node.children || []) {
              const hit = walk(c);
              if (hit) return hit;
            }
            return null;
          };
          return walk(doc.documentElement);
        },
        querySelector(sel) { return doc.documentElement.querySelector(sel); },
      };
      doc.documentElement = makeMockElement('html', doc);
      doc.head = makeMockElement('head', doc);
      doc.body = makeMockElement('body', doc);
      doc.documentElement.append(doc.head, doc.body);
      doc.defaultView = hostWin || {
        closed: false,
        document: doc,
        _listeners: new Map(),
        addEventListener(type, fn, capture) {
          const key = type + ':' + Boolean(capture);
          if (!this._listeners.has(key)) this._listeners.set(key, new Set());
          this._listeners.get(key).add(fn);
        },
        removeEventListener(type, fn, capture) {
          this._listeners.get(type + ':' + Boolean(capture))?.delete(fn);
        },
        matchMedia: () => ({ matches: false }),
      };
      return doc;
    }

    const hostDoc = makeMockDoc('chrome://zotero/content/zoteroPane.xhtml');
    const hostWin = hostDoc.defaultView;

    const fakePdfItem = {
      id: 101,
      key: 'PDFKEY01',
      deleted: false,
      isPDFAttachment: () => true,
      fileExistsAsync: async () => true,
    };
    const missingPdfItem = {
      id: 102,
      key: 'MISS0001',
      deleted: false,
      isPDFAttachment: () => true,
      fileExistsAsync: async () => false,
    };

    let pageModeBehavior = 'crop-success';
    const fakePdfDoc = {
      numPages: 10,
      async getPage(n) {
        return {
          getViewport(args) {
            const s = args?.scale || 1;
            return {
              width: 600 * s,
              height: 800 * s,
              scale: s,
              rotation: 0,
              convertToViewportPoint: (x, y) => [x * s, (800 - y) * s],
            };
          },
          async getTextContent() {
            return {
              items: pageModeBehavior === 'crop-success'
                ? [{ str: 'Fig. 1. Sample plot caption for preview test.', hasEOL: true, height: 10, transform: [1, 0, 0, 1, 60, 200] }]
                : [{ str: 'No matching figure caption on this page.', hasEOL: true, height: 10, transform: [1, 0, 0, 1, 60, 200] }],
            };
          },
          render(opts) {
            renderCalls.push({ page: n, annotationMode: opts.annotationMode, intent: opts.intent, background: opts.background });
            return { promise: Promise.resolve(), cancel() {} };
          },
        };
      },
    };

    const fakeScope = {
      Object,
      document: {
        createElement() {
          const canvas = {
            width: 0,
            height: 0,
            getContext() {
              return {
                getImageData(_x, _y, w, h) {
                  // Draw a dense dark rectangle above caption so figureBox finds a clean artwork band
                  const data = new Uint8ClampedArray(w * h * 4).fill(255);
                  if (pageModeBehavior === 'crop-success') {
                    const yStart = Math.floor(h * 0.45);
                    const yEnd = Math.floor(h * 0.96);
                    const xStart = Math.floor(w * 0.12);
                    const xEnd = Math.floor(w * 0.88);
                    for (let y = yStart; y < yEnd; y++) {
                      for (let x = xStart; x < xEnd; x++) {
                        const i = (y * w + x) * 4;
                        data[i] = 20;
                        data[i + 1] = 30;
                        data[i + 2] = 60;
                      }
                    }
                  }
                  return { data };
                },
              };
            },
            toDataURL(_mime, quality) {
              return quality >= 0.9 ? cropFixture : jpegFixture;
            },
          };
          return canvas;
        },
      },
    };

    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      URL,
      Services: {
        obs: { addObserver() {}, removeObserver() {} },
        wm: { getEnumerator: () => ({ hasMoreElements: () => false }) },
        focus: { activeWindow: hostWin },
      },
      Zotero: {
        isMac: true,
        Libraries: { userLibraryID: 1 },
        Groups: { getLibraryIDFromGroupID: gid => gid + 1000 },
        Items: {
          getByLibraryAndKey: (_libID, key) => {
            if (key === 'PDFKEY01') return fakePdfItem;
            if (key === 'MISS0001') return missingPdfItem;
            return null;
          },
        },
        Reader: {
          _readers: [{
            itemID: 101,
            _isTabClosed: false,
            _internalReader: {
              _primaryView: {
                _iframeWindow: {
                  PDFViewerApplication: { pdfDocument: fakePdfDoc },
                  Object: fakeScope.Object,
                  document: fakeScope.document,
                },
              },
            },
          }],
        },
        Notes: { _editorInstances: [] },
        Promise: { delay: () => Promise.resolve() },
        getMainWindow: () => ({
          ZoteroPane: { loadURI: href => openedUris.push(href) },
        }),
      },
    };
    sandbox.globalThis = sandbox;
    for (const f of ['anchors.js', 'math.js', 'prompts.js', 'parse.js', 'render.js', 'tasks.js', 'pdf-preview.js']) {
      vm.runInNewContext(fs.readFileSync(path.join(rootDir, 'src/lib', f), 'utf8'), sandbox, { filename: f });
    }
    vm.runInNewContext(fs.readFileSync(path.join(rootDir, 'src/bootstrap.js'), 'utf8'), sandbox, { filename: 'src/bootstrap.js' });

    // 7a. Full-page render (equation / table / route) enforces annotationMode=0 & caches
    const parsedPage5 = sandbox.PG_PdfPreview.parseOpenPdfUrl('zotero://open-pdf/library/items/PDFKEY01?page=5');
    const eqRes = await sandbox.renderPdfPreview({
      parsed: parsedPage5,
      context: { kind: 'equation', preferredMode: 'page', figureId: null },
      mode: 'page',
    });
    assert.strictEqual(eqRes.mode, 'page');
    assert.strictEqual(eqRes.annotationMode, 0);
    assert.strictEqual(eqRes.totalPages, 10);
    assert.strictEqual(renderCalls.length, 1);
    assert.strictEqual(renderCalls[0].annotationMode, 0);
    assert.strictEqual(renderCalls[0].intent, 'print');

    // Second hit uses LRU cache (0 new renders)
    const eqRes2 = await sandbox.renderPdfPreview({
      parsed: parsedPage5,
      context: { kind: 'equation', preferredMode: 'page', figureId: null },
      mode: 'page',
    });
    assert.strictEqual(eqRes2.dataURI, eqRes.dataURI);
    assert.strictEqual(renderCalls.length, 1, 'cached full-page render hits LRU');

    // 7b. Figure crop renders high-res crop AND pre-populates full-page cache for instant toggle
    const parsedPage3 = sandbox.PG_PdfPreview.parseOpenPdfUrl('zotero://open-pdf/library/items/PDFKEY01?page=3');
    const cropRes = await sandbox.renderPdfPreview({
      parsed: parsedPage3,
      context: { kind: 'figure', preferredMode: 'crop', figureId: '1' },
      mode: 'crop',
    });
    assert.strictEqual(cropRes.mode, 'crop');
    assert.strictEqual(cropRes.cropAvailable, true);
    assert.strictEqual(cropRes.annotationMode, 0);
    assert.strictEqual(cropRes.dataURI, cropFixture);
    assert.ok(renderCalls.every(c => c.annotationMode === 0), 'every render call enforces annotationMode=0');

    const countBeforeToggle = renderCalls.length;
    const toggledPage3 = await sandbox.renderPdfPreview({
      parsed: parsedPage3,
      context: { kind: 'figure', preferredMode: 'crop', figureId: '1' },
      mode: 'page',
    });
    assert.strictEqual(toggledPage3.mode, 'page');
    assert.strictEqual(toggledPage3.dataURI, jpegFixture);
    assert.strictEqual(renderCalls.length, countBeforeToggle, 'toggling crop -> full page hits pre-populated cache');

    // 7c. Figure crop fallback to full page when no figure box found
    pageModeBehavior = 'no-crop';
    const parsedPage4 = sandbox.PG_PdfPreview.parseOpenPdfUrl('zotero://open-pdf/library/items/PDFKEY01?page=4');
    const fallbackRes = await sandbox.renderPdfPreview({
      parsed: parsedPage4,
      context: { kind: 'figure', preferredMode: 'crop', figureId: '9' },
      mode: 'crop',
    });
    assert.strictEqual(fallbackRes.mode, 'page');
    assert.strictEqual(fallbackRes.fallbackFromCrop, true);
    assert.strictEqual(fallbackRes.cropAvailable, false);
    assert.strictEqual(fallbackRes.dataURI, jpegFixture);

    // 7d. Out-of-bounds page & missing attachment fail cleanly and never pollute cache
    await assert.rejects(
      sandbox.renderPdfPreview({
        parsed: sandbox.PG_PdfPreview.parseOpenPdfUrl('zotero://open-pdf/library/items/PDFKEY01?page=99'),
        context: { kind: 'page', preferredMode: 'page' },
        mode: 'page',
      }),
      /超出该 PDF 总页数/
    );
    await assert.rejects(
      sandbox.renderPdfPreview({
        parsed: sandbox.PG_PdfPreview.parseOpenPdfUrl('zotero://open-pdf/library/items/MISS0001?page=1'),
        context: { kind: 'page', preferredMode: 'page' },
        mode: 'page',
      }),
      /未找到本地 PDF 文件/
    );

    // 7e. Note editor Scheme A click interception (PaperGuide note vs plain user note vs style toggle OFF vs teardown)
    function makeNoteEditorDoc(isPG) {
      const noteWin = {
        closed: false,
        browsingContext: { topChromeWindow: hostWin },
        addEventListener() {},
        removeEventListener() {},
        matchMedia: () => ({ matches: false }),
      };
      const nd = makeMockDoc('resource://zotero/note-editor/editor.html', noteWin);
      noteWin.document = nd;
      const editor = makeMockElement('div', nd);
      editor.className = 'primary-editor';
      editor.textContent = isPG
        ? 'PaperGuide · 论文笔记 · § 研究核心 · 重点图表与公式 PDF 第 5 页'
        : '这是我的普通手写笔记，随便记一下 PDF 第 5 页 的参考。';
      const p = makeMockElement('p', nd);
      const pageLink = makeMockElement('a', nd);
      pageLink.setAttribute('href', 'zotero://open-pdf/library/items/PDFKEY01?page=5');
      pageLink.textContent = 'PDF 第 5 页';
      const frontLink = makeMockElement('a', nd);
      frontLink.setAttribute('href', 'zotero://open-pdf/library/items/PDFKEY01');
      frontLink.textContent = 'PDF';
      p.append(pageLink, frontLink);
      editor.append(p);
      nd.body.append(editor);
      return { doc: nd, editor, pageLink, frontLink };
    }

    const pgNote = makeNoteEditorDoc(true);
    const plainNote = makeNoteEditorDoc(false);
    sandbox.attachNoteEditorDocument(pgNote.doc);
    sandbox.attachNoteEditorDocument(plainNote.doc);

    assert.strictEqual(pgNote.doc.documentElement.getAttribute('data-pg-note'), '1');
    assert.strictEqual(plainNote.doc.documentElement.getAttribute('data-pg-note'), null);

    // Plain user note: left click must NOT be intercepted
    let plainPrevented = false;
    plainNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      target: plainNote.pageLink,
      preventDefault: () => { plainPrevented = true; },
      stopPropagation: () => {},
    });
    assert.strictEqual(plainPrevented, false, 'plain user note link is NEVER intercepted');
    assert.strictEqual(hostDoc.getElementById('pg-pdf-preview-bubble'), null);

    // PaperGuide note: frontmatter link without ?page= must NOT be intercepted
    let frontPrevented = false;
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      target: pgNote.frontLink,
      preventDefault: () => { frontPrevented = true; },
      stopPropagation: () => {},
    });
    assert.strictEqual(frontPrevented, false, 'frontmatter PDF link without ?page= not intercepted');

    // PaperGuide note: right click must NOT be intercepted (allows editing link)
    let rightPrevented = false;
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 2,
      target: pgNote.pageLink,
      preventDefault: () => { rightPrevented = true; },
      stopPropagation: () => {},
    });
    assert.strictEqual(rightPrevented, false, 'right click not intercepted');

    // PaperGuide note: Cmd+Click opens PDF directly without popup
    let cmdPrevented = false;
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      metaKey: true,
      target: pgNote.pageLink,
      preventDefault: () => { cmdPrevented = true; },
      stopPropagation: () => {},
    });
    assert.strictEqual(cmdPrevented, true);
    assert.strictEqual(openedUris.at(-1), 'zotero://open-pdf/library/items/PDFKEY01?page=5');
    assert.strictEqual(hostDoc.getElementById('pg-pdf-preview-bubble'), null);

    // PaperGuide note: plain left click opens floating bubble on hostWin
    let leftPrevented = false;
    pgNote.doc.dispatchDocEvent('mousedown', true, {
      button: 0,
      clientX: 100,
      clientY: 100,
      target: pgNote.pageLink,
      preventDefault: () => { leftPrevented = true; },
      stopPropagation: () => {},
    });
    assert.strictEqual(leftPrevented, true, 'mousedown prevented so ProseMirror link popover does not open');
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      clientX: 100,
      clientY: 100,
      target: pgNote.pageLink,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    const bubble = hostDoc.getElementById('pg-pdf-preview-bubble');
    assert.ok(bubble, 'floating preview bubble mounted on top-level host window');
    assert.strictEqual(bubble.getAttribute('data-pg-source'), 'note-editor');
    assert.strictEqual(bubble.getAttribute('aria-modal'), 'false');

    // Clicking outside inside note closes unpinned bubble
    pgNote.doc.dispatchDocEvent('mousedown', true, {
      button: 0,
      target: pgNote.editor,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    assert.strictEqual(hostDoc.getElementById('pg-pdf-preview-bubble'), null, 'unpinned bubble closes on outside note click');

    // Reopen and pin -> clicking note body keeps bubble open
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      target: pgNote.pageLink,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    const pinnedBubble = hostDoc.getElementById('pg-pdf-preview-bubble');
    assert.ok(pinnedBubble, 'bubble reopened');
    const pinBtn = pinnedBubble.querySelector('.pg-pv-btn-pin');
    assert.ok(pinBtn, 'pin button exists');
    pinBtn.onclick();
    assert.strictEqual(pinBtn.getAttribute('aria-pressed'), 'true', 'pin button toggled on');
    pgNote.doc.dispatchDocEvent('mousedown', true, {
      button: 0,
      target: pgNote.editor,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    assert.ok(hostDoc.getElementById('pg-pdf-preview-bubble'), 'pinned bubble stays open on outside note click');

    // Disabling PG-010 note styling removes data-pg-note & style, yet PG-011 preview stays active
    sandbox.closePdfPreviewPopup(hostWin);
    sandbox.syncAllNoteEditorStyles(false);
    assert.strictEqual(pgNote.doc.documentElement.getAttribute('data-pg-note'), null);
    assert.strictEqual(pgNote.doc.getElementById('pg-note-editor-style'), null);
    pgNote.doc.dispatchDocEvent('click', true, {
      button: 0,
      target: pgNote.pageLink,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    assert.ok(hostDoc.getElementById('pg-pdf-preview-bubble'), 'floating bubble still works when note styling is toggled OFF');

    // Teardown cleanly removes bubble, style, listeners, and clears LRU cache
    sandbox.teardownNoteEditorStyles();
    assert.strictEqual(hostDoc.getElementById('pg-pdf-preview-bubble'), null, 'bubble removed on teardown');
    assert.strictEqual(hostDoc.getElementById('pg-pdf-preview-style'), null, 'popup style removed on teardown');
    assert.strictEqual(pgNote.doc.listenerCount('mousedown', true), 0, 'mousedown listener removed');
    assert.strictEqual(pgNote.doc.listenerCount('click', true), 0, 'click listener removed');
    assert.strictEqual(sandbox.getPdfPreviewCache().stats().size, 0, 'LRU cache cleared on teardown');
    console.log('  PASS: 7. bootstrap.js VM integration (annotationMode=0, crop/page, fallback, Scheme 3 pin/outside-close, zero-collateral, teardown)');
  }

  console.log('All PG-011 pdf-preview tests PASSED!');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
