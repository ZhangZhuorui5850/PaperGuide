'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const anchors = require('../src/lib/anchors.js');
const {
  norm,
  parseEquationRefs,
  locateEquationRef,
  locateAnchor,
  verifyItem,
  verify,
  reverifyRecord,
} = anchors;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
}

// Simulated Raissi et al. (2019) PINN pages (1-based: index + 1)
const raissiPages = [
  // Page 1: Title & Intro
  [
    'Physics-informed neural networks: A deep learning framework',
    '1. Introduction',
    'As discussed later in Eq. (3), we embed physical laws directly.',
    'See Table A.1 and Fig. 1 for benchmark comparisons.',
  ].join('\n'),
  // Page 2: Problem setup + prose citations that must NOT collide
  [
    '2. Problem setup',
    'We consider nonlinear partial differential equations.',
    'The loss function is defined in Eq. (3)',
    'More details can be found in see (3)',
    '由式 (3) 可知边界条件与残差共同约束网络',
    '由式 (3)',
    'Fig. (3)',
  ].join('\n'),
  // Page 3: Real equations (3) and (4) + section 3.1
  [
    '3.1. Continuous time models',
    'We define f(t, x) := u_t + N[u], (3)',
    'MSE = MSE_u + MSE_f (4)',
    'Fig. 1. Schrodinger equation: predicted solution vs exact.',
  ].join('\n'),
  // Page 4: Subsection 3.1.1 + section 3.10 + Fig. 10 (prefix collision traps)
  [
    '3.1.1. Sub-details of continuous models',
    '3.10. Summary of continuous benchmarks',
    'Fig. 10. Additional Burgers sensitivity plot.',
    'Fig. 1ab. Combined panel.',
    'Fig. 1a. Single subpanel.',
    'The residual satisfies f = 0, (5)',
  ].join('\n'),
  // Page 5: Raissi Eq. (7) and (8)
  [
    '3.2. Discrete time models',
    'Applying Runge-Kutta methods yields:',
    'u^{n+c_i} = u^n - dt sum a_{ij} N[u^{n+c_j}], (7)',
    'u^{n+1} = u^n - dt sum b_j N[u^{n+c_j}], (8)',
  ].join('\n'),
  // Page 6: Raissi Eq. (9) and (10)
  [
    '4.1. Continuous time models for inverse problems',
    'For Navier-Stokes we write:',
    'u_t + lambda_1 (u u_x + v u_y) = -p_x + lambda_2 (u_{xx} + u_{yy}), (9)',
    'v_t + lambda_1 (u v_x + v v_y) = -p_y + lambda_2 (v_{xx} + v_{yy}), (10)',
    'Fig. 4. Navier–Stokes equation: predicted vs exact pressure.',
  ].join('\n'),
  // Page 7: Appendix with Table A.1, Table A.10, and Appendix equations
  [
    'Appendix A. Hyperparameters and auxiliary equations',
    'as in Table A.1 we summarize layer widths.',
    'Table A.10. Extended ablation results.',
    'Table A.1. Network architectures used across all benchmarks.',
    'E_1 = ||u - u_exact||_2, (A.1)',
    'E_2 = ||v - v_exact||_2, (A.2)',
    'E_3 = ||p - p_exact||_2, (A.3)',
    'Sub-equation example (3a)',
    'Dotted equation example (3.1)',
    'Supplement equation example (S1)',
  ].join('\n'),
  // Page 8: Appendix B
  [
    'Appendix B. Supplementary derivations',
    'G(x) = x^2 + 1, (B.2)',
    'Unique short quote from conclusion about physics regularization.',
  ].join('\n'),
];

test('1. norm normalizes NFKC, case, spaces, and soft hyphens', () => {
  assert.equal(norm('  Eq.\u00ad (3) '), 'eq.(3)');
  assert.equal(norm('（A.1）'), '(a.1)');
  assert.equal(norm(null), '');
});

