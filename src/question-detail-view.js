import { parseTF4CorrectAnswer } from './exam-grading-core.js';

const OPTION_KEYS = ['A', 'B', 'C', 'D'];

export const QUESTION_TYPE_META = {
    '4-1': {
        code: '4-1',
        label: 'Trắc nghiệm 4 lựa chọn (1 đáp án đúng)',
        badgeClass: 'bg-purple-100 text-purple-800 border-purple-200'
    },
    'TF4': {
        code: 'TF4',
        label: 'Đúng / Sai 4 ý (A, B, C, D)',
        badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200'
    },
    'SQ': {
        code: 'SQ',
        label: 'Tự luận trả lời ngắn',
        badgeClass: 'bg-amber-100 text-amber-800 border-amber-200'
    },
    'TL': {
        code: 'TL',
        label: 'Tự luận tự do',
        badgeClass: 'bg-rose-100 text-rose-800 border-rose-200'
    }
};

export const QUESTION_LEVEL_META = {
    'NB': { code: 'NB', label: 'Nhận biết (NB)', badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
    'TH': { code: 'TH', label: 'Thông hiểu (TH)', badgeClass: 'bg-blue-100 text-blue-800 border-blue-200' },
    'VD': { code: 'VD', label: 'Vận dụng (VD)', badgeClass: 'bg-orange-100 text-orange-800 border-orange-200' },
    'VDC': { code: 'VDC', label: 'Vận dụng cao (VDC)', badgeClass: 'bg-red-100 text-red-800 border-red-200' }
};

export function getQuestionTypeMeta(type) {
    const code = String(type ?? '').trim().toUpperCase();
    return QUESTION_TYPE_META[code] || {
        code: code || 'KHÁC',
        label: code || 'Khác',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200'
    };
}

export function getQuestionLevelMeta(level) {
    const code = String(level ?? '').trim().toUpperCase() || 'NB';
    return QUESTION_LEVEL_META[code] || {
        code,
        label: code,
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-200'
    };
}

export function normalizeQuestionOptionEntry(opt) {
    if (opt === null || opt === undefined) {
        return { text: '', image: '' };
    }
    if (typeof opt === 'object' && !Array.isArray(opt)) {
        return {
            text: opt.text === null || opt.text === undefined ? '' : String(opt.text),
            image: typeof opt.image === 'string' ? opt.image.trim() : ''
        };
    }
    return { text: String(opt), image: '' };
}

function parseTF4ObjectAnswer(rawAnswer) {
    if (!rawAnswer || typeof rawAnswer !== 'object' || Array.isArray(rawAnswer)) return null;
    const map = {};
    let matched = 0;
    for (const key of OPTION_KEYS) {
        const val = rawAnswer[key] ?? rawAnswer[key.toLowerCase()];
        if (val === undefined || val === null || val === '') continue;
        if (typeof val === 'boolean') {
            map[key] = val;
            matched++;
        } else {
            const token = String(val).trim().toUpperCase();
            if (['D', 'Đ', 'ĐÚNG', 'DUNG', 'T', 'TRUE', '1'].includes(token)) {
                map[key] = true;
                matched++;
            } else if (['S', 'SAI', 'F', 'FALSE', '0'].includes(token)) {
                map[key] = false;
                matched++;
            }
        }
    }
    return matched === 4 ? map : null;
}

export function resolveQuestionAnswerState(type, rawAnswer) {
    const normalizedType = String(type ?? '').trim().toUpperCase();

    if (normalizedType === '4-1') {
        const displayAnswer = rawAnswer === null || rawAnswer === undefined ? '' : String(rawAnswer).trim();
        const cleaned = displayAnswer
            .toUpperCase()
            .replace(/^ĐÁP\s*ÁN\s*[:.\-]?\s*/i, '')
            .replace(/[.):]+$/g, '')
            .trim();
        const correctKeys = new Set();
        if (OPTION_KEYS.includes(cleaned)) {
            correctKeys.add(cleaned);
        }
        return {
            type: '4-1',
            correctKeys,
            tf4Map: null,
            displayAnswer
        };
    }

    if (normalizedType === 'TF4') {
        const tf4Map = typeof rawAnswer === 'object' && rawAnswer !== null
            ? parseTF4ObjectAnswer(rawAnswer)
            : parseTF4CorrectAnswer(rawAnswer);
        const correctKeys = new Set();
        if (tf4Map) {
            for (const key of OPTION_KEYS) {
                if (tf4Map[key]) correctKeys.add(key);
            }
        }
        const displayAnswer = typeof rawAnswer === 'object' && rawAnswer !== null && tf4Map
            ? OPTION_KEYS.map(k => `${k}: ${tf4Map[k] ? 'Đúng' : 'Sai'}`).join(' | ')
            : (rawAnswer === null || rawAnswer === undefined ? '' : String(rawAnswer).trim());
        return {
            type: 'TF4',
            correctKeys,
            tf4Map,
            displayAnswer
        };
    }

    return {
        type: normalizedType,
        correctKeys: new Set(),
        tf4Map: null,
        displayAnswer: rawAnswer === null || rawAnswer === undefined ? '' : String(rawAnswer).trim()
    };
}

