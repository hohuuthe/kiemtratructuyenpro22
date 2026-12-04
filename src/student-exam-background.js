const STORAGE_SUFFIX = 'student_exam_background_v1';

export const DEFAULT_STUDENT_EXAM_PALETTE = Object.freeze({
  surfaceBg: '#f8fafc',
  cardBg: '#ffffff',
  headerGradient: 'linear-gradient(135deg, #ecfdf5 0%, #f0fdfa 52%, #f8fafc 100%)',
  borderColor: '#d1fae5',
  accentColor: '#059669'
});

function storageKey() {
  try {
    return typeof window.tenantStorageKey === 'function'
      ? window.tenantStorageKey(STORAGE_SUFFIX)
      : STORAGE_SUFFIX;
  } catch {
    return STORAGE_SUFFIX;
  }
}

function examInterface() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('exam-interface');
}

function purgeStoredCustomBackground() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_SUFFIX);
    const tenantKey = storageKey();
    if (tenantKey && tenantKey !== STORAGE_SUFFIX) {
      localStorage.removeItem(tenantKey);
    }
  } catch {}
}

function removeLegacyBackgroundControls() {
  if (typeof document === 'undefined') return;
  for (const id of [
    'student-exam-background-menu',
    'btn-student-exam-background',
    'student-exam-background-input'
  ]) {
    const el = document.getElementById(id);
    if (el && typeof el.remove === 'function') {
      el.remove();
    }
  }
}

export function enforceDefaultStudentExamPalette() {
  if (typeof window !== 'undefined') {
    window.studentBackgroundPickerActive = false;
    window.studentBackgroundPickerGraceUntil = 0;
  }
  purgeStoredCustomBackground();
  removeLegacyBackgroundControls();

  const root = examInterface();
  if (!root) return false;
  root.style.removeProperty('--student-exam-background-image');
  root.classList.remove('student-background-active');
  root.classList.add('student-default-palette');
  root.style.setProperty('--student-exam-surface-bg', DEFAULT_STUDENT_EXAM_PALETTE.surfaceBg);
  root.style.setProperty('--student-exam-card-bg', DEFAULT_STUDENT_EXAM_PALETTE.cardBg);
  root.style.setProperty('--student-exam-border-color', DEFAULT_STUDENT_EXAM_PALETTE.borderColor);
  return true;
}

export function clearStudentExamBackground() {
  enforceDefaultStudentExamPalette();
}

export function applyStudentExamBackground() {
  // Custom background images are disabled to keep the student exam UI lightweight.
  enforceDefaultStudentExamPalette();
  return false;
}

export function openStudentExamBackgroundMenu() {
  enforceDefaultStudentExamPalette();
  return false;
}

export function openStudentExamBackgroundPicker() {
  enforceDefaultStudentExamPalette();
  return false;
}

if (typeof window !== 'undefined') {
  window.studentBackgroundPickerActive = false;
  window.studentBackgroundPickerGraceUntil = 0;
  window.openStudentExamBackgroundMenu = openStudentExamBackgroundMenu;
  window.openStudentExamBackgroundPicker = openStudentExamBackgroundPicker;
  window.clearStudentExamBackground = clearStudentExamBackground;
}

function initDefaultStudentExamSurface() {
  if (typeof document === 'undefined') return;
  if (!enforceDefaultStudentExamPalette()) {
    const observer = new MutationObserver(() => {
      if (enforceDefaultStudentExamPalette()) {
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDefaultStudentExamSurface, { once: true });
  } else {
    initDefaultStudentExamSurface();
  }
}
