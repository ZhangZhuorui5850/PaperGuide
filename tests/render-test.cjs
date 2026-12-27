'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Render = require('../src/lib/render.js');
const {
  hands,
  compactHands,
  PAPER_TYPE_LABELS,
  renderTargetLinks,
  renderStructure,
  renderVisualItem,
  renderNoteHTML,
  prepareNoteForZotero
} = Render;

const COMMONMARK_RIGHT_FLANKING_RE = /<strong>[^<]*[：:)\]】〕»”’]<\/strong>[\u4e00-\u9fffA-Za-z0-9]/;

function makeMockEnv(overrides = {}) {
  const fields = Object.assign({
    title: 'Physics-informed neural networks: A deep learning framework for solving forward and inverse problems involving nonlinear partial differential equations',
    abstractNote: 'We introduce physics-informed neural networks — neural networks that are trained to solve supervised learning tasks while respecting any given laws of physics described by general nonlinear partial differential equations.',
    date: '2019-02-01',
    publicationTitle: 'Journal of Computational Physics',
    volume: '378',
    pages: '686-707',
    DOI: '10.1016/j.jcp.2018.10.045',
    url: 'https://www.sciencedirect.com/science/article/pii/S0021999118307125',
    extra: 'JCR: Q1\n影响因子: 4.2'
  }, overrides.fields || {});

  const pdf = overrides.pdf === null ? null : Object.assign({
    id: 201,
    key: 'PDFKEY01',
    isPDFAttachment: () => true,
    getAnnotations: () => [
      { annotationText: 'highlighted text 1', annotationType: 'highlight' },
      { annotationComment: 'sticky note', annotationType: 'note' }
    ]
  }, overrides.pdf || {});

  const topItem = {
    id: 101,
    key: 'ITEMKEY1',
    libraryID: overrides.libraryID ?? 1,
    getField: k => fields[k] ?? '',
    getCreators: () => overrides.creators || [
      { creatorType: 'author', firstName: 'Maziar', lastName: 'Raissi' },
      { creatorType: 'author', firstName: 'Paris', lastName: 'Perdikaris' },
      { creatorType: 'author', firstName: 'George E.', lastName: 'Karniadakis' }
    ],
    getTags: () => overrides.tags || [
      { tag: '/在读', type: 0 },
      { tag: '#PINN', type: 0 },
      { tag: 'Deep learning', type: 1 },
      { tag: 'Partial differential equations', type: 1 }
    ],
    getAttachments: () => (pdf ? [pdf.id] : [])
  };

  const Zotero = {
    Libraries: {
      userLibraryID: 1,
      get: id => ({ groupID: id === 2 ? 9999 : null })
    },
    Items: {
      get: ids => (pdf && ids.includes(pdf.id) ? [pdf] : [])
    },
    ZoteroStyle: overrides.ZoteroStyle
  };

  return { topItem, pdf, Zotero };
}

