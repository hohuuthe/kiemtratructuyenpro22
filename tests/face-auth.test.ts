import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FACE_DIM,
  FACE_ENROLL_DUPLICATE_ACCOUNT_MAX,
  FACE_ENROLL_DUPLICATE_CENTROID_MAX,
  FACE_ENROLL_DUPLICATE_COSINE_MIN,
  FACE_ENROLL_DUPLICATE_MAX_BEST_SPREAD,
  FACE_FASTPASS_THRESHOLD_PRIMARY,
  FACE_MATCH_THRESHOLD_PRIMARY,
  computeFaceCentroid128,
  computeHuberFaceCentroid128,
  cosineSimilarity128,
  decodeStoredFaceVectors,
  encryptFacePayload,
  euclideanDistance128,
  findDuplicateFaceOwner,
  getCachedFaceCandidates,
  invalidateFaceCandidatesCache,
  isFaceLoginFeatureEnabled,
  isPrivilegedFaceRole,
  isValidFaceVector128,
  normalizeFaceVectorL2,
  parseStoredFaceVectors,
  setCachedFaceCandidates,
  validateEnrollmentVectors,
  verifyFaceMultiProbe,
  verifyFaceVectorPair,
  verifyTemporalProbeDiversity
} from '../src/face-auth-core.ts';
import {
  FACE_DESCRIPTOR_ROI_SIZE,
  FACE_EXTRACT_INPUT_SIZE,
  FACE_TRACK_INPUT_SIZE,
  buildSafeFaceApiEnvPatch,
  captureFaceCropSquare,
  computeAdaptiveEarThresholds,
  createDualSignalBlinkTracker,
  getHeadPoseFrom68Landmarks,
  percentileValue,
  resolveAlignedFaceBox,
  scoreFaceFrameQuality
} from '../src/face-auth-client.js';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeUnitVector(seed: number): number[] {
  const vec = new Array<number>(FACE_DIM);
  for (let i = 0; i < FACE_DIM; i++) {
    vec[i] = Math.sin((i + 1) * (seed * 0.73 + 1.17)) + 0.35 * Math.cos((i + 3) * (seed * 1.11 + 0.41));
  }
  return normalizeFaceVectorL2(vec, 5);
}

function perturbVector(base: number[], amplitude: number, seed: number): number[] {
  const noisy = base.map((val, i) => {
    const sign = ((i + seed) % 2 === 0 ? 1 : -1);
    const wave = Math.sin((i + 1) * (seed * 0.37 + 0.91)) * 0.5 + sign * 0.5;
    return val + wave * amplitude;
  });
  return normalizeFaceVectorL2(noisy, 5);
}

test('isPrivilegedFaceRole: restricts only admin roles to 1:1 and allows teachers & students 1:N', () => {
  assert.equal(isPrivilegedFaceRole('admin'), true);
  assert.equal(isPrivilegedFaceRole('superadmin'), true);
  assert.equal(isPrivilegedFaceRole('Quản trị viên'), true);
  assert.equal(isPrivilegedFaceRole('quan tri vien'), true);
  assert.equal(isPrivilegedFaceRole('user', 'Quản trị viên'), true);

  assert.equal(isPrivilegedFaceRole('teacher'), false);
  assert.equal(isPrivilegedFaceRole('Giáo viên'), false);
  assert.equal(isPrivilegedFaceRole('giao vien'), false);
  assert.equal(isPrivilegedFaceRole('user', 'Giáo viên'), false);
  assert.equal(isPrivilegedFaceRole('user'), false);
  assert.equal(isPrivilegedFaceRole('user', 'Học sinh'), false);
  assert.equal(isPrivilegedFaceRole('student', 'Học sinh'), false);
  assert.equal(isPrivilegedFaceRole(''), false);
});

test('isValidFaceVector128 & normalizeFaceVectorL2: enforce length, finiteness and norm bounds', () => {
  const valid = makeUnitVector(1);
  assert.equal(valid.length, FACE_DIM);
  assert.equal(isValidFaceVector128(valid), true);

  const norm = Math.sqrt(valid.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(norm - 1) < 0.001, `expected unit norm, got ${norm}`);

  // Invalid length
  assert.equal(isValidFaceVector128(valid.slice(0, 64)), false);
  // NaN / Infinity
  const withNaN = [...valid];
  withNaN[5] = Number.NaN;
  assert.equal(isValidFaceVector128(withNaN), false);
  // Norm shrinkage attack (< 0.55)
  const shrunk = valid.map((x) => x * 0.2);
  assert.equal(isValidFaceVector128(shrunk), false);
  // Oversized norm (> 2.2)
  const huge = valid.map((x) => x * 3.0);
  assert.equal(isValidFaceVector128(huge), false);
  // Out-of-bounds single dim (> 5)
  const spike = [...valid];
  spike[0] = 6;
  assert.equal(isValidFaceVector128(spike), false);
});

test('parseStoredFaceVectors: skips corrupt entries safely', () => {
  const v = makeUnitVector(2);
  assert.deepEqual(parseStoredFaceVectors('not-json'), []);
  assert.deepEqual(parseStoredFaceVectors({}), []);
  const parsed = parseStoredFaceVectors(JSON.stringify([v, [1, 2, 3], 'bad']));
  assert.equal(parsed.length, 1);
  assert.ok(euclideanDistance128(parsed[0], v) < 1e-4);
});

