import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  KeyRound,
  PlusCircle,
  Search,
  Star,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { ConflictModal } from '../components/ConflictModal';
import { VoiceControlBar } from '../components/VoiceControlBar';
import { useVault } from '../context/VaultContext';
import { CATEGORY_LIST, CATEGORY_META } from '../lib/categories';
import type { DecryptedCredential } from '../types/vault';

export function DashboardPage() {
  const {
    credentials,
    conflictCredentials,
    conflictCount,
    resolveConflict,
  } = useVault();
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');
  const [reviewingConflict, setReviewingConflict] =
    useState<DecryptedCredential | null>(null);

  const conflicts = conflictCredentials;

  const recentlyAdded = [...credentials]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 4);

  const frequentlyAccessed = [...credentials]
    .filter((c) => c.accessCount > 0)
    .sort((a, b) => b.accessCount - a.accessCount)
    .slice(0, 4);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    navigate(`/search?q=${encodeURIComponent(searchInput.trim())}`);
  }

  return (
    <div className="space-y-8">
      {conflictCount > 0 && conflicts[0] && (
        <div
          role="alert"
          className="flex flex-col justify-between gap-4 rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-6 w-6 shrink-0 text-amber-800"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-lg font-bold text-amber-950">
                {conflictCount} password{conflictCount === 1 ? '' : 's'} changed
                on two devices
              </h2>
              <p className="text-sm text-amber-900">
                Choose which version to keep so your devices stay in sync.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setReviewingConflict(conflicts[0])}
            className="min-h-[48px] shrink-0 rounded-xl bg-amber-900 px-5 py-2.5 text-sm font-bold text-white hover:bg-amber-950"
          >
            Review Now
          </button>
        </div>
      )}

      {/* Top welcome + Add Password + Search */}
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
              Your Password Vault
            </h1>
            <p className="mt-1 text-base text-slate-700">
              You have{' '}
              <strong className="text-[#0F2547]">
                {credentials.length} saved password
                {credentials.length === 1 ? '' : 's'}
              </strong>{' '}
              safely locked on this device.
            </p>
          </div>
          <Link
            to="/vault/new"
            className="inline-flex min-h-[54px] items-center justify-center gap-2.5 rounded-2xl bg-[#0F2547] px-7 py-3.5 text-lg font-bold text-white transition hover:bg-[#173564]"
          >
            <PlusCircle className="h-6 w-6" aria-hidden="true" />
            <span>Add Password</span>
          </Link>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="mt-6 flex flex-col gap-3 sm:flex-row"
        >
          <div className="relative flex-1">
            <label htmlFor="dashboard-search" className="sr-only">
              Search saved passwords
            </label>
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              id="dashboard-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by website or username (for example, Gmail or Bank)"
              className="min-h-[52px] w-full rounded-xl border border-slate-300 bg-slate-50 pl-12 pr-4 text-base text-slate-900 focus:border-blue-600 focus:bg-white"
            />
          </div>
          <button
            type="submit"
            className="min-h-[52px] rounded-xl bg-blue-600 px-6 text-base font-bold text-white hover:bg-blue-700"
          >
            Find
          </button>
        </form>

        <div className="mt-4">
          <VoiceControlBar
            onVoiceSearch={(query) =>
              navigate(`/search?q=${encodeURIComponent(query)}`)
            }
            guidanceText="This is your VAULT home screen. Tap Add Password to save a new login, or use the search box to find an existing password."
          />
        </div>
      </section>

      {/* Recently Added & Frequently Accessed */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Clock className="h-5 w-5 text-[#0F2547]" aria-hidden="true" />
              <h2 className="text-xl font-bold text-slate-900">
                Recently Added
              </h2>
            </div>
            <Link
              to="/vault"
              className="inline-flex items-center gap-1 text-sm font-bold text-[#0F2547] hover:underline"
            >
              <span>See all</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          {recentlyAdded.length === 0 ? (
            <div className="mt-5 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
              <KeyRound
                className="mx-auto h-8 w-8 text-slate-400"
                aria-hidden="true"
              />
              <p className="mt-2 text-base font-semibold text-slate-800">
                No passwords saved yet
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Tap “Add Password” above to save your first website login.
              </p>
            </div>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {recentlyAdded.map((item) => {
                const meta = CATEGORY_META[item.category];
                return (
                  <li key={item.id}>
                    <Link
                      to={`/vault/${item.id}`}
                      className="flex min-h-[60px] items-center justify-between gap-3 rounded-2xl border border-slate-200 px-4 py-3 transition hover:border-blue-300 hover:bg-slate-50"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-base font-bold text-slate-900">
                          {item.title}
                        </p>
                        <p className="truncate text-sm text-slate-600">
                          {item.username}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${meta.badgeBg} ${meta.badgeText}`}
                      >
                        {item.category}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Star className="h-5 w-5 text-[#0F2547]" aria-hidden="true" />
              <h2 className="text-xl font-bold text-slate-900">
                Frequently Used
              </h2>
            </div>
            <Link
              to="/vault?sort=frequent"
              className="inline-flex items-center gap-1 text-sm font-bold text-[#0F2547] hover:underline"
            >
              <span>View list</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          {frequentlyAccessed.length === 0 ? (
            <div className="mt-5 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
              <p className="text-base font-semibold text-slate-800">
                Your most-used logins will appear here
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Whenever you open or copy a password, VAULT keeps your favorites
                handy right here.
              </p>
            </div>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {frequentlyAccessed.map((item) => (
                <li key={item.id}>
                  <Link
                    to={`/vault/${item.id}`}
                    className="flex min-h-[60px] items-center justify-between gap-3 rounded-2xl border border-slate-200 px-4 py-3 transition hover:border-blue-300 hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-base font-bold text-slate-900">
                        {item.title}
                      </p>
                      <p className="truncate text-sm text-slate-600">
                        {item.username}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                      Used {item.accessCount}x
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Category Cards */}
      <section>
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">
            Browse by Category
          </h2>
          <Link
            to="/categories"
            className="text-sm font-bold text-[#0F2547] hover:underline"
          >
            All Categories
          </Link>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CATEGORY_LIST.map((cat) => {
            const Icon = cat.icon;
            const count = credentials.filter(
              (c) => c.category === cat.id
            ).length;
            return (
              <Link
                key={cat.id}
                to={`/categories/${encodeURIComponent(cat.id)}`}
                className={`flex min-h-[104px] items-center gap-4 rounded-2xl border bg-white p-5 shadow-xs transition ${cat.cardBorder}`}
              >
                <div
                  className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${cat.badgeBg} ${cat.badgeText}`}
                >
                  <Icon className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-bold text-slate-900">
                    {cat.label}
                  </p>
                  <p className="text-sm font-medium text-slate-600">
                    {count} {count === 1 ? 'password' : 'passwords'}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <ConflictModal
        credential={reviewingConflict}
        onResolve={resolveConflict}
        onClose={() => setReviewingConflict(null)}
      />
    </div>
  );
}
