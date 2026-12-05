import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  KeyRound,
  PlusCircle,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { ConflictModal } from '../components/ConflictModal';
import { useVault } from '../context/VaultContext';
import { CATEGORY_LIST, CATEGORY_META } from '../lib/categories';
import type { CredentialCategory, DecryptedCredential } from '../types/vault';

type SortOption = 'recent' | 'alpha' | 'frequent';

export function MyVaultPage() {
  const { credentials, conflictCredentials, resolveConflict } = useVault();
  const [searchParams] = useSearchParams();

  const initialSort = (searchParams.get('sort') as SortOption) || 'recent';
  const [selectedCategory, setSelectedCategory] = useState<
    CredentialCategory | 'All'
  >('All');
  const [sortBy, setSortBy] = useState<SortOption>(initialSort);
  const [reviewingConflict, setReviewingConflict] =
    useState<DecryptedCredential | null>(null);

  const filteredAndSorted = useMemo(() => {
    const base =
      selectedCategory === 'All'
        ? credentials
        : credentials.filter((c) => c.category === selectedCategory);

    return [...base].sort((a, b) => {
      if (sortBy === 'alpha') {
        return a.title.localeCompare(b.title);
      }
      if (sortBy === 'frequent') {
        return (
          b.accessCount - a.accessCount ||
          Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
        );
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [credentials, selectedCategory, sortBy]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            My Vault
          </h1>
          <p className="mt-1 text-base text-slate-700">
            All of your saved logins ({filteredAndSorted.length} shown).
          </p>
        </div>
        <Link
          to="/vault/new"
          className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-6 py-3 text-base font-bold text-white hover:bg-[#173564]"
        >
          <PlusCircle className="h-5 w-5" aria-hidden="true" />
          <span>Add Password</span>
        </Link>
      </div>

      {conflictCredentials.length > 0 && (
        <div
          role="alert"
          className="flex flex-col justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
              aria-hidden="true"
            />
            <p className="text-sm font-semibold text-amber-950">
              {conflictCredentials.length} entry has changes from another
              device that need your decision.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReviewingConflict(conflictCredentials[0])}
            className="min-h-[44px] shrink-0 rounded-xl bg-amber-900 px-4 text-sm font-bold text-white hover:bg-amber-950"
          >
            Review Conflict
          </button>
        </div>
      )}

      {/* Filters and Sort */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by category">
            <button
              type="button"
              onClick={() => setSelectedCategory('All')}
              aria-pressed={selectedCategory === 'All'}
              className={`min-h-[42px] rounded-xl px-4 text-sm font-semibold transition ${
                selectedCategory === 'All'
                  ? 'bg-[#0F2547] text-white'
                  : 'bg-slate-100 text-slate-800 hover:bg-slate-200'
              }`}
            >
              All ({credentials.length})
            </button>
            {CATEGORY_LIST.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                aria-pressed={selectedCategory === cat.id}
                className={`min-h-[42px] rounded-xl px-3.5 text-sm font-semibold transition ${
                  selectedCategory === cat.id
                    ? 'bg-[#0F2547] text-white'
                    : 'bg-slate-100 text-slate-800 hover:bg-slate-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="vault-sort-select"
              className="shrink-0 text-sm font-semibold text-slate-700"
            >
              Sort by:
            </label>
            <select
              id="vault-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
            >
              <option value="recent">Recently Added</option>
              <option value="alpha">Alphabetical (A–Z)</option>
              <option value="frequent">Frequently Used</option>
            </select>
          </div>
        </div>
      </div>

      {/* Credential List */}
      {filteredAndSorted.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <KeyRound
            className="mx-auto h-10 w-10 text-slate-400"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-xl font-bold text-slate-900">
            No passwords in this view
          </h2>
          <p className="mt-1 text-base text-slate-600">
            {selectedCategory === 'All'
              ? 'Tap “Add Password” to store your first login.'
              : `You have no passwords saved under ${selectedCategory} yet.`}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {filteredAndSorted.map((item) => {
            const catMeta = CATEGORY_META[item.category];
            const Icon = catMeta.icon;
            return (
              <li
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white shadow-xs transition hover:border-blue-300"
              >
                <div className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center sm:p-5">
                  <Link
                    to={`/vault/${item.id}`}
                    className="flex min-w-0 flex-1 items-center gap-4"
                  >
                    <div
                      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${catMeta.badgeBg} ${catMeta.badgeText}`}
                    >
                      <Icon className="h-6 w-6" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-lg font-bold text-slate-900">
                          {item.title}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${catMeta.badgeBg} ${catMeta.badgeText}`}
                        >
                          {item.category}
                        </span>
                        {item.syncStatus === 'pending' && (
                          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-900">
                            Waiting to sync
                          </span>
                        )}
                        {item.syncStatus === 'offline' && (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                            Saved offline
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-base text-slate-600">
                        {item.username}
                      </p>
                    </div>
                    <ChevronRight
                      className="hidden h-5 w-5 shrink-0 text-slate-400 sm:block"
                      aria-hidden="true"
                    />
                  </Link>

                  {item.hasConflict && (
                    <button
                      type="button"
                      onClick={() => setReviewingConflict(item)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-100 px-4 text-sm font-bold text-amber-950 hover:bg-amber-200"
                    >
                      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                      <span>Resolve Conflict</span>
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConflictModal
        credential={reviewingConflict}
        onResolve={resolveConflict}
        onClose={() => setReviewingConflict(null)}
      />
    </div>
  );
}
