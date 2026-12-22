import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import {
    DEFAULT_MILLIONAIRE_DELAY_SEC,
    MIN_MILLIONAIRE_DELAY_SEC,
    MAX_MILLIONAIRE_DELAY_SEC,
    MILLIONAIRE_REVEAL_DELAY_MS,
    MILLIONAIRE_SOUND_URLS,
    normalizeMillionaireDelaySec,
    resolveDefaultExamSoundEnabled,
    isMillionaireSoundEnabled,
    setMillionaireSoundEnabled,
    playMillionaireQuestionBgMusic,
    stopMillionaireQuestionBgMusic,
    playMillionaireSuspenseSound,
    playMillionaireRevealSound,
    isMillionaireRevealPending,
    scheduleMillionaireReveal,
    clearAllMillionaireReveals,
    markShortAnswerRevealed,
    isShortAnswerRevealed,
    getMultipleChoiceOptionFeedback,
    getTrueFalseStatementFeedback,
    getShortAnswerFeedbackHtml
} from '../src/student-immediate-feedback.js';

test('Ai là triệu phú constants and bundled MP3 sound files (including question background music) exist and are non-empty', () => {
    assert.equal(DEFAULT_MILLIONAIRE_DELAY_SEC, 2);
    assert.equal(MIN_MILLIONAIRE_DELAY_SEC, 0);
    assert.equal(MAX_MILLIONAIRE_DELAY_SEC, 10);
    assert.equal(MILLIONAIRE_REVEAL_DELAY_MS, 2000);
    assert.equal(MILLIONAIRE_SOUND_URLS.questionBg, '/sounds/millionaire-question-bg.mp3');
    assert.equal(MILLIONAIRE_SOUND_URLS.suspense, '/sounds/millionaire-suspense.mp3');
    assert.equal(MILLIONAIRE_SOUND_URLS.correct, '/sounds/millionaire-correct.mp3');
    assert.equal(MILLIONAIRE_SOUND_URLS.wrong, '/sounds/millionaire-wrong.mp3');

    for (const rel of [
        'public/sounds/millionaire-question-bg.mp3',
        'public/sounds/millionaire-suspense.mp3',
        'public/sounds/millionaire-correct.mp3',
        'public/sounds/millionaire-wrong.mp3'
    ]) {
        const st = statSync(rel);
        assert.ok(st.isFile() && st.size > 50_000, `Expected ${rel} to exist and be > 50KB`);
    }
});

test('Default sound mode is ON for immediate-feedback exams with Millionaire mode and OFF otherwise', () => {
    assert.equal(resolveDefaultExamSoundEnabled({ immediateFeedbackOn: true }), true);
    assert.equal(resolveDefaultExamSoundEnabled({ immediateFeedbackOn: true, millionaireModeOn: true }), true);
    assert.equal(resolveDefaultExamSoundEnabled({ immediateFeedbackOn: true, millionaireModeOn: false }), false);
    assert.equal(resolveDefaultExamSoundEnabled({ immediateFeedbackOn: false, millionaireModeOn: true }), false);
    assert.equal(resolveDefaultExamSoundEnabled({ immediateFeedbackOn: false }), false);
    assert.equal(resolveDefaultExamSoundEnabled({}), false);
    assert.equal(resolveDefaultExamSoundEnabled(), false);
});

test('Sound enable/disable toggle controls question background music and sound effects', async () => {
    setMillionaireSoundEnabled(false);
    assert.equal(isMillionaireSoundEnabled(), false);
    assert.equal(await playMillionaireQuestionBgMusic(), false);
    assert.equal(await playMillionaireSuspenseSound(), false);
    assert.equal(await playMillionaireRevealSound(true), false);

    setMillionaireSoundEnabled(true);
    assert.equal(isMillionaireSoundEnabled(), true);
    stopMillionaireQuestionBgMusic();
    clearAllMillionaireReveals();
});

test('3-second suspense timer schedules pending reveal state and clears after callback', async () => {
    clearAllMillionaireReveals();
    let revealed = false;

    assert.equal(isMillionaireRevealPending('mc:0'), false);
    scheduleMillionaireReveal('mc:0', () => {
        revealed = true;
    }, 25);
    assert.equal(isMillionaireRevealPending('mc:0'), true);

    await new Promise(resolve => setTimeout(resolve, 45));
    assert.equal(revealed, true);
    assert.equal(isMillionaireRevealPending('mc:0'), false);

    markShortAnswerRevealed(3, true);
    assert.equal(isShortAnswerRevealed(3), true);
    clearAllMillionaireReveals();
    assert.equal(isShortAnswerRevealed(3), false);
});

