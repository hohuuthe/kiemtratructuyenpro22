import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    normalizeQuestionOptionEntry,
    resolveQuestionAnswerState,
    getQuestionTypeMeta,
    getQuestionLevelMeta,
    escapeInlineJsArg,
    buildQuestionDetailModalHtml
} from '../src/question-detail-view.js';

test('normalizeQuestionOptionEntry handles object, string, and empty values safely', () => {
    assert.deepEqual(normalizeQuestionOptionEntry({ text: '  x = 2 ', image: ' https://img.test/a.png ' }), {
        text: '  x = 2 ',
        image: 'https://img.test/a.png'
    });
    assert.deepEqual(normalizeQuestionOptionEntry('Phương án A'), { text: 'Phương án A', image: '' });
    assert.deepEqual(normalizeQuestionOptionEntry(null), { text: '', image: '' });
    assert.deepEqual(normalizeQuestionOptionEntry(undefined), { text: '', image: '' });
});

test('resolveQuestionAnswerState resolves 4-1 single correct option accurately', () => {
    const a = resolveQuestionAnswerState('4-1', 'B');
    assert.equal(a.correctKeys.has('B'), true);
    assert.equal(a.correctKeys.size, 1);

    const prefixed = resolveQuestionAnswerState('4-1', 'Đáp án c.');
    assert.equal(prefixed.correctKeys.has('C'), true);

    const empty = resolveQuestionAnswerState('4-1', '');
    assert.equal(empty.correctKeys.size, 0);
});

test('resolveQuestionAnswerState resolves TF4 answers across canonical and legacy formats', () => {
    const canonical = resolveQuestionAnswerState('TF4', 'A&C');
    assert.deepEqual(canonical.tf4Map, { A: true, B: false, C: true, D: false });
    assert.equal(canonical.correctKeys.has('A'), true);
    assert.equal(canonical.correctKeys.has('B'), false);
    assert.equal(canonical.correctKeys.has('C'), true);

    const legacy = resolveQuestionAnswerState('TF4', 'A:Đ&B:S&C:Đ&D:S');
    assert.deepEqual(legacy.tf4Map, { A: true, B: false, C: true, D: false });

    const obj = resolveQuestionAnswerState('TF4', { a: false, b: true, c: false, d: true });
    assert.deepEqual(obj.tf4Map, { A: false, B: true, C: false, D: true });
    assert.match(obj.displayAnswer, /A: Sai \| B: Đúng/);

    const none = resolveQuestionAnswerState('TF4', 'NONE');
    assert.deepEqual(none.tf4Map, { A: false, B: false, C: false, D: false });
});

test('getQuestionTypeMeta and getQuestionLevelMeta return known labels and safe fallbacks', () => {
    assert.equal(getQuestionTypeMeta('4-1').code, '4-1');
    assert.equal(getQuestionTypeMeta('TF4').code, 'TF4');
    assert.equal(getQuestionTypeMeta('UNKNOWN').code, 'UNKNOWN');
    assert.equal(getQuestionLevelMeta('VDC').code, 'VDC');
    assert.equal(getQuestionLevelMeta('').code, 'NB');
});

test('escapeInlineJsArg safely escapes quotes, backslashes, and HTML brackets', () => {
    assert.equal(escapeInlineJsArg(`q'1"<>\\`), `q\\'1&quot;&lt;&gt;\\\\`);
});

test('buildQuestionDetailModalHtml renders 4-1 full detail including images, explanation, and XSS escaping', () => {
    const html = buildQuestionDetailModalHtml({
        id: 'Q-101',
        type: '4-1',
        level: 'TH',
        lesson: 'TIN 12 <script>alert(1)</script>',
        content: 'Tính giá trị $x^2 + 1$',
        image: 'data:image/png;base64,AAAA',
        options: {
            A: { text: '1', image: '' },
            B: { text: '5', image: 'data:image/png;base64,BBBB' },
            C: { text: '10', image: '' },
            D: { text: '20', image: '' },
            answerImage: 'data:image/png;base64,CCCC',
            explanation: 'Thay $x = 2$ ta được $2^2 + 1 = 5$.'
        },
        answer: 'B'
    }, {
        authorName: 'Thầy Nam',
        formattedCreatedAt: '01/12/2026 08:30',
        canEdit: true
    });

    assert.match(html, /id="question-detail-modal"/);
    assert.match(html, /Q-101/);
    assert.match(html, /Thông hiểu \(TH\)/);
    assert.match(html, /Thầy Nam/);
    assert.match(html, /01\/12\/2026 08:30/);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /✓ Đáp án đúng/);
    assert.match(html, /data:image\/png;base64,AAAA/);
    assert.match(html, /data:image\/png;base64,BBBB/);
    assert.match(html, /data:image\/png;base64,CCCC/);
    assert.match(html, /Lời giải \/ Giải thích chi tiết/);
    assert.match(html, /Chỉnh sửa câu hỏi/);
});

test('buildQuestionDetailModalHtml renders TF4 per-statement truth pills and respects canEdit=false', () => {
    const html = buildQuestionDetailModalHtml({
        id: 'Q-TF4',
        type: 'TF4',
        level: 'VD',
        lesson: 'BÀI 3',
        content: 'Xét các phát biểu sau:',
        options: {
            A: { text: 'Phát biểu A' },
            B: { text: 'Phát biểu B' },
            C: { text: 'Phát biểu C' },
            D: { text: 'Phát biểu D' }
        },
        answer: 'A&C'
    }, {
        canEdit: false
    });

    assert.match(html, /A: Đúng/);
    assert.match(html, /B: Sai/);
    assert.match(html, /C: Đúng/);
    assert.match(html, /D: Sai/);
    assert.doesNotMatch(html, /data-action="edit-from-detail"/);
});

test('src/main.js wires eye-icon button on every question card and safe viewQuestionDetail modal', () => {
    const mainSource = fs.readFileSync(path.resolve('src/main.js'), 'utf8');
    assert.match(mainSource, /import\s*\{\s*buildQuestionDetailModalHtml,\s*escapeInlineJsArg\s*\}\s*from\s*'\.\/question-detail-view\.js'/);
    assert.match(mainSource, /data-action="view-question-detail"[\s\S]{0,220}onclick="viewQuestionDetail\('/);
    assert.match(mainSource, /window\.viewQuestionDetail\s*=\s*function\s+viewQuestionDetail\(id\)/);
    assert.match(mainSource, /if\s*\(!q\s*\|\|\s*!isUserQuestionCreator\(q\)\)/);
    assert.match(mainSource, /queueMathJax\(modalEl\)/);
    assert.match(mainSource, /data-question-author class="[^"]*whitespace-normal break-words max-w-full[^"]*">Tác giả:/);
    assert.doesNotMatch(mainSource, /truncate max-w-\[130px\][^"]*">Tác giả:/);
});
