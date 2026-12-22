/**
 * Pure presentation helpers and "Ai là triệu phú" 3-second suspense + audio
 * controller for student immediate feedback ("Phản hồi tức thời") and gentle
 * question background music during an active exam attempt.
 *
 * Business invariant:
 * When immediate feedback is enabled and the student answers a question:
 * 1. The chosen answer pulses gently for 3 seconds with suspense music.
 * 2. After 3 seconds, the UI announces only whether the student's chosen/entered
 *    answer is right or wrong with the corresponding sound. It must NEVER reveal
 *    the correct answer when the student is wrong.
 */

export const DEFAULT_MILLIONAIRE_DELAY_SEC = 2;
export const MIN_MILLIONAIRE_DELAY_SEC = 0;
export const MAX_MILLIONAIRE_DELAY_SEC = 10;
export const MILLIONAIRE_REVEAL_DELAY_MS = DEFAULT_MILLIONAIRE_DELAY_SEC * 1000;

export function normalizeMillionaireDelaySec(value, fallback = DEFAULT_MILLIONAIRE_DELAY_SEC) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
        return fallback;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(MAX_MILLIONAIRE_DELAY_SEC, Math.max(MIN_MILLIONAIRE_DELAY_SEC, Math.round(parsed)));
}

export const MILLIONAIRE_SOUND_URLS = Object.freeze({
    questionBg: '/sounds/millionaire-question-bg.mp3',
    suspense: '/sounds/millionaire-suspense.mp3',
    correct: '/sounds/millionaire-correct.mp3',
    wrong: '/sounds/millionaire-wrong.mp3'
});

const pendingRevealTimers = new Map();
const sqRevealedQuestions = new Set();
let millionaireSoundEnabled = false;

export function resolveDefaultExamSoundEnabled({ immediateFeedbackOn = false, millionaireModeOn = true } = {}) {
    return Boolean(immediateFeedbackOn && millionaireModeOn);
}

export function isMillionaireSoundEnabled() {
    return millionaireSoundEnabled;
}

export function isMillionaireRevealPending(key) {
    return pendingRevealTimers.has(String(key || ''));
}

export function markShortAnswerRevealed(index, revealed = true) {
    const key = Number(index);
    if (revealed) {
        sqRevealedQuestions.add(key);
    } else {
        sqRevealedQuestions.delete(key);
    }
}

export function isShortAnswerRevealed(index) {
    return sqRevealedQuestions.has(Number(index));
}

export function cancelMillionaireReveal(key) {
    const normalized = String(key || '');
    const timer = pendingRevealTimers.get(normalized);
    if (timer !== undefined) {
        clearTimeout(timer);
        pendingRevealTimers.delete(normalized);
    }
}

export function clearAllMillionaireReveals() {
    for (const timer of pendingRevealTimers.values()) {
        clearTimeout(timer);
    }
    pendingRevealTimers.clear();
    sqRevealedQuestions.clear();
    stopMillionaireAudio();
    stopMillionaireQuestionBgMusic();
}

export function scheduleMillionaireReveal(key, onReveal, delayMs = MILLIONAIRE_REVEAL_DELAY_MS) {
    const normalized = String(key || '');
    cancelMillionaireReveal(normalized);
    const duration = Number.isFinite(Number(delayMs)) && Number(delayMs) >= 0
        ? Number(delayMs)
        : MILLIONAIRE_REVEAL_DELAY_MS;
    const timer = setTimeout(() => {
        pendingRevealTimers.delete(normalized);
        if (typeof onReveal === 'function') {
            onReveal();
        }
    }, duration);
    pendingRevealTimers.set(normalized, timer);
    return timer;
}

let activeAudioElement = null;
let bgAudioElement = null;
let bgMusicShouldBePlaying = false;
let bgResumeTimer = null;
let fallbackAudioCtx = null;
let fallbackNodes = [];
let bgFallbackInterval = null;

function stopFallbackNodes() {
    for (const node of fallbackNodes) {
        try {
            if (typeof node.stop === 'function') node.stop();
            if (typeof node.disconnect === 'function') node.disconnect();
        } catch {}
    }
    fallbackNodes = [];
}

function clearBgResumeTimer() {
    if (bgResumeTimer !== null) {
        clearTimeout(bgResumeTimer);
        bgResumeTimer = null;
    }
}

