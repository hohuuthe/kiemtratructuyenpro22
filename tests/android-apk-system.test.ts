import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  validateApkDownloadUrl,
  validateSha256Hex,
  serializeApkReleaseRow
} from '../functions/_lib/androidApkSchema';
import {
  onRequestGet,
  onRequestPost
} from '../functions/api/android-apk-version';
import { configureAndroidCapacitorProject } from '../scripts/cau_hinh_android_capacitor.mjs';
import { publishApkReleaseToNeon, computeApkFileMetrics } from '../scripts/phat_hanh_apk_neon.mjs';
import {
  validateFcmRegistrationToken,
  inspectAndLoadFcmConfig,
  sendFcmBatch,
  ANDROID_HIGH_PRIORITY_CHANNEL_ID
} from '../functions/_lib/fcmEdge';

function createMockApkDb() {
  let storedRow: any = null;
  let tableCreated = false;
  return {
    connectionUrl: `mock-apk-${Math.random().toString(36).slice(2)}`,
    prepare(sql: string) {
      const argsList: any[] = [];
      return {
        bind(...args: any[]) {
          argsList.push(...args);
          return this;
        },
        async first() {
          if (sql.includes('information_schema.tables')) {
            return { cnt: tableCreated ? 1 : 0 };
          }
          if (sql.includes('FROM android_apk_releases')) {
            return storedRow;
          }
          return null;
        },
        async run() {
          if (sql.includes('CREATE TABLE IF NOT EXISTS android_apk_releases')) {
            tableCreated = true;
            return { success: true };
          }
          if (sql.includes('INSERT INTO android_apk_releases')) {
            storedRow = {
              version_code: argsList[0],
              version_name: argsList[1],
              apk_url: argsList[2],
              sha256: argsList[3],
              file_size_bytes: argsList[4],
              release_notes: argsList[5],
              mandatory: argsList[6],
              release_tag: argsList[7],
              published_at: argsList[8],
              updated_at: argsList[9]
            };
            return { success: true };
          }
          return { success: true };
        }
      };
    }
  };
}

test('validateApkDownloadUrl accepts trusted HTTPS hosts and rejects insecure or untrusted URLs', () => {
  assert.equal(
    validateApkDownloadUrl('https://github.com/user/repo/releases/download/apk-v1.0.1/App.apk').ok,
    true
  );
  assert.equal(
    validateApkDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/app.apk').ok,
    true
  );
  assert.equal(validateApkDownloadUrl('https://testpro.id.vn/downloads/app.apk').ok, true);
  assert.equal(validateApkDownloadUrl('http://github.com/user/repo/app.apk').ok, false);
  assert.equal(validateApkDownloadUrl('javascript:alert(1)').ok, false);
  assert.equal(validateApkDownloadUrl('https://127.0.0.1/app.apk').ok, false);
  assert.equal(validateApkDownloadUrl('https://evil.example.com/app.apk').ok, false);
});

test('validateSha256Hex validates exact 64-character hex digest', () => {
  const validHash = crypto.createHash('sha256').update('sample-apk').digest('hex');
  assert.equal(validateSha256Hex(validHash.toUpperCase()).ok, true);
  assert.equal(validateSha256Hex('abc123').ok, false);
  assert.equal(validateSha256Hex('g'.repeat(64)).ok, false);
});