export function escapeInlineJsArg(value) {
    return String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function defaultEscapeHTML(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function defaultSafeImageUrl(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (/^(https?:\/\/|data:image\/|\/)/i.test(raw)) return raw;
    return '';
}

export function buildQuestionDetailModalHtml(question, helpers = {}) {
    const escapeHTML = typeof helpers.escapeHTML === 'function' ? helpers.escapeHTML : defaultEscapeHTML;
    const formatContent = typeof helpers.formatContent === 'function' ? helpers.formatContent : escapeHTML;
    const safeImageUrl = typeof helpers.safeImageUrl === 'function' ? helpers.safeImageUrl : defaultSafeImageUrl;
    const authorName = typeof helpers.authorName === 'string' ? helpers.authorName.trim() : '';
    const formattedCreatedAt = typeof helpers.formattedCreatedAt === 'string' ? helpers.formattedCreatedAt.trim() : '';
    const canEdit = helpers.canEdit !== false;

    const idStr = String(question?.id ?? '');
    const safeJsId = escapeInlineJsArg(idStr);
    const typeMeta = getQuestionTypeMeta(question?.type);
    const levelMeta = getQuestionLevelMeta(question?.level);
    const lessonText = String(question?.lesson ?? '').trim() || 'Chung';
    const answerState = resolveQuestionAnswerState(question?.type, question?.answer);

    const questionImage = safeImageUrl(question?.image);
    const optionsObj = question?.options && typeof question.options === 'object' ? question.options : {};
    const answerImage = safeImageUrl(optionsObj.answerImage);
    const explanationText = typeof optionsObj.explanation === 'string' ? optionsObj.explanation.trim() : '';

    const hasChoiceOptions = typeMeta.code === '4-1' || typeMeta.code === 'TF4';
    const optionCardsHtml = hasChoiceOptions
        ? OPTION_KEYS.map(key => {
            const entry = normalizeQuestionOptionEntry(optionsObj[key]);
            const optImg = safeImageUrl(entry.image);
            const hasContent = Boolean(entry.text.trim() || optImg);
            if (!hasContent) return '';

            const isCorrectChoice = typeMeta.code === '4-1' && answerState.correctKeys.has(key);
            const tf4Value = typeMeta.code === 'TF4' && answerState.tf4Map ? answerState.tf4Map[key] : null;

            let cardClasses = 'bg-slate-50/80 border-slate-200 text-slate-800';
            let keyBadgeClasses = 'bg-slate-200 text-slate-700';
            let statusBadge = '';

            if (isCorrectChoice) {
                cardClasses = 'bg-emerald-50/90 border-emerald-400 text-emerald-950 ring-1 ring-emerald-200';
                keyBadgeClasses = 'bg-emerald-600 text-white';
                statusBadge = '<span class="ml-auto shrink-0 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-bold">✓ Đáp án đúng</span>';
            } else if (tf4Value === true) {
                cardClasses = 'bg-emerald-50/80 border-emerald-300 text-emerald-950';
                keyBadgeClasses = 'bg-emerald-600 text-white';
                statusBadge = '<span class="ml-auto shrink-0 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold">✓ Đúng</span>';
            } else if (tf4Value === false) {
                cardClasses = 'bg-rose-50/50 border-rose-200 text-slate-800';
                keyBadgeClasses = 'bg-rose-500 text-white';
                statusBadge = '<span class="ml-auto shrink-0 px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold">✕ Sai</span>';
            }

            return `
                <div class="rounded-xl border p-3.5 transition ${cardClasses}" data-detail-option="${key}">
                    <div class="flex items-start gap-2.5">
                        <span class="w-7 h-7 rounded-lg ${keyBadgeClasses} text-xs font-extrabold flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">${key}</span>
                        <div class="min-w-0 flex-1 space-y-2">
                            <div class="flex flex-wrap items-start gap-2">
                                <div class="scientific-bank-option text-sm leading-relaxed break-words flex-1 min-w-0">${entry.text.trim() ? formatContent(entry.text) : '<span class="italic text-slate-400">(Chỉ có hình ảnh)</span>'}</div>
                                ${statusBadge}
                            </div>
                            ${optImg ? `
                                <div>
                                    <img src="${escapeHTML(optImg)}" alt="Hình phương án ${key}" class="max-h-56 max-w-full rounded-lg border border-slate-200 bg-white p-1 object-contain cursor-zoom-in hover:scale-[1.01] transition-transform" onclick="zoomImage('${escapeInlineJsArg(optImg)}')">
                                </div>
                            ` : ''}
                        </div>
                    </div>
                </div>
            `;
        }).filter(Boolean).join('')
        : '';

    const answerSummaryHtml = (() => {
        if (typeMeta.code === 'TF4' && answerState.tf4Map) {
            const pills = OPTION_KEYS.map(key => {
                const isTrue = answerState.tf4Map[key];
                return `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border ${isTrue ? 'bg-emerald-100 text-emerald-800 border-emerald-300' : 'bg-rose-100 text-rose-700 border-rose-200'}">${key}: ${isTrue ? 'Đúng' : 'Sai'}</span>`;
            }).join('');
            return `
                <div class="flex flex-wrap items-center gap-2">${pills}</div>
                ${answerState.displayAnswer ? `<p class="mt-2 text-xs text-slate-500">Mã đáp án lưu trữ: <code class="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-700">${escapeHTML(answerState.displayAnswer)}</code></p>` : ''}
            `;
        }
        if (answerState.displayAnswer) {
            return `<div class="text-sm sm:text-base font-semibold text-emerald-900 leading-relaxed break-words whitespace-pre-line">${formatContent(answerState.displayAnswer)}</div>`;
        }
        return '<p class="text-sm italic text-slate-400">Chưa có đáp án / hướng dẫn chấm.</p>';
    })();

    return `
        <div id="question-detail-modal" class="min-h-full flex flex-col justify-between bg-white" data-question-id="${escapeHTML(idStr)}">
            <div class="p-5 sm:p-6 md:p-7 space-y-5 flex-1">
                <!-- Header -->
                <div class="pr-10 pb-4 border-b border-slate-200 space-y-3">
                    <div class="flex items-start gap-3">
                        <span class="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 shadow-2xs" aria-hidden="true">
                            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path>
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"></path>
                            </svg>
                        </span>
                        <div class="min-w-0 flex-1">
                            <h3 class="text-lg sm:text-xl font-bold text-slate-900 leading-tight">Chi tiết nội dung câu hỏi</h3>
                            <p class="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span>Mã câu hỏi: <code class="bg-slate-100 px-1.5 py-0.5 rounded text-purple-700 font-mono font-semibold">${escapeHTML(idStr)}</code></span>
                                ${formattedCreatedAt ? `<span>Ngày tạo: <strong class="font-medium text-slate-700">${escapeHTML(formattedCreatedAt)}</strong></span>` : ''}
                            </p>
                        </div>
                    </div>

                    <!-- Metadata Badges -->
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2.5 py-1 rounded-lg border text-xs font-bold ${typeMeta.badgeClass}">${escapeHTML(typeMeta.code)} — ${escapeHTML(typeMeta.label)}</span>
                        <span class="px-2.5 py-1 rounded-lg border text-xs font-bold ${levelMeta.badgeClass}">${escapeHTML(levelMeta.label)}</span>
                        <span class="px-2.5 py-1 rounded-lg border bg-green-50 text-green-800 border-green-200 text-xs font-semibold">Bài học: ${escapeHTML(lessonText)}</span>
                        ${authorName ? `<span class="px-2.5 py-1 rounded-lg border bg-amber-50 text-amber-800 border-amber-200 text-xs font-semibold whitespace-normal break-words max-w-full leading-snug">Tác giả: ${escapeHTML(authorName)}</span>` : ''}
                    </div>
                </div>

                <!-- Nội dung câu hỏi -->
                <section class="rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:p-5 space-y-3" aria-label="Nội dung câu hỏi">
                    <div class="flex items-center justify-between gap-2">
                        <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Nội dung câu hỏi</h4>
                    </div>
                    <div class="text-slate-900 text-sm sm:text-[15px] leading-relaxed break-words font-medium">
                        ${question?.content ? formatContent(question.content) : '<span class="italic text-slate-400">(Không có nội dung văn bản)</span>'}
                    </div>
                    ${questionImage ? `
                        <div class="pt-1">
                            <img src="${escapeHTML(questionImage)}" alt="Hình ảnh minh họa câu hỏi" class="max-h-72 max-w-full rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs object-contain cursor-zoom-in hover:scale-[1.01] transition-transform" onclick="zoomImage('${escapeInlineJsArg(questionImage)}')">
                            <p class="text-[11px] text-slate-400 mt-1">Nhấn vào ảnh để phóng to</p>
                        </div>
                    ` : ''}
                </section>

                <!-- Các phương án trả lời (4-1 / TF4) -->
                ${optionCardsHtml ? `
                    <section class="space-y-2.5" aria-label="Các phương án trả lời">
                        <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Các phương án trả lời</h4>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                            ${optionCardsHtml}
                        </div>
                    </section>
                ` : ''}

                <!-- Đáp án / Hướng dẫn chấm -->
                <section class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 sm:p-5 space-y-3" aria-label="Đáp án và hướng dẫn chấm">
                    <h4 class="text-xs font-extrabold uppercase tracking-wider text-emerald-700">${typeMeta.code === 'TL' ? 'Hướng dẫn chấm / Thang điểm' : 'Đáp án đúng'}</h4>
                    ${answerSummaryHtml}
                    ${answerImage ? `
                        <div class="pt-1">
                            <img src="${escapeHTML(answerImage)}" alt="Hình ảnh đáp án hoặc lời giải" class="max-h-72 max-w-full rounded-xl border border-emerald-200 bg-white p-1.5 shadow-2xs object-contain cursor-zoom-in hover:scale-[1.01] transition-transform" onclick="zoomImage('${escapeInlineJsArg(answerImage)}')">
                            <p class="text-[11px] text-emerald-700/70 mt-1">Nhấn vào ảnh để phóng to</p>
                        </div>
                    ` : ''}
                </section>

                <!-- Lời giải chi tiết (nếu có) -->
                ${explanationText ? `
                    <section class="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 sm:p-5 space-y-2" aria-label="Lời giải chi tiết">
                        <h4 class="text-xs font-extrabold uppercase tracking-wider text-indigo-700">Lời giải / Giải thích chi tiết</h4>
                        <div class="text-sm text-slate-800 leading-relaxed break-words whitespace-pre-line">${formatContent(explanationText)}</div>
                    </section>
                ` : ''}
            </div>

            <!-- Pinned Footer -->
            <div class="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2.5 px-5 sm:px-6 md:px-7 py-3.5 border-t border-slate-200 bg-white/95 backdrop-blur-sm">
                ${canEdit ? `
                    <button type="button" data-action="edit-from-detail" onclick="editQuestion('${safeJsId}')" class="px-4 py-2 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 font-bold text-sm rounded-xl transition flex items-center gap-1.5 cursor-pointer active:scale-95">
                        <span>✏️</span>
                        <span>Chỉnh sửa câu hỏi</span>
                    </button>
                ` : ''}
                <button type="button" data-action="close-question-detail" onclick="closeModal()" class="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold text-sm rounded-xl transition cursor-pointer shadow-xs active:scale-95">
                    Đóng
                </button>
            </div>
        </div>
    `;
}