const VALID_TINY_PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function testFullV2PaperNote() {
  const { topItem, pdf, Zotero } = makeMockEnv();
  const record = {
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    count: 22,
    parts: 1,
    offlineRelayout: true,
    modules: ['图表公式', '译文'],
    quality: '第 19 页文字层较少，已核对图像。',
    result: {
      title: '物理信息神经网络：面向非线性偏微分方程正反问题的深度学习框架',
      abstract: '本文提出物理信息神经网络（PINN），在监督学习任务中直接嵌入一般非线性偏微分方程所描述的物理规律。\n\n作者设计了连续时间与离散时间两类算法，并在多种经典物理基准上验证了其数据效率与精度。',
      paperType: 'numerical',
      focus: '提出利用自动微分将 **PDE 残差** 嵌入损失函数的代理建模框架，统一处理正问题与参数反演问题。',
      mechanism: '先用神经网络近似场变量 u(t,x)，再通过自动微分求偏导并构造物理残差 f(t,x)。\n\n联合观测数据误差与配点残差最小化，在**小样本**条件下仍保持物理一致性。',
      structure: {
        kind: 'table',
        title: '方法四象限对比',
        headers: ['维度', '连续时间', '离散时间'],
        rows: [
          ['时间处理', '连续坐标 (t,x) 配点', '高阶 Runge–Kutta 隐式阶段'],
          ['数据需求', '少量时空观测 + 大量配点', '两时刻快照即可跨大步长']
        ]
      },
      features: [
        '**统一正反问题**：同一框架同时求解场演化与未知物理参数。',
        '**高阶时间离散**：利用隐式 RK 方法避免连续配点在时间维度的爆炸。'
      ],
      terms: [
        { term: 'PINN (Physics-Informed Neural Network)', meaning: '将**控制方程残差**写入损失函数的神经网络。' },
        { term: 'Collocation Points', meaning: '用于强制满足 PDE 残差的时空配点。' }
      ],
      route: [
        {
          label: 'Section 2.1 连续时间模型',
          why: '先看整体损失构造，再对照离散化差异。',
          page: 3,
          verified: true
        },
        {
          label: 'Section 3.2 离散时间算例',
          why: '核对大时间步长下的精度变化。',
          page: 11,
          verified: true
        }
      ],
      visuals: [
        {
          kind: 'equation',
          label: '式 (3)–(4) 连续时间损失函数',
          why: '读法说明与关键数据的合并旧字段',
          reading: 'MSE_u 约束初边值观测，MSE_f 约束配点上的 PDE 残差。',
          numbers: 'N_u = 100 边界点，N_f = 10,000 配点。',
          supports: '支持无网格求解 Burgers 方程。',
          page: 3,
          verified: true,
          targets: [
            { ref: '(3)', page: 3, verified: true },
            { ref: '(4)', page: 3, verified: true }
          ]
        },
        {
          kind: 'equation',
          label: '式 (7)–(10) 离散时间 RK 耦合',
          why: '将隐式 Runge–Kutta 阶段嵌入多输出网络。',
          reading: '网络同时输出 q 个 RK 阶段与下一时刻解。',
          numbers: 'q = 100 阶隐式 RK 可单步跨越 Δt = 0.8。',
          supports: '支持大时间步长稳定推进。',
          page: 5,
          verified: true,
          targets: [
            { ref: '(7)', page: 5, verified: true },
            { ref: '(10)', page: 6, verified: true }
          ]
        },
        {
          kind: 'figure',
          label: 'Fig. 4 Navier–Stokes 涡量与压力场',
          why: '直观展示二维圆柱绕流反演结果。',
          reading: '左侧为速度观测点分布，右侧对比真实与预测压力场。',
          numbers: 'λ_1 相对误差 0.078%，λ_2 相对误差 4.67%。',
          supports: '支持仅凭速度场无监督重构压力场。',
          page: 14,
          verified: true,
          clip: {
            dataURI: VALID_TINY_PNG_URI,
            width: 480,
            height: 220,
            page: 14,
            caption: 'Fig. 4 原文裁片（PDF 第 14 页）'
          }
        },
        {
          kind: 'table',
          label: 'Table A.1 重复编号测试',
          why: '多处匹配时必须标为待核对。',
          page: 18,
          verified: false,
          ambiguous: true
        },
        {
          kind: 'derivation',
          label: '附录推导（缺短引）',
          why: '旧缓存缺少原始短引。',
          page: null,
          verified: false,
          anchorMissing: true
        },
        {
          kind: 'figure',
          label: '未验证但带裁片测试',
          why: '未验证条目不得输出裁片。',
          page: 9,
          verified: false,
          clip: {
            dataURI: VALID_TINY_PNG_URI,
            width: 300,
            height: 150,
            page: 9
          }
        }
      ],
      limits: '- 高维时空域配点计算开销随维度迅速上升\n- 刚性多尺度边界层下优化易陷入局部最优',
      questions: [
        '连续时间与离散时间 PINN 在噪声观测下的鲁棒性差异有多大？',
        '网络深度与宽度对 Burgers 激波陡度捕获的敏感性如何？'
      ]
    }
  };

  const settings = {
    '关键术语': '开启',
    '推荐阅读路线': '开启',
    '重点图表公式': '开启',
    '引导问题': '开启',
    '嵌入关键原图': '开启'
  };

  const html = await renderNoteHTML({ topItem, pdf, review: false, record, settings, Zotero });

  const many = (n, fn) => Array.from({length:n}, (_,i) => fn(i));
  const dense = {...record, result: {...record.result,
    route: many(11, i => ({label:'SectionX'+i+'x', why:'核对章节', verified:true, page:i+1})),
    terms: many(9, i => ({term:'TermX'+i, meaning:'含义'})),
    questions: many(6, i => 'QuestionX'+i),
    visuals: many(8, i => ({kind:i===0?'equation':'figure', label:'EvidenceX'+i, why:i===7?'高噪声失效反例':'解释'}))
  }};
  const show = opts => renderNoteHTML({topItem,pdf,record:dense,settings:opts,Zotero});
  const short = await show({});
  assert.equal(short.match(/SectionX/g).length,5);
  assert.equal(short.match(/TermX/g).length,5);
  assert.equal(short.match(/QuestionX/g).length,2);
  assert.equal(short.match(/EvidenceX/g).length,8);
  assert(short.indexOf('EvidenceX7') < short.indexOf('补充证据'));
  assert(short.indexOf('补充证据') > short.indexOf('局限与边界条件'));
  const all = await show({'导读详略':'完整'});
  assert.equal(all.match(/SectionX/g).length,11);
  assert.equal(all.match(/TermX/g).length,9);
  assert.equal(all.match(/QuestionX/g).length,6);
  assert(!(await show({'重点图表公式':'关闭'})).includes('EvidenceX'));

  const classified = { ...dense, result: {...dense.result,
    mechanism:'分为甲类、乙类、丙类。仍需验证误差。',
    features:['三条路线包括甲类、乙类、丙类。','甲类、乙类、丙类不能直接比较。'],
    structure:{kind:'table',headers:['类别','说明'],rows:[['甲类','A'],['乙类','B'],['丙类','C']]}
  }};
  const survey = await renderNoteHTML({topItem,pdf,review:true,record:classified,settings:{},Zotero});
  assert(!survey.includes('分为甲类') && !survey.includes('三条路线包括'));
  assert(survey.includes('仍需验证误差') && survey.includes('不能直接比较'));
  const tableText = 'Table C.2\n% error in λ 1   % error in λ 2\nNu\nNoise 0% 1% 5% 10% 0% 1% 5% 10%\n2000 0.096 0.039 0.190 0.101 0.469 0.008 6.216 6.391';
  const table = {kind:'table', label:'Table C.2', anchor:'Table C.2', verified:true, page:1,
    numbers:'在 $N_u=2000$ 时，$\\lambda_1$ 误差在 0%–10% 噪声下为 0.096%–0.190%'};
  const checkRow = (text, change={}, count=1) => renderNoteHTML({topItem,pdf,Zotero,record:{
    count,pageTexts:[text],result:{visuals:[{...table,...change}]}
  }});
  const warning = await checkRow(tableText);
  assert(warning.includes('区间冲突') && warning.includes('0.039%') && warning.includes('0.096%'));
  assert(!(await checkRow(tableText,{numbers:table.numbers.replace('0.096','0.039')})).includes('区间冲突'));
  assert(!(await checkRow(tableText,{ambiguous:true})).includes('区间冲突'));
  assert(!(await checkRow(tableText+'\n'+tableText)).includes('区间冲突'));
  assert(!(await checkRow('')).includes('区间冲突'));
  assert((await checkRow(tableText.replace('Noise','Time'))).includes('区间待核对'));
  assert((await checkRow(tableText.replace('0% 1%', '0% 2%'))).includes('区间待核对'));
  assert(!(await checkRow(tableText.replace('0.039','NA'))).includes('区间冲突'));
  assert(!(await checkRow(tableText,{},0)).includes('Table C.2'));
  const whole = tableText + '\n3000 0 . 020 0.040 0.200 0.100 0.469 0.008 6.216 6.391';
  const range = {numbers:'λ1 误差最小 0.039%（Nu=2000,1% 噪声），最大 0.190%（Nu=2000,5% 噪声）'};
  const alert = await checkRow(whole, range);
  assert(alert.includes('区间冲突') && alert.includes('0.020%') && alert.includes('3000'));
  assert(!(await checkRow(whole.replace('0.040','NA'),range)).includes('区间冲突'));
  assert(!(await checkRow(whole,{numbers:'λ1误差在0.020%至0.200%之间'})).includes('待核对'));
  assert((await checkRow(whole,{numbers:'λ1误差在0.020%至0.200%之间（最大出现在Nu=2000,5%噪声）'})).includes('区间冲突'));
  const caption = 'Fig. 1 | Neural network architectures.';
  const sample = {count:2,pageTexts:[caption,'Fig. 2. Predicted solution.'],result:{
    structure:classified.result.structure,
    mechanism:'引入三类偏置：甲类（A）、乙类（B）与丙类（C）。三类可混合。',
    terms:[{term:'乙类（B）',meaning:'保留定义；本文将其与甲类、丙类并列为三条路径。'}],
    route:[{label:'Overview',why:'按甲类、乙类、丙类三条路线比较。'}],
    visuals:[{kind:'figure',label:'Fig. 2',why:'实验'}]}};
  const preview = (record,settings={}) => renderNoteHTML({topItem,pdf,review:true,record,settings,Zotero});
  const condensed = await preview(sample);
  assert.equal(condensed.match(/甲类/g).length,1);
  assert(condensed.includes('可混合') && condensed.includes('保留定义') && condensed.includes('page=1'));
  assert(condensed.includes('图注定位') && !condensed.includes('Predicted solution'));
  assert(!(await preview({...sample,pageTexts:[caption,caption]})).includes('图注定位'));
  assert(!(await preview(sample,{'重点图表公式':'关闭'})).includes('图注定位'));
  assert((await preview(sample,{'导读详略':'完整'})).includes('甲类（A）'));
  const mixedReview = {...classified, result:{...classified.result,
    mechanism:'分为甲类、乙类、丙类。主要局限在样本量。',
    features:['甲类、乙类、丙类并非互斥，可组成混合方法。']}};
  const mixedHtml = await renderNoteHTML({topItem,pdf,review:true,record:mixedReview,settings:{},Zotero});
  assert(!mixedHtml.includes('分为甲类') && mixedHtml.includes('主要局限在样本量') && mixedHtml.includes('并非互斥'));
  const original = await renderNoteHTML({topItem,pdf,review:true,record:mixedReview,settings:{'导读详略':'完整'},Zotero});
  assert(original.includes('分为甲类') && original.includes('并非互斥'));
  const experiments = [...many(6,i=>({kind:'table',verified:true,label:'Table '+i,why:'失效反例'})),
    {kind:'figure',verified:true,label:'Fig. 9',why:'对照实验'}, {kind:'equation',label:'Eq. 2',formula:'x=y'}];
  const expHtml = await renderNoteHTML({topItem,pdf,record:{count:2,result:{visuals:experiments}},Zotero});
  const main = expHtml.split('补充证据')[0];
  assert(main.includes('Fig. 9') && main.includes('Eq. 2') && main.includes('Table 5'));

  const order = ['核心方法与直观理解', '重点图表与公式', '局限与边界条件',
    '相比已有工作的改进', '方法四象限对比', '推荐阅读路线', '关键术语与前置知识',
    '带着问题读原文', 'PaperGuide ·'];
  let previous = 0;
  for (const label of order) {
    assert(html.indexOf(label) > previous, 'Missing or misplaced: ' + label);
    previous = html.indexOf(label);
  }
  assert(!html.includes('论文定位'));
  assert(html.includes('统一处理正问题与参数反演问题'));
  const fallback = await renderNoteHTML({ topItem, pdf, review: false,
    record: {...record, result: {...record.result, mechanism: ''}}, settings, Zotero });
  assert(fallback.includes('论文定位') && fallback.includes('统一处理正问题与参数反演问题'));

  // PaperType badge
  assert(html.includes('数值计算'), 'numerical paperType badge should render');

  // Bold formatting works
  assert(html.includes('<strong>PDE 残差</strong>'), 'focus bolding should render');
  assert(html.includes('<strong>小样本</strong>'), 'mechanism bolding should render');

  // Compound links: same-page (3)–(4) -> page 3; cross-page (7)–(10) -> page 5 and page 6
  assert(html.includes('zotero://open-pdf/library/items/PDFKEY01?page=3">PDF 第 3 页（(3)、(4)）</a>'), 'same-page compound ref should link to page 3 with refs');
  assert(html.includes('式 (7) → <a href="zotero://open-pdf/library/items/PDFKEY01?page=5">PDF 第 5 页</a> · 式 (10) → <a href="zotero://open-pdf/library/items/PDFKEY01?page=6">PDF 第 6 页</a>'), 'cross-page compound ref should link BOTH page 5 and page 6');

  // Ambiguous and missing-anchor items: NO open-pdf link!
  assert(html.includes('待核对（多处匹配）'), 'ambiguous item must say 待核对（多处匹配）');
  assert(!html.includes('?page=18'), 'ambiguous item must NOT emit open-pdf link');
  assert(html.includes('待核对（缺原文短引）'), 'anchorMissing item must say 待核对（缺原文短引）');

  // Structured visuals sub-lines: split by kind (equation vs figure) with colon outside <strong>
  assert(html.includes('<strong>变量与含义</strong>：'), 'equation reading sub-line should render 变量与含义 with colon outside <strong>');
  assert(html.includes('<strong>条件与参数</strong>：'), 'equation numbers sub-line should render 条件与参数 with colon outside <strong>');
  assert(html.includes('<strong>作用与边界</strong>：'), 'equation supports sub-line should render 作用与边界 with colon outside <strong>');
  assert(html.includes('<strong>读法</strong>：'), 'figure reading sub-line should render 读法 with colon outside <strong>');
  assert(html.includes('<strong>关键数据</strong>：'), 'figure numbers sub-line should render 关键数据 with colon outside <strong>');
  assert(html.includes('<strong>结论与边界</strong>：'), 'figure supports sub-line should render 结论与边界 with colon outside <strong>');
  assert(!html.includes('<strong>读法/变量：</strong>') && !html.includes('<strong>支持结论：</strong>'), 'legacy colon-inside-strong labels must be removed');
  assert(!COMMONMARK_RIGHT_FLANKING_RE.test(html), 'full paper HTML must never trigger CommonMark §6.2 right-flanking entity escape');

  // Badge trailing spaces (prevent Zotero/Markdown adhesion) using native Zotero <code> pills
  assert(html.includes('<code>数值计算</code> 提出'), 'paperType badge must use <code> followed by an explicit ASCII space');
  assert(html.includes('<code>公式</code> <a href='), 'equation kindBadge must use <code> followed by an explicit ASCII space');
  assert(html.includes('<code>图</code> <a href='), 'figure kindBadge must use <code> followed by an explicit ASCII space');
  // PG-010: Zotero ProseMirror native editorial structure checks (no fluorescent h1/h2 bg, full-width single-col frontmatter never split 50/50, standalone abstract blockquote, clean paragraph visual items without nested bullet clutter, full-width dictionary terms, NOTE_EDITOR_CSS exported)
  assert(!/<h[12][^>]*background-color/i.test(html), 'h1/h2 must NOT emit background-color that degrades into tight highlighter strips in Zotero');
  assert(!html.includes('data-colwidth="76"'), 'frontmatter table must be single-column full-width so Zotero 10 never splits it 50/50');
  assert(html.includes('</tbody></table><blockquote><p><strong>中文摘要</strong>'), 'abstract must render as standalone editorial blockquote immediately after frontmatter table');
  assert(html.includes('<p><strong>变量与含义</strong>：'), 'structured visual details must render as clean standalone <p> items without nested hollow bullets');
  assert(!html.includes('<ul><li><p><strong>变量与含义</strong>：'), 'structured visual details must not wrap sub-items in nested <ul>');
  assert(typeof Render.NOTE_EDITOR_CSS === 'string' && Render.NOTE_EDITOR_CSS.includes('html[data-pg-note="1"]') && Render.NOTE_EDITOR_CSS.includes('prefers-color-scheme: dark') && Render.NOTE_EDITOR_CSS.includes('math-display'), 'NOTE_EDITOR_CSS must export scoped light/dark Zotero 10 editor theme');

  // Embedded crop appears ONLY for verified visual when 嵌入关键原图=开启
  assert(html.includes('src="' + VALID_TINY_PNG_URI + '"'), 'verified visual with clip should render img');
  assert(html.includes('Fig. 4 原文裁片（PDF 第 14 页）'), 'crop caption should render');
  const imgMatches = html.match(/<img\b/g) || [];
  assert.equal(imgMatches.length, 1, 'unverified visual with clip must NOT render img');

  // When 嵌入关键原图=关闭, NO img rendered at all
  const htmlNoCrop = await renderNoteHTML({
    topItem,
    pdf,
    review: false,
    record,
    settings: Object.assign({}, settings, { '嵌入关键原图': '关闭' }),
    Zotero
  });
  assert(!htmlNoCrop.includes('<img'), 'when 嵌入关键原图=关闭, no img should render');

  // Multi-paragraph translated abstract split into <p> tags
  assert(html.includes('<p>本文提出物理信息神经网络'), 'first paragraph of translated abstract should be in <p>');
  assert(html.includes('<p>作者设计了连续时间与离散时间两类算法'), 'second paragraph of translated abstract should be in <p>');

  // Multi-line limits rendered as <ul>
  assert(html.includes('<h3>局限与边界条件</h3><ul><li><p>高维时空域配点计算开销随维度迅速上升</p></li>'), 'multi-line limits should render as <ul>');

  // Narrow-sidebar typography: overflow-wrap:anywhere ONLY on 直达 cell
  const anywhereCount = (html.match(/overflow-wrap:anywhere/g) || []).length;
  assert.equal(anywhereCount, 1, 'overflow-wrap:anywhere should only be on the link cell');
  assert(html.includes('overflow-wrap:anywhere;"><strong>直达</strong>'), '直达 cell should have overflow-wrap:anywhere');
  assert(html.includes('word-break:normal;overflow-wrap:break-word;'), 'metadata cells should use break-word');

  // Footer notices
  assert(html.includes('离线重排（未联网）'), 'offlineRelayout notice should appear in footer');
  assert(html.includes('模块刷新：图表公式、译文'), 'partial module notice should appear in footer');
  assert(html.includes('页码链接仅表示原文位置匹配，推导与结论请回原文核对'), 'honesty disclaimer should appear in footer');

  // Original abstract preserved at bottom as independent <h2> (sibling of 个人总结, not nested under it)
  assert(html.includes('<h2 style="color:#6b788e;">§ 摘要原文</h2><hr />'), 'original abstract must be promoted to independent <h2>');
  assert(!html.includes('<h3>摘要原文</h3>'), 'original abstract must no longer be <h3>');
  assert(html.indexOf('摘要原文') > html.indexOf('研究核心'), 'original abstract should be at the bottom');

  // Handwritten section checks (default compact vs explicit full)
  assert(!hands[0].includes('<p>　</p>'), 'full paper handwritten section must not have redundant <p>　</p> spacers');
  assert(!hands[1].includes('<p>　</p>'), 'full review handwritten section must not have redundant <p>　</p> spacers');
  assert(!compactHands[0].includes('<p>　</p>'), 'compact paper handwritten section must not have redundant <p>　</p> spacers');
  assert(!compactHands[1].includes('<p>　</p>'), 'compact review handwritten section must not have redundant <p>　</p> spacers');
  assert(!hands[0].includes('PINN') && !hands[0].includes('Burgers'), 'full handwritten section must never contain AI conclusions');
  assert(!compactHands[0].includes('PINN') && !compactHands[0].includes('Burgers'), 'compact handwritten section must never contain AI conclusions');
  assert(html.includes('研究核心</h2>') && html.includes('研究内容</h2>') && html.includes('个人总结</h2>'), 'paper handwritten headings preserved');
  assert(html.includes('一句话定位与问题') && !html.includes('<h3>阅读决策</h3>'), 'default handwritten template must use compactHands');

  const htmlFullHands = await renderNoteHTML({
    topItem,
    pdf,
    review: false,
    record,
    settings: Object.assign({}, settings, { '手写区模板': '完整' }),
    Zotero
  });
  assert(htmlFullHands.includes('<h3>阅读决策</h3>') && htmlFullHands.includes('<h3>数据</h3>'), '手写区模板=完整 must render full hands template');
  const compactH3Count = (compactHands[0].match(/<h3>/g) || []).length;
  const fullH3Count = (hands[0].match(/<h3>/g) || []).length;
  assert(compactH3Count >= 5 && compactH3Count <= 6 && fullH3Count === 15, 'compact paper hands should have 5-6 h3 sections while full has 15');

  // Positional signature matches context signature
  const htmlPos = await renderNoteHTML(topItem, pdf, false, record, settings, Zotero);
  assert.equal(htmlPos, html, 'positional and context call signatures must produce identical HTML');

  // paperType 'general' renders NO badge
  const generalRec = structuredClone(record);
  generalRec.result.paperType = 'general';
  const htmlGeneral = await renderNoteHTML({ topItem, pdf, review: false, record: generalRec, settings, Zotero });
  assert(!htmlGeneral.includes('数值计算'), 'general paperType must not render a badge');
}