test('/api/android-apk-version enforces admin/secret auth, validates inputs, and persists metadata', async () => {
  const db = createMockApkDb();
  const validHash = crypto.createHash('sha256').update('apk-v1.0.7').digest('hex');
  const env = { APK_RELEASE_SECRET: 'test-release-secret-999' };
  const data = { __testDb: db };

  // 1. Initial GET returns hasRelease: false
  const resEmpty = await onRequestGet({
    request: new Request('https://testpro.id.vn/api/android-apk-version'),
    env,
    data
  } as any);
  assert.equal(resEmpty.status, 200);
  const emptyJson: any = await resEmpty.json();
  assert.equal(emptyJson.ok, true);
  assert.equal(emptyJson.data.hasRelease, false);

  // 2. Unauthenticated POST is blocked with 403
  const resForbidden = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/android-apk-version', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        versionCode: 7,
        versionName: '1.0.7',
        apkUrl: 'https://github.com/org/app/releases/download/apk-v1.0.7/KiemTraTrucTuyen_v1.0.7.apk',
        sha256: validHash
      })
    }),
    env,
    data
  } as any);
  assert.equal(resForbidden.status, 403);

  // 3. Invalid APK host is blocked with 400
  const resBadUrl = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/android-apk-version', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Apk-Release-Secret': 'test-release-secret-999'
      },
      body: JSON.stringify({
        versionCode: 7,
        versionName: '1.0.7',
        apkUrl: 'https://untrusted.attacker.test/app.apk',
        sha256: validHash
      })
    }),
    env,
    data
  } as any);
  assert.equal(resBadUrl.status, 400);

  // 4. Valid authorized POST saves metadata and subsequent GET returns it
  const resSave = await onRequestPost({
    request: new Request('https://testpro.id.vn/api/android-apk-version', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Apk-Release-Secret': 'test-release-secret-999'
      },
      body: JSON.stringify({
        versionCode: 7,
        versionName: '1.0.7',
        apkUrl: 'https://github.com/org/app/releases/download/apk-v1.0.7/KiemTraTrucTuyen_v1.0.7.apk',
        sha256: validHash,
        fileSizeBytes: 18_500_000,
        releaseNotes: '- Tối ưu tốc độ mở đề thi\n- Hỗ trợ tự cập nhật mượt mà',
        mandatory: true
      })
    }),
    env,
    data
  } as any);
  assert.equal(resSave.status, 200);

  const resGet = await onRequestGet({
    request: new Request('https://testpro.id.vn/api/android-apk-version'),
    env,
    data
  } as any);
  const getJson: any = await resGet.json();
  assert.equal(getJson.ok, true);
  assert.equal(getJson.data.hasRelease, true);
  assert.equal(getJson.data.versionCode, 7);
  assert.equal(getJson.data.versionName, '1.0.7');
  assert.equal(getJson.data.sha256, validHash);
  assert.equal(getJson.data.mandatory, true);
  assert.equal(getJson.data.fileSizeBytes, 18_500_000);
});