test('2. parseEquationRefs handles single, range, list, mixed, and rejects non-equations', () => {
  assert.deepEqual(parseEquationRefs('(3)'), ['(3)']);
  assert.deepEqual(parseEquationRefs('Eq. (3)'), ['(3)']);
  assert.deepEqual(parseEquationRefs('式 (3)'), ['(3)']);
  assert.deepEqual(parseEquationRefs('公式(3)'), ['(3)']);
  assert.deepEqual(parseEquationRefs('Equation (3a)'), ['(3a)']);
  assert.deepEqual(parseEquationRefs('(A.1)'), ['(A.1)']);
  assert.deepEqual(parseEquationRefs('(B.2)'), ['(B.2)']);
  assert.deepEqual(parseEquationRefs('(3.1)'), ['(3.1)']);
  assert.deepEqual(parseEquationRefs('(S1)'), ['(S1)']);

  // Ranges
  assert.deepEqual(parseEquationRefs('(3)–(4)'), ['(3)', '(4)']);
  assert.deepEqual(parseEquationRefs('(3)-(4)'), ['(3)', '(4)']);
  assert.deepEqual(parseEquationRefs('(3)—(4)'), ['(3)', '(4)']);
  assert.deepEqual(parseEquationRefs('(3)~(4)'), ['(3)', '(4)']);
  assert.deepEqual(parseEquationRefs('(7)–(10)'), ['(7)', '(8)', '(9)', '(10)']);
  assert.deepEqual(parseEquationRefs('Eqs. (3)–(4)'), ['(3)', '(4)']);
  assert.deepEqual(parseEquationRefs('式 (7)-(10)'), ['(7)', '(8)', '(9)', '(10)']);
  assert.deepEqual(parseEquationRefs('(A.1)–(A.3)'), ['(A.1)', '(A.2)', '(A.3)']);
  assert.deepEqual(parseEquationRefs('(3.1)–(3.3)'), ['(3.1)', '(3.2)', '(3.3)']);

  // Non-continuous lists
  assert.deepEqual(parseEquationRefs('(3), (5)'), ['(3)', '(5)']);
  assert.deepEqual(parseEquationRefs('(3)、(5)'), ['(3)', '(5)']);
  assert.deepEqual(parseEquationRefs('(3) and (5)'), ['(3)', '(5)']);
  assert.deepEqual(parseEquationRefs('(3) 与 (5)'), ['(3)', '(5)']);
  assert.deepEqual(parseEquationRefs('(3); (5)'), ['(3)', '(5)']);
  assert.deepEqual(parseEquationRefs('(3), (4), (7)'), ['(3)', '(4)', '(7)']);
  assert.deepEqual(parseEquationRefs('(A.1), (B.2)'), ['(A.1)', '(B.2)']);

  // Mixed + deduplicated preserving order
  assert.deepEqual(parseEquationRefs('(3)–(4), (7)'), ['(3)', '(4)', '(7)']);
  assert.deepEqual(parseEquationRefs('(3)–(5), (4)'), ['(3)', '(4)', '(5)']);

  // Must NOT misclassify prose/captions containing parentheses
  assert.equal(parseEquationRefs('Fig. 1 (3 cases)'), null);
  assert.equal(parseEquationRefs('Fig. (3)'), null);
  assert.equal(parseEquationRefs('Table A.1'), null);
  assert.equal(parseEquationRefs('as shown in Eq. (3)'), null);
  assert.equal(parseEquationRefs('Eq. (3) defines the loss'), null);
  assert.equal(parseEquationRefs(''), null);
});

test('3. Single equations (3), (7), (10), Eq. (3), 式 (3), (3a), (3.1), (S1) locate accurately', () => {
  for (const [raw, expectedPage] of [
    ['(3)', 3],
    ['Eq. (3)', 3],
    ['式 (3)', 3],
    ['(4)', 3],
    ['(7)', 5],
    ['(10)', 6],
    ['(3a)', 7],
    ['(3.1)', 7],
    ['(S1)', 7],
  ]) {
    const loc = locateAnchor(raw, raissiPages);
    assert.equal(loc.verified, true, `expected verified for ${raw}`);
    assert.equal(loc.page, expectedPage, `expected page ${expectedPage} for ${raw}`);
    assert.equal(loc.matchKind, 'equation');
    assert.equal(loc.ambiguous, false);
  }
});

