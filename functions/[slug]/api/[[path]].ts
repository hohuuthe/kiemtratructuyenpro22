// Pages catch-all for /:slug/api/*, retaining the original URL for authoritative
// tenant routing. Never honor a user-provided X-Tenant-Slug as database authority.
import { resolveTenantRoutingFromRequest } from '../../../src/tenant-host-map';
import * as contestExams from '../../api/contest/exams';
import * as contestRegister from '../../api/contest/register';
import * as r0 from '../../api/accounts-page';
import * as r1 from '../../api/accounts';
import * as r2 from '../../api/accounts/clean-schema';
import * as r3 from '../../api/ai/generate';
import * as r4 from '../../api/auth/change-password';
import * as r5 from '../../api/auth/login';
import * as r6 from '../../api/auth/register';
import * as authSession from '../../api/auth/session';
import * as r7 from '../../api/bootstrap';
import * as r8 from '../../api/config';
import * as r9 from '../../api/db';
import * as r10 from '../../api/documents';
import * as r11 from '../../api/exam-teachers';
import * as r12 from '../../api/exam/export-docx';
import * as r13 from '../../api/exam/generate';
import * as r14 from '../../api/exam/grade';
import * as examStart from '../../api/exam/start';
import * as examHeartbeat from '../../api/exam/heartbeat';
import * as examSave from '../../api/exam/save';
import * as examResume from '../../api/exam/resume';
import * as examRecover from '../../api/exam/recover';
import * as examAbandon from '../../api/exam/abandon';
import * as examViolation from '../../api/exam/violation';
import * as r15 from '../../api/exams';
import * as r16 from '../../api/health';
import * as r17 from '../../api/proxy-image';
import * as r18 from '../../api/questions';
import * as r19 from '../../api/questions/delete-by-lesson';
import * as r20 from '../../api/questions/import-word';
import * as r21 from '../../api/results-page';
import * as r22 from '../../api/results';
import * as r23 from '../../api/results/delete-by-exam';
import * as r24 from '../../api/results/deletion-targets';
import * as r25 from '../../api/results/me';
import * as r26 from '../../api/settings';
import * as r27 from '../../api/teacher-classes';
import * as r28 from '../../api/upload-image';
import * as r29 from '../../api/users';
import * as boards from '../../api/boards';
import * as boardJoin from '../../api/board/join';
import * as boardPages from '../../api/board/pages';
import * as boardRealtime from '../../api/board/realtime';
import * as boardHealth from '../../api/board/health';
import * as boardModeration from '../../api/board/moderation';
import * as boardImageProxy from '../../api/board/image-proxy';
import * as accountId from '../../api/accounts/[id]';
import * as userId from '../../api/users/[id]';
import * as pushPublicKey from '../../api/push-public-key';
import * as pushSubscriptions from '../../api/push-subscriptions';
import * as sendPushNotification from '../../api/send-push-notification';
import * as notificationsApi from '../../api/notifications';
import * as androidApkVersion from '../../api/android-apk-version';
import * as examPushReminders from '../../api/exam-push-reminders';
import * as faceChallenge from '../../api/face/challenge';
import * as faceEnroll from '../../api/face/enroll';
import * as faceLogin from '../../api/face/login';
import * as faceStatus from '../../api/face/status';
import * as faceRemove from '../../api/face/remove';

const handlers: Record<string, any> = {
  'contest/exams': contestExams,
  'contest/register': contestRegister,
  'accounts-page': r0,
  'accounts': r1,
  'accounts/clean-schema': r2,
  'ai/generate': r3,
  'auth/change-password': r4,
  'auth/login': r5,
  'auth/register': r6,
  'auth/session': authSession,
  'bootstrap': r7,
  'config': r8,
  'db': r9,
  'documents': r10,
  'exam-teachers': r11,
  'exam/export-docx': r12,
  'exam/generate': r13,
  'exam/grade': r14,
  'exam/start': examStart,
  'exam/heartbeat': examHeartbeat,
  'exam/save': examSave,
  'exam/resume': examResume,
  'exam/recover': examRecover,
  'exam/abandon': examAbandon,
  'exam/violation': examViolation,
  'exams': r15,
  'health': r16,
  'proxy-image': r17,
  'questions': r18,
  'questions/delete-by-lesson': r19,
  'questions/import-word': r20,
  'results-page': r21,
  'results': r22,
  'results/delete-by-exam': r23,
  'results/deletion-targets': r24,
  'results/me': r25,
  'settings': r26,
  'teacher-classes': r27,
  'upload-image': r28,
  'users': r29,
  'boards': boards,
  'board/join': boardJoin,
  'board/pages': boardPages,
  'board/realtime': boardRealtime,
  'board/health': boardHealth,
  'board/moderation': boardModeration,
  'board/image-proxy': boardImageProxy,
  'push-public-key': pushPublicKey,
  'push-subscriptions': pushSubscriptions,
  'send-push-notification': sendPushNotification,
  'notifications': notificationsApi,
  'android-apk-version': androidApkVersion,
  'exam-push-reminders': examPushReminders,
  'face/challenge': faceChallenge,
  'face/enroll': faceEnroll,
  'face/login': faceLogin,
  'face/status': faceStatus,
  'face/remove': faceRemove,
};
const ALLOWED_METHODS = new Set(['GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD']);

export const onRequest: PagesFunction = async (context: any) => {
  const url = new URL(context.request.url);
  const route = resolveTenantRoutingFromRequest(context.request, context.env);
  if (route.source !== 'path' || !route.prefix) return new Response('Unknown tenant path', {status:404});
  const prefix = route.prefix + '/api/';
  if (!url.pathname.startsWith(prefix)) return new Response('Invalid tenant API route', {status:404});
  const name = url.pathname.slice(prefix.length).replace(/\/$/,'');
  if (!name || name.includes('..') || name.includes('//')) return new Response('Invalid API path', {status:404});
  const method = context.request.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) return new Response('Method not allowed', {status:405});
  let module: any = handlers[name];
  let params = context.params || {};
  if (!module) {
    const found = name.match(/^(accounts|users)\/([^/]+)$/);
    if (!found) return new Response('Unknown API route', {status:404});
    module = found[1] === 'accounts' ? accountId : userId;
    params = {...params,id: decodeURIComponent(found[2])};
  }
  const handler = module['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()]
    || module.onRequest;
  if (typeof handler !== 'function') return new Response('Method not allowed', {status:405});
  // Do not rewrite the trusted request URL: its /slug path is the database identity.
  return handler({...context, params});
};
