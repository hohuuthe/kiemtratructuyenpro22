import { inspectAndLoadVapidConfig } from '../_lib/webPushEdge';

interface Env {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Tenant-Slug',
  'Access-Control-Allow-Methods': 'GET, OPTIONS'
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const { status } = await inspectAndLoadVapidConfig({
      VAPID_PUBLIC_KEY: context.env?.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: context.env?.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: context.env?.VAPID_SUBJECT
    });

    return new Response(
      JSON.stringify({
        configured: status.configured,
        readyToSend: status.readyToSend,
        publicKey: status.configured ? status.publicKey : null,
        reasonCode: status.reasonCode,
        message: status.message
      }),
      { status: 200, headers: BASE_HEADERS }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({
        configured: false,
        readyToSend: false,
        publicKey: null,
        reasonCode: 'CRYPTO_UNAVAILABLE',
        message: err?.message || 'Không thể kiểm tra cấu hình VAPID.'
      }),
      { status: 500, headers: BASE_HEADERS }
    );
  }
};

export const onRequestOptions: PagesFunction = async () => {
  return new Response(null, { status: 204, headers: BASE_HEADERS });
};