test('4. Same-page range (3)–(4) verifies both on page 3', () => {
  const loc = locateAnchor('(3)–(4)', raissiPages);
  assert.equal(loc.verified, true);
  assert.equal(loc.page, 3);
  assert.equal(loc.multiPage, false);
  assert.equal(loc.partial, false);
  assert.equal(loc.targets.length, 2);
  assert.deepEqual(loc.targets, [
    { ref: '(3)', page: 3, verified: true, ambiguous: false },
    { ref: '(4)', page: 3, verified: true, ambiguous: false },
  ]);
});

test('5. Cross-page range (7)–(10) verifies multi-page targets with page: null', () => {
  const loc = locateAnchor('(7)–(10)', raissiPages);
  assert.equal(loc.verified, true);
  assert.equal(loc.page, null);
  assert.equal(loc.multiPage, true);
  assert.equal(loc.partial, false);
  assert.deepEqual(loc.targets, [
    { ref: '(7)', page: 5, verified: true, ambiguous: false },
    { ref: '(8)', page: 5, verified: true, ambiguous: false },
    { ref: '(9)', page: 6, verified: true, ambiguous: false },
    { ref: '(10)', page: 6, verified: true, ambiguous: false },
  ]);
});

test('6. Non-continuous lists (3), (5) and (3)、(10) verify each ref independently', () => {
  const loc1 = locateAnchor('(3), (5)', raissiPages);
  assert.equal(loc1.verified, true);
  assert.equal(loc1.page, null);
  assert.equal(loc1.multiPage, true);
  assert.deepEqual(loc1.targets.map((t) => [t.ref, t.page, t.verified]), [
    ['(3)', 3, true],
    ['(5)', 4, true],
  ]);

  const loc2 = locateAnchor('(3)、(10)', raissiPages);
  assert.equal(loc2.verified, true);
  assert.equal(loc2.page, null);
  assert.equal(loc2.multiPage, true);
  assert.deepEqual(loc2.targets.map((t) => [t.ref, t.page, t.verified]), [
    ['(3)', 3, true],
    ['(10)', 6, true],
  ]);

  // Partial match: (3) exists, (99) does not
  const partial = locateAnchor('(3), (99)', raissiPages);
  assert.equal(partial.verified, true);
  assert.equal(partial.page, 3);
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.targets, [
    { ref: '(3)', page: 3, verified: true, ambiguous: false },
    { ref: '(99)', page: null, verified: false, ambiguous: false },
  ]);
});

test('7. Appendix equation numbers (A.1), (B.2), (A.1)–(A.2)', () => {
  const a1 = locateAnchor('(A.1)', raissiPages);
  assert.equal(a1.verified, true);
  assert.equal(a1.page, 7);

  const b2 = locateAnchor('(B.2)', raissiPages);
  assert.equal(b2.verified, true);
  assert.equal(b2.page, 8);

  const range = locateAnchor('(A.1)–(A.2)', raissiPages);
  assert.equal(range.verified, true);
  assert.equal(range.page, 7);
  assert.equal(range.targets.length, 2);
});

test('8. Duplicate equation numbers across two pages are marked ambiguous and unverified', () => {
  const dupPages = [
    'a + b = c, (3)',
    'x + y = z, (3)',
  ];
  const r = locateEquationRef('(3)', dupPages);
  assert.equal(r.verified, false);
  assert.equal(r.page, null);
  assert.equal(r.ambiguous, true);
  assert.deepEqual(r.candidates, [1, 2]);

  const loc = locateAnchor('(3)', dupPages);
  assert.equal(loc.verified, false);
  assert.equal(loc.page, null);
  assert.equal(loc.ambiguous, true);
});