test('validateEnrollmentVectors: accepts 3 consistent natural samples and rejects invalid sets', () => {
  const base = makeUnitVector(5);
  const s1 = base;
  const s2 = perturbVector(base, 0.012, 1);
  const s3 = perturbVector(base, 0.015, 2);

  // Valid enrollment
  const ok = validateEnrollmentVectors([s1, s2, s3], []);
  assert.equal(ok.valid, true);
  assert.equal(ok.vectors?.length, 3);

  // Too few samples
  assert.equal(validateEnrollmentVectors([s1, s2], []).reasonCode, 'INVALID_SAMPLE_COUNT');

  // Static duplicate samples (clone attack)
  const dup = validateEnrollmentVectors([s1, s1, s2], []);
  assert.equal(dup.valid, false);
  assert.equal(dup.reasonCode, 'DUPLICATE_STATIC_SAMPLES');

  // Inconsistent person
  const stranger = makeUnitVector(42);
  const inc = validateEnrollmentVectors([s1, s2, stranger], []);
  assert.equal(inc.valid, false);
  assert.equal(inc.reasonCode, 'INCONSISTENT_SAMPLES');

  // Calibrated L2-normalized duplicate thresholds (preventing false collisions in 0.34–0.46 Vietnamese cohort band)
  assert.equal(FACE_ENROLL_DUPLICATE_ACCOUNT_MAX, 0.34);
  assert.equal(FACE_ENROLL_DUPLICATE_CENTROID_MAX, 0.33);
  assert.equal(FACE_ENROLL_DUPLICATE_COSINE_MIN, 0.945);
  assert.equal(FACE_ENROLL_DUPLICATE_MAX_BEST_SPREAD, 0.04);

  // Already registered on another account (true clone / same person even across lighting variation)
  const dupAcct = validateEnrollmentVectors([s1, s2, s3], [
    { accountId: 'acc-other', role: 'user', vectors: [perturbVector(base, 0.01, 7)] }
  ]);
  assert.equal(dupAcct.valid, false);
  assert.equal(dupAcct.reasonCode, 'FACE_ALREADY_REGISTERED');
  assert.equal(typeof dupAcct.duplicateDistance, 'number');
  assert.equal(typeof dupAcct.duplicateCentroidDistance, 'number');
  assert.equal(typeof dupAcct.duplicateMedianDistance, 'number');
  assert.equal(typeof dupAcct.duplicateCosine, 'number');
  assert.equal(typeof dupAcct.duplicateMatchedCount, 'number');
  assert.ok((dupAcct.duplicateCosine ?? 0) >= FACE_ENROLL_DUPLICATE_COSINE_MIN);

  // Craft a vector in the 0.34–0.39 band (previously falsely rejected by v1.0.39's 0.39/0.38!)
  // Construct exact blend on the unit sphere so distance is squarely ~0.365 (cos ~0.9334)
  const ortho = makeUnitVector(314);
  const dotBO = base.reduce((sum, x, i) => sum + x * ortho[i], 0);
  const pureOrtho = normalizeFaceVectorL2(ortho.map((x, i) => x - dotBO * base[i]), 0);
  const targetCos365 = 1 - (0.365 * 0.365) / 2;
  const sin365 = Math.sqrt(1 - targetCos365 * targetCos365);
  const unrelated365 = normalizeFaceVectorL2(base.map((x, i) => targetCos365 * x + sin365 * pureOrtho[i]), 5);
  const dist365 = euclideanDistance128(base, unrelated365);
  assert.ok(dist365 > FACE_ENROLL_DUPLICATE_ACCOUNT_MAX && dist365 < 0.39, `expected dist in (0.34, 0.39), got ${dist365}`);
  assert.equal(
    findDuplicateFaceOwner(
      [unrelated365, perturbVector(unrelated365, 0.008, 15), perturbVector(unrelated365, 0.01, 16)],
      [{ accountId: 'acc-other-365', role: 'user', vectors: [base, perturbVector(base, 0.008, 1), perturbVector(base, 0.01, 2)] }]
    ),
    null,
    'unrelated faces in 0.34–0.39 band must not be falsely rejected as duplicates'
  );

  // Also ensure the legacy single-vector check rejects 0.365 (previously allowed < 0.38)
  assert.equal(
    findDuplicateFaceOwner(
      [unrelated365, perturbVector(unrelated365, 0.008, 15), perturbVector(unrelated365, 0.01, 16)],
      [{ accountId: 'acc-legacy-1', role: 'user', vectors: [base] }]
    ),
    null,
    'single legacy stored vector must not falsely block unrelated face at ~0.365'
  );

  // Craft a vector in the 0.39–0.46 borderline zone as well
  const borderlineUnrelated = normalizeFaceVectorL2(base.map((x, i) => (i < 6 ? -x : x)), 5);
  const borderlineDist = euclideanDistance128(base, borderlineUnrelated);
  assert.ok(borderlineDist > FACE_ENROLL_DUPLICATE_ACCOUNT_MAX && borderlineDist < 0.46, `expected dist in (0.34, 0.46), got ${borderlineDist}`);
  assert.equal(
    findDuplicateFaceOwner(
      [borderlineUnrelated, perturbVector(borderlineUnrelated, 0.01, 13), perturbVector(borderlineUnrelated, 0.012, 14)],
      [{ accountId: 'acc-other', role: 'user', vectors: [base, perturbVector(base, 0.01, 1), perturbVector(base, 0.015, 2)] }]
    ),
    null,
    'unrelated faces in 0.39–0.46 must not be falsely rejected as duplicates'
  );

  // Centroid bypass guard: even if 2 new samples dip below 0.34 against a single outlier stored sample,
  // if Huber centroids stay > 0.33 apart, it MUST NOT falsely reject!
  const outlierA = normalizeFaceVectorL2(base.map((x, i) => (i < 4 ? -x : x)), 5);
  const dOutToBase = euclideanDistance128(base, outlierA);
  assert.ok(dOutToBase > 0.25 && dOutToBase < 0.45, `sanity: outlierA dist from base = ${dOutToBase}`);
  const personBCentroidFar = [
    normalizeFaceVectorL2(outlierA.map((x, i) => (i >= 4 && i < 8 ? -x : x)), 5),
    normalizeFaceVectorL2(outlierA.map((x, i) => (i >= 4 && i < 8 ? -x : x)), 5),
    normalizeFaceVectorL2(outlierA.map((x, i) => (i >= 4 && i < 8 ? -x : x)), 5)
  ];
  const personBNoisy = [
    perturbVector(personBCentroidFar[0], 0.008, 21),
    perturbVector(personBCentroidFar[0], 0.01, 22),
    perturbVector(personBCentroidFar[0], 0.012, 23)
  ];
  const realBaseGroup = [base, perturbVector(base, 0.008, 31), perturbVector(base, 0.01, 32)];
  const centroidGap = euclideanDistance128(
    computeHuberFaceCentroid128(personBNoisy, 5),
    computeHuberFaceCentroid128(realBaseGroup, 5)
  );
  assert.ok(centroidGap > FACE_ENROLL_DUPLICATE_CENTROID_MAX, `expected centroid gap > ${FACE_ENROLL_DUPLICATE_CENTROID_MAX}, got ${centroidGap}`);
  assert.equal(
    findDuplicateFaceOwner(personBNoisy, [{ accountId: 'acc-base', role: 'user', vectors: [...realBaseGroup, outlierA] }]),
    null,
    'single lucky pair below threshold must never bypass Huber centroid separation check'
  );

  // Worst-sample spread guard: if 2 new samples dip below 0.34 but the 3rd diverges past 0.38 (0.34 + 0.04),
  // it MUST NOT falsely reject (protects against mixed/noisy frames causing collisions)
  const targetCos395 = 1 - (0.395 * 0.395) / 2;
  const sin395 = Math.sqrt(1 - targetCos395 * targetCos395);
  const sampleFar395 = normalizeFaceVectorL2(base.map((x, i) => targetCos395 * x + sin395 * pureOrtho[i]), 5);
  assert.equal(
    findDuplicateFaceOwner(
      [s1, s2, sampleFar395],
      [{ accountId: 'acc-spread', role: 'user', vectors: [base, perturbVector(base, 0.008, 1), perturbVector(base, 0.01, 2)] }]
    ),
    null,
    'candidate set whose worst sample exceeds maxBestDist (0.38) must not falsely trigger duplicate rejection'
  );

  // Genuine same-person duplicate across 3-sample accounts (including ~0.24 realistic lighting shift) MUST still be blocked
  const targetCos24 = 1 - (0.24 * 0.24) / 2;
  const sin24 = Math.sqrt(1 - targetCos24 * targetCos24);
  const samePersonShift = normalizeFaceVectorL2(base.map((x, i) => targetCos24 * x + sin24 * pureOrtho[i]), 5);
  assert.equal(
    findDuplicateFaceOwner(
      [s1, s2, s3],
      [{ accountId: 'acc-other-3', role: 'user', vectors: [samePersonShift, perturbVector(samePersonShift, 0.01, 8), perturbVector(samePersonShift, 0.012, 9)] }]
    )?.accountId,
    'acc-other-3'
  );

  // 5-sample enrollment is accepted and requires majority (3/5) matching samples to flag duplicate
  const s4 = perturbVector(base, 0.014, 3);
  const s5 = perturbVector(base, 0.016, 4);
  const ok5 = validateEnrollmentVectors([s1, s2, s3, s4, s5], []);
  assert.equal(ok5.valid, true);
  assert.equal(ok5.vectors?.length, 5);

  const sample355 = (() => {
    const cos = 1 - (0.355 * 0.355) / 2;
    const sin = Math.sqrt(1 - cos * cos);
    return normalizeFaceVectorL2(base.map((x, i) => cos * x + sin * pureOrtho[i]), 5);
  })();
  // Only 2/5 samples dip below 0.34 while 3/5 stay at ~0.355 -> must NOT falsely reject under majority (3/5) rule
  const twoOutOfFiveClose = [
    s1,
    s2,
    sample355,
    perturbVector(sample355, 0.005, 51),
    perturbVector(sample355, 0.006, 52)
  ];
  assert.equal(
    findDuplicateFaceOwner(
      twoOutOfFiveClose,
      [{ accountId: 'acc-other-5-majority', role: 'user', vectors: [base, perturbVector(base, 0.008, 1), perturbVector(base, 0.01, 2)] }]
    ),
    null,
    'only 2/5 close samples must not trigger duplicate rejection under 3/5 majority rule'
  );

  // Genuine 5-sample same-person duplicate MUST still be blocked
  assert.equal(
    findDuplicateFaceOwner(
      [s1, s2, s3, s4, s5],
      [{ accountId: 'acc-other-5-clone', role: 'user', vectors: [samePersonShift, perturbVector(samePersonShift, 0.01, 8), perturbVector(samePersonShift, 0.012, 9)] }]
    )?.accountId,
    'acc-other-5-clone'
  );
});

