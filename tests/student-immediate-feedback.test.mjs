import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    getMultipleChoiceOptionFeedback,
    getTrueFalseStatementFeedback,
    getShortAnswerFeedbackHtml
} from '../src/student-immediate-feedback.js';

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

test('TF4 immediate feedback: wrong statement shows only ❌ Sai without revealing expected truth value', () => {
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

test('SQ immediate feedback: wrong answer shows only ❌ Chưa chính xác without revealing correct answer', () => {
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

test('src/main.js student exam renderers use immediate-feedback helpers and contain no answer leak on wrong choices', () => {
    const main = readFileSync('src/main.js', 'utf8');
    assert.match(main, /import\s*\{\s*getMultipleChoiceOptionFeedback,\s*getTrueFalseStatementFeedback,\s*getShortAnswerFeedbackHtml\s*\}\s*from\s*'\.\/student-immediate-feedback\.js'/);

    const mcBlock = main.slice(main.indexOf('function renderMultipleChoice('), main.indexOf('function renderTrueFalse('));
    const tfBlock = main.slice(main.indexOf('function renderTrueFalse('), main.indexOf('function renderEssay('));
    const sqBlock = main.slice(main.indexOf('function renderShortAnswer('), main.indexOf('window.handleSQSingleInput'));

    assert.match(mcBlock, /getMultipleChoiceOptionFeedback\(/);
    assert.doesNotMatch(mcBlock, /Đáp án đúng/);

    assert.match(tfBlock, /getTrueFalseStatementFeedback\(/);
    assert.doesNotMatch(tfBlock, /Đúng là:|isOptionTrue/);

    assert.match(sqBlock, /getShortAnswerFeedbackHtml\(/);
    assert.doesNotMatch(sqBlock, /Đáp án đúng:/);
});
