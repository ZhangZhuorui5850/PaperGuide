const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const LIB_FILES = [
  'src/lib/anchors.js',
  'src/lib/math.js',
  'src/lib/prompts.js',
  'src/lib/parse.js',
  'src/lib/render.js',
];

const ctx = vm.createContext({ assert, console });
for (const file of LIB_FILES) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}
vm.runInContext(fs.readFileSync('src/bootstrap.js', 'utf8'), ctx, { filename: 'src/bootstrap.js' });

vm.runInContext(`
// --- Original 0.1.1 assertions ---
const a = clean({ result: { 中文题名: '题目', 论文定位: '定位', 关注点: [{ title: '要点', why: '原因' }] } }, []);
assert.equal(a.features[0], '要点　原因');
assert.equal(a.title, '题目');
assert.equal(a.focus, '定位');

assert.equal(clean({ features: '关注点' }, []).features[0], '关注点');
assert.equal(clean({ title: '题名', abstract: '译文' }, []).abstract, '译文');
assert.throws(() => clean({ error: 'no response' }, []));
assert.equal(clean({ data: { focus: { text: '定位' }, features: ['甲', '乙'] } }, []).focus, '定位');
assert.equal(
  clean({ features: [{ label: 'A', description: 'B' }], visuals: [{ label: 'x', why: 'y', page: 5, verified: true }] }, []).visuals[0].verified,
  false
);
assert.equal(
  clean({ features: [{ label: 'A', description: 'B' }], visuals: [{ label: 'x', why: 'y', page: 5, verified: true }] }, []).visuals[0].page,
  null
);

// --- v2 assertions through bootstrap.js clean() ---
const v2Raw = {
  paperType: '数值计算',
  title: '物理信息神经网络',
  abstract: '利用神经网络求解非线性偏微分方程。',
  focus: '将物理控制方程作为软约束融入神经网络训练。',
  mechanism: '通过自动微分计算 PDE 残差，与初边值数据损失 MSE_u 联合优化。',
  structure: {
    kind: 'table',
    caption: '连续与离散时间模型对比',
    headers: ['维度', '连续时间', '离散时间'],
    rows: [
      ['配置点', '时空随机采样', 'Runge-Kutta 节点'],
      ['时间步长', '无需离散', '可取大步长'],
    ],
  },
  features: ['兼顾物理先验与观测数据'],
  terms: [{ term: '物理信息神经网络（PINN）', meaning: '嵌入控制方程残差的深度学习框架' }],
  route: [
    {
      label: '3.2 离散时间模型',
      page: 99,
      verified: true,
      anchor: '3.2. Discrete time models',
      why: '理解隐式 Runge-Kutta 如何在大时间步下保持稳定',
    },
  ],
  visuals: [
    {
      kind: 'equation',
      label: '式 (3)–(4)',
      page: 12,
      verified: true,
      anchor: '(3)–(4)',
      why: 'Burgers 方程与总损失函数',
      reading: '左侧为时间与空间偏导，右侧汇总数据误差 MSE_u 与物理残差 MSE_f',
      numbers: 'N_u = 100, N_f = 10000',
      supports: '展示仅少量初边值点即可重建全场解',
      bbox: [100, 200, 900, 450],
    },
    {
      kind: 'figure',
      label: 'Fig. 1. Schrodinger equation',
      page: 12,
      anchor: 'Fig. 1. Schrodinger equation',
      why: '复值解幅值预测与切片对比',
      reading: '上图为时空热图，下图为三个时刻切片',
      numbers: '相对 L2 误差 1.97e-3',
      supports: '验证周期边界条件下高精度重建',
      bbox: [10, 10, 15, 15], // too tiny -> must normalize to null
    },
  ],
  limits: ['高雷诺数下训练收敛变慢', '附录中对超参数敏感性存在非单调波动'],
};

// Case A: empty texts -> raw anchors preserved, verified forced false, page forced null
const v2NoTexts = clean(v2Raw, []);
assert.equal(v2NoTexts.paperType, 'numerical');
assert.equal(v2NoTexts.mechanism, '通过自动微分计算 PDE 残差，与初边值数据损失 MSE_u 联合优化。');
assert.deepEqual(v2NoTexts.structure, {
  kind: 'table',
  caption: '连续与离散时间模型对比',
  headers: ['维度', '连续时间', '离散时间'],
  rows: [
    ['配置点', '时空随机采样', 'Runge-Kutta 节点'],
    ['时间步长', '无需离散', '可取大步长'],
  ],
  items: [],
});
assert.equal(v2NoTexts.route[0].anchor, '3.2. Discrete time models');
assert.equal(v2NoTexts.route[0].verified, false);
assert.equal(v2NoTexts.route[0].page, null);

assert.equal(v2NoTexts.visuals[0].kind, 'equation');
assert.equal(v2NoTexts.visuals[0].anchor, '(3)–(4)');
assert.equal(v2NoTexts.visuals[0].reading, '左侧为时间与空间偏导，右侧汇总数据误差 MSE_u 与物理残差 MSE_f');
assert.equal(v2NoTexts.visuals[0].numbers, 'N_u = 100, N_f = 10000');
assert.equal(v2NoTexts.visuals[0].supports, '展示仅少量初边值点即可重建全场解');
assert.deepEqual(v2NoTexts.visuals[0].bbox, [0.1, 0.2, 0.9, 0.45]);
assert.equal(v2NoTexts.visuals[0].verified, false);
assert.equal(v2NoTexts.visuals[0].page, null);

assert.equal(v2NoTexts.visuals[1].kind, 'figure');
assert.equal(v2NoTexts.visuals[1].anchor, 'Fig. 1. Schrodinger equation');
assert.equal(v2NoTexts.visuals[1].bbox, null);
assert.equal(v2NoTexts.limits, '高雷诺数下训练收敛变慢\\n附录中对超参数敏感性存在非单调波动');

// Case B: with page texts -> anchors verified & raw anchors still preserved for future offline re-verification
const pages = [
  'Page 1 intro',
  'Fig. 1. Schrodinger equation: predicted solution.',
  'Burgers equation:\\nu_t + u u_x = 0, (3)\\nMSE = MSE_u + MSE_f, (4)',
  '3.2. Discrete time models\\nRunge-Kutta formulation.',
];
const v2Verified = clean(v2Raw, pages);
assert.equal(v2Verified.route[0].anchor, '3.2. Discrete time models');
assert.equal(v2Verified.route[0].verified, true);
assert.equal(v2Verified.route[0].page, 4);
assert.equal(v2Verified.visuals[0].anchor, '(3)–(4)');
assert.equal(v2Verified.visuals[0].verified, true);
assert.equal(v2Verified.visuals[0].page, 3);
assert.equal(v2Verified.visuals[1].anchor, 'Fig. 1. Schrodinger equation');
assert.equal(v2Verified.visuals[1].verified, true);
assert.equal(v2Verified.visuals[1].page, 2);

// Case C: Chinese aliases for mechanism & flow structure
const v2Alias = clean({
  paperType: 'ml',
  focus: '定位',
  直观机制: '中文别名机制说明',
  structure: { kind: 'flow', caption: '训练流程', steps: ['输入', '前向传播', '反传更新'] },
}, []);
assert.equal(v2Alias.paperType, 'ml');
assert.equal(v2Alias.mechanism, '中文别名机制说明');
assert.deepEqual(v2Alias.structure, {
  kind: 'flow',
  caption: '训练流程',
  headers: [],
  rows: [],
  items: ['输入', '前向传播', '反传更新'],
});

console.log('response tests OK');
`, ctx, { filename: 'tests/response-test.cjs' });
