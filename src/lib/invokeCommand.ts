import { invoke, isTauri } from '@tauri-apps/api/core';

type BrowserMocks = typeof import('./browserMocks');

export async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
  browserFallback?: (mocks: BrowserMocks) => T | Promise<T>
): Promise<T> {
  if (isTauri()) return invoke<T>(command, args);
  if (browserFallback) return browserFallback(await import('./browserMocks'));
  throw new Error('TAURI_UNAVAILABLE:' + command);
}