test('9. Prose citations and figure/table captions never match as equation definitions', () => {
  const proseOnlyPages = [
    'as shown in Eq. (3)',
    'see (3)',
    '由式 (3) 可知',
    '由式 (3)',
    'Fig. (3)',
    'Table 1 summary (3)',
    'Substituting into (3)',
    'combining Eqs. (2) and (3)',
    'referring to Eqs. (2), (3)',
    'derived from formula (3)',
    'in section (3)',
    '见公式 (3)',
  ];
  const res = locateEquationRef('(3)', proseOnlyPages);
  assert.equal(res.verified, false);
  assert.equal(res.page, null);
  assert.deepEqual(res.candidates, []);

  // Real standalone or math-line definition works even when preceded by math functions like sin(x)
  const mathPages = ['y = sin(x) + cos(x), (3)'];
  const ok = locateEquationRef('(3)', mathPages);
  assert.equal(ok.verified, true);
  assert.equal(ok.page, 1);
});

test('10. Figure/Table/Section prefix collisions are blocked', () => {
  // Table A.1 vs Table A.10 and prose "as in Table A.1"
  const tbl = locateAnchor('Table A.1', raissiPages);
  assert.equal(tbl.verified, true);
  assert.equal(tbl.page, 7);

  const tblOnlyCollision = locateAnchor('Table A.1', [
    'as in Table A.1 we show',
    'Table A.10. Extended results',
  ]);
  assert.equal(tblOnlyCollision.verified, false);
  assert.equal(tblOnlyCollision.page, null);

  // Fig. 1 vs Fig. 10 and prose "See ... Fig. 1"
  const fig1 = locateAnchor('Fig. 1', raissiPages);
  assert.equal(fig1.verified, true);
  assert.equal(fig1.page, 3);

  const fig10 = locateAnchor('Fig. 10', raissiPages);
  assert.equal(fig10.verified, true);
  assert.equal(fig10.page, 4);

  // Fig. 1a vs Fig. 1ab and Fig. 1 without trailing period
  const fig1a = locateAnchor('Fig. 1a', [
    'Fig. 1ab. Combined panel',
    'Fig. 1a. Single subpanel',
  ]);
  assert.equal(fig1a.verified, true);
  assert.equal(fig1a.page, 2);

  const fig1SpaceTitle = locateAnchor('Fig. 1', [
    'Fig. 1a. Subpanel only',
    'Fig. 1 Accuracy comparison across grids',
  ]);
  assert.equal(fig1SpaceTitle.verified, true);
  assert.equal(fig1SpaceTitle.page, 2);

  // Section 3.1 vs 3.10 and 3.1.1
  const sec31 = locateAnchor('3.1', raissiPages);
  assert.equal(sec31.verified, true);
  assert.equal(sec31.page, 3);

  const sec31Collision = locateAnchor('3.1', [
    '3.1.1. Sub-details',
    '3.10. Summary',
  ]);
  assert.equal(sec31Collision.verified, false);
  assert.equal(sec31Collision.page, null);

  const sec311 = locateAnchor('3.1.1', raissiPages);
  assert.equal(sec311.verified, true);
  assert.equal(sec311.page, 4);

  // Unique short quote works
  const quote = locateAnchor('physics regularization', raissiPages);
  assert.equal(quote.verified, true);
  assert.equal(quote.page, 8);
  assert.equal(quote.matchKind, 'quote');
});

test('11. Missing anchors & legacy caches without anchor never fabricate links', () => {
  const missingLoc = locateAnchor('', raissiPages);
  assert.equal(missingLoc.verified, false);
  assert.equal(missingLoc.page, null);
  assert.equal(missingLoc.anchorMissing, true);
  assert.equal(missingLoc.matchKind, 'none');

  const legacyRecord = {
    version: 1,
    result: {
      route: [
        { label: '3.1 节', why: '连续时间模型', page: 3, verified: true }, // no anchor!
      ],
      visuals: [
        { label: '式 (3)–(4)', why: '残差定义', anchor: '(3)–(4)', page: 99, verified: true, kind: 'equation', reading: '看损失项' },
        { label: '未知图', why: '待核对', anchor: 'unknown999', page: 5, verified: true },
      ],
      papers: [],
    },
  };
  const snapshotBefore = JSON.stringify(legacyRecord);

  const rev = reverifyRecord(legacyRecord, raissiPages);
  // Original record must not be mutated
  assert.equal(JSON.stringify(legacyRecord), snapshotBefore);

  assert.equal(rev.totalCount, 3);
  assert.equal(rev.verifiedCount, 1);
  assert.equal(rev.missingAnchors, 1);

  const route0 = rev.record.result.route[0];
  assert.equal(route0.verified, false);
  assert.equal(route0.page, null);
  assert.equal(route0.anchorMissing, true);

  const vis0 = rev.record.result.visuals[0];
  assert.equal(vis0.verified, true);
  assert.equal(vis0.page, 3);
  assert.equal(vis0.anchor, '(3)–(4)');
  assert.equal(vis0.kind, 'equation');
  assert.equal(vis0.reading, '看损失项');

  const vis1 = rev.record.result.visuals[1];
  assert.equal(vis1.verified, false);
  assert.equal(vis1.page, null);
  assert.equal(vis1.anchorMissing, false);
});

