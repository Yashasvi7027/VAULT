import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from './encoding';

export const AES_GCM_NONCE_BYTES = 12; // 96-bit NIST-recommended IV for AES-GCM

export async function importAesGcmKey(
  rawKeyBytes: Uint8Array,
  usages: KeyUsage[],
  extractable = false
): Promise<CryptoKey> {
  if (rawKeyBytes.byteLength !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte (256-bit) key.');
  }
  return crypto.subtle.importKey(
    'raw',
    toArrayBuffer(rawKeyBytes),
    { name: 'AES-GCM', length: 256 },
    extractable,
    usages
  );
}

export async function aesGcmEncryptString(
  key: CryptoKey,
  plaintext: string,
  aadContext: string
): Promise<{ ciphertext: string; nonce: string }> {
  const nonce = randomBytes(AES_GCM_NONCE_BYTES);
  const plaintextBytes = utf8ToBytes(plaintext);
  const aadBytes = utf8ToBytes(aadContext);

  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintextBytes)
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    nonce: bytesToBase64(nonce),
  };
}

export async function aesGcmDecryptString(
  key: CryptoKey,
  ciphertextBase64: string,
  nonceBase64: string,
  aadContext: string
): Promise<string> {
  const ciphertextBytes = base64ToBytes(ciphertextBase64);
  const nonceBytes = base64ToBytes(nonceBase64);
  if (nonceBytes.byteLength !== AES_GCM_NONCE_BYTES) {
    throw new Error('Invalid encryption nonce length.');
  }
  const aadBytes = utf8ToBytes(aadContext);

  const decryptedBuffer = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(nonceBytes),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertextBytes)
  );

  return bytesToUtf8(new Uint8Array(decryptedBuffer));
}

export async function aesGcmEncryptBytes(
  key: CryptoKey,
  plaintextBytes: Uint8Array,
  aadContext: string
): Promise<{ ciphertext: string; nonce: string }> {
  const nonce = randomBytes(AES_GCM_NONCE_BYTES);
  const aadBytes = utf8ToBytes(aadContext);

  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintextBytes)
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    nonce: bytesToBase64(nonce),
  };
}

export async function aesGcmDecryptBytes(
  key: CryptoKey,
  ciphertextBase64: string,
  nonceBase64: string,
  aadContext: string
): Promise<Uint8Array> {
  const ciphertextBytes = base64ToBytes(ciphertextBase64);
  const nonceBytes = base64ToBytes(nonceBase64);
  if (nonceBytes.byteLength !== AES_GCM_NONCE_BYTES) {
    throw new Error('Invalid encryption nonce length.');
  }
  const aadBytes = utf8ToBytes(aadContext);

  const decryptedBuffer = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(nonceBytes),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertextBytes)
  );

  return new Uint8Array(decryptedBuffer);
}
