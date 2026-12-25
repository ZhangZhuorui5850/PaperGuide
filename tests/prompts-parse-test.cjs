'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Prompts = require('../src/lib/prompts.js');
const Parse = require('../src/lib/parse.js');

const ROOT = path.resolve(__dirname, '..');

function runTest(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
  } catch (err) {
    console.error('  FAIL:', name);
    throw err;
  }
}

console.log('Running prompts & parse test suite...');

// ---------------------------------------------------------------------------
// 0. Dual-environment loading (Node require + Zotero loadSubScript via vm)
// ---------------------------------------------------------------------------
runTest('loads cleanly in vm sandbox exposing globalThis.PG_Prompts and PG_Parse', () => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/lib/prompts.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/lib/parse.js'), 'utf8'), sandbox);
  assert.equal(sandbox.PG_Prompts.PROMPT_VERSION, 6);
  assert.equal(sandbox.PG_Parse.CACHE_VERSION, 2);
  assert.equal(typeof sandbox.PG_Prompts.config, 'function');
  assert.equal(typeof sandbox.PG_Parse.clean, 'function');
});

// ---------------------------------------------------------------------------
// 1. config(): v2 defaults, v1 backward compat, and validation errors
// ---------------------------------------------------------------------------
const V1_DEFAULTS = `[设置]
服务=OpenAI
模型=gpt-4.1
阅读范围=仅摘要
思考模式=开启
温度=0.45
重点图表公式=关闭
推荐阅读路线=开启
关键术语=开启
引导问题=关闭
本地缓存=关闭

[公共提示词]
旧版公共提示词内容

[翻译提示词]
旧版翻译提示词内容

[论文提示词]
旧版论文提示词内容

[综述提示词]
旧版综述提示词内容

[图表公式与路线]
旧版图表提示词内容
`;