test('12. Replacing PDF invalidates previous page matches & fake model verified/page is ignored', () => {
  const modelOut = {
    route: [
      { label: '3.2 节', why: '离散模型', anchor: '3.2. Discrete time models', page: 99, verified: true, bbox: [0, 0, 1, 1] },
    ],
    visuals: [
      { label: '式 (7)', why: 'RK 公式', anchor: '(7)', page: 12, verified: true, numbers: ['1e-3'], supports: '收敛性' },
    ],
    papers: [],
  };

  verify(modelOut, raissiPages);
  assert.equal(modelOut.route[0].page, 5);
  assert.equal(modelOut.route[0].verified, true);
  assert.deepEqual(modelOut.route[0].bbox, [0, 0, 1, 1]);
  assert.equal(modelOut.visuals[0].page, 5);
  assert.equal(modelOut.visuals[0].verified, true);
  assert.deepEqual(modelOut.visuals[0].numbers, ['1e-3']);
  assert.equal(modelOut.visuals[0].supports, '收敛性');

  // Replace with completely different PDF text
  const differentPdf = ['Totally different paper page 1', 'Nothing matching here page 2'];
  const rev = reverifyRecord({ result: modelOut }, differentPdf);
  assert.equal(rev.verifiedCount, 0);
  assert.equal(rev.record.result.route[0].verified, false);
  assert.equal(rev.record.result.route[0].page, null);
  assert.equal(rev.record.result.visuals[0].verified, false);
  assert.equal(rev.record.result.visuals[0].page, null);

  // Empty texts must also never verify
  const emptyItem = verifyItem({ label: 'A', why: 'B', anchor: '(3)', verified: true, page: 3 }, []);
  assert.equal(emptyItem.verified, false);
  assert.equal(emptyItem.page, null);
  assert.equal(emptyItem.anchorMissing, false);
});

test('13. Zotero-style script loading exposes globalThis.PG_Anchors', () => {
  const code = fs.readFileSync(path.join(__dirname, '../src/lib/anchors.js'), 'utf8');
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.equal(typeof sandbox.PG_Anchors, 'object');
  assert.equal(typeof sandbox.PG_Anchors.verify, 'function');
  assert.equal(sandbox.PG_Anchors.locateAnchor('(7)', raissiPages).page, 5);
});

console.log(`anchors-test: ${passed} tests passed`);

// PG-004: a heading and a mention on another page are different evidence.
const headingPage = pages => verify({route:[{label:'Outlook',anchor:'Outlook',why:'核对'}]},pages).route[0].page;
assert.equal(headingPage(['an outlook on results', 'Outlook \nNext steps']), 2);
assert.equal(headingPage(['Outlook','Outlook']), null);
assert.equal(headingPage(['an outlook','more outlook']), null);
assert.equal(locateEquationRef('(3)', ['= + L L w w , (3) data data PDE PDE\nSee Eq. (3)']).page, 1);
assert.equal(locateEquationRef('(3)', ['See Eq. (3) data data PDE PDE']).page, null);
assert.equal(locateEquationRef('(3)', ['= + L L w w , (3) data data PDE PDE','x=y (3)']).page, null);
