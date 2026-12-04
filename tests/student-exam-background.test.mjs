import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_STUDENT_EXAM_PALETTE,
  applyStudentExamBackground,
  openStudentExamBackgroundMenu,
  openStudentExamBackgroundPicker
} from '../src/student-exam-background.js';

const html = readFileSync('public/components/tab-exam.html', 'utf8');
const css = readFileSync('src/style.css', 'utf8');
const moduleSource = readFileSync('src/student-exam-background.js', 'utf8');

test('student exam interface removes custom background picker controls from HTML', () => {
  assert.doesNotMatch(html, /id="btn-student-exam-background"/);
  assert.doesNotMatch(html, /id="student-exam-background-input"/);
  assert.doesNotMatch(html, /openStudentExamBackgroundMenu\(\)/);
  assert.doesNotMatch(html, /animate-blob/);
  assert.match(html, /student-exam-header-surface/);
});

test('student background module disables user background customization and purges legacy storage', () => {
  assert.equal(DEFAULT_STUDENT_EXAM_PALETTE.surfaceBg, '#f8fafc');
  assert.equal(DEFAULT_STUDENT_EXAM_PALETTE.cardBg, '#ffffff');
  assert.equal(applyStudentExamBackground('data:image/png;base64,AAAA'), false);
  assert.equal(openStudentExamBackgroundMenu(), false);
  assert.equal(openStudentExamBackgroundPicker(), false);
  assert.match(moduleSource, /localStorage\.removeItem\(STORAGE_SUFFIX\)/);
  assert.match(moduleSource, /student-default-palette/);
  assert.match(moduleSource, /removeProperty\('--student-exam-background-image'\)/);
});

test('student exam CSS uses lightweight default color palette and blocks custom background images', () => {
  assert.match(css, /#exam-interface\.student-default-palette/);
  assert.match(css, /--student-exam-surface-bg:\s*#f8fafc/);
  assert.match(css, /background-image:\s*none\s*!important/);
  assert.doesNotMatch(css, /#exam-interface\.student-background-active\s*\{/);
});