test('cau_hinh_android_capacitor.mjs generates valid Android Manifest, FileProvider, 2 Java plugins & MainActivity', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kttt-android-test-'));
  try {
    const androidDir = path.join(tmpDir, 'android');
    const appDir = path.join(androidDir, 'app');
    const mainDir = path.join(appDir, 'src', 'main');
    fs.mkdirSync(mainDir, { recursive: true });

    fs.writeFileSync(
      path.join(androidDir, 'build.gradle'),
      `buildscript {\n    dependencies {\n        classpath 'com.android.tools.build:gradle:8.7.2'\n    }\n}\n`
    );
    fs.writeFileSync(
      path.join(appDir, 'build.gradle'),
      `android {\n    defaultConfig {\n        applicationId "vn.edu.kiemtratructuyen.android"\n        versionCode 1\n        versionName "1.0"\n    }\n}\n`
    );
    fs.writeFileSync(
      path.join(mainDir, 'AndroidManifest.xml'),
      `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="Kiểm Tra TT">\n    </application>\n</manifest>\n`
    );

    const result = configureAndroidCapacitorProject({
      androidDir,
      verCode: 42,
      verName: '1.0.42'
    });

    assert.equal(result.verCode, 42);
    assert.equal(result.verName, '1.0.42');

    const gradle = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
    assert.match(gradle, /versionCode 42/);
    assert.match(gradle, /versionName "1\.0\.42"/);

    const manifest = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
    assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS/);
    assert.match(manifest, /android\.permission\.WAKE_LOCK/);
    assert.match(manifest, /android\.permission\.RECEIVE_BOOT_COMPLETED/);
    assert.match(manifest, /android\.permission\.USE_BIOMETRIC/);
    assert.match(manifest, /com\.google\.firebase\.messaging\.default_notification_channel_id/);
    assert.match(manifest, /android:name="\.KiemTraThongBaoJobService"/);
    assert.match(manifest, /androidx\.core\.content\.FileProvider/);

    const filePaths = fs.readFileSync(path.join(mainDir, 'res', 'xml', 'file_paths.xml'), 'utf8');
    assert.match(filePaths, /name="apk_updates"/);

    const pkgDir = path.join(mainDir, 'java', 'vn', 'edu', 'kiemtratructuyen', 'android');
    const updaterJava = fs.readFileSync(path.join(pkgDir, 'CapNhatApkPlugin.java'), 'utf8');
    assert.match(updaterJava, /@CapacitorPlugin\(name = "CapNhatApk"\)/);
    assert.match(updaterJava, /MessageDigest\.getInstance\("SHA-256"\)/);
    assert.match(updaterJava, /canRequestPackageInstalls/);

    const soundJava = fs.readFileSync(path.join(pkgDir, 'ThongBaoAmThanhPlugin.java'), 'utf8');
    assert.match(soundJava, /name = "ThongBaoAmThanh"/);
    assert.match(soundJava, /Manifest\.permission\.POST_NOTIFICATIONS/);
    assert.match(soundJava, /public void kiemTraQuyenThongBao/);
    assert.match(soundJava, /public void yeuCauQuyenThongBao/);
    assert.match(soundJava, /public void moCaiDatThongBaoHeThong/);
    assert.match(soundJava, /public void hienThiThongBaoLocal/);
    assert.match(soundJava, /public void kiemTraHoTroPushNen/);
    assert.match(soundJava, /public void dongBoPhienNhanThongBaoNen/);
    assert.match(soundJava, /public void xoaPhienNhanThongBaoNen/);
    assert.match(soundJava, /public void moCaiDatPinKhongHanChe/);
    assert.match(soundJava, /ACTION_APP_NOTIFICATION_SETTINGS/);
    assert.match(soundJava, /MediaStore\.Downloads/);

    const jobJava = fs.readFileSync(path.join(pkgDir, 'KiemTraThongBaoJobService.java'), 'utf8');
    assert.match(jobJava, /extends JobService/);
    assert.match(jobJava, /setPersisted\(true\)/);
    assert.match(jobJava, /VISIBILITY_PUBLIC/);
    assert.match(jobJava, /isTrustedOrigin/);

    const mainJava = fs.readFileSync(path.join(pkgDir, 'MainActivity.java'), 'utf8');
    assert.match(mainJava, /registerPlugin\(CapNhatApkPlugin\.class\)/);
    assert.match(mainJava, /registerPlugin\(ThongBaoAmThanhPlugin\.class\)/);
    assert.match(mainJava, /KiemTraThongBaoJobService\.ensureNotificationChannel/);
    assert.match(mainJava, /requestNotificationPermissionOnFirstLaunch/);
    assert.match(mainJava, /Manifest\.permission\.POST_NOTIFICATIONS/);
    assert.match(mainJava, /ViewCompat\.setOnApplyWindowInsetsListener/);
    assert.match(mainJava, /WindowInsetsCompat\.Type\.systemBars\(\)/);
    assert.match(mainJava, /WindowInsetsCompat\.Type\.displayCutout\(\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('phat_hanh_apk_neon.mjs dry-run computes exact SHA-256 and reads Vietnamese release notes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kttt-apk-pub-'));
  try {
    const fakeApkPath = path.join(tmpDir, 'KiemTraTrucTuyen_v1.0.9.apk');
    const content = Buffer.from('PK\x03\x04fake-signed-android-apk-payload');
    fs.writeFileSync(fakeApkPath, content);

    const expectedSha = crypto.createHash('sha256').update(content).digest('hex');
    const metrics = computeApkFileMetrics(fakeApkPath);
    assert.equal(metrics.sha256, expectedSha);
    assert.equal(metrics.fileSizeBytes, content.length);

    const payload = await publishApkReleaseToNeon({
      dryRun: true,
      apkPath: fakeApkPath,
      apkUrl: 'https://github.com/org/KTTT_APK/releases/download/apk-v1.0.9/KiemTraTrucTuyen_v1.0.9.apk',
      versionCode: 9,
      versionName: '1.0.9',
      mandatory: false
    });

    assert.equal(payload.sha256, expectedSha);
    assert.equal(payload.versionCode, 9);
    assert.ok(payload.releaseNotes.length > 10);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Capacitor config, workflow YAML, release notes, and .gitignore are properly structured', () => {
  const capConfig = JSON.parse(fs.readFileSync(path.resolve('capacitor.config.json'), 'utf8'));
  assert.equal(capConfig.appId, 'vn.edu.kiemtratructuyen.android');
  assert.equal(capConfig.webDir, 'dist');
  assert.equal(capConfig.server?.androidScheme, 'https');

  const workflow = fs.readFileSync(
    path.resolve('.github/workflows/build_android_capacitor_apk.yml'),
    'utf8'
  );
  assert.match(workflow, /cap add android/);
  assert.match(workflow, /cau_hinh_android_capacitor\.mjs/);
  assert.match(workflow, /zipalign/);
  assert.match(workflow, /apksigner/);
  assert.match(workflow, /phat_hanh_apk_neon\.mjs/);

  const gitignore = fs.readFileSync(path.resolve('.gitignore'), 'utf8');
  assert.match(gitignore, /^android\/$/m);
  assert.match(gitignore, /^\*\.keystore$/m);

  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(indexHtml, /id="app-header-version"/);

  const viteCfg = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');
  assert.match(viteCfg, /__APP_WEB_VERSION__/);

  assert.equal(serializeApkReleaseRow(null).hasRelease, false);
});

test('FCM HTTP v1 engine validates tokens, signs RS256 OAuth JWT, dispatches HIGH priority Android push, and detects UNREGISTERED tokens', async () => {
  const validTokenA = 'eK9x8QpLmN2vR7tY4wZ1aB3cD5eF6gH8iJ0kL2mN4oP6qR8sT0uV2wX4yZ6:APA91bF_valid_token_1234567890';
  const validTokenB = 'zX8cV6bN4mK2jH0gF8dS6aP4oI2uY0tR8eW6qA4sD2fG0hJ8kL6mN4pQ2rS:APA91bF_expired_token_0987654321';
  assert.equal(validateFcmRegistrationToken(validTokenA).valid, true);
  assert.equal(validateFcmRegistrationToken('short').valid, false);
  assert.equal(validateFcmRegistrationToken('https://evil.example.com/inject').valid, false);

  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const serviceAccountJson = JSON.stringify({
    project_id: 'kttt-android-test',
    client_email: 'fcm-sender@kttt-android-test.iam.gserviceaccount.com',
    private_key: pem
  });
  const base64ServiceAccount = Buffer.from(serviceAccountJson, 'utf8').toString('base64');

  const cfgRes = await inspectAndLoadFcmConfig({ FIREBASE_SERVICE_ACCOUNT_JSON: base64ServiceAccount });
  assert.equal(cfgRes.status.readyToSend, true);
  assert.equal(cfgRes.status.projectId, 'kttt-android-test');

  const capturedBodies: any[] = [];
  const mockFetch: typeof fetch = async (input: any, init?: any) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-google-oauth-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (url === 'https://fcm.googleapis.com/v1/projects/kttt-android-test/messages:send') {
      const parsed = JSON.parse(String(init?.body || '{}'));
      capturedBodies.push(parsed);
      if (parsed.message?.token === validTokenB) {
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ name: 'projects/kttt-android-test/messages/1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const batch = await sendFcmBatch(
    [validTokenA, validTokenB, validTokenA],
    {
      id: 'notif-fcm-1',
      title: 'Lịch kiểm tra mới',
      body: 'Đề kiểm tra đã mở, vui lòng vào làm bài.',
      url: '/?open_notifications=1&notif_id=notif-fcm-1'
    },
    { FIREBASE_SERVICE_ACCOUNT_JSON: base64ServiceAccount },
    { urgency: 'high', ttl: 86400, fetchImpl: mockFetch }
  );

  assert.equal(batch.sent, 1);
  assert.equal(batch.failed, 1);
  assert.deepEqual(batch.expiredEndpoints, [`fcm://${validTokenB}`]);
  assert.equal(capturedBodies.length, 2);
  assert.equal(capturedBodies[0].message.android.priority, 'HIGH');
  assert.equal(capturedBodies[0].message.android.notification.channel_id, ANDROID_HIGH_PRIORITY_CHANNEL_ID);
  assert.equal(capturedBodies[0].message.android.notification.visibility, 'PUBLIC');
});
