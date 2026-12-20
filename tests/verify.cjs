const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const LIB_FILES = [
  'src/lib/anchors.js',
  'src/lib/math.js',
  'src/lib/prompts.js',
  'src/lib/parse.js',
  'src/lib/render.js',
];

let count = 0;
const Zotero = {
  Libraries: { userLibraryID: 1 },
  HTTP: {
    async request(method, url, opts) {
      count++;
      assert.equal(method, 'POST');
      assert.equal(opts.followRedirects, false);
      const payload = JSON.parse(opts.body);
      assert.equal(payload.messages.length, 2);
      assert.equal(payload.response_format.type, 'json_object');
      return {
        responseText: JSON.stringify({
          usage: { total_tokens: 87 },
          choices: [{ finish_reason: 'stop', message: { content: '{"good":true}' } }],
        }),
      };
    },
  },
};

const ctx = vm.createContext({ Zotero, TextEncoder, URL, console, assert });
for (const file of LIB_FILES) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}
vm.runInContext(fs.readFileSync('src/bootstrap.js', 'utf8'), ctx, { filename: 'src/bootstrap.js' });

vm.runInContext(`
(async () => {
  for (const p of Object.keys(providers)) {
    const cfg = config(defaults, false);
    cfg.provider = p;
    const u = [];
    const r = await request(cfg, 'demo', 'JSON', 'sample', u);
    assert.equal(u[0], 87);
    assert(r.good);
  }

  assert(!validBatch([{ page: 1, evidence: 'one' }, { page: 1, evidence: 'two' }], 0, 2));
  assert(validBatch([{ page: 2, evidence: 'two' }, { page: 1, evidence: 'one' }], 0, 2));

  // Policy: allow normal user-library item; block confidential tags and group libraries
  assert.doesNotThrow(() => policy({ libraryID: 1, getTags: () => [{ tag: '#physics' }] }));
  assert.throws(() => policy({ libraryID: 1, getTags: () => [{ tag: '#confidential' }] }));
  assert.throws(() => policy({ libraryID: 1, getTags: () => [{ tag: '#保密' }] }));
  assert.throws(() => policy({ libraryID: 1, getTags: () => [{ tag: '#涉密' }] }));
  assert.throws(() => policy({ libraryID: 2, getTags: () => [] }));

  assert.throws(() => config(defaults.replace('deepseek-flash', ''), true));
  assert.throws(() => clean({}, []));

  // Table A.1 vs Table A.10 exact caption matching
  assert.equal(
    verify({ route: [{ label: 'A', why: 'B', anchor: 'Table A.1' }] }, ['as in Table A.1', 'Table A.1', 'Table A.10']).route[0].page,
    2
  );

  // Compound equation anchors (3)–(4) and (7)–(10) via bootstrap.js verify()
  const raissiPages = [
    'Page 1 intro referencing Eqs. (3)–(4) and (7)–(10).',
    'Page 2 setup.',
    'Burgers equation:\\nu_t + u u_x - (0.01/pi) u_xx = 0, (3)\\nMSE = MSE_u + MSE_f, (4)',
    'Page 4 discussion of (3) and (4).',
    'Runge-Kutta stages:\\nu^{n+c_i} = u^n - dt sum_j a_ij N[u^{n+c_j}], (7)\\nu^{n+1} = u^n - dt sum_j b_j N[u^{n+c_j}], (8)',
    'Implicit loss terms:\\nSSE_n = sum |u_j^n - u_j^{n,i}|^2, (9)\\nSSE_b = sum |u_b|^2, (10)',
  ];

  const vRes = verify({
    visuals: [
      { label: '式 (3)–(4)', why: 'Burgers 方程与损失函数', anchor: '(3)–(4)' },
      { label: '式 (7)–(10)', why: '隐式 Runge-Kutta 离散格式', anchor: '(7)–(10)' },
      { label: '式 (99)', why: '不存在的公式', anchor: '(99)' },
    ],
  }, raissiPages);

  // (3)–(4) uniquely on page 3
  assert.equal(vRes.visuals[0].verified, true);
  assert.equal(vRes.visuals[0].page, 3);
  assert.equal(vRes.visuals[0].multiPage, false);
  assert.equal(vRes.visuals[0].targets.length, 2);
  assert.deepEqual(vRes.visuals[0].targets.map(t => [t.ref, t.page, t.verified]), [
    ['(3)', 3, true],
    ['(4)', 3, true],
  ]);

  // (7)–(10) multi-page across pages 5 & 6
  assert.equal(vRes.visuals[1].verified, true);
  assert.equal(vRes.visuals[1].page, null);
  assert.equal(vRes.visuals[1].multiPage, true);
  assert.equal(vRes.visuals[1].targets.length, 4);
  assert.deepEqual(vRes.visuals[1].targets.map(t => [t.ref, t.page, t.verified]), [
    ['(7)', 5, true],
    ['(8)', 5, true],
    ['(9)', 6, true],
    ['(10)', 6, true],
  ]);

  // Non-existent equation remains unverified
  assert.equal(vRes.visuals[2].verified, false);
  assert.equal(vRes.visuals[2].page, null);

  console.log('passed');
})()
`, ctx, { filename: 'tests/verify.cjs' }).then(() => {
  assert.equal(count, 3);
});
