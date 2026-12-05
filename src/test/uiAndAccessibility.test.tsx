import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router-dom';
import { CredentialForm } from '../components/CredentialForm';
import { AccessibilityProvider } from '../context/AccessibilityContext';
import { AuthProvider } from '../context/AuthContext';
import { VaultProvider } from '../context/VaultContext';
import { HelpPage } from '../pages/HelpPage';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { WelcomePage } from '../pages/WelcomePage';

function renderWithProviders(ui: React.ReactNode) {
  return render(
    <MemoryRouter>
      <AccessibilityProvider>
        <AuthProvider>
          <VaultProvider>{ui}</VaultProvider>
        </AuthProvider>
      </AccessibilityProvider>
    </MemoryRouter>
  );
}

describe('VAULT UI Flows & Accessibility', () => {
  it('renders Welcome screen cleanly with accessible headings and zero critical axe violations', async () => {
    const { container } = renderWithProviders(<WelcomePage />);

    expect(
      screen.getByRole('heading', { name: /VAULT/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Create Your Free Vault/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /I Already Have an Account/i })
    ).toBeInTheDocument();

    const results = await axe.run(container);
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(seriousOrCritical).toHaveLength(0);
  });

  it('validates registration form with friendly non-technical error messages', async () => {
    const user = userEvent.setup();
    renderWithProviders(<RegisterPage />);

    await user.click(screen.getByRole('button', { name: /Create Account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /valid email address/i
    );

    await user.type(screen.getByLabelText(/Email address/i), 'parent@home.com');
    await user.type(screen.getByLabelText(/^Account sign-in password/i), 'short');
    await user.click(screen.getByRole('button', { name: /Create Account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/at least 8 characters/i);
  });

  it('supports login password visibility toggle and forgot password flow', async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<LoginPage />);

    const pwInput = screen.getByLabelText(/Account password/i);
    expect(pwInput).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('button', { name: /Show/i }));
    expect(pwInput).toHaveAttribute('type', 'text');

    await user.click(
      screen.getByRole('button', { name: /Forgot account password/i })
    );
    expect(
      screen.getByRole('heading', { name: /Reset Account Password/i })
    ).toBeInTheDocument();

    const results = await axe.run(container);
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(seriousOrCritical).toHaveLength(0);
  });

  it('validates CredentialForm inputs and submits valid encrypted-ready payload', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    const { container } = render(
      <CredentialForm
        submitLabel="Save Password"
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    );

    // Submit blank form -> friendly error
    await user.click(screen.getByRole('button', { name: /Save Password/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /website or app name/i
    );

    await user.type(
      screen.getByLabelText(/Website or app name/i),
      'Medicare Portal'
    );
    await user.type(
      screen.getByLabelText(/Username or email/i),
      'dad@example.com'
    );
    await user.type(
      screen.getByLabelText(/^Password/i),
      'SunnyGarden2026!'
    );
    await user.click(screen.getByRole('button', { name: /Personal/i }));
    await user.click(screen.getByRole('button', { name: /Save Password/i }));

    expect(onSubmit).toHaveBeenCalledWith({
      title: 'Medicare Portal',
      url: '',
      username: 'dad@example.com',
      password: 'SunnyGarden2026!',
      category: 'Personal',
      notes: '',
    });

    const results = await axe.run(container);
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(seriousOrCritical).toHaveLength(0);
  });

  it('renders plain-language Help & Tutorials page with zero critical axe violations', async () => {
    const { container } = renderWithProviders(<HelpPage />);

    expect(
      screen.getByRole('heading', { name: /Help & Simple Guides/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /How to save a password/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: /What happens if the Master Password is forgotten/i,
      })
    ).toBeInTheDocument();

    const results = await axe.run(container);
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious'
    );
    expect(seriousOrCritical).toHaveLength(0);
  });
});
