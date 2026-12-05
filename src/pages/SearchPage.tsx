import { useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { VoiceControlBar } from '../components/VoiceControlBar';
import { useVault } from '../context/VaultContext';
import { CATEGORY_LIST, CATEGORY_META } from '../lib/categories';
import type { CredentialCategory } from '../types/vault';

export function SearchPage() {
  const { credentials } = useVault();
  const [searchParams, setSearchParams] = useSearchParams();

  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const [category, setCategory] = useState<CredentialCategory | 'All'>('All');
  const [sortBy, setSortBy] = useState<'recent' | 'alpha' | 'frequent'>(
    'alpha'
  );

  function updateQuery(next: string) {
    setQuery(next);
    setSearchParams(next.trim() ? { q: next.trim() } : {});
  }

  const results = useMemo(() => {
    const term = query.trim().toLowerCase();
    const filtered = credentials.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (!term) return true;
      return (
        item.title.toLowerCase().includes(term) ||
        item.username.toLowerCase().includes(term) ||
        item.category.toLowerCase().includes(term)
      );
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'alpha') return a.title.localeCompare(b.title);
      if (sortBy === 'frequent') return b.accessCount - a.accessCount;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [credentials, query, category, sortBy]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Search Your Passwords
        </h1>
        <p className="mt-1 text-base text-slate-700">
          Search works privately on this device, even when you are offline.
        </p>
      </div>

      <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="relative">
          <label htmlFor="vault-search-input" className="sr-only">
            Search by website name or username
          </label>
          <Search
            className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            id="vault-search-input"
            type="search"
            autoFocus
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            placeholder="Type a website name or username..."
            className="min-h-[54px] w-full rounded-xl border border-slate-300 bg-slate-50 pl-12 pr-4 text-lg text-slate-900 focus:border-blue-600 focus:bg-white"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <VoiceControlBar
            onVoiceSearch={(spoken) => updateQuery(spoken)}
            guidanceText="Type or speak the website name you want to find, such as Bank or Email."
          />

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="search-cat" className="text-sm font-semibold text-slate-700">
              Folder:
            </label>
            <select
              id="search-cat"
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as CredentialCategory | 'All')
              }
              className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
            >
              <option value="All">All Categories</option>
              {CATEGORY_LIST.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>

            <label htmlFor="search-sort" className="text-sm font-semibold text-slate-700">
              Order:
            </label>
            <select
              id="search-sort"
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as 'recent' | 'alpha' | 'frequent')
              }
              className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900"
            >
              <option value="alpha">A–Z</option>
              <option value="recent">Recently Added</option>
              <option value="frequent">Most Used</option>
            </select>
          </div>
        </div>
      </div>

      <div>
        <p className="mb-3 text-sm font-semibold text-slate-600">
          {results.length} matching password{results.length === 1 ? '' : 's'}
        </p>

        {results.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-8 text-center">
            <p className="text-lg font-bold text-slate-900">
              No matching passwords found
            </p>
            <p className="mt-1 text-base text-slate-600">
              Try a shorter word or switch the folder filter back to “All
              Categories”.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {results.map((item) => {
              const catMeta = CATEGORY_META[item.category];
              const Icon = catMeta.icon;
              return (
                <li key={item.id}>
                  <Link
                    to={`/vault/${item.id}`}
                    className="flex min-h-[68px] items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-blue-300"
                  >
                    <div className="flex min-w-0 items-center gap-4">
                      <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${catMeta.badgeBg} ${catMeta.badgeText}`}
                      >
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-lg font-bold text-slate-900">
                          {item.title}
                        </p>
                        <p className="truncate text-sm text-slate-600">
                          {item.username} • {item.category}
                        </p>
                      </div>
                    </div>
                    <ChevronRight
                      className="h-5 w-5 shrink-0 text-slate-400"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