test('verifyFaceVectorPair: verifies 5-layer checks, 1:N margin, and 1:1 bypass of margin', () => {
  const studentA = makeUnitVector(10);
  const studentASample = perturbVector(studentA, 0.008, 1);
  const probe1 = perturbVector(studentA, 0.011, 2);
  const probe2 = perturbVector(studentA, 0.014, 3);

  const studentB = makeUnitVector(99);
  const candidates = [
    { accountId: 'acc-a', role: 'user', vectors: [studentA, studentASample] },
    { accountId: 'acc-b', role: 'user', vectors: [studentB] }
  ];

  // Valid live match in 1:N (includes centroidDistance telemetry)
  const match = verifyFaceVectorPair(probe1, probe2, candidates, { requireSeparation: true });
  assert.equal(match.valid, true);
  assert.equal(match.accountId, 'acc-a');
  assert.equal(typeof match.centroidDistance, 'number');
  assert.ok((match.centroidDistance ?? 1) < FACE_MATCH_THRESHOLD_PRIMARY);

  // Static replay frame rejected
  const staticRes = verifyFaceVectorPair(probe1, probe1, candidates);
  assert.equal(staticRes.valid, false);
  assert.equal(staticRes.reasonCode, 'STATIC_FRAME_DETECTED');

  // Person swapped during blink rejected
  const swapRes = verifyFaceVectorPair(probe1, studentB, candidates);
  assert.equal(swapRes.valid, false);
  assert.equal(swapRes.reasonCode, 'FACE_CHANGED_DURING_LIVENESS');

  // Unmatched stranger rejected
  const stranger1 = makeUnitVector(200);
  const stranger2 = perturbVector(stranger1, 0.01, 4);
  const noMatch = verifyFaceVectorPair(stranger1, stranger2, candidates);
  assert.equal(noMatch.valid, false);
  assert.equal(noMatch.reasonCode, 'FACE_NOT_MATCHED');

  // Ambiguous match (< 0.04 margin) rejected in 1:N but accepted in 1:1
  const closeToA = perturbVector(studentA, 0.009, 9);
  const closeCandidates = [
    { accountId: 'acc-a', role: 'user', vectors: [studentA] },
    { accountId: 'acc-twin', role: 'user', vectors: [closeToA] }
  ];
  const ambig = verifyFaceVectorPair(probe1, probe2, closeCandidates, { requireSeparation: true });
  assert.equal(ambig.valid, false);
  assert.equal(ambig.reasonCode, 'AMBIGUOUS_MATCH');

  const directOneToOne = verifyFaceVectorPair(probe1, probe2, [closeCandidates[0]], { requireSeparation: false });
  assert.equal(directOneToOne.valid, true);
  assert.equal(directOneToOne.accountId, 'acc-a');
});

test('candidate cache & feature flag helpers behave deterministically', () => {
  invalidateFaceCandidatesCache();
  assert.equal(getCachedFaceCandidates('tenant-x'), null);
  setCachedFaceCandidates('tenant-x', [{ accountId: 'u1', role: 'user', vectors: [makeUnitVector(3)] }]);
  assert.equal(getCachedFaceCandidates('tenant-x')?.length, 1);
  assert.equal(getCachedFaceCandidates('tenant-y'), null);
  invalidateFaceCandidatesCache('tenant-x');
  assert.equal(getCachedFaceCandidates('tenant-x'), null);

  assert.equal(isFaceLoginFeatureEnabled(null), false);
  assert.equal(isFaceLoginFeatureEnabled({ face_login_enabled: 0 }), false);
  assert.equal(isFaceLoginFeatureEnabled({ face_login_enabled: '0' }), false);
  assert.equal(isFaceLoginFeatureEnabled({ face_login_enabled: 1 }), true);
  assert.equal(isFaceLoginFeatureEnabled({ face_login_enabled: true }), true);
  assert.equal(isFaceLoginFeatureEnabled({ face_login_enabled: '1' }), true);
});

