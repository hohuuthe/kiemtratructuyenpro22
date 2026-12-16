/**
 * Canonical configuration, schedule evaluation (Vietnam UTC+7), and message rendering
 * for per-exam Push Notification automation.
 * Pure, side-effect-free module shared by browser UI, Cloudflare Pages API, Express server, and unit tests.
 */

export const EXAM_PUSH_PRESET_TIMES = [
  '06:30',
  '08:40',
  '11:30',
  '12:30',
  '14:40',
  '17:30',
  '19:00',
  '20:00'
];

export const EXAM_PUSH_ALL_DAYS = [1, 2, 3, 4, 5, 6, 0];

export const EXAM_PUSH_DAY_LABELS = {
  1: 'T2',
  2: 'T3',
  3: 'T4',
  4: 'T5',
  5: 'T6',
  6: 'T7',
  0: 'CN'
};

export function createDefaultExamPushConfig() {
  return {
    enabled: false,
    sendOnCreate: true,
    onlyUncompleted: true,
    repeatDailyUntilCompleted: true,
    dailyTimes: [...EXAM_PUSH_PRESET_TIMES],
    daysOfWeek: [...EXAM_PUSH_ALL_DAYS],
    stopAfterExamEnd: true,
    urgency: 'high',
    maxReminderDays: 0,
    endDate: '',
    customTitle: '',
    customBody: ''
  };
}

function parseBoolFlag(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(v)) return true;
    if (['false', '0', 'no', 'off', ''].includes(v)) return false;
  }
  return fallback;
}

export function normalizeDailyTimeSlot(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;
  const match = str.match(/^(\d{1,2})\s*[:hH]\s*(\d{1,2})$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function normalizeExamPushConfig(input, { strict = false } = {}) {
  const defaults = createDefaultExamPushConfig();
  if (input === null || input === undefined || input === '') {
    return defaults;
  }
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      if (strict) {
        throw new Error('Cấu hình thông báo đẩy của đề thi không phải JSON hợp lệ.');
      }
      return defaults;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) {
      throw new Error('Cấu hình thông báo đẩy của đề thi phải là một đối tượng.');
    }
    return defaults;
  }

  const enabled = parseBoolFlag(raw.enabled, defaults.enabled);
  const sendOnCreate = parseBoolFlag(raw.sendOnCreate ?? raw.send_on_create, defaults.sendOnCreate);
  const onlyUncompleted = parseBoolFlag(raw.onlyUncompleted ?? raw.only_uncompleted, defaults.onlyUncompleted);
  const repeatDailyUntilCompleted = parseBoolFlag(
    raw.repeatDailyUntilCompleted ?? raw.repeat_daily_until_completed,
    defaults.repeatDailyUntilCompleted
  );
  const stopAfterExamEnd = parseBoolFlag(
    raw.stopAfterExamEnd ?? raw.stop_after_exam_end,
    defaults.stopAfterExamEnd
  );

  let dailyTimes = defaults.dailyTimes;
  const rawTimes = raw.dailyTimes ?? raw.daily_times;
  if (rawTimes !== undefined) {
    if (!Array.isArray(rawTimes)) {
      if (strict) throw new Error('Danh sách khung giờ gửi thông báo không hợp lệ.');
      dailyTimes = defaults.dailyTimes;
    } else {
      const normalized = [];
      for (const item of rawTimes) {
        const slot = normalizeDailyTimeSlot(item);
        if (!slot) {
          if (strict) throw new Error(`Khung giờ "${String(item)}" không đúng định dạng HH:MM.`);
          continue;
        }
        if (!normalized.includes(slot)) normalized.push(slot);
      }
      if (normalized.length > 16) {
        if (strict) throw new Error('Chỉ được cấu hình tối đa 16 khung giờ gửi thông báo mỗi ngày.');
        normalized.length = 16;
      }
      normalized.sort();
      dailyTimes = normalized;
    }
  }

  let daysOfWeek = defaults.daysOfWeek;
  const rawDays = raw.daysOfWeek ?? raw.days_of_week;
  if (rawDays !== undefined) {
    if (!Array.isArray(rawDays)) {
      if (strict) throw new Error('Danh sách ngày trong tuần áp dụng thông báo không hợp lệ.');
      daysOfWeek = defaults.daysOfWeek;
    } else {
      const validDays = [];
      for (const d of rawDays) {
        const num = Number(d);
        if (!Number.isInteger(num) || num < 0 || num > 6) {
          if (strict) throw new Error('Ngày trong tuần phải là số nguyên từ 0 (CN) đến 6 (T7).');
          continue;
        }
        if (!validDays.includes(num)) validDays.push(num);
      }
      // Keep canonical Mon..Sun ordering
      daysOfWeek = EXAM_PUSH_ALL_DAYS.filter((day) => validDays.includes(day));
    }
  }

  const rawUrgency = String(raw.urgency || defaults.urgency).trim().toLowerCase();
  const urgency = rawUrgency === 'normal' ? 'normal' : 'high';

  const rawMaxDays = raw.maxReminderDays ?? raw.max_reminder_days ?? defaults.maxReminderDays;
  let maxReminderDays = Number(rawMaxDays);
  if (!Number.isFinite(maxReminderDays) || maxReminderDays < 0 || maxReminderDays > 365) {
    if (strict) throw new Error('Số ngày nhắc tối đa phải từ 0 đến 365.');
    maxReminderDays = defaults.maxReminderDays;
  } else {
    maxReminderDays = Math.floor(maxReminderDays);
  }

  const rawEndDate = String(raw.endDate ?? raw.end_date ?? '').trim();
  let endDate = '';
  if (rawEndDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawEndDate)) {
      endDate = rawEndDate;
    } else if (strict) {
      throw new Error('Ngày dừng nhắc phải có định dạng YYYY-MM-DD.');
    }
  }

  const customTitle = String(raw.customTitle ?? raw.custom_title ?? '').trim().slice(0, 120);
  const customBody = String(raw.customBody ?? raw.custom_body ?? '').trim().slice(0, 500);

  return {
    enabled,
    sendOnCreate,
    onlyUncompleted,
    repeatDailyUntilCompleted,
    dailyTimes,
    daysOfWeek,
    stopAfterExamEnd,
    urgency,
    maxReminderDays,
    endDate,
    customTitle,
    customBody
  };
}

