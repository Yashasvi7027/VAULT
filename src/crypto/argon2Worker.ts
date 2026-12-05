import { argon2id } from 'hash-wasm';
import type { KdfParameters } from '../types/vault';

interface WorkerRequest {
  id: number;
  masterPassword: string;
  saltBuffer: ArrayBuffer;
  params: KdfParameters;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, masterPassword, saltBuffer, params } = event.data;
  const salt = new Uint8Array(saltBuffer);

  try {
    const derived = await argon2id({
      password: masterPassword,
      salt,
      parallelism: params.parallelism,
      iterations: params.iterations,
      memorySize: params.memoryKiB,
      hashLength: params.hashLength,
      outputType: 'binary',
    });

    const copy = new Uint8Array(derived);
    (self as unknown as Worker).postMessage(
      { id, ok: true, keyBuffer: copy.buffer },
      [copy.buffer]
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error:
        err instanceof Error ? err.message : 'Key derivation failed in worker.',
    });
  } finally {
    salt.fill(0);
  }
};
