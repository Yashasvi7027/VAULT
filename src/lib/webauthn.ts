import { base64ToBytes, bytesToBase64, randomBytes, toArrayBuffer, utf8ToBytes } from './../crypto/encoding';

export async function isBiometricSupported(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !window.PublicKeyCredential ||
    !navigator.credentials
  ) {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function registerBiometricCredential(
  userId: string,
  userEmail: string
): Promise<string> {
  const challenge = randomBytes(32);
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: toArrayBuffer(challenge),
      rp: {
        name: 'VAULT Password Manager',
      },
      user: {
        id: toArrayBuffer(utf8ToBytes(userId)),
        name: userEmail,
        displayName: userEmail,
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' },
        { alg: -257, type: 'public-key' },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
      },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Biometric registration was cancelled.');
  }

  return bytesToBase64(new Uint8Array(credential.rawId));
}

export async function verifyBiometricCredential(
  credentialIdBase64: string
): Promise<boolean> {
  const challenge = randomBytes(32);
  const credentialId = base64ToBytes(credentialIdBase64);

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: toArrayBuffer(challenge),
      allowCredentials: [
        {
          id: toArrayBuffer(credentialId),
          type: 'public-key',
        },
      ],
      userVerification: 'required',
      timeout: 60000,
    },
  });

  return assertion !== null;
}