test('4-1 immediate feedback: 3s pending reveal shows pulsing suspense state without leaking right/wrong', () => {
    const pendingSelectedRight = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: true,
        isCorrectAnswer: true,
        isPendingReveal: true
    });
    const pendingSelectedWrong = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: true,
        isCorrectAnswer: false,
        isPendingReveal: true
    });

    assert.match(pendingSelectedRight.optionClass, /millionaire-option-suspense/);
    assert.match(pendingSelectedRight.badgeHtml, /⏳ Đang chờ công bố/);
    assert.deepEqual(pendingSelectedRight, pendingSelectedWrong);
});

test('4-1 immediate feedback: wrong choice shows ❌ Sai on selected option and never leaks correct option', () => {
    const selectedWrong = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: true,
        isCorrectAnswer: false
    });
    assert.match(selectedWrong.badgeHtml, /❌ Sai/);
    assert.doesNotMatch(selectedWrong.badgeHtml, /Đáp án đúng/);
    assert.match(selectedWrong.optionClass, /border-rose-500/);

    const unselectedCorrect = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: false,
        isCorrectAnswer: true
    });
    const unselectedWrong = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: false,
        isCorrectAnswer: false
    });
    assert.equal(unselectedCorrect.badgeHtml, '');
    assert.doesNotMatch(unselectedCorrect.optionClass, /emerald/);
    assert.deepEqual(unselectedCorrect, unselectedWrong);
});

test('4-1 immediate feedback: right choice shows ✅ Đúng on selected option', () => {
    const selectedRight = getMultipleChoiceOptionFeedback({
        immediateFeedbackOn: true,
        hasAnswered: true,
        isSelected: true,
        isCorrectAnswer: true
    });
    assert.match(selectedRight.badgeHtml, /✅ Đúng/);
    assert.match(selectedRight.optionClass, /border-emerald-500/);
});

test('TF4 immediate feedback: pending reveal pulses and wrong statement shows only ❌ Sai without revealing expected truth value', () => {
    const pendingStatement = getTrueFalseStatementFeedback({
        immediateFeedbackOn: true,
        isAnswered: true,
        isCorrect: false,
        selected: true,
        isPendingReveal: true
    });
    assert.match(pendingStatement.containerClass, /millionaire-option-suspense/);
    assert.match(pendingStatement.badgeHtml, /⏳ Đang chờ công bố/);

    const wrongStatement = getTrueFalseStatementFeedback({
        immediateFeedbackOn: true,
        isAnswered: true,
        isCorrect: false,
        selected: true
    });
    assert.match(wrongStatement.badgeHtml, /❌ Sai/);
    assert.doesNotMatch(wrongStatement.badgeHtml, /Đúng là/);
    assert.match(wrongStatement.containerClass, /border-rose-500/);

    const rightStatement = getTrueFalseStatementFeedback({
        immediateFeedbackOn: true,
        isAnswered: true,
        isCorrect: true,
        selected: true
    });
    assert.match(rightStatement.badgeHtml, /✅ Đúng/);
    assert.match(rightStatement.containerClass, /border-emerald-500/);
});

test('SQ immediate feedback: pending reveal pulses and wrong answer shows only ❌ Chưa chính xác without revealing correct answer', () => {
    const pendingHtml = getShortAnswerFeedbackHtml({
        immediateFeedbackOn: true,
        hasAnswer: true,
        isCorrect: false,
        isPendingReveal: true
    });
    assert.match(pendingHtml, /millionaire-option-suspense/);
    assert.match(pendingHtml, /⏳ Đang chờ công bố/);

    const wrongHtml = getShortAnswerFeedbackHtml({
        immediateFeedbackOn: true,
        hasAnswer: true,
        isCorrect: false
    });
    assert.match(wrongHtml, /❌ Chưa chính xác/);
    assert.doesNotMatch(wrongHtml, /Đáp án đúng/);

    const rightHtml = getShortAnswerFeedbackHtml({
        immediateFeedbackOn: true,
        hasAnswer: true,
        isCorrect: true
    });
    assert.match(rightHtml, /✅ Chính xác!/);

    assert.equal(getShortAnswerFeedbackHtml({ immediateFeedbackOn: false, hasAnswer: true, isCorrect: false }), '');
    assert.equal(getShortAnswerFeedbackHtml({ immediateFeedbackOn: true, hasAnswer: false, isCorrect: false }), '');
});