function stopBgFallbackLoop() {
    if (bgFallbackInterval !== null) {
        clearInterval(bgFallbackInterval);
        bgFallbackInterval = null;
    }
}

export function stopMillionaireAudio() {
    if (activeAudioElement) {
        try {
            activeAudioElement.pause();
            activeAudioElement.currentTime = 0;
        } catch {}
        activeAudioElement = null;
    }
    stopFallbackNodes();
}

export function pauseMillionaireQuestionBgMusic() {
    clearBgResumeTimer();
    stopBgFallbackLoop();
    if (bgAudioElement) {
        try {
            bgAudioElement.pause();
        } catch {}
    }
}

export function stopMillionaireQuestionBgMusic() {
    bgMusicShouldBePlaying = false;
    clearBgResumeTimer();
    stopBgFallbackLoop();
    if (bgAudioElement) {
        try {
            bgAudioElement.pause();
            bgAudioElement.currentTime = 0;
        } catch {}
        bgAudioElement = null;
    }
}

function getFallbackAudioContext() {
    if (typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!fallbackAudioCtx) {
        fallbackAudioCtx = new Ctx();
    }
    return fallbackAudioCtx;
}

async function startSynthesizedQuestionBgLoop() {
    stopBgFallbackLoop();
    const ctx = getFallbackAudioContext();
    if (!ctx || !millionaireSoundEnabled || !bgMusicShouldBePlaying) return;
    try {
        if (ctx.state === 'suspended') {
            await ctx.resume();
        }
        const playPulse = () => {
            if (!millionaireSoundEnabled || !bgMusicShouldBePlaying || pendingRevealTimers.size > 0) return;
            try {
                const now = ctx.currentTime;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(146.83, now); // Gentle D3 ambient pulse
                gain.gain.setValueAtTime(0.001, now);
                gain.gain.linearRampToValueAtTime(0.035, now + 0.35);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 1.45);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now);
                osc.stop(now + 1.5);
            } catch {}
        };
        playPulse();
        bgFallbackInterval = setInterval(playPulse, 1600);
    } catch {}
}

export async function playMillionaireQuestionBgMusic() {
    bgMusicShouldBePlaying = true;
    if (!millionaireSoundEnabled) {
        pauseMillionaireQuestionBgMusic();
        return false;
    }
    // Do not overlap background music while a 3-second suspense cue is actively running
    if (pendingRevealTimers.size > 0) {
        return false;
    }

    const url = MILLIONAIRE_SOUND_URLS.questionBg;
    if (typeof window !== 'undefined' && typeof window.Audio === 'function' && url) {
        try {
            if (!bgAudioElement) {
                bgAudioElement = new window.Audio(url);
                bgAudioElement.preload = 'auto';
                bgAudioElement.loop = true;
            }
            bgAudioElement.loop = true;
            bgAudioElement.volume = 0.26; // Nhạc nền nhẹ nhàng khi hiển thị câu hỏi
            if (bgAudioElement.paused) {
                await bgAudioElement.play();
            }
            return true;
        } catch {
            // Fallback to synthesized gentle ambient pulse if autoplay/file fails
        }
    }
    await startSynthesizedQuestionBgLoop();
    return false;
}

function scheduleResumeQuestionBgMusic(delayMs = 1500) {
    clearBgResumeTimer();
    if (!bgMusicShouldBePlaying || !millionaireSoundEnabled) return;
    bgResumeTimer = setTimeout(() => {
        bgResumeTimer = null;
        if (bgMusicShouldBePlaying && millionaireSoundEnabled && pendingRevealTimers.size === 0) {
            playMillionaireQuestionBgMusic();
        }
    }, delayMs);
}

export function setMillionaireSoundEnabled(enabled) {
    millionaireSoundEnabled = Boolean(enabled);
    if (!millionaireSoundEnabled) {
        stopMillionaireAudio();
        pauseMillionaireQuestionBgMusic();
    } else if (bgMusicShouldBePlaying && pendingRevealTimers.size === 0) {
        playMillionaireQuestionBgMusic();
    }
    return millionaireSoundEnabled;
}