/**
 * Compute deterministic Vietnam local time (Asia/Ho_Chi_Minh, UTC+7, no DST).
 */
export function getVietnamTimeParts(date = new Date()) {
  const vnMs = date.getTime() + 7 * 60 * 60 * 1000;
  const vn = new Date(vnMs);
  const year = vn.getUTCFullYear();
  const month = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const day = String(vn.getUTCDate()).padStart(2, '0');
  const hour = vn.getUTCHours();
  const minute = vn.getUTCMinutes();
  const dayOfWeek = vn.getUTCDay(); // 0=Sun..6=Sat
  const dateKey = `${year}-${month}-${day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const localIsoMinute = `${dateKey}T${timeStr}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    dayOfWeek,
    dateKey,
    timeStr,
    localIsoMinute
  };
}

function normalizeExamEndMinute(rawEnd) {
  const s = String(rawEnd || '').trim();
  if (!s) return '';
  // Format from datetime-local is YYYY-MM-DDTHH:MM (or with :SS)
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  // ISO with Z -> convert to VN local time
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return getVietnamTimeParts(parsed).localIsoMinute;
  }
  return '';
}

export function formatExamDeadlineDisplay(rawEnd) {
  const norm = normalizeExamEndMinute(rawEnd);
  if (!norm) return '';
  const [datePart, timePart] = norm.split('T');
  const [y, m, d] = datePart.split('-');
  return `${timePart} ngày ${d}/${m}/${y}`;
}

/**
 * Determine which daily reminder slots (if any) are currently due for an exam in Vietnam time (UTC+7).
 * A slot is due when 0 <= (nowMinutes - slotMinutes) <= windowMinutes.
 * Combined with UNIQUE(exam_id, slot_key) in DB, each slot is sent at most once per day.
 */
