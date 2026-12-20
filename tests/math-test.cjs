'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const math = require('../src/lib/math.js');
const {
  esc,
  formatInline,
  formatMathNode,
  renderReadableMath,
  isComplexLatex,
  normalizeSpacing,
  formatText,
} = math;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
}

test('1. esc escapes all HTML special characters', () => {
  assert.equal(
    esc(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
  );
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
});

test('2. Simple prose variables and scientific notation render as safe sub/sup', () => {
  assert.equal(formatInline('MSE_u + MSE_f'), 'MSE<sub>u</sub> + MSE<sub>f</sub>');
  assert.equal(formatInline('N_f = 10000'), 'N<sub>f</sub> = 10000');
  assert.equal(formatInline('λ_1 和 λ_2'), 'λ<sub>1</sub> 和 λ<sub>2</sub>');
  assert.equal(formatInline('L^2 误差为 10^{-3}'), 'L<sup>2</sup> 误差为 10<sup>−3</sup>');
  assert.equal(formatInline('u_{xx} 与 u_t'), 'u<sub>xx</sub> 与 u<sub>t</sub>');
  assert.equal(formatInline('误差 1.97x10^-3'), '误差 1.97×10<sup>−3</sup>');
  assert.equal(formatInline('误差 1.97×10^-3'), '误差 1.97×10<sup>−3</sup>');
  assert.equal(formatInline('参数 \\lambda 与 \\Delta t'), '参数 λ 与 Δt');
});

test('3. Valid inline $...$ expressions emit native KaTeX math nodes (and allowMathNodes:false degrades cleanly)', () => {
  assert.equal(formatInline('$N_u$'), '<span class="math">$N_u$</span>');
  assert.equal(formatInline('$N_f$'), '<span class="math">$N_f$</span>');
  assert.equal(formatInline('$MSE_u$'), '<span class="math">$MSE_u$</span>');
  assert.equal(formatInline('$L^2$'), '<span class="math">$L^2$</span>');
  assert.equal(formatInline('$\\lambda_1$'), '<span class="math">$\\lambda_1$</span>');
  assert.equal(formatInline('$10^{-3}$'), '<span class="math">$10^{-3}$</span>');
  assert.equal(formatInline('$\\Delta t$'), '<span class="math">$\\Delta t$</span>');
  assert.equal(formatInline('$x$'), '<span class="math">$x$</span>');
  assert.equal(formatInline('$u(t, x)$'), '<span class="math">$u(t, x)$</span>');
  assert.equal(formatInline('$u_t + u u_x = 0$'), '<span class="math">$u_t + u u_x = 0$</span>');
  assert.equal(formatInline('$f(x) = ax + b$'), '<span class="math">$f(x) = ax + b$</span>');
  assert.equal(formatInline('$x = 1$'), '<span class="math">$x = 1$</span>');
  assert.equal(formatInline('$a + b$'), '<span class="math">$a + b$</span>');

  // allowMathNodes: false preserves readable HTML fallback
  assert.equal(formatInline('$N_u$', { allowMathNodes: false }), 'N<sub>u</sub>');
  assert.equal(formatInline('$L^2$', { allowMathNodes: false }), 'L<sup>2</sup>');
  assert.equal(formatInline('$\\lambda_1$', { allowMathNodes: false }), 'λ<sub>1</sub>');
  assert.equal(formatInline('$10^{-3}$', { allowMathNodes: false }), '10<sup>−3</sup>');
  assert.equal(formatInline('$\\Delta t$', { allowMathNodes: false }), 'Δt');

  // isComplexLatex remains backward-compatible
  assert.equal(isComplexLatex('N_u'), false);
  assert.equal(isComplexLatex('L^2'), false);
  assert.equal(isComplexLatex('\\lambda_1'), false);
  assert.equal(isComplexLatex('10^{-3}'), false);
  assert.equal(isComplexLatex('\\Delta t'), false);
});

test('3b. Standard LaTeX \\(...\\) and \\[...\\] delimiters render as native math nodes', () => {
  assert.equal(formatInline('\\(u_t + u u_x = 0\\)'), '<span class="math">$u_t + u u_x = 0$</span>');
  assert.equal(formatInline('\\( u(t, x) \\)'), '<span class="math">$u(t, x)$</span>');
  assert.equal(
    formatInline('控制方程\\(f(x) = ax + b\\)所示'),
    '控制方程 <span class="math">$f(x) = ax + b$</span> 所示'
  );
  assert.equal(
    formatInline('\\[\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = 0\\]'),
    '<pre class="math">$$\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = 0$$</pre>'
  );

  // allowMathNodes: false degrades \(...\) and \[...\] cleanly
  const inlineFallback = formatInline('\\(\\lambda_1 + \\lambda_2\\)', { allowMathNodes: false });
  assert.equal(inlineFallback.includes('<span class="math">'), false);
  assert.equal(inlineFallback, 'λ<sub>1</sub> + λ<sub>2</sub>');

  const blockFallback = formatInline('\\[\\frac{a}{b}\\]', { allowMathNodes: false });
  assert.equal(blockFallback.includes('<pre class="math">'), false);
  assert.equal(blockFallback, 'a/b');
});

test('4. Snake_case identifiers and URLs are NOT mangled', () => {
  assert.equal(formatInline('response_format'), 'response_format');
  assert.equal(formatInline('data_schema_version'), 'data_schema_version');
  assert.equal(formatInline('my_long_var_name'), 'my_long_var_name');
  assert.equal(formatInline('foo_bar_baz'), 'foo_bar_baz');
  assert.equal(formatInline('a_b_c'), 'a_b_c');
  assert.equal(
    formatInline('参考 https://example.com/a_b?x_1=2&y_2=3 查看'),
    '参考 https://example.com/a_b?x_1=2&amp;y_2=3 查看'
  );
});

test('5. Complex LaTeX emits Zotero 10 native KaTeX math nodes', () => {
  const pde = '\\frac{\\partial u}{\\partial t} + u \\frac{\\partial u}{\\partial x} = 0';
  assert.equal(isComplexLatex(pde), true);
  assert.equal(isComplexLatex('\\sum_{i=1}^N |u_i|^2'), true);
  assert.equal(isComplexLatex('\\mathcal{N}[u]'), true);
  assert.equal(isComplexLatex('x_i^2'), true);

  const inlineOut = formatInline(`控制方程为$${pde}$所示`);
  assert.equal(
    inlineOut,
    `控制方程为 <span class="math">$${pde}$</span> 所示`
  );

  const blockOut = formatInline(`$$${pde}$$`);
  assert.equal(blockOut, `<pre class="math">$$${pde}$$</pre>`);

  // allowMathNodes: false falls back cleanly without math node tags
  const noNodeOut = formatInline(`$${pde}$`, { allowMathNodes: false });
  assert.equal(noNodeOut.includes('<span class="math">'), false);
  assert.equal(noNodeOut.includes('∂'), true);
});

test('6. Malformed/unbalanced LaTeX falls back cleanly without broken math nodes', () => {
  const brokenInline = formatInline('$\\frac{a}{b$');
  assert.equal(brokenInline.includes('<span class="math">'), false);
  assert.equal(brokenInline.includes('<pre class="math">'), false);
  assert.equal(brokenInline.includes('frac'), true);

  const brokenNode = formatMathNode('\\frac{a}{b', false);
  assert.equal(brokenNode.includes('<span class="math">'), false);

  const brokenBlock = formatMathNode('\\begin{align} x = 1', true);
  assert.equal(brokenBlock.includes('<pre class="math">'), false);

  const tooLong = formatMathNode('x + '.repeat(200), false);
  assert.equal(tooLong.includes('<span class="math">'), false);

  const ctrlChar = formatMathNode('\\frac{a}{b}\x00', false);
  assert.equal(ctrlChar.includes('<span class="math">'), false);

  const unbalancedLeft = formatInline('$\\left( x + 1$');
  assert.equal(unbalancedLeft.includes('<span class="math">'), false);

  const brokenParenInline = formatInline('\\(\\frac{a}{b\\)');
  assert.equal(brokenParenInline.includes('<span class="math">'), false);

  const nestedDollarBlock = formatInline('\\[$x$\\]');
  assert.equal(nestedDollarBlock.includes('<pre class="math">'), false);

  // Exported renderReadableMath provides safe readable fallback directly
  assert.equal(renderReadableMath('\\frac{a}{b}'), 'a/b');
  assert.equal(renderReadableMath('\\lambda_1 + 10^{-3}'), 'λ<sub>1</sub> + 10<sup>−3</sup>');
  assert.equal(renderReadableMath('<script>1</script>').includes('<script>'), false);
});

test('7. Zero XSS across prose, bold, inline math, and block math', () => {
  const xss1 = formatInline('<script>alert(1)</script>');
  assert.equal(xss1.includes('<script>'), false);
  assert.equal(xss1, '&lt;script&gt;alert(1)&lt;/script&gt;');

  const xss2 = formatInline('<img src=x onerror=alert(1)>');
  assert.equal(xss2.includes('<img'), false);
  assert.equal(xss2, '&lt;img src=x onerror=alert(1)&gt;');

  const xss3 = formatInline('**<b>bad</b>**');
  assert.equal(xss3, '<strong>&lt;b&gt;bad&lt;/b&gt;</strong>');
  assert.equal(xss3.includes('<b>'), false);

  const xss4 = formatInline('$<img onerror=1>$');
  assert.equal(xss4.includes('<img'), false);
  assert.equal(xss4.includes('&lt;img'), true);

  const xss5 = formatInline('$$\\frac{<script>1</script>}{2}$$');
  assert.equal(xss5.includes('<script>'), false);
  assert.equal(xss5, '<pre class="math">$$\\frac{&lt;script&gt;1&lt;/script&gt;}{2}$$</pre>');

  const xss6 = formatInline('\\(<img src=x onerror=alert(1)>\\)');
  assert.equal(xss6.includes('<img'), false);
  assert.equal(xss6.includes('&lt;img'), true);

  const xss7 = formatInline('\\[\\frac{<script>1</script>}{2}\\]');
  assert.equal(xss7.includes('<script>'), false);
  assert.equal(xss7, '<pre class="math">$$\\frac{&lt;script&gt;1&lt;/script&gt;}{2}$$</pre>');
});

test('8. CJK-Latin spacing works gently without breaking HTML tags or existing spaces', () => {
  assert.equal(normalizeSpacing('图1'), '图 1');
  assert.equal(normalizeSpacing('式(3)'), '式 (3)');
  assert.equal(normalizeSpacing('相对L²误差'), '相对 L² 误差');
  assert.equal(normalizeSpacing('图 1 和 式 (3)'), '图 1 和 式 (3)');
  assert.equal(formatInline('相对L^2误差为10^{-3}左右'), '相对 L<sup>2</sup> 误差为 10<sup>−3</sup> 左右');
  assert.equal(formatInline('见图1与**PINN**模型'), '见图 1 与 <strong>PINN</strong> 模型');
  assert.equal(
    normalizeSpacing('<a href="https://example.com/a1">图1</a>'),
    '<a href="https://example.com/a1">图 1</a>'
  );
});

test('9. Currency values and non-math prose spans are NOT treated as LaTeX math', () => {
  assert.equal(formatInline('预算为 $100'), '预算为 $100');
  assert.equal(formatInline('单价 $5.50 每次'), '单价 $5.50 每次');
  assert.equal(formatInline('融资 $1.5M 完成'), '融资 $1.5M 完成');
  assert.equal(formatInline('Costs $100 and $200 total'), 'Costs $100 and $200 total');
  assert.equal(formatInline('cost $50 and $60'), 'cost $50 and $60');
  assert.equal(formatInline('Price range $10-$20'), 'Price range $10-$20');
  assert.equal(formatInline('区间 $5–$10 内'), '区间 $5–$10 内');
  assert.equal(formatInline('从$50到$60'), '从$50 到$60');
  assert.equal(formatInline('从$50到$60').includes('class="math"'), false);
  assert.equal(formatInline('Costs $100 and $200').includes('class="math"'), false);

  // Mixed currency and valid math in the same sentence
  assert.equal(
    formatInline('价格$50–$100，方程$x + 1 = 2$'),
    '价格$50–$100，方程 <span class="math">$x + 1 = 2$</span>'
  );

  // Pure Chinese or plain English prose spans must NOT become math nodes
  assert.equal(formatInline('$hello world this is prose$').includes('class="math"'), false);
  assert.equal(formatInline('\\(hello world this is prose\\)').includes('class="math"'), false);
  assert.equal(formatInline('$纯中文说明$').includes('class="math"'), false);
  assert.equal(formatInline('\\(纯中文\\)').includes('class="math"'), false);

  // Explicit LaTeX \text{...} with CJK inside valid equation DOES become a math node
  assert.equal(
    formatInline('$\\text{总损失} = MSE_u + MSE_f$'),
    '<span class="math">$\\text{总损失} = MSE_u + MSE_f$</span>'
  );
});

test('10. formatText handles multi-line prose and multi-line $$...$$ / \\[...\\] block math', () => {
  const multi = [
    '第一行图1',
    '$$',
    '\\frac{\\partial u}{\\partial t} = 0',
    '$$',
    '第二行式(3)',
  ].join('\n');
  const out = formatText(multi);
  assert.equal(
    out,
    '第一行图 1<pre class="math">$$\\frac{\\partial u}{\\partial t} = 0$$</pre>第二行式 (3)'
  );

  const multiBracket = [
    '控制方程图1',
    '\\[',
    'u_t + u u_x = \\nu u_{xx}',
    '\\]',
    '边界条件式(4)',
  ].join('\n');
  assert.equal(
    formatText(multiBracket),
    '控制方程图 1<pre class="math">$$u_t + u u_x = \\nu u_{xx}$$</pre>边界条件式 (4)'
  );
});

test('11. Zotero-style script loading exposes globalThis.PG_Math', () => {
  const code = fs.readFileSync(path.join(__dirname, '../src/lib/math.js'), 'utf8');
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.equal(typeof sandbox.PG_Math, 'object');
  assert.equal(typeof sandbox.PG_Math.formatInline, 'function');
  assert.equal(typeof sandbox.PG_Math.renderReadableMath, 'function');
  assert.equal(sandbox.PG_Math.formatInline('MSE_u'), 'MSE<sub>u</sub>');
  assert.equal(sandbox.PG_Math.formatInline('$MSE_u$'), '<span class="math">$MSE_u$</span>');
});

console.log(`math-test: ${passed} tests passed`);
