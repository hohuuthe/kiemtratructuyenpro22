import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isStaticBundleAssetPath, onRequest } from '../functions/_middleware';

test('public/_headers does not cache /assets/* immutably to prevent poisoned SPA HTML fallbacks', () => {
  const headers = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const assetsMatch = headers.match(/\/assets\/\*\s*\r?\n\s*Cache-Control:\s*([^\r\n]+)/);
  assert.ok(assetsMatch, 'Missing /assets/* Cache-Control rule in public/_headers');
  assert.doesNotMatch(assetsMatch[1], /immutable/i, '/assets/* must not be immutable when SPA fallback can return 200 text/html');
  assert.match(assetsMatch[1], /must-revalidate/i);
  assert.match(assetsMatch[1], /max-age=0/i);

  // /models/* remains immutable for fast Face AI model caching
  const modelsMatch = headers.match(/\/models\/\*\s*\r?\n\s*Cache-Control:\s*([^\r\n]+)/);
  assert.ok(modelsMatch, 'Missing /models/* Cache-Control rule in public/_headers');
  assert.match(modelsMatch[1], /immutable/i);
});

test('isStaticBundleAssetPath matches hashed /assets/* files only and leaves SPA tenant routes untouched', () => {
  assert.equal(isStaticBundleAssetPath('/assets/index-B1UwqiHP.js'), true);
  assert.equal(isStaticBundleAssetPath('/assets/main-CLFNBl62.css'), true);
  assert.equal(isStaticBundleAssetPath('/assets/KaTeX_Main-Regular.woff2'), true);
  assert.equal(isStaticBundleAssetPath('/thptabc'), false);
  assert.equal(isStaticBundleAssetPath('/'), false);
  assert.equal(isStaticBundleAssetPath('/api/settings'), false);
  assert.equal(isStaticBundleAssetPath('/components/tab-exam.html'), false);
});

test('Cloudflare middleware converts text/html SPA fallback for /assets/*.js into 404 no-store', async () => {
  const response = await onRequest({
    request: new Request('https://testpro.id.vn/assets/index-missing.js', {
      headers: { Origin: 'https://testpro.id.vn' },
    }),
    next: async () =>
      new Response('<!DOCTYPE html><html></html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
  } as any);

  assert.equal(response.status, 404);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/i);
  assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');
});

test('Cloudflare middleware passes valid JS assets and SPA tenant routes through unchanged', async () => {
  const jsRes = await onRequest({
    request: new Request('https://testpro.id.vn/assets/index-valid.js', {
      headers: { Origin: 'https://testpro.id.vn' },
    }),
    next: async () =>
      new Response('console.log(1);', {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript',
          'Cache-Control': 'public, max-age=0, must-revalidate',
        },
      }),
  } as any);
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get('Content-Type'), 'application/javascript');

  const tenantRes = await onRequest({
    request: new Request('https://testpro.id.vn/thptabc'),
    next: async () =>
      new Response('<!DOCTYPE html><html>SPA</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  } as any);
  assert.equal(tenantRes.status, 200);
  assert.match(tenantRes.headers.get('Content-Type') || '', /text\/html/i);
});

test('Cloudflare middleware converts text/html SPA fallback for /models/*.bin into 404 no-store', async () => {
  const { isStaticModelAssetPath } = await import('../functions/_middleware');
  assert.equal(isStaticModelAssetPath('/models/face_api/face_recognition_model.bin'), true);
  assert.equal(isStaticModelAssetPath('/models/face_api/tiny_face_detector_model-weights_manifest.json'), true);
  assert.equal(isStaticModelAssetPath('/thptabc'), false);

  const response = await onRequest({
    request: new Request('https://testpro.id.vn/models/face_api/face_recognition_model.bin'),
    next: async () =>
      new Response('<!DOCTYPE html><html></html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
  } as any);

  assert.equal(response.status, 404);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/i);
});