export function resolveExamPushDueSlots(rawConfig, examRow = {}, nowDate = new Date(), windowMinutes = 14) {
  const config = normalizeExamPushConfig(rawConfig, { strict: false });
  if (!config.enabled || !config.repeatDailyUntilCompleted) return [];
  if (!config.dailyTimes.length || !config.daysOfWeek.length) return [];

  const vn = getVietnamTimeParts(nowDate);
  if (!config.daysOfWeek.includes(vn.dayOfWeek)) return [];
  if (config.endDate && vn.dateKey > config.endDate) return [];

  // Respect maxReminderDays relative to exam creation date
  if (config.maxReminderDays > 0 && examRow?.created_at) {
    const createdDate = new Date(String(examRow.created_at));
    if (!Number.isNaN(createdDate.getTime())) {
      const elapsedDays = (nowDate.getTime() - createdDate.getTime()) / (24 * 60 * 60 * 1000);
      if (elapsedDays > config.maxReminderDays) return [];
    }
  }

  // Respect stopAfterExamEnd vs tg_kt / access_control.endTime
  if (config.stopAfterExamEnd) {
    let rawEnd = examRow?.tg_kt || '';
    if (!rawEnd && examRow?.access_control) {
      try {
        const ac = typeof examRow.access_control === 'string'
          ? JSON.parse(examRow.access_control)
          : examRow.access_control;
        if (ac?.enabled && ac?.endTime) rawEnd = ac.endTime;
      } catch {
        // ignore malformed access_control
      }
    }
    const endMinute = normalizeExamEndMinute(rawEnd);
    if (endMinute && vn.localIsoMinute > endMinute) {
      return [];
    }
  }

  const dueSlots = [];
  const safeWindow = Math.max(0, Math.min(60, Number(windowMinutes) || 14));
  for (const slotTime of config.dailyTimes) {
    const [hhStr, mmStr] = slotTime.split(':');
    const slotMinutes = Number(hhStr) * 60 + Number(mmStr);
    const diff = vn.totalMinutes - slotMinutes;
    if (diff >= 0 && diff <= safeWindow) {
      dueSlots.push({
        slotKey: `${vn.dateKey} ${slotTime}`,
        dateKey: vn.dateKey,
        time: slotTime
      });
    }
  }
  return dueSlots;
}

/**
 * Render notification title & body for an exam push notification.
 * Supports placeholders: {ten_de}, {han_nop}, {thoi_gian_lam_bai}, {lop}
 */
export function renderExamPushMessage(rawConfig, examRow = {}, mode = 'reminder') {
  const config = normalizeExamPushConfig(rawConfig, { strict: false });
  const examName = String(examRow?.name || 'Đề thi mới').trim() || 'Đề thi mới';
  const timeLimit = Number(examRow?.time_limit ?? examRow?.timeLimit ?? 45) || 45;
  const targetLop = String(examRow?.target_lop ?? examRow?.lop ?? '').trim();

  let rawEnd = examRow?.tg_kt || '';
  if (!rawEnd && examRow?.access_control) {
    try {
      const ac = typeof examRow.access_control === 'string'
        ? JSON.parse(examRow.access_control)
        : examRow.access_control;
      if (ac?.endTime) rawEnd = ac.endTime;
    } catch {
      // ignore
    }
  }
  const deadlineDisplay = formatExamDeadlineDisplay(rawEnd);
  const hanNopText = deadlineDisplay || 'Chưa giới hạn';
  const hanNopSuffix = deadlineDisplay ? `, hạn nộp: ${deadlineDisplay}` : '';

  const applyTokens = (template) =>
    String(template || '')
      .replace(/\{ten_de\}/gi, examName)
      .replace(/\{han_nop\}/gi, hanNopText)
      .replace(/\{thoi_gian_lam_bai\}/gi, String(timeLimit))
      .replace(/\{lop\}/gi, targetLop || 'Tất cả lớp')
      .trim();

  const defaultTitle =
    mode === 'on_create'
      ? `📝 Đề thi mới: ${examName}`
      : `⏰ Nhắc làm bài thi: ${examName}`;

  const defaultBody =
    mode === 'on_create'
      ? `Giáo viên vừa giao đề thi "${examName}" (${timeLimit} phút${hanNopSuffix}). Hãy mở ứng dụng để làm bài!`
      : `Bạn chưa hoàn thành đề thi "${examName}" (${timeLimit} phút${hanNopSuffix}). Vui lòng vào làm bài sớm nhé!`;

  const title = (config.customTitle ? applyTokens(config.customTitle) : defaultTitle).slice(0, 120);
  const body = (config.customBody ? applyTokens(config.customBody) : defaultBody).slice(0, 500);

  return {
    title: title || defaultTitle.slice(0, 120),
    body: body || defaultBody.slice(0, 500),
    urgency: config.urgency
  };
}