test('structural guards: routing, server mounts, free-tier caching, security & lazy loading', () => {
  const routes = ['face/challenge', 'face/enroll', 'face/login', 'face/status', 'face/remove'];
  const slugRouter = readRepoFile('functions/[slug]/api/[[path]].ts');
  const serverTs = readRepoFile('server.ts');

  for (const r of routes) {
    assert.ok(slugRouter.includes(`'${r}'`) || slugRouter.includes(`"${r}"`), `Missing multi-tenant route ${r}`);
    assert.ok(serverTs.includes(`/api/${r}`), `Missing Express mount /api/${r}`);
  }

  // Migration keeps accounts(id) TEXT compatibility and defaults flag OFF
  const migration = readRepoFile('migrations/20261221_face_auth.sql');
  assert.ok(migration.includes('face_login_enabled INTEGER NOT NULL DEFAULT 0'));
  assert.ok(migration.includes('REFERENCES accounts(id) ON DELETE CASCADE'));
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));

  // Cloudflare Pages _headers caches /models/* immutably; sw.js does NOT precache models
  const headers = readRepoFile('public/_headers');
  assert.ok(headers.includes('/models/*'));
  assert.ok(headers.includes('immutable'));

  const sw = readRepoFile('public/sw.js');
  const precacheBlock = sw.match(/STATIC_PRECACHE\s*=\s*\[([\s\S]*?)\];/)?.[1] || '';
  assert.equal(precacheBlock.includes('/models/'), false, 'public/sw.js STATIC_PRECACHE must NOT precache AI models');
  assert.ok(sw.includes("FACE_MODELS_CACHE = 'kttt-face-models-v3'"));
  assert.ok(sw.includes('name !== FACE_MODELS_CACHE'), 'sw.js activate must preserve cached AI models');
  assert.ok(sw.includes("cachedCt.includes('text/html')"), 'sw.js must evict poisoned text/html model cache entries');
  assert.ok(sw.includes("!netCt.includes('text/html')"), 'sw.js must refuse to cache text/html responses for /models/*');

  // Login API enforces feature flag, single-use challenge, active/non-expired 1:N candidates, two-tier Fast-Pass + HTTP 428 blink fallback with rate-limit refund, and excludes privileged roles from 1:N
  const loginFn = readRepoFile('functions/api/face/login.ts');
  assert.ok(loginFn.includes('readFaceFeatureEnabled'));
  assert.ok(loginFn.includes('isPrivilegedFaceRole'));
  assert.ok(loginFn.includes('used_at IS NULL'));
  assert.ok(loginFn.includes('getAccountAccessStatus'));
  assert.ok(loginFn.includes('candidateAccess.allowed'));
  assert.ok(loginFn.includes('COALESCE(a.is_active, 1) != 0'));
  assert.ok(loginFn.includes('maxAttempts: 30'));
  assert.ok(loginFn.includes('verifyFaceMultiProbe'));
  assert.ok(loginFn.includes('refundSecurityAttempt'));
  assert.ok(loginFn.includes('428'));
  assert.ok(loginFn.includes('nextChallenge'));
  assert.ok(loginFn.includes('face-428'));
  assert.ok(loginFn.includes('setFaceSessionAnchor'));

  // Challenge API uses NAT-safe 1:N rate limit and probabilistic cleanup
  const challengeFn = readRepoFile('functions/api/face/challenge.ts');
  assert.ok(challengeFn.includes('__anon_1n__'));
  assert.ok(challengeFn.includes('Math.random() < 0.15'));

  // Enroll API guarantees 1-to-1 bijection among active accounts with pre-check + post-upsert concurrent race rollback
  const enrollFn = readRepoFile('functions/api/face/enroll.ts');
  assert.ok(enrollFn.includes('findDuplicateFaceOwner'));
  assert.ok(enrollFn.includes('getAccountAccessStatus'));
  assert.ok(enrollFn.includes('COALESCE(a.is_active, 1) != 0'));
  assert.ok(enrollFn.includes('FACE_ALREADY_REGISTERED_RACE'));
  assert.ok(enrollFn.includes('duplicateDistance'));
  assert.ok(enrollFn.includes('duplicateCentroidDistance'));
  assert.ok(enrollFn.includes('duplicateCosine'));
  assert.ok(enrollFn.includes('duplicateMedianDistance'));
  assert.ok(enrollFn.includes('ON CONFLICT(account_id) DO UPDATE'));

  // Account & profile deactivation/deletion/bulk-expiry invalidates 1:N face candidate & session anchor cache immediately
  assert.ok(readRepoFile('functions/api/accounts/[id].ts').includes('invalidateFaceCandidatesCache'));
  assert.ok(readRepoFile('functions/api/users/[id].ts').includes('invalidateFaceCandidatesCache'));
  assert.ok(readRepoFile('functions/api/accounts/bulk-expiry.ts').includes('invalidateFaceCandidatesCache'));
  assert.ok(readRepoFile('functions/api/users/bulk-expiry.ts').includes('invalidateFaceCandidatesCache'));

  // Express server re-signs /api/face/login tokens with auth_state, is_vip parity, and checks profile_active/profile_expiry_date
  assert.ok(serverTs.includes('auth_state: crypto.createHash'));
  assert.ok(serverTs.includes('profile_expiry_date'));
  assert.ok(serverTs.includes('login_method: \'face_ai\''));
  assert.ok(serverTs.includes('is_vip: Boolean(Number(acct.is_vip || 0))'));

  // Origin-allowlisted CORS helper (never wildcard *) & feature-flag delegation
  const httpHelper = readRepoFile('functions/api/face/_http.ts');
  assert.ok(httpHelper.includes('isAllowedApiOrigin'));
  assert.ok(httpHelper.includes('isFaceLoginFeatureEnabled'));
  assert.equal(httpHelper.includes("'*'"), false, '_http.ts must not use wildcard CORS');

  // UI modal floats above all app modals, runs pure @vladmandic/face-api with Dual-Resolution, Speculative Pre-Blink, Dual-Signal Blink Liveness, prevents Android WebView video stalls, safely assigns title/subtitle via textContent, and cleans up on tab hide/Escape
  const uiJs = readRepoFile('src/face-auth-ui.js');
  assert.ok(uiJs.includes("z-[20000000]"));
  assert.ok(uiJs.includes("overlay.style.zIndex = '20000000'"));
  assert.ok(uiJs.includes('document.fullscreenElement || document.body'));
  assert.ok(uiJs.includes('max-h-[calc(100dvh-1.25rem)]'));
  assert.ok(uiJs.includes("ev.key === 'Escape'"));
  assert.ok(uiJs.includes('autoplay playsinline muted'));
  assert.ok(uiJs.includes('webkit-playsinline'));
  assert.ok(uiJs.includes('titleEl.textContent'));
  assert.ok(uiJs.includes('subtitleEl.textContent'));
  assert.ok(uiJs.includes('visibilitychange'));
  assert.ok(uiJs.includes('nowMs - lastProcessedMs >= 180'));
  assert.ok(uiJs.includes('10_000'));
  assert.ok(uiJs.includes('loadFaceApi'));
  assert.ok(uiJs.includes('analyzeFaceFrame'));
  assert.ok(uiJs.includes('getHeadPoseFrom68Landmarks'));
  assert.ok(uiJs.includes('createDualSignalBlinkTracker'));
  assert.ok(uiJs.includes('createEyeMotionAnalyzer'));
  assert.ok(uiJs.includes('startSpeculativePreBlink'));
  assert.ok(uiJs.includes('extractBusy'));
  assert.ok(uiJs.includes('challengeFetchedAtMs'));
  assert.ok(uiJs.includes('CHALLENGE_PREFETCH_TTL_MS = 60_000'));
  assert.ok(uiJs.includes('Date.now() - challengeFetchedAtMs < CHALLENGE_PREFETCH_TTL_MS'));
  assert.ok(uiJs.includes('preBlinkCaptureId'));
  assert.ok(uiJs.includes('FACE_TRACK_INPUT_SIZE'));
  assert.ok(uiJs.includes('FACE_EXTRACT_INPUT_SIZE'));
  assert.equal(uiJs.includes('loadFullFaceLoginModels'), false, 'UI must not pull MediaPipe runtime');
  assert.equal(uiJs.includes('captureAlignedFaceFromMediaPipe'), false, 'UI must not reference removed MediaPipe crop helper');
  assert.equal(uiJs.includes('extractDescriptorFromAligned150'), false, 'UI must not reference removed MediaPipe aligned extractor');
  assert.ok(uiJs.includes('sampleCanvases'), 'Enroll must capture frames before running sequential ResNet-34');
  assert.ok(uiJs.includes('preSample1Promise'), 'Enroll must speculatively pre-extract Sample 1 while waiting for blink');
  assert.ok(uiJs.includes('preSample1CaptureId'), 'Enroll must invalidate stale pre-capture token on reset');
  assert.ok(uiJs.includes('Đã lấy mẫu 1/${ENROLL_TARGET_SAMPLES} — Hãy NHÁY MẮT 1 lần'), 'Enroll must prompt natural blink instead of head turn');
  assert.ok(uiJs.includes('createCompositeFaceSampler'));
  assert.ok(uiJs.includes('extractDescriptorFromAlignedBox'));
  assert.ok(uiJs.includes('blitAlignedBoxToSquareCanvas'));
  assert.ok(uiJs.includes('prefetchFaceLoginChallenge'));
  assert.ok(uiJs.includes('prefetchFaceEnrollChallenge'));
  assert.ok(uiJs.includes('consumePrefetchedEnrollChallenge'));
  assert.ok(uiJs.includes('prefetchedEnroll.fetchedAtMs'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MIN_SPAN_MS'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MIN_MOTION'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MIN_LUMA_STD'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MAX_CLIPPED'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MAX_YAW'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MAX_ROLL'));
  assert.ok(uiJs.includes('ENROLL_MAX_ROLL'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MIN_SHARPNESS'));
  assert.ok(uiJs.includes('ENROLL_PASSIVE_MIN_SCORE'));
  assert.ok(uiJs.includes('loadFullLandmark68Model'));
  assert.ok(uiJs.includes('extractDescriptorWithFullLandmarks'));
  assert.ok(uiJs.includes('isFullLandmark68Ready'));
  assert.ok(uiJs.includes('useFullLandmarks: true'));
  assert.ok(uiJs.includes('fastPassVectors'));
  assert.ok(uiJs.includes('preSample2Promise'));
  assert.ok(uiJs.includes('preSample2CaptureId'));
  assert.ok(uiJs.includes('startPreExtractSample2'));
  assert.ok(uiJs.includes('if (passiveProbes.length === 0) sample1Ear = ear;'));
  assert.ok(uiJs.includes('modalRunToken'));
  assert.ok(uiJs.includes('isModalStale'));
  assert.ok(uiJs.includes('needsMoreSpan'));
  assert.ok(uiJs.includes('openFrontCamera(videoEl, modalRunToken)'));
  assert.ok(uiJs.includes('openFrontCamera(videoEl, runToken)'));
  const passiveGapMatch = uiJs.match(/const PASSIVE_MIN_PROBE_GAP_MS\s*=\s*(\d+)/);
  const passiveSpanMatch = uiJs.match(/const PASSIVE_MIN_SPAN_MS\s*=\s*(\d+)/);
  const enrollTargetMatch = uiJs.match(/const ENROLL_TARGET_SAMPLES\s*=\s*(\d+)/);
  const enrollGapMatch = uiJs.match(/const ENROLL_PASSIVE_MIN_PROBE_GAP_MS\s*=\s*(\d+)/);
  const enrollSpanMatch = uiJs.match(/const ENROLL_PASSIVE_MIN_SPAN_MS\s*=\s*(\d+)/);
  assert.ok(passiveGapMatch && passiveSpanMatch && Number(passiveGapMatch[1]) * 2 >= Number(passiveSpanMatch[1]), 'Login passive gap must allow 3 probes to reach min span at any FPS');
  assert.ok(enrollTargetMatch && Number(enrollTargetMatch[1]) === 5, 'Enroll target sample count must be 5');
  assert.ok(
    enrollGapMatch &&
      enrollSpanMatch &&
      Number(enrollGapMatch[1]) * (Number(enrollTargetMatch[1]) - 1) >= Number(enrollSpanMatch[1]),
    'Enroll passive gap must allow 5 evenly spaced probes to reach min span without extra extraction'
  );
  assert.ok(uiJs.includes('scoreFaceFrameQuality'));
  assert.ok(uiJs.includes('loginRes.status === 428'));
  assert.ok(uiJs.includes('nextChallenge'));
  assert.equal(uiJs.includes('xoay mặt sang trái'), false, 'Enroll must not require turning head left');
  assert.equal(uiJs.includes('xoay mặt sang phải'), false, 'Enroll must not require turning head right');
  assert.equal(uiJs.includes('xoay nhẹ đầu'), false, 'Enroll error messages must not tell user to turn head');
  assert.ok(uiJs.includes('Đang phân tích mẫu ${i + 1}/${ENROLL_TARGET_SAMPLES}...'), 'Enroll must show live per-sample analysis progress');
  assert.equal(uiJs.includes('${subtitle}'), false, 'subtitle must not be interpolated into innerHTML');
  assert.equal(uiJs.includes('${title}'), false, 'title must not be interpolated into innerHTML');

  // Main shell prefetches enroll challenge only for unenrolled accounts when modal is not already open, and drops obsolete MediaPipe preload arg
  const mainJsEnroll = readRepoFile('src/main.js');
  assert.ok(mainJsEnroll.includes('prefetchFaceEnrollChallenge'));
  assert.ok(mainJsEnroll.includes("!document.getElementById('face-ai-modal-overlay')"));
  assert.equal(mainJsEnroll.includes('includeMediaPipe'), false, 'main.js must not pass obsolete includeMediaPipe flag');

  // AI client uses pure @vladmandic/face-api (~6.4 MiB with TinyLandmark68), safe monkeyPatch, WebGL warmup, Direct 150x150 ROI blit, Composite 96x48 sampler, and Cache API v3
  const clientJs = readRepoFile('src/face-auth-client.js');
  assert.ok(clientJs.includes('faceApiModulePromise = null'));
  assert.ok(clientJs.includes('buildSafeFaceApiEnvPatch'));
  assert.ok(clientJs.includes('createCanvasElement = () => document.createElement'));
  assert.ok(clientJs.includes('createImageElement = () => document.createElement'));
  assert.ok(clientJs.includes('createVideoElement = () => document.createElement'));
  assert.ok(clientJs.includes("FACE_MODELS_CACHE = 'kttt-face-models-v3'"));
  assert.ok(clientJs.includes('isPoisonedModelResponse'));
  assert.ok(clientJs.includes('minValidBytes'));
  assert.ok(clientJs.includes("headers.delete('content-encoding')"));
  assert.ok(clientJs.includes('triggerWarmup'));
  assert.ok(clientJs.includes('inputSize: FACE_TRACK_INPUT_SIZE'));
  assert.ok(clientJs.includes('options.inputSize || FACE_EXTRACT_INPUT_SIZE'));
  assert.ok(clientJs.includes('FACE_DESCRIPTOR_ROI_SIZE'));
  assert.ok(clientJs.includes('faceLandmark68TinyNet'));
  assert.ok(clientJs.includes('faceLandmark68Net'));
  assert.ok(clientJs.includes('loadFullLandmark68Model'));
  assert.ok(clientJs.includes('extractDescriptorWithFullLandmarks'));
  assert.ok(clientJs.includes('isFullLandmark68Ready'));
  assert.ok(clientJs.includes('isProgressTrackedBinary'));
  assert.ok(clientJs.includes('rawLandmarks?.shiftBy?.(sx, sy)'), 'Full landmark alignment must shift back to full frame coordinates');
  assert.equal(clientJs.includes('Math.max(detBox.width, detBox.height) * 1.45'), false, 'Full landmark crop must be tight detBox, not 1.45x padded');
  const fullLandmarkBlock = clientJs.match(/export async function extractDescriptorWithFullLandmarks[\s\S]*?\n\}/)?.[0] || '';
  assert.equal(fullLandmarkBlock.includes('runWithWebglCpuFallback'), false, 'Optional full landmark pass must not trigger permanent CPU fallback');
  assert.ok(clientJs.includes('useFullLandmarks'));
  assert.ok(clientJs.includes('resolveAlignedFaceBox'));
  assert.ok(
    clientJs.indexOf("result?.landmarks?.align?.(null, { useDlibAlignment: true })") <
      clientJs.indexOf('result?.alignedRect?.box'),
    'resolveAlignedFaceBox MUST unwrap alignDlib() Rect before alignedRect'
  );
  assert.ok(clientJs.includes('extractDescriptorFromAlignedBox'));
  assert.ok(clientJs.includes('createCompositeFaceSampler'));
  assert.ok(clientJs.includes('analyzeFaceFrame'));
  assert.ok(clientJs.includes('createDualSignalBlinkTracker'));
  assert.ok(clientJs.includes('createEyeMotionAnalyzer'));
  assert.ok(clientJs.includes('preloadFaceModels'));
  assert.ok(clientJs.includes('cachedModelFetch'));
  assert.ok(clientJs.includes('isWebglContextLost'));
  assert.ok(clientJs.includes('switchFaceApiToCpu'));
  assert.ok(clientJs.includes('EXTRACT_WEBGL_TIMEOUT_MS'));
  assert.ok(clientJs.includes('isAndroidDevice'));
  assert.ok(clientJs.includes("set('WEBGL_PACK', false)"));
  assert.equal(clientJs.includes('@mediapipe/tasks-vision'), false, 'Client must drop MediaPipe runtime import');
  assert.equal(FACE_TRACK_INPUT_SIZE, 160);
  assert.equal(FACE_DESCRIPTOR_ROI_SIZE, 150);
  assert.equal(FACE_EXTRACT_INPUT_SIZE, 192);

  // Backend uses AES-256-GCM payload vault with backward-compatible decoding across enroll, login & status
  const statusFn = readRepoFile('functions/api/face/status.ts');
  assert.ok(enrollFn.includes('encryptFacePayload'));
  assert.ok(enrollFn.includes('decodeStoredFaceVectors'));
  assert.ok(loginFn.includes('decodeStoredFaceVectors'));
  assert.ok(statusFn.includes('decodeStoredFaceVectors'));
  assert.equal(statusFn.includes('parseStoredFaceVectors'), false, 'status.ts must decode AES-256-GCM payloads asynchronously');

  // Main bundle lazy-loads face-auth-ui.js, offers password/face switcher in login modal, confirms before deleting face biometrics, and keeps password login intact
  const mainJs = readRepoFile('src/main.js');
  assert.ok(mainJs.includes("import('./face-auth-ui.js')"));
  assert.ok(mainJs.includes('login-mode-tab-password'));
  assert.ok(mainJs.includes('login-mode-tab-face'));
  assert.ok(mainJs.includes('window.switchLoginAuthMode'));
  assert.ok(mainJs.includes('preloadFaceModels?.()'));
  assert.ok(mainJs.includes('prefetchFaceLoginChallenge?.(curUsername)'));
  assert.ok(mainJs.includes('Bạn có chắc chắn muốn xóa dữ liệu khuôn mặt AI khỏi tài khoản?'));
  assert.equal(mainJs.includes('@vladmandic/face-api'), false, 'src/main.js must not statically import face-api');
  assert.equal(mainJs.includes('@mediapipe/tasks-vision'), false, 'src/main.js must not statically import mediapipe');

  // Verify every face-api manifest references an existing .bin asset under public/models/face_api (including TinyLandmark68)
  for (const name of ['tiny_face_detector_model', 'face_landmark_68_tiny_model', 'face_landmark_68_model', 'face_recognition_model']) {
    const manifest = JSON.parse(readRepoFile(`public/models/face_api/${name}-weights_manifest.json`));
    for (const group of manifest) {
      for (const binFile of group.paths || []) {
        const full = path.resolve(process.cwd(), 'public/models/face_api', binFile);
        assert.ok(fs.existsSync(full) && fs.statSync(full).size > 1000, `Missing or empty model file ${binFile}`);
      }
    }
  }
});

