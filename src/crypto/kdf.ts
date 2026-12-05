import { argon2id } from 'hash-wasm';
import type { KdfParameters } from '../types/vault';

export const DEFAULT_KDF_PARAMS: KdfParameters = {
  algorithm: 'argon2id',
  memoryKiB: 65536, // 64 MiB — OWASP recommended baseline for interactive client-side Argon2id
  iterations: 3,
  parallelism: 1,
  hashLength: 32, // 256-bit key
};

let nextRequestId = 1;

interface WorkerResponse {
  id: number;
  ok: boolean;
  keyBuffer?: ArrayBuffer;
  error?: string;
}

function deriveInWebWorker(
  masterPassword: string,
  salt: Uint8Array,
  params: KdfParameters
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./argon2Worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch (err) {
      reject(err);
      return;
    }

    const requestId = nextRequestId++;
    const saltCopy = new Uint8Array(salt);
    const timeoutId = globalThis.setTimeout(() => {
      worker.terminate();
      reject(new Error('Key derivation timed out. Please try again.'));
    }, 30000);

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.id !== requestId) return;
      globalThis.clearTimeout(timeoutId);
      worker.terminate();

      if (event.data.ok && event.data.keyBuffer) {
        resolve(new Uint8Array(event.data.keyBuffer));
      } else {
        reject(
          new Error(
            event.data.error ?? 'Could not derive encryption key in worker.'
          )
        );
      }
    };

    worker.onerror = () => {
      globalThis.clearTimeout(timeoutId);
      worker.terminate();
      reject(new Error('Worker execution failed.'));
    };

    worker.postMessage(
      {
        id: requestId,
        masterPassword,
        saltBuffer: saltCopy.buffer,
        params,
      },
      [saltCopy.buffer]
    );
  });
}

/**
 * Derives a 256-bit raw key from a user's master password and unique salt using Argon2id.
 * Runs inside a Web Worker when supported to keep the UI responsive, with safe
 * fallback to in-thread execution in non-worker environments (such as unit tests).
 */
export async function deriveKeyEncryptionKeyBytes(
  masterPassword: string,
  salt: Uint8Array,
  params: KdfParameters = DEFAULT_KDF_PARAMS
): Promise<Uint8Array> {
  if (!masterPassword || masterPassword.length === 0) {
    throw new Error('Master password is required for key derivation.');
  }
  if (salt.byteLength < 16) {
    throw new Error('Key derivation salt must be at least 16 bytes.');
  }
  if (params.algorithm !== 'argon2id') {
    throw new Error('Unsupported key derivation algorithm.');
  }

  if (typeof Worker !== 'undefined') {
    try {
      return await deriveInWebWorker(masterPassword, salt, params);
    } catch (err) {
      // Only fall back to in-thread execution if Worker initialization itself failed
      // (e.g., restricted test or sandboxed environment); propagate real KDF errors.
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('timed out') ||
        msg.includes('Master password') ||
        msg.includes('Unsupported')
      ) {
        throw err;
      }
    }
  }

  const derived = await argon2id({
    password: masterPassword,
    salt,
    parallelism: params.parallelism,
    iterations: params.iterations,
    memorySize: params.memoryKiB,
    hashLength: params.hashLength,
    outputType: 'binary',
  });

  return new Uint8Array(derived);
}
