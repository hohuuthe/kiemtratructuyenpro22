/**
 * A tenant is selected ONLY by its configured public hostname.
 * Client headers, query parameters, path segments and Referer never route a DB.
 * TENANT_HOST_MAP example: {"school-a.example.vn":"school_a","school-b.example.vn":"school_b"}.
 * Add custom default hostname as {"app.example.vn":"default"}.
 * testpro.id.vn is an explicitly approved built-in hostname for the default tenant.
 */
function extractConfiguredAppHosts(env: any): Set<string> {
  const allowed = new Set<string>();
  const rawAppUrl =
    env && Object.prototype.hasOwnProperty.call(env, 'APP_URL')
      ? env.APP_URL
      : typeof process !== 'undefined'
        ? process.env?.APP_URL
        : undefined;
  if (!rawAppUrl) return allowed;
  try {
    const parsed = new URL(String(rawAppUrl).trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return allowed;
    const appHost = parsed.hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!appHost || /[^a-z0-9.\-]/.test(appHost)) return allowed;
    allowed.add(appHost);
    // AI Studio pairs ais-dev-<id>.<region>.run.app with ais-pre-<id>.<region>.run.app.
    // Match only that exact paired preview host; never allow arbitrary *.run.app domains.
    if (/^ais-dev-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/.test(appHost)) {
      allowed.add('ais-pre-' + appHost.slice('ais-dev-'.length));
    }
  } catch {
    return allowed;
  }
  return allowed;
}

export function resolveTenantFromHostname(hostname: string, env: any): string {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/:\d+$/, '');
  if (!host || /[^a-z0-9.\-]/.test(host)) throw new Error('Invalid hostname');

  const raw = env?.TENANT_HOST_MAP ?? (typeof process !== 'undefined' ? process.env?.TENANT_HOST_MAP : undefined);
  let hostMap: Record<string, string> = {};
  if (raw) {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid TENANT_HOST_MAP');
    hostMap = parsed;
  }

  // This explicitly approved custom domain uses the same default Neon database as Pages.
  // Exact match only; an attacker-controlled subdomain must never inherit this route.
  // Keep it pinned to default even if TENANT_HOST_MAP accidentally assigns another slug.
  if (host === 'testpro.id.vn') return 'default';

  const normalized = Object.entries(hostMap).filter(([name]) => name.toLowerCase().replace(/\.$/, '') === host);
  if (normalized.length) {
    const slug = normalized[0][1];
    if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(slug)) throw new Error('Invalid tenant mapping');
    return slug === 'root' ? 'default' : slug;
  }

  // Standard platform, configured preview APP_URL, or local origin is the default tenant; custom domains must be mapped.
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.pages.dev') ||
    extractConfiguredAppHosts(env).has(host)
  ) {
    return 'default';
  }
  throw new Error('Hostname is not registered in TENANT_HOST_MAP');
}

/**
 * URL path tenants are permitted on the default app hostname only.
 * They are selected from the first URL segment, never from client-supplied
 * headers, Referer, cookies or query strings. Host-mapped installations
 * remain pinned to their own hostname tenant.
 */
export type TenantSelection = {
  slug: string;
  source: 'path' | 'hostname' | 'default';
  prefix: string;
};

const PUBLIC_ROOT_SEGMENTS = new Set([
  'api', 'assets', 'components', 'static', 'src', 'fonts', 'images', 'img', 'css', 'js',
  'favicon.ico', 'favicon.png', 'apple-touch-icon.png', 'robots.txt', 'manifest.json', 'sw.js',
  'index.html', 'pwa-192x192.png', 'pwa-512x512.png', 'sitemap.xml',
  '_routes.json', '_headers', '_redirects'
]);

export function resolveTenantRoutingFromRequest(request: { url: string }, env: any): TenantSelection {
  const url = new URL(request.url);
  const hostTenant = resolveTenantFromHostname(url.hostname, env);
  const firstSegment = url.pathname.split('/')[1] || '';

  // Static assets and direct /api/* calls belong to the hostname tenant.
  // Direct /api requests on the default host always use the default database.
  if (!firstSegment || PUBLIC_ROOT_SEGMENTS.has(firstSegment.toLowerCase()) || firstSegment.includes('.')) {
    return { slug: hostTenant, source: hostTenant === 'default' ? 'default' : 'hostname', prefix: '' };
  }

  // Never let a tenant path override a tenant already pinned to a hostname.
  if (hostTenant !== 'default') {
    return { slug: hostTenant, source: 'hostname', prefix: '' };
  }

  // Encoded slashes, invalid characters, reserved aliases and path traversal
  // must not become dynamic environment variable names.
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(firstSegment) ||
      firstSegment === 'default' || firstSegment === 'root') {
    throw new Error('Invalid tenant path slug');
  }

  return { slug: firstSegment, source: 'path', prefix: '/' + firstSegment };
}

export function resolveTenantFromRequest(request: { url: string }, env: any): string {
  return resolveTenantRoutingFromRequest(request, env).slug;
}