function testStructuresAndTargetLinks() {
  // All 3 kinds of renderStructure
  const tableHtml = renderStructure({
    kind: 'table',
    caption: '实验对照',
    headers: ['方法', 'L2 误差'],
    rows: [['PINN', '1.2e-3'], ['FEM', '1.0e-3']]
  });
  assert(tableHtml.includes('实验对照') && tableHtml.includes('<table') && tableHtml.includes('<th') && tableHtml.includes('1.2e-3'));
  assert.equal(PAPER_TYPE_LABELS.empirical, '实验实证');
  assert.equal(PAPER_TYPE_LABELS.survey, '综述');

  const flowCompact = renderStructure({
    kind: 'flow',
    title: '训练流程',
    steps: ['构建网络', '自动微分', '联合优化']
  });
  assert(flowCompact.includes('<blockquote><p>') && flowCompact.includes('→') && flowCompact.includes('自动微分'));

  const flowLong = renderStructure({
    kind: 'flow',
    title: '长步骤流程',
    steps: [
      '第一步：从边界与初始条件采样监督训练数据点，同时在时空域内生成拉丁超立方配点',
      '第二步：利用自动微分计算神经网络输出对时间与空间坐标的高阶导数并构造物理残差'
    ]
  });
  assert(flowLong.includes('<ol>') && flowLong.includes('→'));

  const listHtml = renderStructure({
    kind: 'list',
    title: '关键假设',
    items: ['**光滑性**：解二阶可微', '边界条件精确已知']
  });
  assert(listHtml.includes('<ul>') && listHtml.includes('<strong>光滑性</strong>'));

  // Empty / null structures return ''
  assert.equal(renderStructure(null), '');
  assert.equal(renderStructure({}), '');
  assert.equal(renderStructure({ kind: 'table', title: '空表', headers: ['A'], rows: [] }), '');
  assert.equal(renderStructure({ kind: 'flow', steps: [] }), '');
  assert.equal(renderStructure({ kind: 'list', items: [] }), '');
  assert.equal(renderStructure({ kind: 'unknown', items: ['x'] }), '');

  // renderTargetLinks edge cases
  const pdf = { key: 'ABC12345' };
  const partial = renderTargetLinks({
    targets: [
      { ref: '(7)', page: 5, verified: true },
      { ref: '(8)', page: null, verified: false },
      { ref: '(10)', page: 6, verified: true }
    ]
  }, pdf, 'library', 20);
  assert(partial.includes('?page=5') && partial.includes('(8) 待核对') && partial.includes('?page=6'));

  // Out-of-range page never produces link
  const outOfRange = renderTargetLinks({ page: 99, verified: true }, pdf, 'library', 20);
  assert.equal(outOfRange, '待核对');
  assert(!outOfRange.includes('open-pdf'));

  // Ambiguous even if verified=true accidentally passed -> NO link
  const ambigGuard = renderTargetLinks({ page: 4, verified: true, ambiguous: true }, pdf, 'library', 20);
  assert.equal(ambigGuard, '待核对（多处匹配）');
  assert(!ambigGuard.includes('open-pdf'));

  // Visual deduplication: synthesized why containing reading/numbers/supports should NOT be duplicated
  const dedupHtml = renderVisualItem({
    kind: 'figure',
    label: 'Fig. 1',
    why: '坐标显示时间演化。误差低于 1%。支持方法有效。',
    reading: '坐标显示时间演化',
    numbers: '误差低于 1%',
    supports: '支持方法有效',
    page: 4,
    verified: true
  }, pdf, 'library', 20, { embedCrops: false });
  const occ = dedupHtml.split('坐标显示时间演化').length - 1;
  assert.equal(occ, 1, 'structured sub-lines must not duplicate why');

  // Legacy v1 visual with only why
  const legacyVis = renderVisualItem({
    label: 'Eq. (1)',
    why: '原始控制方程',
    page: 2,
    verified: true
  }, pdf, 'library', 20);
  assert(legacyVis.includes('原始控制方程') && legacyVis.includes('?page=2'));

  // Malicious crop dataURI (SVG / javascript) rejected
  const badCropSvg = renderVisualItem({
    label: 'Fig. 2',
    why: 'desc',
    page: 3,
    verified: true,
    clip: { dataURI: 'data:image/svg+xml;base64,PHNjcmlwdD4=', page: 3 }
  }, pdf, 'library', 20, { embedCrops: true });
  assert(!badCropSvg.includes('<img'), 'SVG data URI must be rejected');
}

