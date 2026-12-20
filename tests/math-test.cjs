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

test('3. Simple $...$ spans use clean HTML Unicode + sub/sup instead of math nodes', () => {
  assert.equal(formatInline('$N_u$'), 'N<sub>u</sub>');
  assert.equal(formatInline('$L^2$'), 'L<sup>2</sup>');
  assert.equal(formatInline('$\\lambda_1$'), 'λ<sub>1</sub>');
  assert.equal(formatInline('$10^{-3}$'), '10<sup>−3</sup>');
  assert.equal(formatInline('$\\Delta t$'), 'Δt');
  assert.equal(isComplexLatex('N_u'), false);
  assert.equal(isComplexLatex('L^2'), false);
  assert.equal(isComplexLatex('\\lambda_1'), false);
  assert.equal(isComplexLatex('10^{-3}'), false);
  assert.equal(isComplexLatex('\\Delta t'), false);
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

test('9. Currency values are NOT treated as LaTeX math', () => {
  assert.equal(formatInline('预算为 $100'), '预算为 $100');
  assert.equal(formatInline('单价 $5.50 每次'), '单价 $5.50 每次');
  assert.equal(formatInline('Costs $100 and $200 total'), 'Costs $100 and $200 total');
  assert.equal(formatInline('Price range $10-$20'), 'Price range $10-$20');
  assert.equal(formatInline('Costs $100 and $200').includes('class="math"'), false);
});

test('10. formatText handles multi-line prose and multi-line block math', () => {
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
});

test('11. Zotero-style script loading exposes globalThis.PG_Math', () => {
  const code = fs.readFileSync(path.join(__dirname, '../src/lib/math.js'), 'utf8');
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.equal(typeof sandbox.PG_Math, 'object');
  assert.equal(typeof sandbox.PG_Math.formatInline, 'function');
  assert.equal(sandbox.PG_Math.formatInline('MSE_u'), 'MSE<sub>u</sub>');
});

console.log(`math-test: ${passed} tests passed`);
