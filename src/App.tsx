import type { ReactNode } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
} from 'react-router-dom';
import { Layout } from './components/Layout';
import { AccessibilityProvider } from './context/AccessibilityContext';
import { AuthProvider } from './context/AuthContext';
import { useAuth } from './context/vaultHooks';
import { VaultProvider } from './context/VaultContext';
import { useVault } from './context/vaultHooks';
import { AccountSettingsPage } from './pages/AccountSettingsPage';
import { AddCredentialPage } from './pages/AddCredentialPage';
import { BackupRestorePage } from './pages/BackupRestorePage';
import { CategoryPage } from './pages/CategoryPage';
import { ConnectedDevicesPage } from './pages/ConnectedDevicesPage';
import { CredentialDetailsPage } from './pages/CredentialDetailsPage';
import { DashboardPage } from './pages/DashboardPage';
import { EditCredentialPage } from './pages/EditCredentialPage';
import { HelpPage } from './pages/HelpPage';
import { LoginPage } from './pages/LoginPage';
import { MasterPasswordSetupPage } from './pages/MasterPasswordSetupPage';
import { MyVaultPage } from './pages/MyVaultPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { RegisterPage } from './pages/RegisterPage';
import { SearchPage } from './pages/SearchPage';
import { SecuritySettingsPage } from './pages/SecuritySettingsPage';
import { SyncStatusPage } from './pages/SyncStatusPage';
import { VaultUnlockPage } from './pages/VaultUnlockPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { WelcomePage } from './pages/WelcomePage';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="py-16 text-center text-lg font-semibold text-slate-700">
        Loading your VAULT...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RequireUnlockedVault({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const { hasVaultSetup, checkingMetadata, isUnlocked } = useVault();

  if (loading || checkingMetadata) {
    return (
      <div className="py-16 text-center text-lg font-semibold text-slate-700">
        Preparing your vault...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (!hasVaultSetup) {
    return <Navigate to="/setup-master-password" replace />;
  }
  if (!isUnlocked) {
    return <Navigate to="/unlock" replace />;
  }
  return <>{children}</>;
}

export function VaultRoutes() {
  return (
    <Layout>
      <Routes>
        {/* Public & Auth Flow */}
        <Route path="/" element={<WelcomePage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/help" element={<HelpPage />} />

        {/* Authenticated Setup / Unlock */}
        <Route
          path="/setup-master-password"
          element={
            <RequireAuth>
              <MasterPasswordSetupPage />
            </RequireAuth>
          }
        />
        <Route
          path="/unlock"
          element={
            <RequireAuth>
              <VaultUnlockPage />
            </RequireAuth>
          }
        />

        {/* Unlocked Vault Routes */}
        <Route
          path="/onboarding"
          element={
            <RequireUnlockedVault>
              <OnboardingPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/dashboard"
          element={
            <RequireUnlockedVault>
              <DashboardPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/vault"
          element={
            <RequireUnlockedVault>
              <MyVaultPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/vault/new"
          element={
            <RequireUnlockedVault>
              <AddCredentialPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/vault/:id"
          element={
            <RequireUnlockedVault>
              <CredentialDetailsPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/vault/:id/edit"
          element={
            <RequireUnlockedVault>
              <EditCredentialPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/search"
          element={
            <RequireUnlockedVault>
              <SearchPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/categories"
          element={
            <RequireUnlockedVault>
              <CategoryPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/categories/:category"
          element={
            <RequireUnlockedVault>
              <CategoryPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/settings/security"
          element={
            <RequireUnlockedVault>
              <SecuritySettingsPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/settings/account"
          element={
            <RequireAuth>
              <AccountSettingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/devices"
          element={
            <RequireUnlockedVault>
              <ConnectedDevicesPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/settings/sync"
          element={
            <RequireUnlockedVault>
              <SyncStatusPage />
            </RequireUnlockedVault>
          }
        />
        <Route
          path="/settings/backup"
          element={
            <RequireUnlockedVault>
              <BackupRestorePage />
            </RequireUnlockedVault>
          }
        />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <AccessibilityProvider>
        <AuthProvider>
          <VaultProvider>
            <VaultRoutes />
          </VaultProvider>
        </AuthProvider>
      </AccessibilityProvider>
    </BrowserRouter>
  );
}
