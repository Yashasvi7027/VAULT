import { ArrowLeft, Pencil } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CredentialForm } from '../components/CredentialForm';
import { useVault } from '../context/VaultContext';

export function EditCredentialPage() {
  const { id } = useParams<{ id: string }>();
  const { credentials, updateCredential } = useVault();
  const navigate = useNavigate();

  const credential = credentials.find((c) => c.id === id);

  if (!credential) {
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-slate-200 bg-white p-8 text-center">
        <h1 className="text-2xl font-bold text-slate-900">
          Password Entry Not Found
        </h1>
        <p className="mt-2 text-base text-slate-600">
          This saved password could not be found or was already deleted.
        </p>
        <Link
          to="/vault"
          className="mt-6 inline-flex min-h-[48px] items-center rounded-xl bg-[#0F2547] px-6 font-bold text-white"
        >
          Return to My Vault
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link
        to={`/vault/${credential.id}`}
        className="inline-flex min-h-[44px] items-center gap-2 text-base font-semibold text-[#0F2547] hover:underline"
      >
        <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        <span>Back to {credential.title}</span>
      </Link>

      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-[#EBF3FE] p-3 text-[#0F2547]">
            <Pencil className="h-7 w-7" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Edit {credential.title}
            </h1>
            <p className="text-sm text-slate-600">
              Update any details below and tap Save Changes.
            </p>
          </div>
        </div>

        <div className="mt-6">
          <CredentialForm
            initialValues={{
              title: credential.title,
              url: credential.url,
              username: credential.username,
              password: credential.password,
              category: credential.category,
              notes: credential.notes,
            }}
            existingCredentials={credentials}
            editingId={credential.id}
            submitLabel="Save Changes"
            onSubmit={async (values) => {
              await updateCredential(credential.id, values);
              navigate(`/vault/${credential.id}`);
            }}
            onCancel={() => navigate(`/vault/${credential.id}`)}
          />
        </div>
      </div>
    </div>
  );
}