async function playSynthesizedMillionaireCue(kind) {
    if (!millionaireSoundEnabled) return;
    const ctx = getFallbackAudioContext();
    if (!ctx) return;
    try {
        if (ctx.state === 'suspended') {
            await ctx.resume();
        }
        stopFallbackNodes();
        const now = ctx.currentTime;

        if (kind === 'suspense') {
            // Dramatic "Final Answer" timpani strike + pulsing tension drone for 3s
            const padOsc = ctx.createOscillator();
            const padGain = ctx.createGain();
            padOsc.type = 'sawtooth';
            padOsc.frequency.setValueAtTime(146.83, now); // D3 tension drone
            padGain.gain.setValueAtTime(0.001, now);
            padGain.gain.linearRampToValueAtTime(0.14, now + 0.08);
            padGain.gain.setValueAtTime(0.11, now + 2.6);
            padGain.gain.linearRampToValueAtTime(0.001, now + 2.98);
            padOsc.connect(padGain);
            padGain.connect(ctx.destination);
            padOsc.start(now);
            padOsc.stop(now + 3.0);
            fallbackNodes.push(padOsc, padGain);

            // Heartbeat / clock ticks every 0.5s during the 3-second lock-in
            for (let step = 0; step < 6; step++) {
                const t = now + step * 0.48;
                const tickOsc = ctx.createOscillator();
                const tickGain = ctx.createGain();
                tickOsc.type = 'triangle';
                tickOsc.frequency.setValueAtTime(step % 2 === 0 ? 587.33 : 440, t);
                tickGain.gain.setValueAtTime(0.001, t);
                tickGain.gain.linearRampToValueAtTime(0.22, t + 0.02);
                tickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
                tickOsc.connect(tickGain);
                tickGain.connect(ctx.destination);
                tickOsc.start(t);
                tickOsc.stop(t + 0.24);
                fallbackNodes.push(tickOsc, tickGain);
            }
            return;
        }

        if (kind === 'correct') {
            // Triumphant major fanfare chord (D4 - F#4 - A4 - D5)
            const notes = [293.66, 369.99, 440.0, 587.33];
            notes.forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = idx === notes.length - 1 ? 'triangle' : 'sine';
                const startAt = now + idx * 0.055;
                osc.frequency.setValueAtTime(freq, startAt);
                gain.gain.setValueAtTime(0.001, startAt);
                gain.gain.linearRampToValueAtTime(0.24, startAt + 0.04);
                gain.gain.exponentialRampToValueAtTime(0.001, startAt + 1.15);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(startAt);
                osc.stop(startAt + 1.2);
                fallbackNodes.push(osc, gain);
            });
            return;
        }

        // Wrong answer dramatic descending minor sting
        const wrongNotes = [311.13, 293.66, 207.65, 146.83];
        wrongNotes.forEach((freq, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sawtooth';
            const startAt = now + idx * 0.08;
            osc.frequency.setValueAtTime(freq, startAt);
            osc.frequency.exponentialRampToValueAtTime(freq * 0.92, startAt + 0.75);
            gain.gain.setValueAtTime(0.001, startAt);
            gain.gain.linearRampToValueAtTime(0.18, startAt + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.8);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(startAt);
            osc.stop(startAt + 0.85);
            fallbackNodes.push(osc, gain);
        });
    } catch {}
}

async function playMillionaireAudioCue(kind) {
    if (!millionaireSoundEnabled) {
        stopMillionaireAudio();
        pauseMillionaireQuestionBgMusic();
        return false;
    }
    stopMillionaireAudio();
    pauseMillionaireQuestionBgMusic();

    const url = MILLIONAIRE_SOUND_URLS[kind];
    if (typeof window !== 'undefined' && typeof window.Audio === 'function' && url) {
        try {
            const audio = new window.Audio(url);
            audio.preload = 'auto';
            audio.volume = kind === 'suspense' ? 0.85 : 0.95;
            if (kind === 'correct' || kind === 'wrong') {
                audio.addEventListener('ended', () => {
                    scheduleResumeQuestionBgMusic(250);
                }, { once: true });
            }
            activeAudioElement = audio;
            await audio.play();
            if (kind === 'correct' || kind === 'wrong') {
                scheduleResumeQuestionBgMusic(2200);
            }
            return true;
        } catch {
            activeAudioElement = null;
        }
    }
    await playSynthesizedMillionaireCue(kind);
    if (kind === 'correct' || kind === 'wrong') {
        scheduleResumeQuestionBgMusic(1400);
    }
    return false;
}

