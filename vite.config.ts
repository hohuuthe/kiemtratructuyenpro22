import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const pkgVersion = (() => {
  try {
    const raw = fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw);
    return String(parsed?.version || '1.0.0').trim() || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

const appWebVersion = String(
  process.env.VITE_WEB_VERSION ||
  process.env.VITE_APP_VERSION ||
  process.env.VITE_ANDROID_VER_NAME ||
  pkgVersion
).trim() || '1.0.0';

const buildTimestamp = (() => {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
})();

const appBuildId = String(
  process.env.CF_PAGES_COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  process.env.COMMIT_SHA ||
  `local-${Date.now()}`
);
const appBuildIso = new Date().toISOString();

const appVersionPlugin: Plugin = {
  name: 'app-version-manifest',
  configureServer(server) {
    server.middlewares.use('/version.json', (_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.end(JSON.stringify({
        version: appBuildId,
        webVersion: appWebVersion,
        buildTime: buildTimestamp,
        buildIso: appBuildIso
      }));
    });
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({
        version: appBuildId,
        webVersion: appWebVersion,
        buildTime: buildTimestamp,
        buildIso: appBuildIso
      }, null, 2)
    });
  },
  transformIndexHtml(html) {
    return html.replace(/__APP_BUILD_ID__/g, appBuildId);
  }
};

const skipHugeDevSourcemapPlugin: Plugin = {
  name: 'skip-huge-dev-sourcemap',
  apply: 'serve',
  enforce: 'post',
  transform(code, id) {
    const normalized = id.split('?')[0].replace(/\\/g, '/');
    if (normalized.endsWith('/src/main.js')) {
      // src/main.js is plain JS (~1.6MB); emitting a full inline base64 sourcemap inflates
      // the dev response to >10MB uncompressed and causes proxy/module fetch timeouts.
      return { code, map: { mappings: '' } };
    }
    return null;
  }
};

export default defineConfig({
  plugins: [tailwindcss(), appVersionPlugin, skipHugeDevSourcemapPlugin],
  define: {
    '__APP_BUILD_ID__': JSON.stringify(appBuildId),
    '__APP_BUILD_TIME__': JSON.stringify(buildTimestamp),
    '__APP_WEB_VERSION__': JSON.stringify(appWebVersion),
    '__ANDROID_VER_CODE__': JSON.stringify(Number(process.env.VITE_ANDROID_VER_CODE || 1)),
    '__ANDROID_VER_NAME__': JSON.stringify(String(process.env.VITE_ANDROID_VER_NAME || pkgVersion)),
    '__APK_API_ORIGIN__': JSON.stringify(String(process.env.VITE_API_ORIGIN || '')),
    'process.env.GEMINI_API_KEY': JSON.stringify(process.env.GEMINI_API_KEY),
    'process.env.APP_URL': JSON.stringify(process.env.APP_URL),
  },
  optimizeDeps: {
    entries: ['index.html', 'src/bootstrap.js', 'src/main.js'],
    include: [
      '@xmldom/xmldom',
      'docx',
      'docx/math',
      'html2canvas-pro',
      'jspdf',
      'jsqr',
      'jszip',
      'katex',
      'katex/dist/contrib/mhchem.js',
      'qrcode',
      'xlsx',
    ],
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    allowedHosts: true
  }
});
