import { verifyAuthSession, verifyJWT, signJWT, getDynamicSecret, getDatabase, hashToken } from './utils';
import { publicContestExam } from '../contest/register';
import { claimSchoolResultAtStart, ensureSchoolResultReservationSchema, findSchoolResultBySession } from './school-result-lifecycle';
import { stripContestAnswerHints } from '../../../src/exam-public-contest-projection';
import { claimContestStart, countContestUsedAttempts, findContestStartClaim } from './contest-start-claims';
import {
  EXAM_SESSION_PURPOSE_PRESTART,
  EXAM_SESSION_PURPOSE_ACTIVE,
  evaluateExamAccessWindow,
  normalizeExamTimeLimitSeconds,
  remainingExamSecondsFromDeadline
} from '../../../src/exam-time-authority.js';

interface Env {
  NEON_DATABASE_URL?: string;
  DATABASE_URL?: string;
  DB?: any;
  JWT_SECRET?: string;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

// Never perform repeated grade-session DDL on each student START.
// Cache only successful checks, strictly keyed by the tenant connection.
const gradeSchemaChecks = new Map<string, Promise<void>>();

async function initializeGradeSessionSchema(db: any): Promise<void> {
  const schemaReady = async () => {
    const row: any = await db.prepare([
      'SELECT (SELECT COUNT(*) FROM information_schema.columns',
      "WHERE table_schema='public' AND table_name='_exam_grade_sessions'",
      "AND column_name IN ('session_id','exam_id','question_ids',",
      "'question_snapshot','exam_config','created_at','expires_at',",
      "'started_at','deadline_at')) = 9 AS ready"
    ].join(' ')).bind().first();
    return row?.ready === true || row?.ready === 1;
  };
  if (await schemaReady()) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS _exam_grade_sessions (
      session_id TEXT PRIMARY KEY, exam_id TEXT, teacher_id TEXT,
      question_ids TEXT NOT NULL, question_snapshot TEXT NOT NULL,
      exam_config TEXT NOT NULL, created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL, started_at TEXT, deadline_at TEXT
    )
  `).run();
  await db.prepare('ALTER TABLE _exam_grade_sessions ADD COLUMN IF NOT EXISTS started_at TEXT').run();
  await db.prepare('ALTER TABLE _exam_grade_sessions ADD COLUMN IF NOT EXISTS deadline_at TEXT').run();
  if (!await schemaReady()) throw new Error('EXAM_GRADE_SESSION_SCHEMA_INCOMPLETE');
}

async function ensureGradeSessionSchema(db: any): Promise<void> {
  const key = String(db?.connectionUrl || '');
  if (!key) return initializeGradeSessionSchema(db);
  let pending = gradeSchemaChecks.get(key);
  if (!pending) {
    pending = initializeGradeSessionSchema(db);
    gradeSchemaChecks.set(key, pending);
  }
  try { await pending; }
  catch (error) {
    if (gradeSchemaChecks.get(key) === pending) gradeSchemaChecks.delete(key);
    throw error;
  }
}

export const onRequestOptions: PagesFunction<Env> = async () =>
  new Response(null, { status: 204, headers: corsHeaders });

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const db = getDatabase(context);
  const { request, env } = context;
  const SECRET = await getDynamicSecret(db, env.JWT_SECRET);

  try {
    const body: any = await request.json();
    const token = String(body?.token || '').trim();
    if (!token) {
      return new Response(JSON.stringify({ error: 'Thiếu mã phiên chuẩn bị thi.' }), { status: 400, headers: corsHeaders });
    }

    const decoded: any = await verifyJWT(token, SECRET);
    if (!decoded) {
      return new Response(JSON.stringify({ error: 'Phiên chuẩn bị thi không hợp lệ hoặc đã hết hạn.' }), { status: 403, headers: corsHeaders });
    }
    if (decoded.purpose && decoded.purpose !== EXAM_SESSION_PURPOSE_PRESTART) {
      return new Response(JSON.stringify({ error: 'Phiên này không ở trạng thái chờ bắt đầu.' }), { status: 409, headers: corsHeaders });
    }

    const gradingSessionId = String(decoded.gradingSessionId || '').trim();
    // Only reject a revoked PRESTART token belonging to this school attempt.
    // An older school or contest session must never block a fresh START.
    if (String(decoded.studentUserId || '').trim()) {
      try {
        await ensureSchoolResultReservationSchema(db);
        if (gradingSessionId) {
          const abandoned: any = await db.prepare(
            'SELECT session_id FROM _exam_abandoned_attempts WHERE session_id = ?'
          ).bind(gradingSessionId).first();
          if (abandoned) return new Response(JSON.stringify({
            code:'EXAM_ATTEMPT_ABANDONED',
            error:'Lượt chuẩn bị này đã bị hủy. Vui lòng nhận đề mới nếu còn lượt.'
          }), {status:409,headers:corsHeaders});
        }
      } catch (abandonError) {
        console.error('Cannot validate abandoned PRESTART token:',abandonError);
        return new Response(JSON.stringify({
          code:'EXAM_ABANDON_STATUS_UNAVAILABLE',
          error:'Không thể xác minh lượt chuẩn bị đã hủy; đồng hồ chưa bắt đầu.'
        }), {status:503,headers:corsHeaders});
      }
    }
    if (!gradingSessionId) {
      return new Response(JSON.stringify({ error: 'Phiên thi thiếu mã phiên chấm điểm.' }), { status: 409, headers: corsHeaders });
    }

    const authHeader = request.headers.get('authorization') || '';
    let verifiedUser: any = null;
    if (authHeader.startsWith('Bearer ')) {
      verifiedUser = await verifyAuthSession(authHeader.substring(7), SECRET, db);
    }
    const signedStudentUserId = String(decoded.studentUserId || '').trim();
    const contestParticipantId = String(decoded.contestParticipantId || '').trim();
    const signedAttemptUserId = signedStudentUserId || (contestParticipantId ? 'contest:'+contestParticipantId : '');
    if (signedStudentUserId) {
      const verifiedUserId = String(verifiedUser?.user_id || verifiedUser?.id || '').trim();
      if (!verifiedUserId || verifiedUserId !== signedStudentUserId) {
        return new Response(JSON.stringify({ error: 'Tài khoản bắt đầu thi không khớp tài khoản đã nhận đề.' }), { status: 403, headers: corsHeaders });
      }
    }

    await ensureGradeSessionSchema(db);

    const snapshot: any = await db.prepare(
      'SELECT session_id, exam_id, question_ids, question_snapshot, exam_config, expires_at, started_at, deadline_at FROM _exam_grade_sessions WHERE session_id = ?'
    ).bind(gradingSessionId).first();
    if (!snapshot) {
      return new Response(JSON.stringify({ error: 'Phiên thi không tồn tại hoặc đã được thu hồi.' }), { status: 409, headers: corsHeaders });
    }
    const nowMs = Date.now();
    if (snapshot.expires_at && new Date(String(snapshot.expires_at)).getTime() <= nowMs) {
      return new Response(JSON.stringify({ error: 'Phiên chuẩn bị thi đã hết hạn. Vui lòng tải lại đề.' }), { status: 409, headers: corsHeaders });
    }

    const issuedIds = Array.isArray(decoded.questionIds) ? decoded.questionIds.map((id: any) => String(id)) : [];
    let frozenIds: string[] = [];
    try { frozenIds = JSON.parse(String(snapshot.question_ids || '[]')).map((id: any) => String(id)); } catch {}
    if (!issuedIds.length || JSON.stringify(issuedIds) !== JSON.stringify(frozenIds)) {
      return new Response(JSON.stringify({ error: 'Danh sách câu hỏi của phiên chuẩn bị thi không khớp dữ liệu máy chủ.' }), { status: 409, headers: corsHeaders });
    }

    let frozenExamConfig: any = {};
    try { frozenExamConfig = JSON.parse(String(snapshot.exam_config || '{}')); } catch {}
    const frozenExamRevision = String(frozenExamConfig?.examRevision || frozenExamConfig?.updated_at || '').trim();

    const examId = String(snapshot.exam_id || decoded?.examConfig?.id || '').trim();
    let authoritativeExamRow: any = null;
    if (examId) {
      try {
        authoritativeExamRow = await db.prepare('SELECT * FROM exam_configs WHERE id = ? LIMIT 1').bind(examId).first();
        if (!authoritativeExamRow) {
          return new Response(JSON.stringify({
            code: 'EXAM_REVOKED_BEFORE_START',
            error: 'Đề thi đã bị thu hồi hoặc không còn tồn tại. Phiên READY này không được phép bắt đầu.'
          }), { status: 409, headers: corsHeaders });
        }
        {
          const examRow: any = authoritativeExamRow;
    if (contestParticipantId) {
      // Landing-page preference never authorizes or disables this contest.
      const published = await publicContestExam(db,examId);
      const candidate: any = await db.prepare('SELECT ma_nguoi_du_thi FROM contest_participants WHERE ma_nguoi_du_thi = ?').bind(contestParticipantId).first();
      if (!published || !candidate) return new Response(JSON.stringify({error:'Phiên cuộc thi không còn được phép bắt đầu.'}),{status:403,headers:corsHeaders});
    }
          if (frozenExamRevision && String(examRow?.updated_at || '').trim() !== frozenExamRevision) {
            return new Response(JSON.stringify({
              code: 'EXAM_CHANGED_BEFORE_START',
              error: 'Cấu hình đề thi đã thay đổi sau khi phiên READY được tạo. Vui lòng nạp lại đề để bảo đảm mọi học sinh dùng đúng cùng một phiên bản.'
            }), { status: 409, headers: corsHeaders });
          }
          // Giữ nhất quán với /exam/generate: Admin và đúng giáo viên sở hữu đề
          // được phép kiểm thử cấu hình ngoài khung giờ. Quyền bỏ qua chỉ dựa trên
          // phiên tài khoản LIVE đã xác thực, không dựa vào dữ liệu client/JWT đề thi.
          const verifiedActorIds = new Set(
            [verifiedUser?.user_id, verifiedUser?.id]
              .map((value: any) => String(value || '').trim())
              .filter(Boolean)
          );
          const creatorId = String(examRow?.creator_id || '').trim();
          const verifiedActorRole = String(verifiedUser?.role || '').trim().toLowerCase();
          const verifiedActorAudience = String(verifiedUser?.target_audience || '').trim().toLocaleLowerCase('vi');
          const canBypassAccessWindow = verifiedActorRole === 'admin' ||
            (Boolean(creatorId) &&
             verifiedActorIds.has(creatorId) &&
             (verifiedActorRole === 'teacher' || verifiedActorAudience === 'giáo viên'));

          if (!canBypassAccessWindow) {
            const access = evaluateExamAccessWindow(examRow, nowMs);
            if (!access.allowed) {
              const message = access.code === 'EXAM_NOT_STARTED'
                ? 'Chưa đến thời gian được phép bắt đầu làm bài.'
                : access.code === 'EXAM_WINDOW_CLOSED'
                  ? 'Đã hết thời gian được phép bắt đầu làm bài.'
                  : 'Cấu hình khung thời gian của đề thi không hợp lệ.';
              return new Response(JSON.stringify({ code: access.code, error: message }), { status: 403, headers: corsHeaders });
            }
          }
        }
      } catch (error) {
        console.error('Cannot validate exam access window at start:', error);
        return new Response(JSON.stringify({ error: 'Không thể xác minh thời gian được phép bắt đầu bài thi.' }), { status: 503, headers: corsHeaders });
      }
    }

    let frozenQuestions: any[] = [];
    try { frozenQuestions = JSON.parse(String(snapshot.question_snapshot || '[]')); } catch {}
    if (!Array.isArray(frozenQuestions) || frozenQuestions.length !== frozenIds.length) {
      return new Response(JSON.stringify({ error: 'Snapshot câu hỏi không hợp lệ; bài thi chưa được mở.' }), { status: 409, headers: corsHeaders });
    }
    for (let i = 0; i < frozenQuestions.length; i++) {
      const frozenId = String(frozenQuestions[i]?.id ?? frozenQuestions[i]?.questionId ?? '');
      if (!frozenId || frozenId !== frozenIds[i]) {
        return new Response(JSON.stringify({ error: 'Snapshot câu hỏi không khớp phiên đã chuẩn bị.' }), { status: 409, headers: corsHeaders });
      }
    }

    const immediateFeedback = Boolean(decoded.immediateFeedback);
    const clientQuestions = frozenQuestions.map((q: any) => {
      if (immediateFeedback) {
        // Giữ nguyên chức năng Immediate Feedback theo yêu cầu: sau khi thời gian
        // đã bắt đầu, client nhận đáp án để phản hồi tức thời như logic hiện tại.
        return { ...q };
      }
      const { answer, ...withoutAnswer } = q || {};
      if (withoutAnswer?.options && typeof withoutAnswer.options === 'object') {
        const { answerImage, explanation, ...safeOptions } = withoutAnswer.options;
        withoutAnswer.options = safeOptions;
      }
      if (contestParticipantId) return stripContestAnswerHints(withoutAnswer);
      return withoutAnswer;
    });

    // Chuẩn bị baseline draft TRƯỚC khi khóa giờ. Nếu DB lỗi, học sinh chưa mất
    // bất kỳ giây làm bài nào. Draft này chỉ là mảng rỗng và chưa thể bị sửa
    // vì /exam/save chỉ chấp nhận token ACTIVE.
    try {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS _exam_answer_drafts (
          session_id TEXT PRIMARY KEY,
          answers_json TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0,
          saved_at TEXT NOT NULL
        )
      `).run();
      await db.prepare(`
        INSERT INTO _exam_answer_drafts (session_id, answers_json, revision, saved_at)
        VALUES (?, ?, 0, ?)
        ON CONFLICT (session_id) DO NOTHING
      `).bind(
        gradingSessionId,
        JSON.stringify(new Array(frozenIds.length).fill(null)),
        new Date().toISOString()
      ).run();
    } catch (draftError) {
      console.error('Cannot create initial exam draft:', draftError);
      return new Response(JSON.stringify({
        error: 'Không thể tạo bản lưu an toàn ban đầu; bài thi chưa được mở.'
      }), { status: 503, headers: corsHeaders });
    }


    const timeLimitSeconds = normalizeExamTimeLimitSeconds(decoded.timeLimitSeconds);

    let completedAttemptsForQuota = 0;
    let legacyAttemptsForQuota = 0;
    // Chốt quyền lượt làm LẦN CUỐI ngay trước khi bắt đầu đồng hồ. Generate chỉ là
    // bước READY; nhiều READY token song song không được phép tiêu thụ nhiều lượt.
    if (signedAttemptUserId && examId) {
      const maxAttempts = Math.max(0, Number(authoritativeExamRow?.max_attempts) || 0);
      if (maxAttempts > 0) {
        try {
          let completedAttempts = 0;
          if (contestParticipantId) {
            // Count starts, including abandoned attempts, never inspect a prior session.
            completedAttempts = await countContestUsedAttempts(db, contestParticipantId, examId);
          } else {
            const completedRow: any = await db.prepare(
              'SELECT COUNT(*) AS count FROM results WHERE exam_id = ? AND user_id = ?'
            ).bind(examId, signedStudentUserId).first();
            completedAttempts = Math.max(0, Number(completedRow?.count) || 0);
          }

          const profile: any = contestParticipantId ? null : await db.prepare(
            'SELECT full_name, lop, donvi FROM users WHERE id = ? LIMIT 1'
          ).bind(signedStudentUserId).first();
          const profileName = String(profile?.full_name || '').trim();
          const profileClass = String(profile?.lop || '').trim();
          const profileUnit = String(profile?.donvi || '').trim();
          if (profileName && profileClass && profileUnit) {
            const normalizeLegacyUnit = (value: any): string =>
              String(value || '')
                .normalize('NFKC')
                .toLocaleLowerCase('vi-VN')
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/đ/g, 'd')
                .trim()
                .replace(/^truong\s+/u, '')
                .replace(/^trung\s+hoc\s+pho\s+thong\s+/u, '')
                .replace(/^thpt\s+/u, '')
                .replace(/^truong\s+thpt\s+/u, '')
                .replace(/\s+/g, ' ');
            const canonicalProfileUnit = normalizeLegacyUnit(profileUnit);

            const { results: profileCandidates } = await db.prepare(
              `SELECT id, donvi FROM users
               WHERE LOWER(TRIM(full_name)) = LOWER(TRIM(?))
                 AND LOWER(TRIM(COALESCE(lop,''))) = LOWER(TRIM(?))`
            ).bind(profileName, profileClass).all();
            const matchingProfiles = (profileCandidates || []).filter((row: any) =>
              normalizeLegacyUnit(row?.donvi) === canonicalProfileUnit
            );

            if (matchingProfiles.length === 1 &&
                String((matchingProfiles[0] as any)?.id || '') === signedStudentUserId) {
              const { results: legacyRows } = await db.prepare(
                `SELECT don_vi FROM results
                 WHERE exam_id = ?
                   AND (user_id IS NULL OR TRIM(user_id) = '')
                   AND LOWER(TRIM(student_name)) = LOWER(TRIM(?))
                   AND LOWER(TRIM(COALESCE(lop,''))) = LOWER(TRIM(?))`
              ).bind(examId, profileName, profileClass).all();
              const matchedLegacy = (legacyRows || []).filter((row: any) =>
                normalizeLegacyUnit(row?.don_vi) === canonicalProfileUnit
              ).length;
              completedAttempts += matchedLegacy;
              legacyAttemptsForQuota += matchedLegacy;
            }
          }

          completedAttemptsForQuota = completedAttempts;
          if (completedAttempts >= maxAttempts) {
            return new Response(JSON.stringify({
              code: 'EXAM_ATTEMPT_LIMIT_REACHED',
              attemptCount: completedAttempts,
              maxAttempts,
              error: `Bạn đã đạt giới hạn số lần làm bài thi này! (Đã hoàn thành ${completedAttempts}/${maxAttempts} lần).`
            }), { status: 403, headers: corsHeaders });
          }
        } catch (attemptError) {
          console.error('Cannot revalidate attempt limit at start:', attemptError);
          return new Response(JSON.stringify({
            code: 'EXAM_ATTEMPT_COUNT_UNAVAILABLE',
            error: 'Không thể xác minh số lần làm ngay trước khi bắt đầu. Hệ thống chưa chạy đồng hồ để bảo vệ quyền lợi học sinh.'
          }), { status: 503, headers: corsHeaders });
        }
      }
    }

    // Historic canceled attempts predate durable result reservations. Count
    // these once to protect quotas during an incremental rollout; new starts
    // exclusively consume a results row and never create canceled-lock rows.
    if (signedStudentUserId && !contestParticipantId) {
      try {
        await ensureSchoolResultReservationSchema(db);
        const canceled: any = await db.prepare(
          'SELECT COUNT(*) AS count FROM _exam_abandoned_attempts WHERE exam_id = ? AND user_id = ?'
        ).bind(examId,signedStudentUserId).first();
        legacyAttemptsForQuota += Math.max(0,Number(canceled?.count) || 0);
      } catch (error) {
        console.error('Cannot count historical canceled attempts:',error);
        return new Response(JSON.stringify({
          code:'EXAM_ATTEMPT_COUNT_UNAVAILABLE',error:'Không thể xác minh số lượt thi đã dùng.'
        }),{status:503,headers:corsHeaders});
      }
    }

    // Lấy thời điểm bắt đầu sát lệnh claim nhất, sau khi toàn bộ snapshot/draft
    // đã sẵn sàng, để không trừ thời gian của học sinh cho công việc chuẩn bị server.
    const proposedStartedAtMs = Date.now();
    const proposedDeadlineAtMs = proposedStartedAtMs + timeLimitSeconds * 1000;
    const proposedStartedAt = new Date(proposedStartedAtMs).toISOString();
    const proposedDeadlineAt = new Date(proposedDeadlineAtMs).toISOString();
    const proposedActiveExpiresAtMs = proposedDeadlineAtMs + 60 * 60 * 1000;
    const proposedActiveExpiresAt = new Date(proposedActiveExpiresAtMs).toISOString();

    let schoolReserved = false;
    let contestReserved = false;
    if (signedStudentUserId && !contestParticipantId) {
      try {
        await ensureSchoolResultReservationSchema(db);
        const tokenHash = await hashToken('exam-session:' + gradingSessionId);
        const existing: any = await findSchoolResultBySession(
          db,tokenHash,examId,signedStudentUserId
        );
        if (existing) {
          if (String(existing.grading_status).toUpperCase() !== 'IN_PROGRESS') {
            return new Response(JSON.stringify({
              code:'EXAM_ATTEMPT_ALREADY_CLOSED',
              error:'Lượt thi này đã kết thúc. Vui lòng lấy đề mới nếu còn lượt.'
            }),{status:409,headers:corsHeaders});
          }
          if (!snapshot.started_at || !snapshot.deadline_at) {
            return new Response(JSON.stringify({
              code:'EXAM_START_INVALID',
              error:'Mốc bắt đầu bài thi không hợp lệ. Vui lòng tải đề mới.'
            }),{status:409,headers:corsHeaders});
          }
          // Idempotent retry of the SAME prepared token: never count twice.
          schoolReserved = true;
        } else {
          const participantName = String(verifiedUser?.full_name || decoded.studentName || '').trim();
          const participantClass = String(verifiedUser?.lop || decoded.studentLop || '').trim();
          const participantUnit = String(verifiedUser?.donvi || decoded.studentDonvi || '').trim();
          const reserved = await claimSchoolResultAtStart(db,{
            examId,userId:signedStudentUserId,sessionId:gradingSessionId,tokenHash,
            studentName:participantName,
            studentClass:participantClass,studentUnit:participantUnit,
            examName:String(authoritativeExamRow?.name || frozenExamConfig?.name || ''),
            questionCount:frozenIds.length,
            maxAttempts:Number(authoritativeExamRow?.max_attempts) || 0,
            legacyAttempts:legacyAttemptsForQuota,
            startedAt:proposedStartedAt,
            deadlineAt:proposedDeadlineAt,expiresAt:proposedActiveExpiresAt
          });
          if (!reserved) return new Response(JSON.stringify({
            code:'EXAM_ATTEMPT_LIMIT_REACHED',
            error:'Bạn đã hết lượt thi hoặc phiên chuẩn bị không còn hợp lệ. Vui lòng tải lại đề.'
          }),{status:409,headers:corsHeaders});
          schoolReserved = true;
        }
      } catch (claimError) {
        console.error('Cannot reserve school exam result atomically:',claimError);
        return new Response(JSON.stringify({
          code:'EXAM_ATTEMPT_RESERVATION_UNAVAILABLE',
          error:'Chưa thể ghi nhận lượt thi an toàn. Vui lòng tải lại đề và thử lần nữa.'
        }),{status:503,headers:corsHeaders});
      }
    }
    // New contest starts never look up, restore, cancel, or lock a prior session.
    // The unique quota slot and authoritative snapshot activate atomically.
    if (contestParticipantId && examId) {
      try {
        const existing = await findContestStartClaim(db, gradingSessionId, contestParticipantId, examId);
        if (existing) {
          if (!snapshot.started_at || !snapshot.deadline_at) {
            return new Response(JSON.stringify({
              code:'CONTEST_START_NOT_ACTIVE',
              error:'Lượt dự thi chưa xác nhận được thời gian bắt đầu.'
            }),{status:409,headers:corsHeaders});
          }
          contestReserved = true;
        } else {
          const claim = await claimContestStart(db, {
            sessionId: gradingSessionId,
            participantId: contestParticipantId,
            examId,
            maxAttempts: Math.max(0, Number(authoritativeExamRow?.max_attempts) || 0),
            startedAt: proposedStartedAt,
            deadlineAt: proposedDeadlineAt,
            expiresAt: proposedActiveExpiresAt
          });
          if (!claim) return new Response(JSON.stringify({
            code:'EXAM_ATTEMPT_LIMIT_REACHED',
            error:'Bạn đã hết lượt dự thi hoặc đề đã thay đổi. Vui lòng tải lại đề.'
          }),{status:409,headers:corsHeaders});
          contestReserved = true;
        }
      } catch (claimError) {
        console.error('Cannot count and activate contest attempt atomically:',claimError);
        return new Response(JSON.stringify({
          code:'CONTEST_START_CLAIM_UNAVAILABLE',
          error:'Không thể ghi nhận lượt dự thi an toàn. Vui lòng thử lại.'
        }),{status:503,headers:corsHeaders});
      }
    }

    // Claim đầu tiên ghi đồng thời start + deadline + TTL kỹ thuật. Nếu lệnh này
    // thất bại trước khi đồng hồ được ghi, thu hồi khóa ACTIVE để học sinh không mắc kẹt.
    try {
      // A replacement already activated the snapshot inside the same atomic
      // SQL statement that revoked the previous session and swapped its lock.
      // A second update is unnecessary and a later network error must not
      // remove an already-committed replacement.
      if (!schoolReserved && !contestReserved) {
        await db.prepare(
          'UPDATE _exam_grade_sessions SET started_at = ?, deadline_at = ?, expires_at = ? WHERE session_id = ? AND started_at IS NULL'
        ).bind(proposedStartedAt, proposedDeadlineAt, proposedActiveExpiresAt, gradingSessionId).run();
      }
    } catch (startClaimError) {
      throw startClaimError;
    }

    let authoritative: any = await db.prepare(
      'SELECT started_at, deadline_at FROM _exam_grade_sessions WHERE session_id = ?'
    ).bind(gradingSessionId).first();

    // Không được dùng mốc "đề xuất" làm fallback nếu DB không chứng minh đã claim
    // started_at. Snapshot có thể bị dọn đúng giữa SELECT đầu và UPDATE; trong race
    // đó trả token ACTIVE sẽ tạo một phiên ảo mà save/grade không thể xác minh.
    if (!authoritative?.started_at) {
      return new Response(JSON.stringify({
        code: 'EXAM_START_CLAIM_NOT_PERSISTED',
        error: 'Máy chủ chưa xác nhận được thời điểm bắt đầu trong cơ sở dữ liệu. Đồng hồ chưa được tính; vui lòng thử lại.'
      }), { status: 503, headers: corsHeaders });
    }

    // Tự sửa dữ liệu chuyển tiếp nếu bản ghi cũ hiếm gặp đã có started_at nhưng thiếu deadline.
    const existingStartedAtMs = new Date(String(authoritative.started_at)).getTime();
    if (Number.isFinite(existingStartedAtMs) && existingStartedAtMs > 0 && !authoritative?.deadline_at) {
      const recoveredDeadlineAt = new Date(existingStartedAtMs + timeLimitSeconds * 1000).toISOString();
      await db.prepare(
        'UPDATE _exam_grade_sessions SET deadline_at = ? WHERE session_id = ? AND deadline_at IS NULL'
      ).bind(recoveredDeadlineAt, gradingSessionId).run();
      authoritative = await db.prepare(
        'SELECT started_at, deadline_at FROM _exam_grade_sessions WHERE session_id = ?'
      ).bind(gradingSessionId).first();
    }

    const startedAtMs = new Date(String(authoritative?.started_at || '')).getTime();
    const deadlineAtMs = new Date(String(authoritative?.deadline_at || '')).getTime();
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(deadlineAtMs) || deadlineAtMs <= startedAtMs) {
      return new Response(JSON.stringify({ error: 'Không thể thiết lập mốc thời gian thi an toàn.' }), { status: 503, headers: corsHeaders });
    }

    // TTL kỹ thuật độc lập với deadline. Fresh claim đã ghi expires_at nguyên tử;
    // retry chỉ cần bảo đảm giá trị cũ không ngắn hơn deadline + 1 giờ.
    const activeExpiresAtMs = deadlineAtMs + 60 * 60 * 1000;
    const activeExpiresAt = new Date(activeExpiresAtMs).toISOString();
    if (snapshot.started_at) {
      try {
        await db.prepare(
          'UPDATE _exam_grade_sessions SET expires_at = ? WHERE session_id = ? AND expires_at < ?'
        ).bind(activeExpiresAt, gradingSessionId, activeExpiresAt).run();
      } catch (expiryUpdateError) {
        console.error('Cannot verify technical active-session TTL:', expiryUpdateError);
        return new Response(JSON.stringify({
          error: 'Không thể xác minh thời hạn kỹ thuật của phiên thi; bài thi chưa được mở.'
        }), { status: 503, headers: corsHeaders });
      }
    }

    const activePayload = {
      ...decoded,
      purpose: EXAM_SESSION_PURPOSE_ACTIVE,
      startedAtMs,
      deadlineAtMs,
      timestamp: startedAtMs,
      timeLimitSeconds,
      exp: Math.floor(activeExpiresAtMs / 1000)
    };
    const activeToken = await signJWT(activePayload, SECRET);
    const responseNowMs = Date.now();

    return new Response(JSON.stringify({
      token: activeToken,
      startedAtMs,
      deadlineAtMs,
      serverNowMs: responseNowMs,
      timeLimitSeconds,
      remainingSeconds: remainingExamSecondsFromDeadline(deadlineAtMs, responseNowMs),
      questions: clientQuestions,
      immediateFeedback,
      immediateFeedbackMillionaire: Boolean(immediateFeedback && decoded.immediateFeedbackMillionaire),
      immediateFeedbackDelaySec: (immediateFeedback && decoded.immediateFeedbackMillionaire)
        ? (() => {
            const raw = decoded.immediateFeedbackDelaySec ?? decoded.examConfig?.immediateFeedbackDelaySec;
            if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return 2;
            const n = Number(raw);
            return Number.isFinite(n) ? Math.min(10, Math.max(0, Math.round(n))) : 2;
          })()
        : 0
    }), { status: 200, headers: corsHeaders });
  } catch (error: any) {
    console.error('POST /api/exam/start error:', error);
    return new Response(JSON.stringify({ error: error?.message || 'Không thể bắt đầu phiên thi.' }), { status: 500, headers: corsHeaders });
  }
};
