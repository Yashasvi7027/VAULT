import { ArrowLeft, ChevronRight, PlusCircle } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { useVault } from '../context/VaultContext';
import { CATEGORY_LIST, CATEGORY_META } from '../lib/categories';
import type { CredentialCategory } from '../types/vault';

export function CategoryPage() {
  const { category } = useParams<{ category?: string }>();
  const { credentials } = useVault();

  const decodedCategory = category
    ? (decodeURIComponent(category) as CredentialCategory)
    : null;
  const activeMeta =
    decodedCategory && decodedCategory in CATEGORY_META
      ? CATEGORY_META[decodedCategory]
      : null;

  if (!activeMeta) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            Categories
          </h1>
          <p className="mt-1 text-base text-slate-700">
            Choose a category folder to view those saved passwords.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CATEGORY_LIST.map((cat) => {
            const Icon = cat.icon;
            const count = credentials.filter(
              (c) => c.category === cat.id
            ).length;
            return (
              <Link
                key={cat.id}
                to={`/categories/${encodeURIComponent(cat.id)}`}
                className={`flex flex-col justify-between rounded-3xl border bg-white p-6 shadow-xs transition ${cat.cardBorder}`}
              >
                <div className="flex items-start justify-between">
                  <div
                    className={`flex h-12 w-12 items-center justify-center rounded-2xl ${cat.badgeBg} ${cat.badgeText}`}
                  >
                    <Icon className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-bold text-slate-800">
                    {count}
                  </span>
                </div>
                <div className="mt-4">
                  <h2 className="text-xl font-bold text-slate-900">
                    {cat.label}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {cat.description}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    );
  }

  const ActiveIcon = activeMeta.icon;
  const items = credentials.filter((c) => c.category === activeMeta.id);

  return (
    <div className="space-y-6">
      <Link
        to="/categories"
        className="inline-flex min-h-[44px] items-center gap-2 text-base font-semibold text-[#0F2547] hover:underline"
      >
        <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        <span>All Categories</span>
      </Link>

      <div className="flex flex-col justify-between gap-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <div
            className={`flex h-14 w-14 items-center justify-center rounded-2xl ${activeMeta.badgeBg} ${activeMeta.badgeText}`}
          >
            <ActiveIcon className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">
              {activeMeta.label}
            </h1>
            <p className="text-sm text-slate-600">{activeMeta.description}</p>
          </div>
        </div>

        <Link
          to="/vault/new"
          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#0F2547] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#173564]"
        >
          <PlusCircle className="h-5 w-5" aria-hidden="true" />
          <span>Add Password</span>
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-lg font-bold text-slate-900">
            No {activeMeta.label} passwords yet
          </p>
          <p className="mt-1 text-base text-slate-600">
            Tap “Add Password” to store an account in {activeMeta.label}.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                to={`/vault/${item.id}`}
                className="flex min-h-[68px] items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-blue-300"
              >
                <div className="min-w-0">
                  <p className="truncate text-lg font-bold text-slate-900">
                    {item.title}
                  </p>
                  <p className="truncate text-sm text-slate-600">
                    {item.username}
                  </p>
                </div>
                <ChevronRight
                  className="h-5 w-5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