async function testLegacyV1Record() {
  const { topItem, pdf, Zotero } = makeMockEnv();
  const v1Record = {
    digest: 'abc123',
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    parts: 1,
    count: 22,
    quality: '',
    result: {
      title: '旧版译名',
      abstract: '旧版摘要译文',
      focus: '旧版定位说明',
      features: ['特点一', '特点二'],
      terms: [{ term: 'PDE', meaning: '偏微分方程' }],
      route: [{ label: '2.1 节', why: '看方法定义', page: 3, verified: true }],
      visuals: [{ label: 'Fig. 1', why: '看图例与趋势', page: 4, verified: true }],
      papers: [],
      questions: ['有哪些局限？'],
      limits: '仅测试了一维和二维问题。'
    }
  };
  const html = await renderNoteHTML(topItem, pdf, false, v1Record, {}, Zotero);
  assert(html.includes('旧版译名'));
  assert(html.includes('旧版定位说明'));
  assert(html.includes('看图例与趋势'));
  assert(html.includes('<h3>局限与边界条件</h3><p>仅测试了一维和二维问题。</p>'), 'single-line limit renders as <p>');
  assert(!html.includes('代表性文献线索'), 'empty papers omitted in paper mode');
}

async function testReviewNoteAndEmptySections() {
  const { topItem, pdf, Zotero } = makeMockEnv({
    fields: {
      title: 'A Survey on Scientific Machine Learning',
      abstractNote: 'This survey reviews scientific machine learning methods.'
    }
  });
  const record = {
    model: 'gpt-4.1',
    provider: 'OpenAI',
    count: 30,
    parts: 2,
    result: {
      title: '科学机器学习综述',
      abstract: '本综述系统回顾科学机器学习方法。',
      paperType: 'review',
      focus: '按物理先验嵌入方式梳理近五年科学机器学习脉络。',
      features: ['将路线分为数据驱动、残差约束与神经算子三类。'],
      terms: [],
      route: [{ label: 'Section 3 Taxonomy', why: '先看分类框架', page: 5, verified: true }],
      visuals: [],
      papers: [
        { label: 'Raissi et al. (2019) [12]', why: 'PINN 代表作，奠定残差损失范式。', page: 8, verified: true }
      ],
      questions: [],
      limits: ''
    }
  };
  const html = await renderNoteHTML({ topItem, pdf, review: true, record, settings: {}, Zotero });
  assert(html.includes('研究范围与领域脉络'));
  assert(html.indexOf('代表性文献线索') < html.indexOf('推荐阅读路线'));
  assert(html.includes('领域框架与分类思路'), 'review features heading');
  assert(html.includes('<h3>代表性文献线索</h3>'), 'review papers section');
  assert(html.includes('zotero://open-pdf/library/items/PDFKEY01?page=8'), 'verified paper ref link');
  assert(html.includes('综述核心</h2>') && html.includes('技术路线与原始证据</h2>'), 'review handwritten headings');
  assert(html.includes('分批阅读后综合'), 'multi-part notice in footer');
  // Empty sections must NOT emit empty headings!
  assert(!html.includes('关键术语与前置知识'), 'empty terms must be omitted');
  assert(!html.includes('重点图表与公式'), 'empty visuals must be omitted');
  assert(!html.includes('局限与边界条件'), 'empty limits must be omitted');
  assert(!html.includes('比较与追读问题'), 'empty questions must be omitted');
  assert(!/<h3>[^<]*<\/h3>\s*(?:<h3>|<h2|<p style="font-size:12px|$)/.test(html), 'no empty <h3> headings');
}

async function testLocalOnlyAndAbstractOnly() {
  const { topItem, pdf, Zotero } = makeMockEnv({
    fields: {
      titleTranslation: '本地已有中文题名',
      abstractTranslation: '本地已有中文摘要'
    }
  });

  // 1. Local-only card (record = null)
  const localHtml = await renderNoteHTML({ topItem, pdf, review: false, record: null, settings: {}, Zotero });
  assert(localHtml.includes('本地已有中文题名'), 'local title translation shown');
  assert(localHtml.includes('本地已有中文摘要'), 'local abstract translation shown');
  assert(localHtml.includes('<blockquote><p><strong>摘要翻译</strong></p>'), 'standalone abstract blockquote preserved');
  assert(localHtml.includes('研究核心</h2>'), 'handwritten section included');
  assert(localHtml.includes('摘要原文</h2>'), 'original abstract preserved');
  assert(!localHtml.includes('AI 阅读导引'), 'local-only card must NOT include AI guide');

  // 2. Abstract-only mode (count = 0)
  const absRecord = {
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    count: 0,
    parts: 0,
    result: {
      title: '仅摘要译名',
      abstract: '仅摘要译文',
      focus: '基于摘要的定位',
      features: ['亮点一'],
      terms: [{ term: 'PINN', meaning: '物理信息神经网络' }],
      // Even if a buggy model returned route/visuals/papers with verified=true, count=0 MUST NOT emit them or page links!
      route: [{ label: 'Fake Section', why: 'should not render', page: 2, verified: true }],
      visuals: [{ label: 'Fake Fig. 1', why: 'should not render', page: 3, verified: true }],
      papers: [{ label: 'Fake Paper', why: 'should not render', page: 4, verified: true }],
      questions: ['摘要中未说明哪些实验细节？'],
      limits: ''
    }
  };
  const absHtml = await renderNoteHTML({ topItem, pdf, review: true, record: absRecord, settings: {}, Zotero });
  assert(absHtml.includes('仅题名和摘要，未读全文'), 'abstract-only footer notice');
  assert(!absHtml.includes('?page='), 'abstract-only mode must NEVER emit PDF page links');
  assert(!absHtml.includes('Fake Section') && !absHtml.includes('Fake Fig. 1') && !absHtml.includes('Fake Paper'), 'abstract-only mode must NEVER emit full-text route/visuals/papers');
}

async function testXSSResistance() {
  const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const { topItem, pdf, Zotero } = makeMockEnv({
    fields: {
      title: 'Safe Title ' + payload,
      abstractNote: 'Abstract ' + payload
    }
  });
  const record = {
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    count: 5,
    parts: 1,
    quality: 'Quality ' + payload,
    result: {
      title: '中文题名 ' + payload,
      abstract: '中文摘要 ' + payload,
      focus: '定位 ' + payload,
      mechanism: '机制 ' + payload,
      structure: {
        kind: 'table',
        title: '表格 ' + payload,
        headers: ['列 ' + payload],
        rows: [['格 ' + payload]]
      },
      features: ['特色 ' + payload],
      terms: [{ term: '术语 ' + payload, meaning: '含义 ' + payload }],
      route: [{ label: '章节 ' + payload, why: '原因 ' + payload, page: 1, verified: true }],
      visuals: [{
        kind: 'figure',
        label: '图 ' + payload,
        reading: '读法 ' + payload,
        numbers: '数据 ' + payload,
        supports: '支持 ' + payload,
        page: 2,
        verified: true,
        clip: {
          dataURI: VALID_TINY_PNG_URI,
          width: '100" onerror="alert(3)',
          height: '100" onload="alert(4)',
          page: 2,
          caption: '裁片 ' + payload
        }
      }],
      limits: '局限 ' + payload,
      questions: ['问题 ' + payload]
    }
  };
  const html = await renderNoteHTML({
    topItem,
    pdf,
    review: false,
    record,
    settings: { '嵌入关键原图': '开启' },
    Zotero
  });

  const tags = html.match(/<[^>]+>/g) || [];
  assert(!tags.some(t => /^<\s*script\b/i.test(t)), 'no raw <script> tag allowed');
  // Strip safely double-quoted attribute values before checking for injected event-handler attributes
  assert(!tags.some(t => /\bon(?:error|load)\s*=/i.test(t.replace(/"[^"]*"/g, '""'))), 'no raw onerror=/onload= attribute in any HTML tag');
  assert(!html.includes('width="100'), 'malicious non-numeric width must be omitted');
  assert(!html.includes('height="100'), 'malicious non-numeric height must be omitted');
  assert(!html.includes('<img src=x'), 'no raw injected <img> allowed');
  assert(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'script payload must be HTML-escaped');
  assert(html.includes('&lt;img src=x onerror=alert(2)&gt;'), 'img payload must be HTML-escaped');

  // Also test XSS in flow & list structures
  const flowXss = renderStructure({ kind: 'flow', title: payload, steps: ['step ' + payload] });
  const listXss = renderStructure({ kind: 'list', title: payload, items: ['item ' + payload] });
  for (const frag of [flowXss, listXss]) {
    const fragTags = frag.match(/<[^>]+>/g) || [];
    assert(!fragTags.some(t => /^<\s*script\b/i.test(t) || /\bon(?:error|load)\s*=/i.test(t.replace(/"[^"]*"/g, '""'))));
    assert(frag.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  }
}

async function testPrepareNoteForZoteroAndMathHook() {
  // Test with mock PG_Math loaded on globalThis
  const origMath = globalThis.PG_Math;
  try {
    globalThis.PG_Math = {
      esc: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      formatInline: s => {
        const escaped = String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        return escaped.replace(/\$([^$]+)\$/g, '<span class="math">$1</span>');
      }
    };

    const { topItem, pdf, Zotero } = makeMockEnv();
    const record = {
      model: 'deepseek-flash',
      provider: 'DeepSeek',
      count: 10,
      result: {
        title: '数学公式测试',
        abstract: '测试方程 $u_t + u u_x = 0$ 的求解。',
        focus: '研究 **Burgers 方程** $u_t + u u_x = \\nu u_{xx}$ 的数值近似。',
        features: ['利用 $a**2 + b**2$ 验证数学节点内星号不被误加粗。'],
        terms: [],
        route: [],
        visuals: [],
        questions: [],
        limits: ''
      }
    };
    const rawHtml = await renderNoteHTML({ topItem, pdf, review: false, record, settings: {}, Zotero });
    assert(rawHtml.includes('<span class="math">u_t + u u_x = \\nu u_{xx}</span>'), 'native math span preserved');
    assert(rawHtml.includes('<strong>Burgers 方程</strong>'), 'bold outside math span works');
    assert(rawHtml.includes('<span class="math">a**2 + b**2</span>'), 'asterisks inside math span must not be altered');

    const wrapped = prepareNoteForZotero(rawHtml);
    assert(wrapped.startsWith('<div data-schema-version="9">'), 'wrapped starts with schema-version=9 div');
    assert(wrapped.endsWith('</div>'), 'wrapped ends with closing div');
    assert(wrapped.includes('<span class="math">u_t + u u_x = 0</span>'), 'math node preserved inside wrapper');

    // Idempotent
    assert.equal(prepareNoteForZotero(wrapped), wrapped, 'prepareNoteForZotero must be idempotent');

    // Sibling divs must still be wrapped
    const sibling = '<div data-schema-version="9">a</div><div>b</div>';
    assert.equal(
      prepareNoteForZotero(sibling),
      '<div data-schema-version="9">' + sibling + '</div>',
      'sibling divs must be wrapped in outer schema-version=9 div'
    );
  } finally {
    if (origMath === undefined) delete globalThis.PG_Math;
    else globalThis.PG_Math = origMath;
  }
}

function testZoteroSubScriptLoading() {
  // Simulate Zotero Services.scriptloader.loadSubScript environment (no module/require)
  const sandbox = {};
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'render.js'), 'utf8');
  vm.runInNewContext(code, sandbox);
  assert(sandbox.PG_Render, 'globalThis.PG_Render must be exported in Zotero loadSubScript env');
  for (const key of ['hands', 'compactHands', 'PAPER_TYPE_LABELS', 'renderTargetLinks', 'renderStructure', 'renderVisualItem', 'renderNoteHTML', 'prepareNoteForZotero']) {
    assert(key in sandbox.PG_Render, 'missing export ' + key);
  }
  assert.equal(PAPER_TYPE_LABELS.numerical, '数值计算');
}

async function testPG004PolishFeatures() {
  const { topItem, pdf, Zotero } = makeMockEnv();

  // 1. Visual formula block: bare LaTeX, $$...$$, \[...\], $...$, ordering, no <p><pre> nesting, malformed downgrade, XSS
  const eqHtml = renderVisualItem({
    kind: 'equation',
    label: '式 (3) 连续时间损失',
    formula: '$$MSE = MSE_u + MSE_f$$',
    reading: '$MSE_u$ 约束观测点，$MSE_f$ 约束配点残差。',
    numbers: '$N_u = 100$，$N_f = 10^4$。',
    supports: '[实验观测]将物理残差耦合进监督损失。',
    page: 3,
    verified: true
  }, pdf, 'library', 22);
  assert(!/<p\b[^>]*>(?:(?!<\/p>).)*<pre class="math">/s.test(eqHtml), 'formula <pre class="math"> must never be nested inside <p>');
  const idxHead = eqHtml.indexOf('式 (3) 连续时间损失');
  const idxPre = eqHtml.indexOf('<pre class="math">');
  const idxBody = eqHtml.indexOf('<strong>变量与含义</strong>：');
  assert(idxHead > 0 && idxPre > idxHead && idxBody > idxPre, 'formula block must appear after title <p> and before body <p>');
  assert(!eqHtml.includes('$$$$'), 'outer $$ delimiters must be stripped before formatting formula');

  const eqBracketHtml = renderVisualItem({
    kind: 'derivation',
    label: '式 (7) RK 阶段',
    formula: '\\[u^{n+c_i} = u^n - \\Delta t \\sum_{j=1}^q a_{ij} \\mathcal{N}[u^{n+c_j}]\\]',
    reading: '离散隐式阶段更新。',
    page: 5,
    verified: true
  }, pdf, 'library', 22);
  assert(eqBracketHtml.includes('<pre class="math">$$u^{n+c_i} = u^n'), '\\[...\\] outer delimiters should be stripped cleanly');
  assert(eqBracketHtml.includes('<strong>变量与含义</strong>：'), 'derivation kind should use equation sub-labels');

  const eqInlineDollarHtml = renderVisualItem({
    kind: 'equation',
    label: '式 (1) 仅公式项',
    formula: '$u_t + \\mathcal{N}[u] = 0$',
    page: 2,
    verified: true
  }, pdf, 'library', 22);
  assert(eqInlineDollarHtml.includes('<pre class="math">$$u_t + \\mathcal{N}[u] = 0$$</pre>'), 'formula-only visual item must render');

  // Malformed formula must safely downgrade without <pre class="math"> and prevent XSS
  const badFormulaHtml = renderVisualItem({
    kind: 'equation',
    label: '畸形公式测试',
    formula: '\\frac{a}{<script>alert(1)</script><img src=x onerror=alert(2)>',
    reading: '应安全降级。',
    page: 4,
    verified: true
  }, pdf, 'library', 22);
  assert(!badFormulaHtml.includes('<pre class="math">'), 'malformed LaTeX formula must downgrade instead of emitting <pre class="math">');
  assert(!badFormulaHtml.includes('<script>') && !badFormulaHtml.includes('<img src=x'), 'XSS in malformed formula must be escaped');
  assert(badFormulaHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'escaped script payload preserved safely');

  const validFormulaXss = renderVisualItem({
    kind: 'equation',
    label: '合法结构含标签字符测试',
    formula: 'x < y <script>alert(9)</script>',
    reading: '测试尖括号转义。',
    page: 4,
    verified: true
  }, pdf, 'library', 22);
  assert(!validFormulaXss.includes('<script>'), 'raw <script> must never appear inside formula block');
  assert(validFormulaXss.includes('&lt;script&gt;alert(9)&lt;/script&gt;'), 'formula block must HTML-escape angle brackets');

  // 2. Evidence badges + CommonMark bold colon & closing-punctuation guard + math-node preservation
  const record = {
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    count: 10,
    parts: 1,
    result: {
      title: '证据徽章与导出安全测试',
      abstract: '测试中文摘要。',
      paperType: 'interdisciplinary',
      focus: '[作者主张]将物理先验融入网络，**核心思路：**通过自动微分约束残差，**Note:**兼顾跨学科建模。',
      mechanism: '**物理信息神经网络（PINN）**提出联合损失；[实验观测]在 1% 噪声下仍稳定；**[AI 推断]**高维场景可能受限；[AI推断]亦兼容无空格写法。',
      features: [
        '数学节点内保留原样：$x_{[作者主张]} + y$ 不应被替换为徽章。',
        '**边界条件：**仅在二维算例验证。'
      ],
      terms: [],
      route: [],
      visuals: [
        {
          kind: 'table',
          label: 'Table 1 误差表',
          reading: '对比不同层数误差。',
          numbers: 'L2 误差 6.7e-4。',
          supports: '[实验观测]加深网络并非单调改进。',
          page: 6,
          verified: true
        }
      ],
      questions: [],
      limits: '[AI 推断]高雷诺数湍流尚未验证。'
    }
  };

  const noteHtml = await renderNoteHTML({ topItem, pdf, review: false, record, settings: {}, Zotero });

  // Soft evidence badges with tortoise-shell brackets and NO <strong> wrapping (dual-mode semi-transparent palette)
  assert(
    noteHtml.includes('<span style="background-color:rgba(217,145,26,0.18);color:#b06d0c;">〔作者主张〕</span>'),
    '[作者主张] must render as soft amber badge'
  );
  assert(
    noteHtml.includes('<span style="background-color:rgba(25,135,84,0.18);color:#1f8a5b;">〔实验观测〕</span>'),
    '[实验观测] must render as soft green badge'
  );
  assert(
    noteHtml.includes('<span style="background-color:rgba(115,85,200,0.18);color:#7055c8;">〔AI 推断〕</span>'),
    '[AI 推断] and [AI推断] must render as soft purple badge'
  );
  assert(!noteHtml.includes('<strong>〔') && !noteHtml.includes('<strong>['), 'evidence badges must never be wrapped in <strong>');
  assert(!noteHtml.includes('[作者主张]将') && !noteHtml.includes('[实验观测]在') && !noteHtml.includes('[AI推断]亦'), 'raw bracket evidence tags in prose must be converted');

  // Bold trailing colon moved outside <strong>
  assert(noteHtml.includes('<strong>核心思路</strong>：通过'), 'full-width colon in **...：** must be moved outside </strong>');
  assert(noteHtml.includes('<strong>Note</strong>:兼顾'), 'ASCII colon in **...:** must be moved outside </strong>');
  assert(noteHtml.includes('<strong>边界条件</strong>：仅在'), 'feature bold colon must be moved outside </strong>');

  // Verify render.js applyBoldSafe independently even when PG_Math does not transform **...**
  const origMath = globalThis.PG_Math;
  try {
    globalThis.PG_Math = {
      esc: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
      formatInline: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    };
    const fallbackVis = renderVisualItem({
      kind: 'figure',
      label: 'Fig. X',
      reading: '**坐标轴：**横轴时间，**Note:**纵轴误差；[作者主张]有效。',
      page: 2,
      verified: true
    }, pdf, 'library', 22);
    assert(fallbackVis.includes('<strong>坐标轴</strong>：横轴时间'), 'applyBoldSafe moves full-width colon outside </strong>');
    assert(fallbackVis.includes('<strong>Note</strong>:纵轴误差'), 'applyBoldSafe moves ASCII colon outside </strong>');
    assert(fallbackVis.includes('〔作者主张〕</span>有效'), 'evidence badge works without full PG_Math');
    assert(!COMMONMARK_RIGHT_FLANKING_RE.test(fallbackVis), 'fallback visual passes CommonMark guard');
  } finally {
    if (origMath === undefined) delete globalThis.PG_Math;
    else globalThis.PG_Math = origMath;
  }

  // Universal CommonMark §6.2 right-flanking guard across the entire rendered HTML
  assert(!COMMONMARK_RIGHT_FLANKING_RE.test(noteHtml), 'entire rendered HTML must pass CommonMark §6.2 right-flanking guard');

  // Review compact vs full hands toggle
  const reviewCompactHtml = await renderNoteHTML({ topItem, pdf, review: true, record, settings: {}, Zotero });
  const reviewFullHtml = await renderNoteHTML({ topItem, pdf, review: true, record, settings: { '手写区模板': '完整' }, Zotero });
  assert(reviewCompactHtml.includes('定位、范围与分类维度') && !reviewCompactHtml.includes('① 路线与代表作'), 'default review note uses compactHands[1]');
  assert(reviewFullHtml.includes('① 路线与代表作') && reviewFullHtml.includes('<h3>我的选题</h3>'), '手写区模板=完整 uses full review hands[1]');
  assert(!COMMONMARK_RIGHT_FLANKING_RE.test(reviewCompactHtml) && !COMMONMARK_RIGHT_FLANKING_RE.test(reviewFullHtml), 'review HTML must pass CommonMark guard');
}

async function testRealMathRenderingInNote() {
  const { topItem, pdf, Zotero } = makeMockEnv();
  const record = {
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    count: 12,
    parts: 1,
    result: {
      title: '物理信息神经网络数学公式渲染验证',
      abstract: '求解方程 $u_t + u u_x = 0$，相对 $L^2$ 误差达 $10^{-3}$，成本仅 $50 且不超过 $5–$10 区间。',
      paperType: 'numerical',
      focus: '研究函数关系 $f(x) = ax + b$ 与场变量 \\(u(t, x)\\) 的数值逼近，避免误伤 foo_bar。',
      mechanism: [
        '通过自动微分构造如下残差方程：',
        '$$',
        '\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = \\nu \\frac{\\partial^2 u}{\\partial x^2}',
        '$$',
        '其中参数 $\\lambda_1$ 控制对流项，并保持 `my_var_name` 与 https://example.com/a_b?x_1=2 不变。',
      ].join('\n'),
      features: [
        '总损失由 $MSE_u$ 与 $MSE_f$ 组成，配点数 $N_f = 10000$。',
        '非法公式 $\\frac{a}{b$ 应安全降级，不破坏笔记结构。',
      ],
      terms: [
        { term: '残差损失 $MSE_f$', meaning: '在配点上评估 \\(f(t, x) = 0\\) 的均方误差。' },
      ],
      route: [
        { label: 'Section 2 控制方程', why: '核对 $u_t + u u_x = 0$ 的边界条件。', page: 2, verified: true },
      ],
      visuals: [
        {
          kind: 'equation',
          label: '式 (3) Burgers 方程',
          reading: '核心控制方程：\\[u_t + u u_x = \\nu u_{xx}\\] 其中 $u$ 为速度场。',
          numbers: '$N_u = 100$，$N_f = 10000$，预算 $100。',
          supports: '支持无网格正反问题求解。',
          page: 3,
          verified: true,
        },
      ],
      questions: ['当 $\\nu \\to 0$ 时解的激波如何演化？'],
      limits: '不含数学特征的 $hello world this is prose$ 与 $纯中文$ 不应被误判为公式。',
    },
  };

  const html = await renderNoteHTML({ topItem, pdf, review: false, record, settings: {}, Zotero });
  const wrapped = prepareNoteForZotero(html);

  // Schema v9 preserved
  assert(wrapped.startsWith('<div data-schema-version="9">'), 'must wrap with data-schema-version="9"');
  assert(wrapped.endsWith('</div>'), 'must close wrapper div');

  // Native inline math nodes emitted for equations, functions, variables, and \(...\)
  assert(wrapped.includes('<span class="math">$u_t + u u_x = 0$</span>'), 'inline equation should be native math node');
  assert(wrapped.includes('<span class="math">$f(x) = ax + b$</span>'), 'inline function should be native math node');
  assert(wrapped.includes('<span class="math">$u(t, x)$</span>'), '\\(...\\) should emit native math node');
  assert(wrapped.includes('<span class="math">$\\mathrm{MSE}_u$</span>'), '$MSE_u$ should emit romanized native math node');
  assert(wrapped.includes('<span class="math">$N_f = 10000$</span>'), '$N_f = 10000$ should emit native math node');
  assert(wrapped.includes('<span class="math">$L^2$</span>'), '$L^2$ should emit native math node');
  assert(wrapped.includes('<span class="math">$\\lambda_1$</span>'), '$\\lambda_1$ should emit native math node');
  assert(wrapped.includes('<span class="math">$u$</span>'), 'single variable $u$ should emit native math node');

  // Native block math nodes emitted for multi-line $$...$$ and \[...\]
  assert(
    wrapped.includes('<pre class="math">$$\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = \\nu \\frac{\\partial^2 u}{\\partial x^2}$$</pre>'),
    'multi-line $$...$$ in mechanism should emit single block math node'
  );
  assert(
    wrapped.includes('<pre class="math">$$u_t + u u_x = \\nu u_{xx}$$</pre>'),
    '\\[...\\] in visual reading should emit block math node'
  );

  // Block math <pre class="math"> must NEVER be illegally nested inside <p>...</p>
  assert(!/<p\b[^>]*>(?:(?!<\/p>).)*<pre class="math">/s.test(wrapped), '<pre class="math"> must not be nested inside <p>');

  // Safety & non-math protections
  assert(wrapped.includes('$5–$10'), 'currency range preserved');
  assert(wrapped.includes('预算 $100'), 'currency amount preserved');
  assert(wrapped.includes('foo_bar') && wrapped.includes('my_var_name'), 'snake_case identifiers preserved');
  assert(wrapped.includes('https://example.com/a_b?x_1=2'), 'URL preserved');
  assert(!wrapped.includes('<span class="math">$hello world this is prose$</span>'), 'English prose must not become math node');
  assert(!wrapped.includes('<span class="math">$纯中文$</span>'), 'Chinese prose must not become math node');
  assert(!wrapped.includes('<span class="math">$\\frac{a}{b$</span>'), 'malformed LaTeX must not become math node');
}

(async () => {
  await testFullV2PaperNote();
  testStructuresAndTargetLinks();
  await testLegacyV1Record();
  await testReviewNoteAndEmptySections();
  await testLocalOnlyAndAbstractOnly();
  await testXSSResistance();
  await testPrepareNoteForZoteroAndMathHook();
  await testRealMathRenderingInNote();
  await testPG004PolishFeatures();
  testZoteroSubScriptLoading();
  console.log('render tests OK');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
