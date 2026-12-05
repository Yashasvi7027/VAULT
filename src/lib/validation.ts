import { z } from 'zod';
import { CREDENTIAL_CATEGORIES } from '../types/vault';

export const credentialPayloadSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Please enter a website or app name.')
    .max(120, 'Website or app name must be 120 characters or fewer.'),
  url: z
    .string()
    .trim()
    .max(500, 'Website address is too long.')
    .refine(
      (val) =>
        val === '' ||
        /^https?:\/\/.+/i.test(val) ||
        /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(val),
      'Please enter a valid web address (for example, https://example.com) or leave it blank.'
    ),
  username: z
    .string()
    .trim()
    .min(1, 'Please enter the username or email you use to sign in.')
    .max(200, 'Username or email must be 200 characters or fewer.'),
  password: z
    .string()
    .min(1, 'Please enter the password you want to save.')
    .max(1000, 'Password must be 1,000 characters or fewer.'),
  category: z.enum(CREDENTIAL_CATEGORIES),
  notes: z.string().max(4000, 'Notes must be 4,000 characters or fewer.'),
  accessCount: z.number().int().min(0).default(0),
  lastAccessedAt: z.string().nullable().default(null),
});

export const backupFileSchema = z.object({
  app: z.literal('VAULT'),
  formatVersion: z.literal(1),
  createdAt: z.string(),
  entryCount: z.number().int().min(0),
  kdf: z.object({
    algorithm: z.literal('argon2id'),
    memoryKiB: z.number().int().positive(),
    iterations: z.number().int().positive(),
    parallelism: z.number().int().positive(),
    hashLength: z.number().int().positive(),
  }),
  salt: z.string().min(16),
  nonce: z.string().min(12),
  ciphertext: z.string().min(16),
});

export const backupPlaintextEntriesSchema = z.array(
  z.object({
    id: z.string().uuid(),
    createdAt: z.string(),
    updatedAt: z.string(),
    payload: credentialPayloadSchema,
  })
);

export function normalizeUrlInput(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function validateMasterPasswordStrength(password: string): {
  valid: boolean;
  message: string;
} {
  if (password.length < 10) {
    return {
      valid: false,
      message:
        'Please choose a master password with at least 10 characters so your vault stays well protected.',
    };
  }
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumberOrSymbol = /[\d\W_]/.test(password);
  if (!hasLetter || !hasNumberOrSymbol) {
    return {
      valid: false,
      message:
        'Include both letters and at least one number or symbol (a short memorable phrase with a number works great).',
    };
  }
  return { valid: true, message: '' };
}
