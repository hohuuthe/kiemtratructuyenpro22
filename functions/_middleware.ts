/**
 * Cloudflare Pages global middleware for /api/* and /:slug/api/* routes.
 * Ensures trusted native Android APK origins (https://localhost, capacitor://localhost)
 * and production web origins pass CORS preflight (OPTIONS) cleanly without ever
 * granting wildcard CORS to untrusted origins on authenticated endpoints.
 */

const ALLOWED_HEADERS =
  'Content-Type, Authorization, X-Tenant-Slug, X-Account-Authorization, X-Requested-With, X-APK-Admin-Secret, X-Persistent-Session';
const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD';

export function isAllowedApiOrigin(origin: string, requestUrl?: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (requestUrl) {
      const reqParsed = new URL(requestUrl);
      if (parsed.origin === reqParsed.origin) return true;
    }
    const host = parsed.hostname.toLowerCase();
    const proto = parsed.protocol.toLowerCase();

    // Capacitor Android / iOS WebView origins
    if (
      (proto === 'https:' || proto === 'http:' || proto === 'capacitor:') &&
      (host === 'localhost' || host === '127.0.0.1')
    ) {
      return true;
    }

    // Production domain & Cloudflare Pages preview domains
    if (proto === 'https:') {
      if (host === 'testpro.id.vn' || host.endsWith('.testpro.id.vn')) return true;
      if (host.endsWith('.pages.dev')) return true;
    }

    return false;
  } catch {
    return false;
  }
}

const STATIC_ASSET_EXT_RE =
  /\.(?:m?js|css|wasm|json|map|woff2?|ttf|eot|otf|png|jpe?g|gif|svg|webp|ico|avif)$/i;

const STATIC_MODEL_EXT_RE = /\.(?:bin|json|task|wasm)$/i;

export function isStaticBundleAssetPath(pathname: string): boolean {
  return pathname.startsWith('/assets/') && STATIC_ASSET_EXT_RE.test(pathname);
}

export function isStaticModelAssetPath(pathname: string): boolean {
  return pathname.startsWith('/models/') && STATIC_MODEL_EXT_RE.test(pathname);
}

function isApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname === '/api' || /^\/[^/]+\/api(\/|$)/.test(pathname);
}

function buildCorsHeaders(origin: string | null, requestUrl: string): Record<string, string> {
  if (!origin || !isAllowedApiOrigin(origin, requestUrl)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

export const onRequest: PagesFunction = async (context) => {
  const { request } = context;
  const url = new URL(request.url);

  if (isStaticBundleAssetPath(url.pathname) || isStaticModelAssetPath(url.pathname)) {
    const response = await context.next();
    const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
    if (response.status >= 400 || contentType.includes('text/html')) {
      return new Response('Asset not found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    return response;
  }

  if (!isApiPath(url.pathname)) {
    return context.next();
  }

  const origin = request.headers.get('Origin');
  const corsHeaders = buildCorsHeaders(origin, request.url);

  if (request.method.toUpperCase() === 'OPTIONS') {
    if (origin && Object.keys(corsHeaders).length === 0) {
      return new Response(null, { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  const response = await context.next();
  if (Object.keys(corsHeaders).length === 0) {
    return response;
  }

  const nextHeaders = new Headers(response.headers);
  // Respect allowlisted origin even if downstream omitted CORS headers or used '*'
  nextHeaders.set('Access-Control-Allow-Origin', corsHeaders['Access-Control-Allow-Origin']);
  nextHeaders.set('Access-Control-Allow-Methods', ALLOWED_METHODS);
  nextHeaders.set('Access-Control-Allow-Headers', ALLOWED_HEADERS);

  const existingVary = nextHeaders.get('Vary') || '';
  if (!existingVary.toLowerCase().includes('origin')) {
    nextHeaders.set('Vary', existingVary ? `${existingVary}, Origin` : 'Origin');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
};
