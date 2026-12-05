import { ArrowLeft, PlusCircle } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { CredentialForm } from '../components/CredentialForm';
import { useVault } from '../context/VaultContext';

export function AddCredentialPage() {
  const { addCredential, credentials } = useVault();
  const navigate = useNavigate();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link
        to="/vault"
        className="inline-flex min-h-[44px] items-center gap-2 text-base font-semibold text-[#0F2547] hover:underline"
      >
        <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        <span>Back to My Vault</span>
      </Link>

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <PlusCircle className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Add a New Password
            </h1>
            <p className="text-sm text-slate-600">
              VAULT encrypts this entry on your device before saving it.
            </p>
          </div>
        </div>

        <div className="mt-6">
          <CredentialForm
            existingCredentials={credentials}
            submitLabel="Save Password"
            onSubmit={async (values) => {
              const saved = await addCredential(values);
              navigate(`/vault/${saved.id}`);
            }}
            onCancel={() => navigate(-1)}
          />
        </div>
      </div>
    </div>
  );
}
