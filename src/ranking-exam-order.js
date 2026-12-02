import { parseExamCreatedAt } from './exam-created-at-vn.js';

const viCollator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/**
 * Parse an exam or result timestamp into UTC epoch milliseconds for sorting.
 * Accepts full ISO-8601/SQLite timestamps, date-only YYYY-MM-DD strings,
 * Date instances, or finite epoch millisecond numbers.
 */
export function parseRankingTimestampMs(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    const parsedFull = parseExamCreatedAt(value);
    if (parsedFull) return parsedFull.getTime();
    if (typeof value === 'string') {
        const raw = value.trim();
        if (!raw) return null;
        const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
        if (dateOnly) {
            const year = Number(dateOnly[1]);
            const month = Number(dateOnly[2]);
            const day = Number(dateOnly[3]);
            const ms = Date.UTC(year, month - 1, day);
            const check = new Date(ms);
            if (check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day) {
                return ms;
            }
            return null;
        }
        const fallback = Date.parse(raw);
        return Number.isFinite(fallback) ? fallback : null;
    }
    return null;
}

function recordMaxTimestamp(map, rawName, rawTimestamp) {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) return;
    const ms = parseRankingTimestampMs(rawTimestamp);
    if (ms === null) return;
    const prev = map.get(name);
    if (prev === undefined || ms > prev) {
        map.set(name, ms);
    }
}

/**
 * Sort exam names for the Quản lý kết quả exam dropdown by newest exam first.
 *
 * Priority:
 * 1. Exam creation timestamp (`exam_configs.created_at`, or `updated_at` fallback) DESC.
 * 2. Latest result submission timestamp (`latest_result_at` / `result.created_at`) DESC
 *    when an exam has no `exam_configs.created_at` (e.g., deleted/legacy exam).
 * 3. Deterministic Vietnamese alphabetical order as tie-breaker.
 */
export function sortRankingExamNamesNewestFirst({
    names = [],
    examCreatedAt = null,
    facetRows = [],
    results = [],
    examConfigs = []
} = {}) {
    const uniqueNames = [];
    const seen = new Set();
    for (const raw of Array.isArray(names) ? names : []) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        uniqueNames.push(trimmed);
    }
    if (uniqueNames.length <= 1) return uniqueNames;

    const examCreatedMap = new Map();
    if (examCreatedAt && typeof examCreatedAt === 'object') {
        for (const [name, ts] of Object.entries(examCreatedAt)) {
            recordMaxTimestamp(examCreatedMap, name, ts);
        }
    }
    if (Array.isArray(examConfigs)) {
        for (const cfg of examConfigs) {
            if (!cfg || typeof cfg !== 'object') continue;
            const ts = cfg.created_at || cfg.createdAt || cfg.updated_at || cfg.updatedAt;
            recordMaxTimestamp(examCreatedMap, cfg.name, ts);
        }
    }

    const latestResultMap = new Map();
    if (Array.isArray(facetRows)) {
        for (const row of facetRows) {
            if (!row || typeof row !== 'object') continue;
            recordMaxTimestamp(latestResultMap, row.exam, row.latest_result_at || row.created_at);
        }
    }
    if (Array.isArray(results)) {
        for (const row of results) {
            if (!row || typeof row !== 'object') continue;
            recordMaxTimestamp(latestResultMap, row.examName || row.exam_name, row.timestamp || row.created_at);
        }
    }

    return uniqueNames
        .map((name, index) => {
            const examMs = examCreatedMap.has(name) ? examCreatedMap.get(name) : null;
            const resultMs = latestResultMap.has(name) ? latestResultMap.get(name) : null;
            const primaryMs = examMs !== null ? examMs : resultMs;
            return { name, index, primaryMs, examMs, resultMs };
        })
        .sort((a, b) => {
            const hasA = a.primaryMs !== null;
            const hasB = b.primaryMs !== null;
            if (hasA !== hasB) return hasA ? -1 : 1;
            if (hasA && hasB && a.primaryMs !== b.primaryMs) {
                return b.primaryMs - a.primaryMs;
            }
            // Secondary tie-breaker: latest result timestamp if available
            const resA = a.resultMs !== null;
            const resB = b.resultMs !== null;
            if (resA !== resB) return resA ? -1 : 1;
            if (resA && resB && a.resultMs !== b.resultMs) {
                return b.resultMs - a.resultMs;
            }
            const byName = viCollator.compare(a.name, b.name);
            return byName || (a.index - b.index);
        })
        .map(entry => entry.name);
}
