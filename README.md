# VAULT — Accessible, End-to-End Encrypted Password Manager

VAULT is a full-stack, local-first, end-to-end encrypted password manager built with **React, TypeScript, Tailwind CSS, IndexedDB (Dexie.js), Web Crypto (AES-256-GCM), Argon2id (`hash-wasm`), and Supabase (Auth + PostgreSQL + Row Level Security)**.

Designed around the principle **"powerful security in the background, clear simplicity in the foreground"**, VAULT prioritizes clarity for parents, older adults, and first-time password manager users.

---

## 1. Key Architecture & Security Model

### Two-Password Separation
- **Account Password (Supabase Auth):** Authenticates the user session for cloud synchronization and device management.
- **Master Password (Local Only):** Never sent to Supabase, never stored in IndexedDB, and never logged. Used solely on the client to derive a **Key-Encryption Key (KEK)** via **Argon2id** (`64 MiB`, `3 iterations`, `1 parallelism`, `32-byte` output) with a random 16-byte salt.

### Key Wrapping & Authenticated Encryption
1. On initial vault setup, VAULT generates a random 256-bit **Vault Encryption Key (VEK)** using `crypto.getRandomValues`.
2. The VEK is wrapped using **AES-256-GCM** with the Argon2id-derived KEK, a unique 96-bit random nonce, and Associated Authenticated Data (`vault-vek:v1:<userId>`).
3. Only the wrapped VEK, wrap nonce, salt, and KDF parameters are stored in `vault_metadata`.
4. Each credential payload (`title`, `url`, `username`, `password`, `category`, `notes`, `accessCount`, `lastAccessedAt`) is serialized, validated with Zod, and encrypted client-side with the unlocked VEK using **AES-256-GCM**, a fresh 96-bit random nonce per operation, and AAD (`vault-entry:v1:<userId>:<recordId>`).
5. Changing the Master Password unwraps the VEK with the old KEK and re-wraps the same VEK under a newly salted Argon2id KEK—no re-encryption of every credential row is needed.

### Browser-Specific Cryptographic Limitations
- **In-memory `CryptoKey` lifecycle:** VAULT holds the usable VEK as a non-extractable Web Crypto `CryptoKey` in memory only while unlocked, drops all references on manual/auto-lock or sign-out, and zeros temporary `Uint8Array` buffers (`zeroizeBytes`). However, JavaScript runtimes and Web Crypto implementations do not provide deterministic C++ heap wiping of `CryptoKey` handles or immutable JS strings entered into inputs.
- **WebAuthn Biometrics:** Standard browser WebAuthn platform authenticators verify user presence locally (Touch ID / Face ID / Windows Hello) as an optional convenience gate; browsers without WebAuthn PRF support cannot safely derive or release the Argon2id master key without storing secrets, so VAULT still requires the Master Password for cryptographic decryption.
- **Browser Storage Persistence:** IndexedDB data can be cleared if a user erases all browser site data. VAULT mitigates this via cloud sync and self-contained `.vault.json` encrypted backups.

---

## 2. Hybrid Local-First Storage & Multi-Device Sync

- **IndexedDB (`src/db/vaultDb.ts`):** Stores only encrypted payloads, nonces, version counters, coalesced sync queue operations, wrapped vault metadata, device sync state, and non-sensitive UI preferences.
- **Cloud Sync (`src/sync/syncEngine.ts`):**
  - Every add/edit/delete encrypts locally first, persists to IndexedDB, and queues an operation.
  - When online, queued edits push via the PostgreSQL `sync_upsert_vault_entry` RPC (`SECURITY INVOKER`), which enforces `auth.uid() = user_id` and performs an atomic `record_version` optimistic concurrency check.
  - Concurrent edits across devices are flagged as `conflict` (storing both versions locally) and resolved explicitly by the user via **Keep This Device's Version**, **Keep Other Device's Version**, or **Keep Both Copies**.
  - Deletions use `deleted_at` tombstones so older offline devices do not resurrect deleted credentials.

---

## 3. Database Schema & Row Level Security

Defined in [supabase/migrations/001_initial_schema.sql](./supabase/migrations/001_initial_schema.sql):

- `public.profiles`: User ID + email (auto-populated by `on_auth_user_created` trigger).
- `public.vault_metadata`: Per-user wrapped VEK, wrap nonce, Argon2id salt, KDF parameters, encryption version.
- `public.vault_entries`: Encrypted credential ciphertext, nonce, `record_version`, timestamps, and `deleted_at` tombstone.
- `public.device_sync_metadata`: Registered device identifiers, friendly names, `last_synced_at`, `revoked_at`.
- **RLS:** Enabled on all 4 tables with strict `auth.uid() = id` / `auth.uid() = user_id` policies for `SELECT`, `INSERT`, `UPDATE`, and `DELETE`.

---

## 4. Environment Variables

Copy `.env.example` to `.env` and fill in your Supabase public credentials:

```bash
cp .env.example .env
```

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-public-key
```

> **Security Rule:** Never expose `SUPABASE_SERVICE_ROLE_KEY` in frontend environment variables or source code.

---

## 5. Local Development & Testing

```bash
# Install dependencies
npm install

# Run automated unit, crypto, sync, and accessibility tests
npm test

# Type-check and build production bundle + PWA service worker
npm run build

# Lint codebase
npm run lint

# Start local development server
npm run dev
```

---

## 6. Deployment (Supabase + Vercel)

1. **Supabase Setup:**
   - Create a Supabase project.
   - Run `supabase/migrations/001_initial_schema.sql` in the Supabase SQL Editor.
   - Under **Authentication → URL Configuration**, add your production Vercel URL (`https://your-app.vercel.app/**`) and `http://localhost:5173/**` to Redirect URLs so email verification and password reset links work.
   - Ensure Email Confirmations are enabled in **Authentication → Providers → Email**.
2. **Vercel Setup:**
   - Import this repository in Vercel (`Framework Preset: Vite`).
   - Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel Project Environment Variables.
   - Deploy (`vercel.json` is preconfigured for SPA routing and security headers).

---

## 7. Security Review Status

Do not treat any password manager as ready for public launch without an independent security audit and live penetration testing against your configured Supabase project. Live Supabase E2E testing requires provisioning a Supabase project and adding credentials to `.env`.
