/**
 * Pure presentation helpers for student immediate feedback ("Phản hồi tức thời")
 * during an active exam attempt.
 *
 * Business invariant:
 * When immediate feedback is enabled and the student answers a question,
 * the UI announces only whether the student's chosen/entered answer is right
 * or wrong. It must NEVER reveal the correct answer when the student is wrong.
 */

export function getMultipleChoiceOptionFeedback({
    immediateFeedbackOn = false,
    hasAnswered = false,
    isSelected = false,
    isCorrectAnswer = false
} = {}) {
    if (immediateFeedbackOn && hasAnswered) {
        if (isSelected) {
            if (isCorrectAnswer) {
                return {
                    optionClass: 'selected border-emerald-500 bg-emerald-50 text-emerald-900 shadow-md ring-2 ring-emerald-400 font-bold',
                    labelClass: 'text-emerald-700 font-black',
                    badgeHtml: '<span class="ml-auto text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center gap-1 shrink-0">✅ Đúng</span>'
                };
            }
            return {
                optionClass: 'selected border-rose-500 bg-rose-50 text-rose-900 shadow-md ring-2 ring-rose-400',
                labelClass: 'text-rose-700 font-black',
                badgeHtml: '<span class="ml-auto text-xs px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 font-bold flex items-center gap-1 shrink-0">❌ Sai</span>'
            };
        }
        // Unselected options remain neutral and never leak which option is the correct answer.
        return {
            optionClass: 'border-gray-200 opacity-60 bg-white',
            labelClass: 'text-gray-700 group-hover:text-indigo-600',
            badgeHtml: ''
        };
    }

    return {
        optionClass: isSelected
            ? 'selected border-indigo-500 bg-indigo-50 shadow-md ring-1 ring-indigo-500'
            : 'border-gray-200 hover:border-indigo-300 hover:bg-indigo-50/50 hover:shadow-sm bg-white',
        labelClass: isSelected ? 'text-indigo-600' : 'text-gray-700 group-hover:text-indigo-600',
        badgeHtml: ''
    };
}

export function getTrueFalseStatementFeedback({
    immediateFeedbackOn = false,
    isAnswered = false,
    isCorrect = false,
    selected = undefined
} = {}) {
    if (immediateFeedbackOn && isAnswered) {
        if (isCorrect) {
            return {
                containerClass: 'border-emerald-500 bg-emerald-50/70 shadow-sm ring-1 ring-emerald-400',
                labelClass: 'text-emerald-700 font-bold',
                badgeHtml: '<span class="text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center gap-1 shrink-0">✅ Đúng</span>'
            };
        }
        return {
            containerClass: 'border-rose-500 bg-rose-50/70 shadow-sm ring-1 ring-rose-400',
            labelClass: 'text-rose-700 font-bold',
            badgeHtml: '<span class="text-xs px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 font-bold flex items-center gap-1 shrink-0">❌ Sai</span>'
        };
    }

    if (selected === true) {
        return {
            containerClass: 'selected-true border-emerald-500 bg-emerald-50 shadow-md ring-1 ring-emerald-500',
            labelClass: 'text-emerald-700',
            badgeHtml: ''
        };
    }
    if (selected === false) {
        return {
            containerClass: 'selected-false border-rose-500 bg-rose-50 shadow-md ring-1 ring-rose-500',
            labelClass: 'text-rose-700',
            badgeHtml: ''
        };
    }
    return {
        containerClass: 'border-gray-200 hover:border-indigo-300 hover:bg-indigo-50/30 bg-white',
        labelClass: 'text-gray-600 group-hover:text-indigo-600',
        badgeHtml: ''
    };
}

export function getShortAnswerFeedbackHtml({
    immediateFeedbackOn = false,
    hasAnswer = false,
    isCorrect = false
} = {}) {
    if (!immediateFeedbackOn || !hasAnswer) return '';
    if (isCorrect) {
        return '<div class="text-sm font-bold text-emerald-700 bg-emerald-100 px-4 py-1.5 rounded-full shadow-sm flex items-center gap-1.5">✅ Chính xác!</div>';
    }
    return '<div class="text-sm font-bold text-rose-700 bg-rose-100 px-4 py-1.5 rounded-full shadow-sm flex items-center gap-1.5">❌ Chưa chính xác</div>';
}