test('Cấu hình cỡ chữ & hiển thị đề thi modal includes Bật nhạc / Tắt nhạc controls and main.js wires question background music', () => {
    const tabExamHtml = readFileSync('public/components/tab-exam.html', 'utf8');
    assert.match(tabExamHtml, /name="student-settings-sound-enabled"\s+value="on"/);
    assert.match(tabExamHtml, /name="student-settings-sound-enabled"\s+value="off"/);
    assert.match(tabExamHtml, /Bật nhạc/);
    assert.match(tabExamHtml, /Tắt nhạc/);

    const main = readFileSync('src/main.js', 'utf8');
    assert.match(main, /playMillionaireQuestionBgMusic/);
    assert.match(main, /setMillionaireSoundEnabled/);
    assert.match(main, /syncMillionaireQuestionBgMusic\(\)/);
    assert.match(main, /student-settings-sound-enabled/);
    assert.match(main, /playMillionaireSuspenseSound/);
    assert.match(main, /playMillionaireRevealSound/);
    assert.match(main, /scheduleMillionaireReveal/);

    const mcBlock = main.slice(main.indexOf('function renderMultipleChoice('), main.indexOf('function renderTrueFalse('));
    const tfBlock = main.slice(main.indexOf('function renderTrueFalse('), main.indexOf('function renderEssay('));
    const sqBlock = main.slice(main.indexOf('function renderShortAnswer('), main.indexOf('window.handleSQSingleInput'));

    assert.match(mcBlock, /getMultipleChoiceOptionFeedback\(/);
    assert.match(mcBlock, /isPendingReveal/);
    assert.doesNotMatch(mcBlock, /Đáp án đúng/);

    assert.match(tfBlock, /getTrueFalseStatementFeedback\(/);
    assert.match(tfBlock, /isPendingReveal/);
    assert.doesNotMatch(tfBlock, /Đúng là:|isOptionTrue/);

    assert.match(sqBlock, /getShortAnswerFeedbackHtml\(/);
    assert.match(sqBlock, /isPendingReveal/);
    assert.doesNotMatch(sqBlock, /Đáp án đúng:/);

    const styleCss = readFileSync('src/style.css', 'utf8');
    const millionaireCss = styleCss.slice(styleCss.indexOf('@keyframes millionaireSuspensePulse'));
    assert.match(millionaireCss, /background-color:\s*#fffbeb/);
    assert.match(millionaireCss, /background-color:\s*#fde68a/);
    assert.match(millionaireCss, /transform:\s*none\s*!important/);
    assert.doesNotMatch(millionaireCss, /scale\(/);
});

test('normalizeMillionaireDelaySec preserves explicit 0, clamps integer range 0..10, and defaults empty/invalid to 2', () => {
    assert.equal(normalizeMillionaireDelaySec(0), 0);
    assert.equal(normalizeMillionaireDelaySec('0'), 0);
    assert.equal(normalizeMillionaireDelaySec(2), 2);
    assert.equal(normalizeMillionaireDelaySec(10), 10);
    assert.equal(normalizeMillionaireDelaySec(-3), 0);
    assert.equal(normalizeMillionaireDelaySec(15), 10);
    assert.equal(normalizeMillionaireDelaySec(2.6), 3);
    assert.equal(normalizeMillionaireDelaySec(null), 2);
    assert.equal(normalizeMillionaireDelaySec(undefined), 2);
    assert.equal(normalizeMillionaireDelaySec(''), 2);
    assert.equal(normalizeMillionaireDelaySec(true), 2);
    assert.equal(normalizeMillionaireDelaySec('abc'), 2);
});

test('Exam editor shows conditional Ai là triệu phú toggle and configurable 0..10s delay input (default 2s)', () => {
    const editorHtml = readFileSync('public/components/tab-exam-editor.html', 'utf8');
    assert.match(editorHtml, /id="exam-config-immediate-feedback"[^>]*onchange="window\.toggleImmediateFeedbackOptions\?\.\(\)"/);
    assert.match(editorHtml, /id="exam-config-millionaire-container"/);
    assert.match(editorHtml, /id="exam-config-immediate-feedback-millionaire"[^>]*onchange="window\.toggleImmediateFeedbackOptions\?\.\(\)"/);
    assert.match(editorHtml, /id="exam-config-millionaire-delay-container"/);
    assert.match(editorHtml, /id="exam-config-immediate-feedback-delay-sec"[^>]*min="0"[^>]*max="10"[^>]*value="2"/);

    const main = readFileSync('src/main.js', 'utf8');
    assert.match(main, /function isMillionaireModeEnabledForCurrentExam\(\)/);
    assert.match(main, /function getMillionaireRevealDelayMsForCurrentExam\(\)/);
    assert.match(main, /window\.toggleImmediateFeedbackOptions = function toggleImmediateFeedbackOptions\(\)/);
    assert.match(main, /immediate_feedback_millionaire: \(draft\.immediateFeedback && draft\.immediateFeedbackMillionaire\) \? 1 : 0/);
    assert.match(main, /immediate_feedback_delay_sec: normalizeMillionaireDelaySec\(draft\.immediateFeedbackDelaySec, 2\)/);
    assert.match(main, /if \(!isMillionaireModeEnabledForCurrentExam\(\)\) return;/);
    assert.match(main, /if \(delayMs > 0\)/);
});
