import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FACE_DIM,
  FACE_ENROLL_DUPLICATE_ACCOUNT_MAX,
  FACE_MATCH_THRESHOLD_PRIMARY,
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
  verifyFaceVectorPair
} from '../src/face-auth-core.ts';
import {
  computeAdaptiveEarThresholds,
  computeDlibAlignedCropBox,
  getHeadPoseFromMediaPipe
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

  // Bijection invariant: duplicate threshold MUST be >= login primary threshold
  assert.ok(
    FACE_ENROLL_DUPLICATE_ACCOUNT_MAX >= FACE_MATCH_THRESHOLD_PRIMARY,
    `Duplicate threshold (${FACE_ENROLL_DUPLICATE_ACCOUNT_MAX}) must be >= primary login threshold (${FACE_MATCH_THRESHOLD_PRIMARY})`
  );

  // Already registered on another account (even when slightly shifted ~0.40 inside login threshold 0.45)
  const dupAcct = validateEnrollmentVectors([s1, s2, s3], [
    { accountId: 'acc-other', role: 'user', vectors: [perturbVector(base, 0.01, 7)] }
  ]);
  assert.equal(dupAcct.valid, false);
  assert.equal(dupAcct.reasonCode, 'FACE_ALREADY_REGISTERED');

  // Craft a vector strictly between 0.38 and 0.45 away from base and confirm findDuplicateFaceOwner catches it
  const shifted = normalizeFaceVectorL2(base.map((x, i) => (i < 6 ? -x : x)), 5);
  const shiftDist = euclideanDistance128(base, shifted);
  assert.ok(shiftDist > 0.38 && shiftDist < FACE_ENROLL_DUPLICATE_ACCOUNT_MAX, `expected dist in (0.38, 0.46), got ${shiftDist}`);
  assert.equal(findDuplicateFaceOwner([base], [{ accountId: 'acc-other', role: 'user', vectors: [shifted] }])?.accountId, 'acc-other');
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

  // Valid live match in 1:N
  const match = verifyFaceVectorPair(probe1, probe2, candidates, { requireSeparation: true });
  assert.equal(match.valid, true);
  assert.equal(match.accountId, 'acc-a');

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

  // Login API enforces feature flag, single-use challenge, active-only 1:N candidates, and excludes privileged roles from 1:N
  const loginFn = readRepoFile('functions/api/face/login.ts');
  assert.ok(loginFn.includes('readFaceFeatureEnabled'));
  assert.ok(loginFn.includes('isPrivilegedFaceRole'));
  assert.ok(loginFn.includes('used_at IS NULL'));
  assert.ok(loginFn.includes('getAccountAccessStatus'));
  assert.ok(loginFn.includes('COALESCE(a.is_active, 1) != 0'));
  assert.ok(loginFn.includes('maxAttempts: 30'));

  // Challenge API uses NAT-safe 1:N rate limit and probabilistic cleanup
  const challengeFn = readRepoFile('functions/api/face/challenge.ts');
  assert.ok(challengeFn.includes('__anon_1n__'));
  assert.ok(challengeFn.includes('Math.random() < 0.15'));

  // Enroll API guarantees 1-to-1 bijection with pre-check + post-upsert concurrent race rollback
  const enrollFn = readRepoFile('functions/api/face/enroll.ts');
  assert.ok(enrollFn.includes('findDuplicateFaceOwner'));
  assert.ok(enrollFn.includes('FACE_ALREADY_REGISTERED_RACE'));
  assert.ok(enrollFn.includes('ON CONFLICT(account_id) DO UPDATE'));

  // Express server re-signs /api/face/login tokens with auth_state and checks profile_active/profile_expiry_date
  assert.ok(serverTs.includes('auth_state: crypto.createHash'));
  assert.ok(serverTs.includes('profile_expiry_date'));
  assert.ok(serverTs.includes('login_method: \'face_ai\''));

  // Origin-allowlisted CORS helper (never wildcard *) & feature-flag delegation
  const httpHelper = readRepoFile('functions/api/face/_http.ts');
  assert.ok(httpHelper.includes('isAllowedApiOrigin'));
  assert.ok(httpHelper.includes('isFaceLoginFeatureEnabled'));
  assert.equal(httpHelper.includes("'*'"), false, '_http.ts must not use wildcard CORS');

  // UI modal floats above all app modals, restores MediaPipe primary via loadFullFaceLoginModels, prevents Android WebView video stalls, safely assigns title/subtitle via textContent, cleans up on tab hide/Escape, and guards MediaPipe timestamps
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
  assert.ok(uiJs.includes('lastMediaPipeTs + 1'));
  assert.ok(uiJs.includes('nowMs - lastProcessedMs >= 180'));
  assert.ok(uiJs.includes('10_000'));
  assert.ok(uiJs.includes('loadFullFaceLoginModels'));
  assert.ok(uiJs.includes('getHeadPoseFromMediaPipe'));
  assert.ok(uiJs.includes('computeAdaptiveEarThresholds'));
  // Ensure BOTH Enroll and Login share loadFullFaceLoginModels (zero standalone loadFaceApi regression)
  assert.equal((uiJs.match(/loadFullFaceLoginModels\(/g) || []).length >= 2, true, 'Both enroll and login must use loadFullFaceLoginModels');
  assert.equal(uiJs.includes('loadFaceApi('), false, 'UI must load combined MediaPipe + face-api models consistently');
  assert.ok(uiJs.includes('sampleCanvases'), 'Enroll must capture frames before running sequential ResNet-34');
  assert.ok(uiJs.includes('Đang phân tích mẫu ${i + 1}/3...'), 'Enroll must show live per-sample analysis progress');
  assert.equal(uiJs.includes('${subtitle}'), false, 'subtitle must not be interpolated into innerHTML');
  assert.equal(uiJs.includes('${title}'), false, 'title must not be interpolated into innerHTML');

  // AI client restores MediaPipe modelAssetBuffer, strips content-encoding before caching, and persists models in Cache API v3
  const clientJs = readRepoFile('src/face-auth-client.js');
  assert.ok(clientJs.includes('faceApiModulePromise = null'));
  assert.ok(clientJs.includes('mediaPipeLandmarkerPromise = null'));
  assert.ok(clientJs.includes("FACE_MODELS_CACHE = 'kttt-face-models-v3'"));
  assert.ok(clientJs.includes("headers.delete('content-encoding')"));
  assert.ok(clientJs.includes('modelAssetBuffer'));
  assert.ok(clientJs.includes('loadFullFaceLoginModels'));
  assert.ok(clientJs.includes('FACE_PROBE_SIZE = 256'));
  assert.ok(clientJs.includes('preloadFaceModels'));
  assert.ok(clientJs.includes('cachedModelFetch'));
  assert.ok(clientJs.includes('isWebglContextLost'));
  assert.ok(clientJs.includes('copyToCleanCanvas'));
  assert.ok(clientJs.includes('switchFaceApiToCpu'));
  assert.ok(clientJs.includes('EXTRACT_WEBGL_TIMEOUT_MS'));
  assert.ok(clientJs.includes('isAndroidDevice'));
  assert.ok(clientJs.includes("set('WEBGL_PACK', false)"));
  assert.ok(clientJs.includes('computeDlibAlignedCropBox'));
  assert.ok(clientJs.includes('extractDescriptorFromAligned150'));
  assert.ok(uiJs.includes('captureAlignedFaceFromMediaPipe'));
  assert.ok(uiJs.includes('extractDescriptorFromAligned150'));

  // Main bundle lazy-loads face-auth-ui.js, offers password/face switcher in login modal, confirms before deleting face biometrics, and keeps password login intact
  const mainJs = readRepoFile('src/main.js');
  assert.ok(mainJs.includes("import('./face-auth-ui.js')"));
  assert.ok(mainJs.includes('login-mode-tab-password'));
  assert.ok(mainJs.includes('login-mode-tab-face'));
  assert.ok(mainJs.includes('window.switchLoginAuthMode'));
  assert.ok(mainJs.includes('preloadFaceModels?.({ includeMediaPipe: true })'));
  assert.ok(mainJs.includes('Bạn có chắc chắn muốn xóa dữ liệu khuôn mặt AI khỏi tài khoản?'));
  assert.equal(mainJs.includes('@vladmandic/face-api'), false, 'src/main.js must not statically import face-api');
  assert.equal(mainJs.includes('@mediapipe/tasks-vision'), false, 'src/main.js must not statically import mediapipe');

  // Verify every face-api manifest references an existing .bin asset under public/models/face_api
  for (const name of ['tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model']) {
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

test('getHeadPoseFromMediaPipe: computes yaw and framing safely for centered, turned, and off-frame faces', () => {
  assert.equal(getHeadPoseFromMediaPipe(null), null);
  assert.equal(getHeadPoseFromMediaPipe({ faceLandmarks: [[]] }), null);

  const makeLandmarks = ({ noseX, leftX, rightX, topY, bottomY }) => {
    const arr = new Array(468).fill(null).map(() => ({ x: 0.5, y: 0.5 }));
    arr[1] = { x: noseX, y: 0.52 };
    arr[234] = { x: leftX, y: 0.5 };
    arr[454] = { x: rightX, y: 0.5 };
    arr[10] = { x: 0.5, y: topY };
    arr[152] = { x: 0.5, y: bottomY };
    return arr;
  };

  const front = getHeadPoseFromMediaPipe({
    faceLandmarks: [makeLandmarks({ noseX: 0.5, leftX: 0.35, rightX: 0.65, topY: 0.25, bottomY: 0.75 })]
  });
  assert.ok(front);
  assert.equal(front.centered, true);
  assert.ok(Math.abs(front.yaw) < 0.01);

  const turned = getHeadPoseFromMediaPipe({
    faceLandmarks: [makeLandmarks({ noseX: 0.56, leftX: 0.35, rightX: 0.65, topY: 0.25, bottomY: 0.75 })]
  });
  assert.ok(turned);
  assert.equal(turned.centered, true);
  assert.ok(turned.yaw > 0.15);

  const tooFar = getHeadPoseFromMediaPipe({
    faceLandmarks: [makeLandmarks({ noseX: 0.5, leftX: 0.45, rightX: 0.55, topY: 0.45, bottomY: 0.55 })]
  });
  assert.ok(tooFar);
  assert.equal(tooFar.centered, false);
  assert.equal(tooFar.tooFar, true);

  const portraitOk = getHeadPoseFromMediaPipe({
    faceLandmarks: [makeLandmarks({ noseX: 0.5, leftX: 0.42, rightX: 0.58, topY: 0.40, bottomY: 0.60 })]
  });
  assert.ok(portraitOk);
  assert.equal(portraitOk.centered, true);
  assert.equal(portraitOk.tooFar, false);
});

test('computeDlibAlignedCropBox: matches dLib Eo=0.45 / Fo=0.50 / Do=0.43 crop math from MediaPipe landmarks', () => {
  assert.equal(computeDlibAlignedCropBox(null, 640, 480), null);
  assert.equal(computeDlibAlignedCropBox([], 640, 480), null);

  const lm = new Array(468).fill(null).map(() => ({ x: 0.5, y: 0.5 }));
  // Left eye around (0.4, 0.4) -> (256, 192)
  for (const idx of [33, 133, 159, 145]) lm[idx] = { x: 0.4, y: 0.4 };
  // Right eye around (0.6, 0.4) -> (384, 192)
  for (const idx of [362, 263, 386, 374]) lm[idx] = { x: 0.6, y: 0.4 };
  // Mouth around (0.5, 0.65) -> (320, 312)
  for (const idx of [61, 291, 0, 13, 14, 17]) lm[idx] = { x: 0.5, y: 0.65 };

  const box = computeDlibAlignedCropBox(lm, 640, 480);
  assert.ok(box);
  assert.ok(box.size >= 290 && box.size <= 310, `expected dLib size ~302, got ${box.size}`);
  assert.ok(box.x >= 160 && box.x <= 180, `expected x ~169, got ${box.x}`);
  assert.ok(box.y >= 90 && box.y <= 115, `expected y ~102, got ${box.y}`);
});