export function playMillionaireSuspenseSound() {
    return playMillionaireAudioCue('suspense');
}

export function playMillionaireRevealSound(isCorrect) {
    return playMillionaireAudioCue(isCorrect ? 'correct' : 'wrong');
}

export function getMultipleChoiceOptionFeedback({
    immediateFeedbackOn = false,
    hasAnswered = false,
    isSelected = false,
    isCorrectAnswer = false,
    isPendingReveal = false
} = {}) {
    if (immediateFeedbackOn && hasAnswered) {
        if (isSelected) {
            if (isPendingReveal) {
                return {
                    optionClass: 'selected millionaire-option-suspense border-amber-500 bg-amber-100 text-amber-950 ring-2 ring-amber-400',
                    labelClass: 'text-amber-700 font-black',
                    badgeHtml: '<span class="ml-auto text-xs px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-bold flex items-center gap-1 shrink-0">⏳ Đang chờ công bố...</span>'
                };
            }
            if (isCorrectAnswer) {
                return {
                    optionClass: 'selected millionaire-option-correct border-emerald-500 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-400',
                    labelClass: 'text-emerald-700 font-black',
                    badgeHtml: '<span class="ml-auto text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center gap-1 shrink-0">✅ Đúng</span>'
                };
            }
            return {
                optionClass: 'selected millionaire-option-wrong border-rose-500 bg-rose-50 text-rose-900 ring-2 ring-rose-400',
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
            : (immediateFeedbackOn
                ? 'millionaire-option-idle border-indigo-200/90 hover:border-amber-400 hover:bg-amber-50/40 hover:shadow-md bg-white'
                : 'border-gray-200 hover:border-indigo-300 hover:bg-indigo-50/50 hover:shadow-sm bg-white'),
        labelClass: isSelected
            ? 'text-indigo-600'
            : (immediateFeedbackOn ? 'text-amber-600 group-hover:text-amber-700 font-black' : 'text-gray-700 group-hover:text-indigo-600'),
        badgeHtml: ''
    };
}

export function getTrueFalseStatementFeedback({
    immediateFeedbackOn = false,
    isAnswered = false,
    isCorrect = false,
    selected = undefined,
    isPendingReveal = false
} = {}) {
    if (immediateFeedbackOn && isAnswered) {
        if (isPendingReveal) {
            return {
                containerClass: 'millionaire-option-suspense border-amber-500 bg-amber-100 ring-2 ring-amber-400',
                labelClass: 'text-amber-700 font-bold',
                badgeHtml: '<span class="text-xs px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 font-bold flex items-center gap-1 shrink-0">⏳ Đang chờ công bố...</span>'
            };
        }
        if (isCorrect) {
            return {
                containerClass: 'millionaire-option-correct border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-400',
                labelClass: 'text-emerald-700 font-bold',
                badgeHtml: '<span class="text-xs px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 font-bold flex items-center gap-1 shrink-0">✅ Đúng</span>'
            };
        }
        return {
            containerClass: 'millionaire-option-wrong border-rose-500 bg-rose-50/70 ring-1 ring-rose-400',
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
    isCorrect = false,
    isPendingReveal = false
} = {}) {
    if (!immediateFeedbackOn || !hasAnswer) return '';
    if (isPendingReveal) {
        return '<div class="millionaire-option-suspense text-sm font-bold text-amber-800 bg-amber-100 border border-amber-300 px-4 py-1.5 rounded-full shadow-sm flex items-center gap-1.5">⏳ Đang chờ công bố...</div>';
    }
    if (isCorrect) {
        return '<div class="millionaire-option-correct text-sm font-bold text-emerald-700 bg-emerald-100 px-4 py-1.5 rounded-full shadow-sm flex items-center gap-1.5">✅ Chính xác!</div>';
    }
    return '<div class="millionaire-option-wrong text-sm font-bold text-rose-700 bg-rose-100 px-4 py-1.5 rounded-full shadow-sm flex items-center gap-1.5">❌ Chưa chính xác</div>';
}