test('computeAdaptiveEarThresholds: calibrates reliably across narrow, normal, and wide eyes', () => {
  const narrow = computeAdaptiveEarThresholds(0.21);
  assert.ok(narrow.closedMax < narrow.openMin);
  assert.ok(narrow.openMin <= 0.21, 'resting narrow eye must qualify as open');
  assert.ok(narrow.closedMax >= 0.14 && narrow.closedMax <= 0.18);

  const normal = computeAdaptiveEarThresholds(0.28);
  assert.ok(normal.closedMax < normal.openMin);
  assert.ok(normal.openMin <= 0.28);

  const wide = computeAdaptiveEarThresholds(0.36);
  assert.equal(wide.closedMax, 0.24, 'wide eye closed threshold should cap at 0.24');
  assert.ok(wide.openMin < 0.36);
});

test('buildSafeFaceApiEnvPatch: preserves document.createElement wrappers to prevent Illegal constructor', () => {
  const prevDoc = (globalThis as any).document;
  const created: string[] = [];
  (globalThis as any).document = {
    createElement(tag: string) {
      created.push(tag);
      return { tagName: tag.toUpperCase() };
    }
  };
  try {
    const customFetch = async () => new Response('ok');
    const patch = buildSafeFaceApiEnvPatch(customFetch);
    assert.equal(patch.fetch, customFetch);
    assert.equal(typeof patch.createCanvasElement, 'function');
    assert.equal(typeof patch.createImageElement, 'function');
    assert.equal(typeof patch.createVideoElement, 'function');
    assert.equal(patch.createCanvasElement().tagName, 'CANVAS');
    assert.equal(patch.createImageElement().tagName, 'IMG');
    assert.equal(patch.createVideoElement().tagName, 'VIDEO');
    assert.deepEqual(created, ['canvas', 'img', 'video']);
  } finally {
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
});

test('percentileValue & createDualSignalBlinkTracker: calibrates, triggers speculative pre-capture, and detects EAR/contrast blinks', () => {
  assert.equal(percentileValue([], 0.72), 0);
  assert.equal(percentileValue([0.31, 0.25, 0.28, 0.30, 0.29], 0.72), 0.29);

  // EAR-based blink sequence
  const tracker = createDualSignalBlinkTracker();
  const s1 = tracker.update({ ear: 0.30, eyeContrast: 24, liveMotion: 0.5, nowMs: 100 });
  assert.equal(s1.state, 'calibrating');
  assert.equal(s1.shouldPreCapture, true);
  assert.equal(s1.blinked, false);

  const s2 = tracker.update({ ear: 0.29, eyeContrast: 25, liveMotion: 1.5, nowMs: 160 });
  assert.equal(s2.state, 'wait_blink');
  assert.equal(s2.shouldPreCapture, false);

  const s3 = tracker.update({ ear: 0.20, eyeContrast: 22, liveMotion: 2.0, nowMs: 220 });
  assert.equal(s3.state, 'closing');
  assert.equal(s3.blinked, false);

  // Too soon (< 50ms) does not prematurely complete
  const tooSoon = tracker.update({ ear: 0.30, eyeContrast: 25, liveMotion: 2.0, nowMs: 250 });
  assert.equal(tooSoon.blinked, false);

  const done = tracker.update({ ear: 0.30, eyeContrast: 25, liveMotion: 2.1, nowMs: 310 });
  assert.equal(done.state, 'done');
  assert.equal(done.blinked, true);

  // Tiny jitter / noise (-0.018) must NOT trigger a false blink or blurry v2 capture
  const noisy = createDualSignalBlinkTracker();
  noisy.update({ ear: 0.30, eyeContrast: 25, liveMotion: 1.5, nowMs: 100 });
  noisy.update({ ear: 0.295, eyeContrast: 25, liveMotion: 1.5, nowMs: 160 });
  const jitter = noisy.update({ ear: 0.282, eyeContrast: 24, liveMotion: 1.6, nowMs: 220 });
  assert.equal(jitter.state, 'wait_blink');
  assert.equal(jitter.blinked, false);

  // Contrast-drop + live motion blink sequence (for narrow eyes / glasses)
  const tracker2 = createDualSignalBlinkTracker();
  tracker2.update({ ear: 0.26, eyeContrast: 30, liveMotion: 1.6, nowMs: 100 });
  tracker2.update({ ear: 0.26, eyeContrast: 30, liveMotion: 1.6, nowMs: 180 });
  const cClose = tracker2.update({ ear: 0.255, eyeContrast: 20, liveMotion: 2.0, nowMs: 240 });
  assert.equal(cClose.state, 'closing');
  const cOpen = tracker2.update({ ear: 0.258, eyeContrast: 29, liveMotion: 2.0, nowMs: 295 });
  assert.equal(cOpen.blinked, true);
});

test('captureFaceCropSquare: centers unclipped square crop on face box and clamps cleanly to video bounds', () => {
  const draws: number[][] = [];
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage(_v: any, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) {
          draws.push([sx, sy, sw, sh, dx, dy, dw, dh]);
        }
      };
    }
  };
  const landscapeVideo = { videoWidth: 640, videoHeight: 480 };
  assert.equal(captureFaceCropSquare(landscapeVideo, { x: 20, y: 140, width: 160, height: 180 }, fakeCanvas, 256), true);
  assert.equal(fakeCanvas.width, 256);
  assert.equal(fakeCanvas.height, 256);
  const [sx, sy, sw, sh, dx, dy, dw, dh] = draws[0];
  assert.equal(sw, sh, 'crop must be strictly square to avoid distortion');
  assert.ok(sx >= 0 && sx + sw <= 640, `sx=${sx}, sw=${sw} out of bounds`);
  assert.ok(sy >= 0 && sy + sh <= 480, `sy=${sy}, sh=${sh} out of bounds`);
  assert.equal(dx, 0);
  assert.equal(dy, 0);
  assert.equal(dw, 256);
  assert.equal(dh, 256);
});

