import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

if (
  typeof window !== 'undefined' &&
  typeof globalThis.crypto !== 'undefined' &&
  (!window.crypto || !window.crypto.subtle)
) {
  Object.defineProperty(window, 'crypto', {
    value: globalThis.crypto,
    configurable: true,
  });
}
