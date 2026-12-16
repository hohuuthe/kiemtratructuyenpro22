import { initializeAppVersionGate, startAppVersionMonitoring } from './app-version-manager.js';

async function loadModuleWithDevRetry(loader, devRetryPath) {
  try {
    return await loader();
  } catch (firstError) {
    const message = String(firstError?.message || firstError || '');
    const isTransientDynamicFetchError =
      /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(message);
    if (!isTransientDynamicFetchError || !import.meta.env?.DEV || !devRetryPath) {
      throw firstError;
    }
    let lastError = firstError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      await new Promise((resolve) => window.setTimeout(resolve, attempt * 450));
      try {
        return await import(/* @vite-ignore */ `${devRetryPath}?__boot_retry=${attempt}&t=${Date.now()}`);
      } catch (retryError) {
        lastError = retryError;
      }
    }
    throw lastError;
  }
}

async function bootApplication() {
  const canContinue = await initializeAppVersionGate();
  if (!canContinue) return;

  await loadModuleWithDevRetry(async () => await import('./modal-behavior.js'), '/src/modal-behavior.js');
  await loadModuleWithDevRetry(async () => await import('./main.js'), '/src/main.js');
  await loadModuleWithDevRetry(async () => await import('./contest-mode-ui.js'), '/src/contest-mode-ui.js');
  await loadModuleWithDevRetry(async () => await import('./exam-invalid-pool-guard.js'), '/src/exam-invalid-pool-guard.js');
  await Promise.all([
    loadModuleWithDevRetry(async () => await import('./student-attempt-history-controller.js'), '/src/student-attempt-history-controller.js'),
    loadModuleWithDevRetry(async () => await import('./teacher-delete-ui.js'), '/src/teacher-delete-ui.js'),
    loadModuleWithDevRetry(async () => await import('./batch-teacher-delete-ui.js'), '/src/batch-teacher-delete-ui.js'),
    loadModuleWithDevRetry(async () => await import('./push-notifications-ui.js'), '/src/push-notifications-ui.js'),
    loadModuleWithDevRetry(async () => await import('./android-apk-ui.js'), '/src/android-apk-ui.js')
  ]);
  // The guard wraps handlers installed by the batch controller; load it last.
  await loadModuleWithDevRetry(async () => await import('./user-selection-type-guard.js'), '/src/user-selection-type-guard.js');

  startAppVersionMonitoring();
}

bootApplication().catch((error) => {
  console.error('[Bootstrap] Không thể khởi động ứng dụng:', error);
  // Không tự reload ở đây để tránh vòng lặp và tránh ảnh hưởng dữ liệu người dùng.
});