test('getHeadPoseFrom68Landmarks: computes yaw and framing safely for centered, turned, and distant faces', () => {
  assert.equal(getHeadPoseFrom68Landmarks(null, null, 640, 480), null);

  const makePositions = (noseX: number, leftX: number, rightX: number) => {
    const arr = new Array(68).fill(null).map(() => ({ x: 320, y: 240 }));
    arr[0] = { x: leftX, y: 240 };
    arr[16] = { x: rightX, y: 240 };
    arr[30] = { x: noseX, y: 250 };
    return arr;
  };

  const front = getHeadPoseFrom68Landmarks(
    { positions: makePositions(320, 220, 420) },
    { x: 220, y: 120, width: 200, height: 240 },
    640,
    480
  );
  assert.ok(front);
  assert.equal(front.centered, true);
  assert.equal(front.tooFar, false);
  assert.ok(Math.abs(front.yaw) < 0.01);

  const turnedFn = getHeadPoseFrom68Landmarks(
    { positions: () => makePositions(355, 220, 420) },
    { x: 220, y: 120, width: 200, height: 240 },
    640,
    480
  );
  assert.ok(turnedFn);
  assert.ok(turnedFn.yaw > 0.15);

  const far = getHeadPoseFrom68Landmarks(
    { positions: makePositions(320, 290, 350) },
    { x: 290, y: 200, width: 60, height: 70 },
    640,
    480
  );
  assert.ok(far);
  assert.equal(far.tooFar, true);
  assert.equal(far.centered, false);
  assert.equal(far.roll, 0);

  // Tilted eye line (~22 deg) must report non-zero roll angle accurately
  const tiltedPositions = makePositions(320, 220, 420);
  for (let i = 36; i <= 41; i++) tiltedPositions[i] = { x: 280, y: 200 };
  for (let i = 42; i <= 47; i++) tiltedPositions[i] = { x: 360, y: 232 };
  const tilted = getHeadPoseFrom68Landmarks(
    { positions: tiltedPositions },
    { x: 220, y: 120, width: 200, height: 240 },
    640,
    480
  );
  assert.ok(tilted);
  assert.ok(tilted.roll > 0.35 && tilted.roll < 0.42, `expected roll ~0.38 rad, got ${tilted.roll}`);
});

