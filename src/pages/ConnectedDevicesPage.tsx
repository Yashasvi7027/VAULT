import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, Smartphone, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useVault } from '../context/vaultHooks';
import type { DeviceSyncRecord } from '../types/vault';

export function ConnectedDevicesPage() {
  const {
    deviceIdentifier,
    deviceName,
    isOnline,
    fetchConnectedDevices,
    revokeConnectedDevice,
  } = useVault();

  const [devices, setDevices] = useState<DeviceSyncRecord[]>([]);
  const [loading, setLoading] = useState(isOnline);
  const [error, setError] = useState<string | null>(null);
  const [revokingDevice, setRevokingDevice] =
    useState<DeviceSyncRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDevices = useCallback(async () => {
    if (!isOnline) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await fetchConnectedDevices();
      setDevices(list);
    } catch {
      setError('Could not load your synced devices list right now.');
    } finally {
      setLoading(false);
    }
  }, [isOnline, fetchConnectedDevices]);

  useEffect(() => {
    let cancelled = false;
    async function initDevices() {
      if (!isOnline) {
        if (!cancelled) setLoading(false);
        return;
      }
      try {
        const list = await fetchConnectedDevices();
        if (!cancelled) {
          setDevices(list);
          setError(null);
        }
      } catch {
        if (!cancelled) {
          setError('Could not load your synced devices list right now.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void initDevices();
    return () => {
      cancelled = true;
    };
  }, [isOnline, fetchConnectedDevices]);

  async function handleConfirmRevoke() {
    if (!revokingDevice) return;
    setBusy(true);
    try {
      await revokeConnectedDevice(revokingDevice.id);
      setRevokingDevice(null);
      await loadDevices();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            Connected Devices
          </h1>
          <p className="mt-1 text-base text-slate-700">
            See which phones, tablets, or computers have synced with your VAULT.
          </p>
        </div>

        <button
          type="button"
          disabled={!isOnline || loading}
          onClick={() => void loadDevices()}
          className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-[#0F2547] hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>Refresh List</span>
        </button>
      </div>

      {/* Current Device Card */}
      <section className="rounded-3xl border border-blue-200 bg-[#EBF3FE] p-5">
        <div className="flex items-center gap-3">
          <Smartphone className="h-6 w-6 text-[#0F2547]" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold uppercase tracking-wide text-blue-900">
              This Device
            </p>
            <p className="text-lg font-extrabold text-[#0F2547]">
              {deviceName ?? 'Web Browser'}
            </p>
            <p className="text-xs text-slate-700">
              Device ID: {deviceIdentifier ?? 'Initializing...'}
            </p>
          </div>
        </div>
      </section>

      {!isOnline && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-950">
          Connect to the internet to view or remove other devices synced to your
          account.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-900"
        >
          {error}
        </div>
      )}

      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900">Synced Devices</h2>

        {loading ? (
          <p className="mt-4 text-base text-slate-600">
            Loading connected devices...
          </p>
        ) : devices.length === 0 ? (
          <p className="mt-4 text-base text-slate-600">
            No synced devices recorded in the cloud yet.
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {devices.map((dev) => {
              const isCurrent = dev.deviceIdentifier === deviceIdentifier;
              const isRevoked = Boolean(dev.revokedAt);
              return (
                <li
                  key={dev.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 p-4 sm:flex-row sm:items-center"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold text-slate-900">
                        {dev.deviceName}
                      </span>
                      {isCurrent && (
                        <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-bold text-blue-900">
                          Current Device
                        </span>
                      )}
                      {isRevoked && (
                        <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-800">
                          Removed
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">
                      Last synced:{' '}
                      {new Date(dev.lastSyncedAt).toLocaleString()}
                    </p>
                  </div>

                  {!isCurrent && !isRevoked && (
                    <button
                      type="button"
                      onClick={() => setRevokingDevice(dev)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-4 text-sm font-bold text-red-800 hover:bg-red-100"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Remove Device</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          <ShieldAlert
            className="mt-0.5 h-5 w-5 shrink-0 text-[#0F2547]"
            aria-hidden="true"
          />
          <p>
            Removing a device prevents it from syncing new cloud updates. If a
            phone or laptop was lost or stolen, we also recommend changing your
            Account Password and Master Password in Settings.
          </p>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(revokingDevice)}
        title={`Remove “${revokingDevice?.deviceName ?? ''}”?`}
        description="This device will be blocked from future cloud sync until you sign in again on it."
        confirmLabel="Remove Device"
        destructive
        busy={busy}
        onConfirm={() => void handleConfirmRevoke()}
        onCancel={() => setRevokingDevice(null)}
      />
    </div>
  );
}