runTest('config() parses v6 defaults for both paper and review modes', () => {
  assert.equal(Prompts.PROMPT_VERSION, 6);
  assert.deepEqual(Prompts.PAPER_TYPES, ['自动', '通用', '理论', '数值计算', '机器学习', '实验实证', '综述', '跨学科']);
  assert.equal(Prompts.providers.DeepSeek, 'https://api.deepseek.com/chat/completions');
  assert.equal(Prompts.providers.OpenAI, 'https://api.openai.com/v1/chat/completions');
  assert.equal(Prompts.providers.Gemini, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');

  const paperCfg = Prompts.config(Prompts.defaults, false);
  assert.doesNotMatch(paperCfg.prompt, /80至150字|3至6个|3至4个|2至4项/);
  assert.equal(paperCfg.provider, 'DeepSeek');
  assert.equal(paperCfg.model, 'deepseek-flash');
  assert.equal(paperCfg.temp, 0.2);
  assert.equal(paperCfg.full, true);
  assert.equal(paperCfg.review, false);
  assert.equal(paperCfg.cache, true);
  assert.equal(paperCfg.paperType, 'auto');
  assert.equal(paperCfg.embedCrops, false);
  assert.equal(paperCfg.handsMode, 'compact');
  assert.equal(paperCfg.settings['手写区模板'], '精简');
  assert.equal(paperCfg.promptVersion, 6);
  assert.match(paperCfg.prompt, /最多5处/);
  assert.match(paperCfg.prompt, /最多2个/);
  assert.equal(Prompts.config(Prompts.defaults.replace('导读详略=精选','导读详略=完整'),false).prompt, paperCfg.prompt);
  assert.throws(() => Prompts.config(Prompts.defaults.replace('导读详略=精选','导读详略=未知'),false));
  assert(Prompts.needsPromptMigration(Prompts.defaults.replace('提示词版本=6','提示词版本=4')));
  assert.equal(paperCfg.historyEnabled, true);
  assert.equal(paperCfg.historyLimit, 30);
  assert.equal(paperCfg.historyRetentionDays, 30);
  assert.equal(paperCfg.settings['任务历史'], '开启');
  assert.equal(paperCfg.settings['历史保留条数'], '30');
  assert.equal(Prompts.DEFAULT_HISTORY_LIMIT, 30);
  assert.equal(Prompts.DEFAULT_HISTORY_RETENTION_DAYS, 30);
  assert.match(paperCfg.prompt, /直观机制/);
  assert.match(paperCfg.prompt, /决定方法成败的关键前提/);
  assert.match(paperCfg.prompt, /作者主张/);
  assert.match(paperCfg.prompt, /标准 LaTeX/);
  assert.match(paperCfg.prompt, /\$\.\.\.\$/);
  assert.match(paperCfg.prompt, /\$\$\.\.\.\$\$/);
  assert.match(paperCfg.prompt, /至少 1 至 2 项 equation 或 derivation/);
  assert.match(paperCfg.prompt, /formula/);
  assert.match(paperCfg.prompt, /支持作者关于/);
  assert.match(paperCfg.prompt, /中文术语（English Term, ABBR）/);
  assert.match(Prompts.safe, /标准 LaTeX/);
  assert.match(Prompts.safe, /严禁输出任何原始 HTML 标签/);
  assert.match(Prompts.shape, /"kind":"equation"/);
  assert.match(Prompts.shape, /"kind":"figure\|table"/);
  assert.match(Prompts.shape, /"formula":/);
  assert.doesNotMatch(paperCfg.prompt, /综述的覆盖范围/);

  // Explicit 手写区模板=完整
  const fullHandsCfg = Prompts.config(Prompts.defaults.replace('手写区模板=精简', '手写区模板=完整'), false);
  assert.equal(fullHandsCfg.handsMode, 'full');
  assert.equal(fullHandsCfg.settings['手写区模板'], '完整');

  const reviewCfg = Prompts.config(Prompts.defaults, true);
  assert.equal(reviewCfg.review, true);
  assert.match(reviewCfg.prompt, /综述的覆盖范围/);
  assert.match(reviewCfg.prompt, /绝不编造|严禁编造/);
});

const V2_021_SETTINGS = `[设置]
提示词版本=2
服务=OpenAI
模型=gpt-4.1
阅读范围=全文图文
论文结构=数值计算
思考模式=关闭
温度=0.3
重点图表公式=开启
推荐阅读路线=开启
关键术语=开启
引导问题=开启
嵌入关键原图=开启
本地缓存=开启

[公共提示词]
用户自定义0.2.1公共提示词

[翻译提示词]
用户自定义0.2.1翻译提示词

[论文提示词]
用户自定义0.2.1论文提示词

[综述提示词]
用户自定义0.2.1综述提示词

[图表公式与路线]
用户自定义0.2.1图表提示词
`;

runTest('config() parses legacy v1 and 0.2.0/0.2.1 settings with safe defaults and preserves custom prompts', () => {
  const cfg = Prompts.config(V1_DEFAULTS, false);
  assert.equal(cfg.provider, 'OpenAI');
  assert.equal(cfg.model, 'gpt-4.1');
  assert.equal(cfg.temp, 0.45);
  assert.equal(cfg.full, false);
  assert.equal(cfg.cache, false);
  assert.equal(cfg.promptVersion, 1);
  assert.equal(cfg.paperType, 'auto');
  assert.equal(cfg.embedCrops, false);
  assert.equal(cfg.handsMode, 'compact');
  assert.equal(cfg.historyEnabled, true);
  assert.equal(cfg.historyLimit, 30);
  assert.equal(cfg.historyRetentionDays, 30);
  assert.equal(cfg.settings['论文结构'], '自动');
  assert.equal(cfg.settings['嵌入关键原图'], '关闭');
  assert.equal(cfg.settings['手写区模板'], '精简');
  assert.equal(cfg.settings['任务历史'], '开启');
  assert.equal(cfg.settings['历史保留条数'], '30');

  // 0.2.0 / 0.2.1 / 0.3.0 v2 settings (without 手写区模板 / 任务历史) parse cleanly without overwriting custom prompts
  const cfg021 = Prompts.config(V2_021_SETTINGS, false);
  assert.equal(cfg021.provider, 'OpenAI');
  assert.equal(cfg021.model, 'gpt-4.1');
  assert.equal(cfg021.paperType, 'numerical');
  assert.equal(cfg021.embedCrops, true);
  assert.equal(cfg021.handsMode, 'compact');
  assert.equal(cfg021.settings['手写区模板'], '精简');
  assert.equal(cfg021.promptVersion, 2);
  assert.equal(cfg021.historyEnabled, true);
  assert.equal(cfg021.historyLimit, 30);
  assert.equal(cfg021.historyRetentionDays, 30);
  assert.equal(cfg021.settings['任务历史'], '开启');
  assert.equal(cfg021.settings['历史保留条数'], '30');
  assert.match(cfg021.prompt, /用户自定义0\.2\.1公共提示词/);
  assert.match(cfg021.prompt, /用户自定义0\.2\.1图表提示词/);
  assert.equal(Prompts.needsPromptMigration(V2_021_SETTINGS), true);

  // Explicit history toggles and boundary limits (1..200)
  const rawClosedMin = Prompts.defaults
    .replace('任务历史=开启', '任务历史=关闭')
    .replace('历史保留条数=30', '历史保留条数=1');
  const cfgMin = Prompts.config(rawClosedMin, false);
  assert.equal(cfgMin.historyEnabled, false);
  assert.equal(cfgMin.historyLimit, 1);

  const rawMax = Prompts.defaults.replace('历史保留条数=30', '历史保留条数=200');
  assert.equal(Prompts.config(rawMax, false).historyLimit, 200);

  const rawCustomDays = Prompts.defaults.replace('历史保留条数=30', '历史保留条数=50\n历史保留天数=14');
  const cfgDays = Prompts.config(rawCustomDays, false);
  assert.equal(cfgDays.historyLimit, 50);
  assert.equal(cfgDays.historyRetentionDays, 14);
});

runTest('config() maps all PAPER_TYPES to internal keys', () => {
  const expected = {
    '自动': 'auto',
    '通用': 'general',
    '理论': 'theory',
    '数值计算': 'numerical',
    '机器学习': 'ml',
    '实验实证': 'empirical',
    '综述': 'survey',
    '跨学科': 'interdisciplinary',
  };
  for (const [label, key] of Object.entries(expected)) {
    const raw = Prompts.defaults.replace('论文结构=自动', '论文结构=' + label);
    assert.equal(Prompts.config(raw, false).paperType, key);
  }
});

runTest('config() rejects invalid provider, model, temp, scope, paperType, and toggles', () => {
  assert.throws(() => Prompts.config(Prompts.defaults.replace('deepseek-flash', ''), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('deepseek-flash', 'gpt-4.1'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('温度=0.2', '温度=2.5'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('温度=0.2', '温度='), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('温度=0.2', '温度=-0.1'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('阅读范围=全文图文', '阅读范围=全网'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('[设置]', '[设置]\n服务=UnknownAI'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('思考模式=关闭', '思考模式=maybe'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('论文结构=自动', '论文结构=玄学'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('嵌入关键原图=关闭', '嵌入关键原图=是'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('手写区模板=精简', '手写区模板=极简'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('提示词版本=6', '提示词版本=abc'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('任务历史=开启', '任务历史=maybe'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('历史保留条数=30', '历史保留条数=0'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('历史保留条数=30', '历史保留条数=201'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('历史保留条数=30', '历史保留条数=-5'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('历史保留条数=30', '历史保留条数=12.5'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('历史保留条数=30', '历史保留条数=abc'), false));
  assert.throws(() => Prompts.config(Prompts.defaults.replace('[翻译提示词]', '[其他分区]'), false));
});

// ---------------------------------------------------------------------------
// 2. needsPromptMigration() & migratePromptDefaults()
// ---------------------------------------------------------------------------
runTest('needsPromptMigration() detects v1/v2 vs v6', () => {
  assert.equal(Prompts.needsPromptMigration(V1_DEFAULTS), true);
  assert.equal(Prompts.needsPromptMigration(V2_021_SETTINGS), true);
  assert.equal(Prompts.needsPromptMigration(Prompts.defaults), false);
  assert.equal(Prompts.needsPromptMigration(Prompts.defaults.replace('提示词版本=6', '提示词版本=1')), true);
  assert.equal(Prompts.needsPromptMigration(Prompts.defaults.replace('提示词版本=6', '提示词版本=2')), true);
  assert.equal(Prompts.needsPromptMigration(Prompts.defaults.replace('提示词版本=6', '提示词版本=3')), true);
  assert.equal(Prompts.needsPromptMigration(''), false);
});

runTest('migratePromptDefaults() upgrades v1 and v2 prompts to v6 while preserving custom user settings & extra sections', () => {
  const mixed = V1_DEFAULTS.replace('旧版论文提示词内容', '# 自定义规则\n  原样保留我的表达')
    .replace('旧版综述提示词内容', '说明范围、文献组织逻辑和研究分支。沿用作者的分类维度，解释路线间差异；没有明确分类时说明实际结构，切勿强加分类。优先推荐分类框架图、路线对比表和开放问题。若正文与参考文献能相互核实，给出2至4篇文中重点讨论的原始研究，注明作者、年份、题名、引用编号、作用和出处页。无法核实就省略。围绕分类标准、可比性、争议和原始证据提出问题。');
  const upgraded = Prompts.migratePromptDefaults(mixed);
  assert.ok(upgraded.includes('# 自定义规则\n  原样保留我的表达'));
  assert.match(Prompts.config(upgraded, true).prompt, /不跨基准排名/);
  const migrated = Prompts.migratePromptDefaults(V1_DEFAULTS);
  assert.equal(Prompts.needsPromptMigration(migrated), false);

  const cfgPaper = Prompts.config(migrated, false);
  const cfgReview = Prompts.config(migrated, true);

  // User settings strictly preserved
  assert.equal(cfgPaper.provider, 'OpenAI');
  assert.equal(cfgPaper.model, 'gpt-4.1');
  assert.equal(cfgPaper.temp, 0.45);
  assert.equal(cfgPaper.full, false);
  assert.equal(cfgPaper.cache, false);
  assert.equal(cfgPaper.settings['思考模式'], '开启');
  assert.equal(cfgPaper.settings['重点图表公式'], '关闭');
  assert.equal(cfgPaper.settings['引导问题'], '关闭');
  assert.equal(cfgPaper.settings['推荐阅读路线'], '开启');

  // Upgraded v6 metadata & defaults
  assert.equal(cfgPaper.promptVersion, 6);
  assert.equal(cfgPaper.paperType, 'auto');
  assert.equal(cfgPaper.embedCrops, false);
  assert.equal(cfgPaper.handsMode, 'compact');
  assert.equal(cfgPaper.settings['手写区模板'], '精简');
  assert.equal(cfgPaper.historyEnabled, true);
  assert.equal(cfgPaper.historyLimit, 30);
  assert.equal(cfgPaper.settings['任务历史'], '开启');
  assert.equal(cfgPaper.settings['历史保留条数'], '30');

  // Unknown text inside a built-in section belongs to the user.
  assert.match(migrated, /旧版公共提示词内容/);
  assert.match(migrated, /旧版翻译提示词内容/);
  assert.match(cfgReview.prompt, /旧版综述提示词内容/);
  assert.equal(Prompts.migratePromptDefaults(migrated), migrated);

  // v2 -> v6 preserves user's custom settings, history config, custom handsMode, and extra custom sections
  const v2WithExtra =
    V2_021_SETTINGS.replace('本地缓存=开启', '本地缓存=开启\n任务历史=关闭\n历史保留条数=80\n手写区模板=完整') +
    '\n[我的学科补充]\n保留自定义分区内容\n';
  const migratedV2 = Prompts.migratePromptDefaults(v2WithExtra);
  assert.equal(Prompts.needsPromptMigration(migratedV2), false);
  const cfgV2 = Prompts.config(migratedV2, false);
  assert.equal(cfgV2.promptVersion, 6);
  assert.equal(cfgV2.provider, 'OpenAI');
  assert.equal(cfgV2.model, 'gpt-4.1');
  assert.equal(cfgV2.paperType, 'numerical');
  assert.equal(cfgV2.embedCrops, true);
  assert.equal(cfgV2.handsMode, 'full');
  assert.equal(cfgV2.historyEnabled, false);
  assert.equal(cfgV2.historyLimit, 80);
  assert.match(migratedV2, /\[我的学科补充\]/);
  assert.match(migratedV2, /保留自定义分区内容/);
});

// ---------------------------------------------------------------------------
// 3. buildInstructions() & buildPartialPrompt()
// ---------------------------------------------------------------------------
runTest('buildInstructions() reflects scope, review, paperType, embedCrops, and disabled toggles', () => {
  const raw = Prompts.defaults
    .replace('论文结构=数值计算', '论文结构=数值计算')
    .replace('论文结构=自动', '论文结构=数值计算')
    .replace('嵌入关键原图=关闭', '嵌入关键原图=开启')
    .replace('引导问题=开启', '引导问题=关闭');
  const cfg = Prompts.config(raw, false);
  const sys = Prompts.buildInstructions(cfg);

  assert.match(sys, /数值计算/);
  assert.match(sys, /bbox/);
  assert.match(sys, /questions/);
  assert.match(sys, /papers 返回空数组/);
  assert.match(sys, /paperType/);
  assert.match(sys, /标准 LaTeX/);
  assert.match(sys, /严禁输出任何原始 HTML 标签/);
});

runTest('buildPartialPrompt() generates targeted system and user prompts for each module', () => {
  const cfg = Prompts.config(Prompts.defaults, false);
  const existing = {
    title: '旧题名',
    route: [{ label: '§3.1 连续时间模型' }],
    visuals: [{ label: 'Fig. 1' }, { label: 'Table A.1' }],
  };

  const t = Prompts.buildPartialPrompt('translation', cfg, existing);
  assert.equal(t.module, 'translation');
  assert.deepEqual(t.targetFields, ['title', 'abstract']);
  assert.match(t.system, /仅重新生成中文题名/);
  assert.match(t.user, /旧题名/);

  const v = Prompts.buildPartialPrompt('visuals', cfg, existing);
  assert.equal(v.module, 'visuals');
  assert.deepEqual(v.targetFields, ['visuals', 'limits']);
  assert.match(v.system, /严禁输出 title/);
  assert.match(v.system, /标准 LaTeX/);
  assert.match(v.system, /"formula":/);
  assert.match(v.system, /至少 1 至 2 项/);
  assert.match(v.system, /禁止用首末列代替极值/);
  assert.match(v.system, /主实验图/);
  assert.match(Prompts.buildInstructions(Prompts.config(Prompts.defaults,true)), /只有表格列出分支名称/);
  assert.match(v.user, /§3\.1 连续时间模型/);

  const g = Prompts.buildPartialPrompt('guide', cfg, existing);
  assert.equal(g.module, 'guide');
  assert.ok(g.targetFields.includes('focus'));
  assert.ok(g.targetFields.includes('mechanism'));
  assert.ok(!g.targetFields.includes('title'));
  assert.ok(!g.targetFields.includes('visuals'));
  assert.match(g.system, /严禁返回 title、abstract 或 visuals/);
  assert.match(g.system, /不得以“这\/该\/其”开头/);
  assert.match(g.user, /Fig\. 1/);

  assert.throws(() => Prompts.buildPartialPrompt('unknown', cfg, existing));
});

// ---------------------------------------------------------------------------
// 4. Backward compatibility with 0.1.1 response-test.cjs cases
// ---------------------------------------------------------------------------
runTest('clean() and normalize() pass all 0.1.1 legacy response-test cases', () => {
  const a = Parse.clean({ result: { 中文题名: '题目', 论文定位: '定位', 关注点: [{ title: '要点', why: '原因' }] } }, []);
  assert.equal(a.features[0], '要点　原因');
  assert.equal(a.title, '题目');
  assert.equal(a.focus, '定位');

  assert.equal(Parse.clean({ features: '关注点' }, []).features[0], '关注点');
  assert.equal(Parse.clean({ title: '题名', abstract: '译文' }, []).abstract, '译文');
  assert.throws(() => Parse.clean({ error: 'no response' }, []));
  assert.equal(Parse.clean({ data: { focus: { text: '定位' }, features: ['甲', '乙'] } }, []).focus, '定位');

  // Security invariant: never trust model-supplied page or verified flag
  const untrusted = Parse.clean(
    { features: [{ label: 'A', description: 'B' }], visuals: [{ label: 'x', why: 'y', page: 5, verified: true }] },
    []
  );
  assert.equal(untrusted.visuals[0].verified, false);
  assert.equal(untrusted.visuals[0].page, null);
});

// ---------------------------------------------------------------------------
// 5. normalize() v2 enriched schema
// ---------------------------------------------------------------------------
runTest('normalize() handles v2 enriched fields: paperType, mechanism, structure, visuals, multi-line limits', () => {
  const v2Raw = {
    paperType: '数值计算',
    title: '物理信息神经网络：求解非线性偏微分方程正反问题的深度学习框架',
    abstract: '本文研究两类核心问题。',
    focus: '用神经网络结合自动微分求解偏微分方程正反问题。',
    mechanism: '用网络近似未知场，将自动微分得到的偏导代入方程作为残差损失。',
    structure: {
      kind: 'table',
      caption: '四类问题矩阵',
      headers: ['任务', '连续时间', '离散时间'],
      rows: [
        ['正问题', '§3.1 Schrödinger', '§3.2 Allen-Cahn'],
        ['反问题', '§4.1 Navier-Stokes', '§4.2 KdV'],
      ],
    },
    features: ['[作者主张] 少量观测即可约束解场', '[实验观测] 附录表 B.8 显示高噪声下误差陡增'],
    terms: [{ term: '物理信息神经网络（Physics-Informed Neural Networks, PINNs）', meaning: '将控制方程嵌入损失函数' }],
    route: [{ page: 2, label: '§2 问题定义', anchor: '2. Problem setup', why: '明确正问题与反问题边界' }],
    visuals: [
      {
        kind: 'figure',
        page: 5,
        label: 'Fig. 1',
        anchor: 'Fig. 1. Top: Predicted solution',
        why: '', // empty why -> should synthesize from reading/numbers/supports
        reading: '上图展示时空预测云图，下图给出三个时刻切片对比',
        numbers: '150 个初边值点，20000 个配点，相对 L2 误差 1.97e-3',
        supports: '支持连续时间 PINN 在无内部标签条件下还原波动场',
        bbox: [100, 150, 900, 620],
      },
      {
        kind: 'equation',
        label: '式 (3)',
        anchor: '(3)',
        why: '定义物理残差',
        reading: 'u(t,x) 为网络预测场，f(t,x) 为 PDE 残差',
        numbers: '要求方程算子显式已知',
        supports: '连接观测拟合与物理约束',
        bbox: null,
      },
    ],
    papers: [],
    questions: ['为什么无标签配点能约束网络梯度？'],
    limits: ['仅针对已知方程结构识别系数', '表 B.8 显示 10% 噪声下误差显著上升'],
  };

  const n = Parse.normalize(v2Raw);
  assert.equal(n.paperType, 'numerical');
  assert.match(n.mechanism, /自动微分/);
  assert.equal(n.structure.kind, 'table');
  assert.equal(n.structure.headers.length, 3);
  assert.equal(n.structure.rows.length, 2);
  assert.equal(n.visuals.length, 2);
  assert.equal(n.visuals[0].kind, 'figure');
  assert.match(n.visuals[0].why, /150 个初边值点/);
  assert.deepEqual(n.visuals[0].bbox, [0.1, 0.15, 0.9, 0.62]);
  assert.equal(n.visuals[0].verified, false);
  assert.equal(n.visuals[0].page, null);
  assert.equal(n.visuals[0].anchor, 'Fig. 1. Top: Predicted solution');
  assert.equal(n.visuals[1].kind, 'equation');
  assert.equal(n.visuals[1].bbox, null);
  assert.equal(n.limits, '仅针对已知方程结构识别系数\n表 B.8 显示 10% 噪声下误差显著上升');
});

runTest('normalizeStructure() supports table, flow, list and rejects invalid/empty structures', () => {
  const flow = Parse.normalizeStructure({
    kind: 'flow',
    caption: '训练流程',
    items: ['采样配点', '自动微分计算残差', '联合最小化损失'],
  });
  assert.equal(flow.kind, 'flow');
  assert.equal(flow.items.length, 3);

  const listStruct = Parse.normalizeStructure({
    kind: 'list',
    title: '核心假设',
    items: ['解具有足够光滑性', '边界条件已知'],
  });
  assert.equal(listStruct.kind, 'list');
  assert.equal(listStruct.caption, '核心假设');
  assert.equal(listStruct.items.length, 2);

  // Numeric cells preserved as strings
  const numTable = Parse.normalizeStructure({
    kind: 'table',
    headers: ['q', 'Error'],
    rows: [[1, 0.38], [16, 0.0011]],
  });
  assert.deepEqual(numTable.rows, [['1', '0.38'], ['16', '0.0011']]);

  // Invalid or empty structures -> null
  assert.equal(Parse.normalizeStructure(null), null);
  assert.equal(Parse.normalizeStructure({}), null);
  assert.equal(Parse.normalizeStructure({ kind: 'table', headers: ['A'], rows: [] }), null);
  assert.equal(Parse.normalizeStructure({ kind: 'flow', items: [] }), null);
  assert.equal(Parse.normalizeStructure({ kind: 'script', items: ['alert(1)'] }), null);
});

// ---------------------------------------------------------------------------
// 6. normalizeBbox()
// ---------------------------------------------------------------------------
runTest('normalizeBbox() handles 0..1 and 0..1000 and rejects invalid boxes', () => {
  assert.deepEqual(Parse.normalizeBbox([0.1, 0.2, 0.85, 0.65]), [0.1, 0.2, 0.85, 0.65]);
  assert.deepEqual(Parse.normalizeBbox([100, 200, 850, 650]), [0.1, 0.2, 0.85, 0.65]);
  assert.deepEqual(Parse.normalizeBbox('[300, 300, 330, 330]'), [0.3, 0.3, 0.33, 0.33]);
  assert.deepEqual(Parse.normalizeBbox([123.456, 200, 800.123, 700]), [0.1235, 0.2, 0.8001, 0.7]);

  // Reject inverted, out-of-bounds, too tiny, full-page, wrong shape
  assert.equal(Parse.normalizeBbox([0.8, 0.2, 0.2, 0.6]), null); // inverted x
  assert.equal(Parse.normalizeBbox([0.1, 0.7, 0.8, 0.2]), null); // inverted y
  assert.equal(Parse.normalizeBbox([-0.1, 0.2, 0.8, 0.6]), null); // negative
  assert.equal(Parse.normalizeBbox([0, 0, 1001, 500]), null); // > 1000
  assert.equal(Parse.normalizeBbox([0.1, 0.2, 0.12, 0.6]), null); // width 0.02 < 0.03
  assert.equal(Parse.normalizeBbox([0.1, 0.2, 0.8, 0.21]), null); // height 0.01 < 0.03
  assert.equal(Parse.normalizeBbox([0, 0, 1, 1]), null); // full page area 1.0 > 0.92
  assert.equal(Parse.normalizeBbox([0, 0, 1000, 1000]), null); // full page in 0..1000
  assert.equal(Parse.normalizeBbox([0.01, 0.01, 0.99, 0.99]), null); // area 0.9604 > 0.92
  assert.equal(Parse.normalizeBbox([0.1, 0.2, 0.5]), null); // length 3
  assert.equal(Parse.normalizeBbox([null, 0.2, 0.5, 0.6]), null);
  assert.equal(Parse.normalizeBbox(null), null);
});

// ---------------------------------------------------------------------------
// 7. dedupeRouteAndVisuals()
// ---------------------------------------------------------------------------
runTest('dedupeRouteAndVisuals() trims overlapping Fig./Table commentary while preserving distinct route guidance', () => {
  const input = {
    route: [
      {
        label: '§3.1 连续时间模型',
        anchor: '3.1. Continuous-time models',
        why: '先读本节理解物理信息残差如何构造，带着无标签配点如何监督网络的问题读式(3)-(4)。',
      },
      {
        label: '图 1 预测结果',
        anchor: 'Fig. 1',
        why: '展示薛定谔方程预测解，使用 150 个初边值点和 20000 个配点，相对 L2 误差为 1.97e-3。',
      },
      {
        label: '表 A.1 配点敏感性',
        anchor: 'Table A.1',
        why: '先看附录核对非单调现象的实验条件。固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。',
      },
      {
        label: '表 A.10 对比',
        anchor: 'Table A.10',
        why: '检查表 A.10 中不同网络深度对收敛速度的影响。',
      },
    ],
    visuals: [
      {
        label: 'Fig. 1',
        anchor: 'Fig. 1. Top: Predicted solution of the Schrodinger equation',
        why: '展示薛定谔方程预测解，使用 150 个初边值点和 20000 个配点，相对 L2 误差为 1.97e-3。',
        reading: '上下两栏展示云图与切片',
        numbers: '150 个初边值点，20000 个配点，误差 1.97e-3',
        supports: '说明连续时间模型可行',
      },
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: '展示配点数量变化下的非单调误差行为',
        reading: '按 Nu 与 Nf 交叉列表',
        numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
        supports: '提示配点增多不必然单调降误差',
      },
    ],
  };

  const out = Parse.dedupeRouteAndVisuals(input);

  // Distinct section route kept completely intact
  assert.equal(out.route[0].why, input.route[0].why);

  // Exact duplicate Fig. 1 shortened to concise cross-reference
  assert.equal(out.route[1].why, '见下方图表公式详析');

  // Partial overlap Table A.1 keeps unique guidance sentence and drops duplicated numbers
  assert.match(out.route[2].why, /先看附录核对非单调现象的实验条件/);
  assert.match(out.route[2].why, /见下方图表公式详析/);
  assert.doesNotMatch(out.route[2].why, /0\.066/);

  // Table A.10 must NOT collide with Table A.1
  assert.equal(out.route[3].why, input.route[3].why);

  // Visuals remain detailed and untouched
  assert.equal(out.visuals.length, 2);
  assert.match(out.visuals[0].why, /1\.97e-3/);
});

// ---------------------------------------------------------------------------
// 8. mergePartialResult() for 'translation', 'visuals', 'guide'
// ---------------------------------------------------------------------------
function mockVerify(r, texts) {
  const check = arr =>
    (Array.isArray(arr) ? arr : []).map(item => {
      const idx = item.anchor ? texts.findIndex(t => t.includes(item.anchor)) : -1;
      return {
        ...item,
        page: idx >= 0 ? idx + 1 : null,
        verified: idx >= 0,
      };
    });
  return {
    ...r,
    route: check(r.route),
    visuals: check(r.visuals),
    papers: check(r.papers),
  };
}

runTest('mergePartialResult() merges translation, visuals, and guide without mutating base or losing fields', () => {
  const texts = ['Page 1 Intro', 'Page 2 §2 Method', 'Page 3 Fig. 2 Results', 'Page 4 Table B.1 Failure'];
  const base = {
    paperType: 'numerical',
    title: '旧中文题名',
    abstract: '旧中文摘要',
    focus: '旧定位',
    mechanism: '旧机制',
    structure: { kind: 'list', caption: '旧结构', headers: [], rows: [], items: ['步骤1'] },
    features: ['旧亮点'],
    terms: [{ term: 'PINN', meaning: '旧术语' }],
    route: [{ label: '§1', anchor: 'Page 1', why: '先看引言', page: 1, verified: true }],
    visuals: [{ kind: 'figure', label: 'Fig. 1', anchor: 'Page 1', why: '旧图', reading: '', numbers: '', supports: '', bbox: null, page: 1, verified: true }],
    papers: [],
    questions: ['旧问题？'],
    limits: '旧局限',
  };
  const baseSnapshot = JSON.stringify(base);

  // 1) translation refresh
  const afterTrans = Parse.mergePartialResult(
    base,
    'translation',
    { title: '新中文题名', abstract: '新中文摘要译文' },
    texts,
    mockVerify
  );
  assert.equal(JSON.stringify(base), baseSnapshot, 'base must not be mutated');
  assert.equal(afterTrans.title, '新中文题名');
  assert.equal(afterTrans.abstract, '新中文摘要译文');
  assert.equal(afterTrans.focus, '旧定位');
  assert.equal(afterTrans.visuals[0].label, 'Fig. 1');
  assert.equal(afterTrans.route[0].page, 1);

  // 2) visuals refresh (verifies new anchors, keeps title/abstract/route/guide intact)
  const afterVisuals = Parse.mergePartialResult(
    afterTrans,
    'visuals',
    {
      visuals: [
        {
          kind: 'figure',
          label: 'Fig. 2',
          anchor: 'Fig. 2 Results',
          why: '展示新结果',
          reading: '看误差曲线',
          numbers: '误差 0.01',
          supports: '支持离散时间收敛',
          bbox: [100, 100, 800, 500],
          page: 99, // spoofed page must be ignored
          verified: true,
        },
        {
          kind: 'table',
          label: 'Table B.1',
          anchor: 'Missing Anchor',
          why: '未命中锚点',
        },
      ],
      limits: '附录表 B.1 显示极端噪声下失效',
    },
    texts,
    mockVerify
  );
  assert.equal(afterVisuals.title, '新中文题名');
  assert.equal(afterVisuals.focus, '旧定位');
  assert.equal(afterVisuals.route[0].label, '§1');
  assert.equal(afterVisuals.visuals.length, 2);
  assert.equal(afterVisuals.visuals[0].page, 3);
  assert.equal(afterVisuals.visuals[0].verified, true);
  assert.deepEqual(afterVisuals.visuals[0].bbox, [0.1, 0.1, 0.8, 0.5]);
  assert.equal(afterVisuals.visuals[1].page, null);
  assert.equal(afterVisuals.visuals[1].verified, false);
  assert.equal(afterVisuals.limits, '附录表 B.1 显示极端噪声下失效');

  // 3) guide refresh (verifies route & papers, preserves title/abstract/visuals)
  const afterGuide = Parse.mergePartialResult(
    afterVisuals,
    'guide',
    {
      paperType: 'ml',
      focus: '新定位',
      mechanism: '新直观机制',
      structure: { kind: 'flow', caption: '流程', items: ['编码', '残差约束', '优化'] },
      features: ['新亮点1', '新亮点2'],
      terms: [{ term: 'AD', meaning: '自动微分' }],
      route: [{ label: '§2 方法', anchor: '§2 Method', why: '重点读损失构造' }],
      papers: [],
      questions: ['新引导问题？'],
      limits: '新局限说明',
    },
    texts,
    mockVerify
  );
  assert.equal(afterGuide.title, '新中文题名');
  assert.equal(afterGuide.abstract, '新中文摘要译文');
  assert.equal(afterGuide.visuals[0].label, 'Fig. 2');
  assert.equal(afterGuide.paperType, 'ml');
  assert.equal(afterGuide.focus, '新定位');
  assert.equal(afterGuide.mechanism, '新直观机制');
  assert.equal(afterGuide.structure.kind, 'flow');
  assert.equal(afterGuide.route[0].page, 2);
  assert.equal(afterGuide.route[0].verified, true);
  assert.equal(afterGuide.limits, '新局限说明');

  // 4) Invalid/empty partial responses MUST throw and never mutate base
  assert.throws(() => Parse.mergePartialResult(base, 'translation', {}, texts, mockVerify));
  assert.throws(() => Parse.mergePartialResult(base, 'visuals', { visuals: [] }, texts, mockVerify));
  assert.throws(() => Parse.mergePartialResult(base, 'guide', { title: 'only title' }, texts, mockVerify));
  assert.throws(() => Parse.mergePartialResult(base, 'bogus', { focus: 'x' }, texts, mockVerify));
  assert.equal(JSON.stringify(base), baseSnapshot, 'base must remain untouched after errors');
});

// ---------------------------------------------------------------------------
// 9. upgradeCacheRecord()
// ---------------------------------------------------------------------------
runTest('upgradeCacheRecord() upgrades v1 cache record safely without mutating or fabricating anchors', () => {
  const v1Record = {
    digest: 'abc123',
    model: 'deepseek-flash',
    provider: 'DeepSeek',
    parts: 1,
    count: 22,
    quality: '',
    fingerprint: 'fp123',
    usage: [59425],
    result: {
      title: '物理信息神经网络',
      abstract: '摘要译文',
      focus: '定位内容',
      features: ['亮点1'],
      terms: [{ term: 'PINN', meaning: '物理信息神经网络' }],
      route: [{ label: '§3.1 连续时间模型', why: '先读本节', page: 3, verified: true }],
      visuals: [{ label: 'Fig. 1', why: '查看预测云图', page: 5, verified: true }],
      papers: [],
      questions: ['问题1？'],
      limits: '旧限制',
    },
  };
  const snapshot = JSON.stringify(v1Record);

  const upgraded = Parse.upgradeCacheRecord(v1Record);
  assert.equal(JSON.stringify(v1Record), snapshot, 'original v1 record must not be mutated');

  assert.equal(upgraded.cacheVersion, 2);
  assert.equal(upgraded.promptVersion, 1);
  assert.equal(upgraded.digest, 'abc123');
  assert.equal(upgraded.result.paperType, 'general');
  assert.equal(upgraded.result.mechanism, '');
  assert.equal(upgraded.result.structure, null);

  // Preserves verified page from trusted local cache, NEVER fabricates missing anchor
  assert.equal(upgraded.result.route[0].page, 3);
  assert.deepEqual(upgraded.result.route[0].pages, [3]);
  assert.equal(upgraded.result.route[0].verified, true);
  assert.equal(upgraded.result.route[0].anchor, '');

  assert.equal(upgraded.result.visuals[0].kind, 'figure');
  assert.equal(upgraded.result.visuals[0].page, 5);
  assert.deepEqual(upgraded.result.visuals[0].pages, [5]);
  assert.equal(upgraded.result.visuals[0].anchor, '');
  assert.equal(upgraded.result.visuals[0].bbox, null);
  assert.equal(upgraded.result.visuals[0].reading, '');

  assert.equal(Parse.upgradeCacheRecord(null), null);

  // Already-v2 record preserves original anchors, multi-page targets, and extra metadata
  const v2Record = {
    cacheVersion: 2,
    promptVersion: 2,
    digest: 'def456',
    result: {
      paperType: 'numerical',
      title: 'T',
      abstract: 'A',
      focus: 'F',
      mechanism: 'M',
      structure: { kind: 'list', caption: 'C', headers: [], rows: [], items: ['item1'] },
      features: ['f1'],
      terms: [],
      route: [{ label: '§3.2', anchor: '3.2. Discrete time', why: '看离散格式', page: 5, pages: [5], verified: true }],
      visuals: [{ kind: 'equation', label: '式 (7)–(10)', anchor: '(7)–(10)', why: 'RK 阶段公式', reading: '变量', numbers: 'q 阶', supports: '大步长', bbox: [0.1, 0.2, 0.8, 0.4], page: 5, pages: [5, 6], verified: true, targets: [{ label: '(7)', page: 5 }, { label: '(10)', page: 6 }] }],
      papers: [],
      questions: [],
      limits: 'L',
    },
  };
  const v2Upgraded = Parse.upgradeCacheRecord(v2Record);
  assert.equal(v2Upgraded.cacheVersion, 2);
  assert.equal(v2Upgraded.result.visuals[0].anchor, '(7)–(10)');
  assert.deepEqual(v2Upgraded.result.visuals[0].pages, [5, 6]);
  assert.equal(v2Upgraded.result.visuals[0].targets.length, 2);
});

runTest('clean() delegates verification to globalThis.PG_Anchors.verify when available', () => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  let called = 0;
  sandbox.PG_Anchors = {
    verify(r, texts) {
      called++;
      return {
        ...r,
        visuals: r.visuals.map(v => ({
          ...v,
          page: texts.includes(v.anchor) ? 1 : null,
          verified: texts.includes(v.anchor),
        })),
      };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/lib/parse.js'), 'utf8'), sandbox);
  const res = sandbox.PG_Parse.clean(
    { focus: '定位', visuals: [{ label: 'Table A.1', anchor: 'Table A.1', why: '核对数据' }] },
    ['Table A.1']
  );
  assert.equal(called, 1);
  assert.equal(res.visuals[0].verified, true);
  assert.equal(res.visuals[0].page, 1);
});

// ---------------------------------------------------------------------------
// 10. validBatch() & missing()
// ---------------------------------------------------------------------------
runTest('validBatch() and missing() preserve 0.1.1 behavior', () => {
  assert.equal(Parse.validBatch([{ page: 1, evidence: 'a' }, { page: 1, evidence: 'b' }], 0, 2), false);
  assert.equal(Parse.validBatch([{ page: 2, evidence: 'b' }, { page: 1, evidence: 'a' }], 0, 2), true);

  assert.deepEqual(Parse.missing({title:'标题', mechanism:'机理'}, {}, false), []);
  const gaps = Parse.missing({ title: '', abstract: '', focus: 'x', features: [], route: [], visuals: [] }, { abstract: 'abs' }, true);
  assert.deepEqual(gaps, ['题名译文', '摘要译文', '阅读路线', '图表公式']);
});

// ---------------------------------------------------------------------------
// 11. PG-004: visuals[].formula, compound paperType, anti-truncation dedupe
// ---------------------------------------------------------------------------
runTest('normalize() extracts visuals[].formula cleanly without colliding with label equation alias', () => {
  const n = Parse.normalize({
    focus: '核心定位',
    visuals: [
      {
        kind: 'equation',
        equation: 'Eq. (3)',
        anchor: '(3)',
        formula: 'f(t, x) := u_t + \\mathcal{N}[u]',
        why: '定义物理信息残差',
        reading: 'u 为网络预测解',
      },
      {
        kind: 'equation',
        label: '式 (4)',
        anchor: '(4)',
        latex: '\\mathrm{MSE} = \\mathrm{MSE}_u + \\mathrm{MSE}_f',
        why: '总损失函数',
      },
      {
        kind: 'figure',
        label: 'Fig. 1',
        anchor: 'Fig. 1',
        why: '预测解云图',
      },
    ],
  });

  assert.equal(n.visuals[0].label, 'Eq. (3)');
  assert.equal(n.visuals[0].formula, 'f(t, x) := u_t + \\mathcal{N}[u]');
  assert.equal(n.visuals[1].label, '式 (4)');
  assert.equal(n.visuals[1].formula, '\\mathrm{MSE} = \\mathrm{MSE}_u + \\mathrm{MSE}_f');
  assert.equal(n.visuals[2].formula, '');

  // Legacy visual without formula gets formula: '' on upgradeCacheRecord
  const upgraded = Parse.upgradeCacheRecord({
    cacheVersion: 2,
    promptVersion: 2,
    result: {
      focus: '定位',
      visuals: [
        { label: 'Fig. 1', anchor: 'Fig. 1', why: '云图', page: 3, verified: true },
        { label: '式 (3)', anchor: '(3)', formula: 'u_t = 0', why: '控制方程', page: 2, verified: true },
      ],
      route: [],
    },
  });
  assert.equal(upgraded.result.visuals[0].formula, '');
  assert.equal(upgraded.result.visuals[1].formula, 'u_t = 0');
});

runTest('normalizePaperType() maps compound interdisciplinary annotations to interdisciplinary', () => {
  assert.equal(Parse.normalizePaperType('numerical + ml'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('数值计算 + 机器学习'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('ml/numerical'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('理论、数值计算'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('ML & PDE'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('numerical|ml'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('跨学科（数值计算 + 机器学习）'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('interdisciplinary (PINN)'), 'interdisciplinary');
  assert.equal(Parse.normalizePaperType('数值计算（偏微分方程）'), 'numerical');
  assert.equal(Parse.normalizePaperType('未知类型'), 'general');
  assert.equal(Parse.normalizePaperType(''), null);
});

runTest('dedupeRouteAndVisuals() prevents dangling half-sentences, protects LaTeX/parens, and stays idempotent', () => {
  // Case A: Raissi 2019 regression — prev sentence (< 0.75 overlap) has reading guide word "核对", next starts with "这有助"
  const raissiGuard = Parse.dedupeRouteAndVisuals({
    route: [
      {
        label: '附录表 A.1',
        anchor: 'Table A.1',
        why: '核对附录表 A.1 中网络结构与配点数量变化下的非单调误差行为。这有助于判断作者“数据高效”主张的适用条件与不确定性。',
      },
    ],
    visuals: [
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: '展示配点数量变化下的非单调误差行为与网络宽度敏感性',
        reading: '按 Nu 与 Nf 交叉列表',
        numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
        supports: '提示配点增多不必然单调降误差',
      },
    ],
  });
  assert.equal(raissiGuard.route[0].why.startsWith('这有助'), false);
  assert.match(raissiGuard.route[0].why, /核对附录表 A\.1/);

  // Case B: High-overlap prev sentence (>= 0.75, no guide word) + dangling lead -> never emits dangling lead
  const highOverlapDangling = Parse.dedupeRouteAndVisuals({
    route: [
      {
        label: '附录表 A.1',
        anchor: 'Table A.1',
        why: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。这有助于判断作者“数据高效”主张的适用条件与不确定性。',
      },
    ],
    visuals: [
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: '展示非单调误差行为',
        numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
      },
    ],
  });
  assert.equal(highOverlapDangling.route[0].why, '见下方图表公式详析');

  // Case C: Dangling sentence followed by a self-contained sentence converges to the self-contained sentence
  const withSelfContained = Parse.dedupeRouteAndVisuals({
    route: [
      {
        label: '附录表 A.1',
        anchor: 'Table A.1',
        why: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。这表明误差并不单调下降。重点检验采样分布与边界条件的影响。',
      },
    ],
    visuals: [
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: '展示非单调误差行为',
        numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
      },
    ],
  });
  assert.equal(withSelfContained.route[0].why, '重点检验采样分布与边界条件的影响（见下方图表公式详析）');

  // Case D: Safe splitting protects LaTeX \; and semicolons inside parentheses
  const safeSplit = Parse.dedupeRouteAndVisuals({
    route: [
      {
        label: '式 (3)',
        anchor: '(3)',
        why: '先看 $f(x; \\theta) = u_t \\; + \\mathcal{N}[u]$ 的结构（含边界条件；详见正文）。固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。',
      },
    ],
    visuals: [
      {
        label: '式 (3)',
        anchor: '(3)',
        why: '定义残差',
        numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
      },
    ],
  });
  assert.equal(
    safeSplit.route[0].why,
    '先看 $f(x; \\theta) = u_t \\; + \\mathcal{N}[u]$ 的结构（含边界条件；详见正文）（见下方图表公式详析）'
  );

  // Case E: Idempotency (never appends suffix twice)
  const twice = Parse.dedupeRouteAndVisuals(safeSplit);
  assert.equal(twice.route[0].why, safeSplit.route[0].why);

  // Case F: upgradeCacheRecord repairs legacy 0.3.0 dangling half-sentence caches
  const legacyBroken = Parse.upgradeCacheRecord({
    cacheVersion: 2,
    promptVersion: 2,
    result: {
      focus: '定位',
      route: [
        {
          label: '表 A.1',
          anchor: 'Table A.1',
          why: '这有助于判断作者“数据高效”主张的适用条件与不确定性（见下方图表公式详析）',
          page: 12,
          verified: true,
        },
      ],
      visuals: [],
    },
  });
  assert.equal(legacyBroken.result.route[0].why, '见下方图表公式详析');

  // Case G: English dangling lead is also guarded
  const enDangling = Parse.dedupeRouteAndVisuals({
    route: [
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: 'Fixed Nu=100, collocation points increase from 2000 to 4000, error rises from 0.066 to 0.27. This helps verify the non-monotonic sensitivity.',
      },
    ],
    visuals: [
      {
        label: 'Table A.1',
        anchor: 'Table A.1',
        why: 'Non-monotonic error behavior',
        numbers: 'Fixed Nu=100, collocation points increase from 2000 to 4000, error rises from 0.066 to 0.27.',
      },
    ],
  });
  assert.equal(enDangling.route[0].why, '见下方图表公式详析');

  // Case H: mergePartialResult('visuals') and ('guide') run dedupeRouteAndVisuals
  const mergedVisuals = Parse.mergePartialResult(
    {
      focus: '定位',
      route: [
        {
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。这有助于判断适用条件。',
          page: 12,
          verified: true,
        },
      ],
      visuals: [],
      papers: [],
    },
    'visuals',
    {
      visuals: [
        {
          kind: 'table',
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '非单调误差行为',
          numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
        },
      ],
    },
    ['Table A.1'],
    mockVerify
  );
  assert.equal(mergedVisuals.route[0].why, '见下方图表公式详析');

  const mergedGuide = Parse.mergePartialResult(
    {
      focus: '旧定位',
      route: [],
      visuals: [
        {
          kind: 'table',
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '非单调误差行为',
          numbers: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27',
          page: 12,
          verified: true,
        },
      ],
      papers: [],
    },
    'guide',
    {
      focus: '新定位',
      route: [
        {
          label: 'Table A.1',
          anchor: 'Table A.1',
          why: '固定 Nu=100，配点从 2000 增至 4000，误差从 0.066 上升到 0.27。这有助于判断适用条件。',
        },
      ],
    },
    ['Table A.1'],
    mockVerify
  );
  assert.equal(mergedGuide.route[0].why, '见下方图表公式详析');
});

console.log('All prompts & parse tests PASSED!');