test('computeFaceCentroid128 & AES-256-GCM vault: roundtrips securely, preserves legacy JSON, and fails closed', async () => {
  const v1 = makeUnitVector(11);
  const v2 = perturbVector(v1, 0.01, 2);
  const v3 = perturbVector(v1, 0.015, 3);

  const centroid = computeFaceCentroid128([v1, v2, v3], 5);
  assert.equal(centroid.length, FACE_DIM);
  const cNorm = Math.sqrt(centroid.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(cNorm - 1) < 0.001, `expected unit centroid norm, got ${cNorm}`);
  assert.ok(euclideanDistance128(centroid, v1) < 0.05);

  const secret = 'unit-test-face-vault-secret-2026';
  const encrypted = await encryptFacePayload([v1, v2, v3], secret);
  assert.ok(encrypted.startsWith('v1.'));
  assert.equal(encrypted.split('.').length, 3);
  assert.equal(parseStoredFaceVectors(encrypted).length, 0, 'sync parser must not interpret encrypted payload as JSON');

  const decrypted = await decodeStoredFaceVectors(encrypted, secret);
  assert.equal(decrypted.length, 3);
  assert.ok(euclideanDistance128(decrypted[0], v1) < 1e-4);

  // Wrong secret / missing secret / tampered ciphertext all fail closed
  assert.deepEqual(await decodeStoredFaceVectors(encrypted, 'wrong-secret'), []);
  assert.deepEqual(await decodeStoredFaceVectors(encrypted, ''), []);
  const tampered = encrypted.slice(0, -4) + (encrypted.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.deepEqual(await decodeStoredFaceVectors(tampered, secret), []);

  // Legacy plaintext JSON array remains 100% readable
  const legacyJson = JSON.stringify([v1, v2, v3]);
  const legacyDecoded = await decodeStoredFaceVectors(legacyJson, secret);
  assert.equal(legacyDecoded.length, 3);
  assert.ok(euclideanDistance128(legacyDecoded[2], v3) < 1e-4);
});

test('blueprint v1.0.35: degenerate vectors rejected & Huber centroid outperforms naive mean under outlier', () => {
  assert.equal(isValidFaceVector128(new Array(FACE_DIM).fill(0)), false);
  assert.equal(isValidFaceVector128(new Array(FACE_DIM).fill(Number.NaN)), false);

  const core = makeUnitVector(31);
  const c1 = perturbVector(core, 0.01, 1);
  const c2 = perturbVector(core, 0.012, 2);
  const c3 = perturbVector(core, 0.014, 3);
  const outlier = makeUnitVector(77); // strong off-angle/noise sample

  const naiveMean = computeFaceCentroid128([c1, c2, c3, outlier], 0);
  const huberCentroid = computeHuberFaceCentroid128([c1, c2, c3, outlier], 0);
  assert.ok(
    euclideanDistance128(huberCentroid, core) < euclideanDistance128(naiveMean, core),
    'Huber-weighted centroid must stay strictly closer to true inlier cluster than naive mean'
  );
  assert.ok(cosineSimilarity128(huberCentroid, core) > 0.99);
});

test('blueprint v1.0.35: verifyTemporalProbeDiversity accepts natural variation, rejects static clone & person swap', () => {
  const base = makeUnitVector(55);
  const nat2 = perturbVector(base, 0.012, 5);
  const nat3 = perturbVector(base, 0.016, 6);
  assert.equal(verifyTemporalProbeDiversity([base, nat2, nat3]).ok, true);

  // Clone / frozen frame
  const cloneCheck = verifyTemporalProbeDiversity([base, base]);
  assert.equal(cloneCheck.ok, false);
  assert.equal(cloneCheck.reasonCode, 'STATIC_FRAME_DETECTED');

  // Mixed two different people
  const stranger = makeUnitVector(123);
  const swapCheck = verifyTemporalProbeDiversity([base, stranger]);
  assert.equal(swapCheck.ok, false);
  assert.equal(swapCheck.reasonCode, 'FACE_CHANGED_DURING_LIVENESS');
});

test('blueprint v1.0.35: verifyFaceMultiProbe Fast-Pass (Tier-1), HTTP 428 blink fallback, & anti-poisoning session anchor', () => {
  const alice = makeUnitVector(61);
  const aliceS2 = perturbVector(alice, 0.008, 2);
  const aliceS3 = perturbVector(alice, 0.011, 3);
  const bob = makeUnitVector(88);

  const candidates = [
    { accountId: 'acc-alice', role: 'user', vectors: [alice, aliceS2, aliceS3] },
    { accountId: 'acc-bob', role: 'user', vectors: [bob] }
  ];

  const probe1 = perturbVector(alice, 0.010, 4);
  const probe2 = perturbVector(alice, 0.013, 5);
  const probe3 = perturbVector(alice, 0.015, 6);

  const goodPassive = {
    mode: 'passive' as const,
    durationMs: 220,
    avgMotion: 1.4,
    lumaStd: 28,
    clippedRatio: 0.02,
    poseDelta: 0.004
  };

  // Tier-1 Fast-Pass succeeds cleanly when tight match & natural passive telemetry
  const fast = verifyFaceMultiProbe([probe1, probe2, probe3], candidates, {
    requireSeparation: true,
    livenessMode: 'passive',
    liveness: goodPassive
  });
  assert.equal(fast.valid, true);
  assert.equal(fast.fastPass, true);
  assert.equal(fast.accountId, 'acc-alice');
  assert.ok((fast.distance ?? 1) <= FACE_FASTPASS_THRESHOLD_PRIMARY);
  assert.equal(fast.canSaveAnchor, true);

  // Flat printed photo (low lumaStd) triggers HTTP 428 requireBlink instead of instant login
  const flatPhoto = verifyFaceMultiProbe([probe1, probe2, probe3], candidates, {
    requireSeparation: true,
    livenessMode: 'passive',
    liveness: { ...goodPassive, lumaStd: 4.0 }
  });
  assert.equal(flatPhoto.valid, false);
  assert.equal(flatPhoto.requireBlink, true);

  // Borderline lighting (distance ~0.44, between 0.42 Fast-Pass and 0.45 Tier-2) -> HTTP 428 then Tier-2 succeeds
  const border1 = normalizeFaceVectorL2(alice.map((x, i) => (i < 6 ? -x : x)), 0);
  const border2 = perturbVector(border1, 0.010, 9);
  const borderDist = euclideanDistance128(border1, alice);
  assert.ok(borderDist > FACE_FASTPASS_THRESHOLD_PRIMARY && borderDist < 0.49, `expected borderline dist, got ${borderDist}`);

  const tier1Border = verifyFaceMultiProbe([border1, border2], candidates, {
    requireSeparation: true,
    livenessMode: 'passive',
    liveness: goodPassive
  });
  assert.equal(tier1Border.valid, false);
  assert.equal(tier1Border.requireBlink, true);

  // Two near-identical candidates in 1:N MUST return AMBIGUOUS_MATCH immediately (no useless blink step-up)
  const twinCandidates = [
    { accountId: 'acc-alice', role: 'user', vectors: [alice, aliceS2, aliceS3] },
    { accountId: 'acc-twin', role: 'user', vectors: [perturbVector(alice, 0.009, 7)] }
  ];
  const ambigPassive = verifyFaceMultiProbe([probe1, probe2, probe3], twinCandidates, {
    requireSeparation: true,
    livenessMode: 'passive',
    liveness: goodPassive
  });
  assert.equal(ambigPassive.valid, false);
  assert.equal(ambigPassive.requireBlink, undefined);
  assert.equal(ambigPassive.reasonCode, 'AMBIGUOUS_MATCH');

  // Anti-Poisoning: even if an impostor vector is somehow injected as Alice's sessionAnchor,
  // impostor MUST still be rejected because root immutable centroid gate blocks it!
  const impostor = makeUnitVector(177);
  const imp2 = perturbVector(impostor, 0.01, 2);
  const poisonedAnchors = new Map([
    ['acc-alice', { vector: impostor, expiresAt: Date.now() + 60_000 }]
  ]);
  const poisonedAttempt = verifyFaceMultiProbe([impostor, imp2], candidates, {
    requireSeparation: true,
    livenessMode: 'blink',
    sessionAnchors: poisonedAnchors
  });
  assert.equal(poisonedAttempt.valid, false);
  assert.equal(poisonedAttempt.reasonCode, 'FACE_NOT_MATCHED');

  // Quality scorer & nod-rejection filter behave cleanly
  const sharpFront = scoreFaceFrameQuality({ score: 0.9, sharpness: 24, lumaStd: 40, clippedRatio: 0.01, yaw: 0.02, faceWidthRatio: 0.35 });
  const blurryGlare = scoreFaceFrameQuality({ score: 0.5, sharpness: 4, lumaStd: 10, clippedRatio: 0.3, yaw: 0.28, faceWidthRatio: 0.16 });
  assert.ok(sharpFront > blurryGlare);

  const nodTracker = createDualSignalBlinkTracker();
  nodTracker.update({ ear: 0.30, eyeContrast: 24, liveMotion: 1.5, noseYNorm: 0.50, nowMs: 100 });
  nodTracker.update({ ear: 0.29, eyeContrast: 24, liveMotion: 1.5, noseYNorm: 0.50, nowMs: 160 });
  const nodRes = nodTracker.update({ ear: 0.18, eyeContrast: 20, liveMotion: 2.0, noseYNorm: 0.62, nowMs: 220 });
  assert.equal(nodRes.nodRejected, true);
  assert.equal(nodRes.blinked, false);
});

test('resolveAlignedFaceBox: unwraps alignDlib() Rect directly (no .box), falls back safely on glitch boxes', () => {
  const detBox = { x: 100, y: 120, width: 200, height: 220 };
  const alignedRectBox = { x: 80, y: 95, width: 240, height: 260 };
  // Real @vladmandic/face-api alignDlib() returns a Rect/Box directly (NO .box property!)
  const dlibRect = { x: 96, y: 112, width: 208, height: 208 };

  const pickedDlib = resolveAlignedFaceBox({
    detection: { box: detBox },
    alignedRect: { box: alignedRectBox },
    landmarks: { align: () => dlibRect }
  });
  assert.deepEqual(pickedDlib, dlibRect);

  // Also handles FaceDetection wrapper ({ box }) safely
  const pickedWrapped = resolveAlignedFaceBox({
    detection: { box: detBox },
    alignedRect: { box: alignedRectBox },
    landmarks: { align: () => ({ box: dlibRect }) }
  });
  assert.deepEqual(pickedWrapped, dlibRect);

  // Tiny/shifted TinyLandmark68 glitch box MUST fall back to alignedRect.box instead of cropping garbage
  const glitchTiny = { x: 10, y: 10, width: 32, height: 32 };
  const pickedFallback = resolveAlignedFaceBox({
    detection: { box: detBox },
    alignedRect: { box: alignedRectBox },
    landmarks: { align: () => glitchTiny }
  });
  assert.deepEqual(pickedFallback, alignedRectBox);
});
