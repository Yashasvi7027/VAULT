import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

// Ensure browser storage globals are available to UI tests in jsdom and Node.
if (typeof globalThis.localStorage === 'undefined') {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return storage.size;
      },
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      key: (index: number) => Array.from(storage.keys())[index] ?? null,
      removeItem: (key: string) => storage.delete(key),
      setItem: (key: string, value: string) => storage.set(key, String(value)),
    } satisfies Storage,
  });
}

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
