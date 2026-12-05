import { useState, type ReactNode } from 'react';
import {
  Download,
  LayoutGrid,
  HelpCircle,
  Home,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Smartphone,
  User,
  Volume2,
  X,
} from 'lucide-react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAccessibility } from '../context/AccessibilityContext';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';
import { usePwaUpdate } from '../lib/pwa';
import { SyncBadge } from './SyncBadge';

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, isOfflineSession } = useAuth();
  const {
    isUnlocked,
    lockVault,
    syncStatus,
    isSyncing,
    pendingSyncCount,
    conflictCount,
    syncNow,
  } = useVault();
  const {
    largeText,
    setLargeText,
    voiceGuidance,
    setVoiceGuidance,
    toasts,
    dismissToast,
  } = useAccessibility();

  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate();
  const { needRefresh, applyUpdate, dismissUpdate } = usePwaUpdate();

  async function handleLogout() {
    lockVault();
    await logout();
    navigate('/');
  }

  const navItems = [
    { to: '/dashboard', label: 'Home', icon: Home },
    { to: '/vault', label: 'My Vault', icon: KeyRound },
    { to: '/categories', label: 'Categories', icon: LayoutGrid },
    { to: '/search', label: 'Search', icon: Search },
    { to: '/help', label: 'Help', icon: HelpCircle },
    { to: '/settings/security', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <a href="#main-content" className="vault-skip-link">
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white shadow-xs">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              to={isUnlocked ? '/dashboard' : '/'}
              className="flex items-center gap-2.5 rounded-xl py-1 pr-2 focus-visible:outline-blue-600"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0F2547] text-white">
                <Shield className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <span className="block text-xl font-extrabold tracking-tight text-[#0F2547]">
                  VAULT
                </span>
                {user && (
                  <span className="block max-w-[180px] truncate text-xs font-medium text-slate-600 sm:max-w-[260px]">
                    Welcome, {user.email}
                  </span>
                )}
              </div>
            </Link>
          </div>

          {user && (
            <div className="flex flex-wrap items-center gap-2">
              <SyncBadge
                status={syncStatus}
                isSyncing={isSyncing}
                pendingCount={pendingSyncCount}
                conflictCount={conflictCount}
                compact
              />

              <button
                type="button"
                onClick={() => setLargeText(!largeText)}
                aria-pressed={largeText}
                className={`min-h-[40px] rounded-xl border px-3 text-sm font-bold transition ${
                  largeText
                    ? 'border-[#0F2547] bg-[#EBF3FE] text-[#0F2547]'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                title="Make text larger and easier to read"
              >
                A+ {largeText ? 'Large' : 'Text'}
              </button>

              <button
                type="button"
                onClick={() => setVoiceGuidance(!voiceGuidance)}
                aria-pressed={voiceGuidance}
                aria-label="Toggle voice guidance"
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition ${
                  voiceGuidance
                    ? 'border-[#0F2547] bg-[#EBF3FE] text-[#0F2547]'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Volume2 className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Voice</span>
              </button>

              {isUnlocked && (
                <button
                  type="button"
                  onClick={() => {
                    lockVault('You locked your vault.');
                    navigate('/unlock');
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2547] px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-[#173564]"
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  <span>Lock Vault</span>
                </button>
              )}

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <User className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Menu</span>
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-64 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl"
                  >
                    <Link
                      to="/settings/account"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <User className="h-4 w-4" aria-hidden="true" />
                      <span>Account Settings</span>
                    </Link>
                    <Link
                      to="/settings/security"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <Shield className="h-4 w-4" aria-hidden="true" />
                      <span>Security Settings</span>
                    </Link>
                    <Link
                      to="/settings/devices"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <Smartphone className="h-4 w-4" aria-hidden="true" />
                      <span>Connected Devices</span>
                    </Link>
                    <Link
                      to="/settings/sync"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      <span>Sync Status</span>
                    </Link>
                    <Link
                      to="/settings/backup"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>Backup & Restore</span>
                    </Link>
                    <div className="my-1.5 border-t border-slate-200" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void handleLogout();
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold text-red-700 hover:bg-red-50"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {user && isUnlocked && (
          <nav
            aria-label="Main navigation"
            className="border-t border-slate-100 bg-slate-50/80"
          >
            <div className="mx-auto flex max-w-6xl items-center gap-1 overflow-x-auto px-4 py-2 sm:px-6">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      `inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition ${
                        isActive
                          ? 'bg-[#0F2547] text-white'
                          : 'text-slate-700 hover:bg-slate-200/70 hover:text-slate-900'
                      }`
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      {needRefresh && (
        <div
          role="region"
          aria-label="App update available"
          className="border-b border-blue-200 bg-[#EBF3FE] px-4 py-3 text-sm text-[#0F2547]"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <p className="font-semibold">
              A newer version of VAULT is ready. Your saved passwords remain
              safely on this device.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void applyUpdate()}
                className="min-h-[40px] rounded-xl bg-[#0F2547] px-4 text-sm font-bold text-white hover:bg-[#173564]"
              >
                Update App
              </button>
              <button
                type="button"
                onClick={dismissUpdate}
                className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}

      {isOfflineSession && user && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-sm font-medium text-amber-950">
          You are using VAULT offline on this device. You can view, add, and
          edit passwords anytime — they will sync automatically when you are
          back online.
          <button
            type="button"
            onClick={() => void syncNow()}
            className="ml-3 underline font-semibold"
          >
            Try Sync
          </button>
        </div>
      )}

      {toasts.length > 0 && (
        <div
          aria-label="Notifications"
          className="fixed bottom-4 right-4 z-40 flex max-w-sm flex-col gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-semibold shadow-lg ${
                toast.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : toast.tone === 'error'
                  ? 'border-red-200 bg-red-50 text-red-900'
                  : 'border-blue-200 bg-white text-slate-900'
              }`}
            >
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="rounded-lg p-1 hover:bg-black/5"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      <main
        id="main-content"
        className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8"
      >
        {children}
      </main>
    </div>
  );
}
