import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { SyncStatus } from '../types/vault';

interface SyncBadgeProps {
  status: SyncStatus;
  isSyncing?: boolean;
  pendingCount?: number;
  conflictCount?: number;
  compact?: boolean;
}

export function SyncBadge({
  status,
  isSyncing = false,
  pendingCount = 0,
  conflictCount = 0,
  compact = false,
}: SyncBadgeProps) {
  if (isSyncing) {
    return (
      <Link
        to="/settings/sync"
        className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-sm font-semibold text-blue-900 transition hover:bg-blue-100"
        aria-label="Synchronizing your vault"
      >
        <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Syncing...</span>
      </Link>
    );
  }

  if (status === 'conflict' || conflictCount > 0) {
    return (
      <Link
        to="/settings/sync"
        className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-sm font-semibold text-amber-900 transition hover:bg-amber-100"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          {conflictCount > 0
            ? `${conflictCount} needs review`
            : 'Conflict'}
        </span>
      </Link>
    );
  }

  if (status === 'offline') {
    return (
      <Link
        to="/settings/sync"
        className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-slate-300 bg-slate-100 px-3.5 py-1.5 text-sm font-semibold text-slate-800 transition hover:bg-slate-200"
      >
        <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Offline{pendingCount > 0 ? ` (${pendingCount} waiting)` : ''}</span>
      </Link>
    );
  }

  if (status === 'failed') {
    return (
      <Link
        to="/settings/sync"
        className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-red-200 bg-red-50 px-3.5 py-1.5 text-sm font-semibold text-red-800 transition hover:bg-red-100"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Sync failed</span>
      </Link>
    );
  }

  if (status === 'pending' || pendingCount > 0) {
    return (
      <Link
        to="/settings/sync"
        className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-sm font-semibold text-blue-900 transition hover:bg-blue-100"
      >
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          Sync pending{pendingCount > 0 && !compact ? ` (${pendingCount})` : ''}
        </span>
      </Link>
    );
  }

  return (
    <Link
      to="/settings/sync"
      className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-sm font-semibold text-emerald-800 transition hover:bg-emerald-100"
    >
      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Synced</span>
    </Link>
  );
}
