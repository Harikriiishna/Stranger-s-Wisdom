import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Compass, Infinity as InfinityIcon, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();

  return (
    <div className="h-[100dvh] overflow-y-auto overscroll-y-contain md:h-auto md:min-h-screen bg-slate-50 dark:bg-[#070B19] text-slate-900 dark:text-slate-100 flex flex-col items-center p-4 sm:p-6 sanctuary-glow">
      <div className="my-auto w-full max-w-md space-y-6 py-2">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
              else navigate('/home');
            }}
            className="min-h-[44px] inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          <Link
            to="/home"
            className="flex items-center gap-2 text-sm font-semibold text-cyan-700 dark:text-cyan-400"
          >
            <InfinityIcon className="h-4 w-4" />
            Stranger’s Wisdom
          </Link>
        </div>

        <div className="rounded-3xl border border-slate-200/90 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-6 sm:p-8 shadow-xl space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {title}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">{subtitle}</p>
          </div>
          {children}
        </div>

        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          Your email and Google name are never shown publicly on questions or answers.
        </p>
      </div>
    </div>
  );
}

function GoogleSignInPanel({
  primaryLabel,
  footerText,
  footerLinkLabel,
  footerLinkTo,
}: {
  primaryLabel: string;
  footerText: string;
  footerLinkLabel: string;
  footerLinkTo: string;
}) {
  const { profile, loginWithGoogle } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleGoogleSignIn = async () => {
    setError(null);
    setBusy(true);
    try {
      await loginWithGoogle();
      navigate('/home');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google sign-in could not be completed. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-teal-500/25 bg-teal-500/8 p-4 flex items-start gap-3 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
        <ShieldCheck className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
        <span>
          Sign in privately with Google to ask questions, answer thoughtfully, receive One Voice deliveries, and sync saved wisdom across devices. Every public post still appears as{' '}
          <strong className="font-semibold text-slate-900 dark:text-white">
            Anonymous Stranger
          </strong>
          .
        </span>
      </div>

      {profile && (
        <div className="rounded-2xl border border-cyan-500/30 bg-cyan-500/10 p-4 flex items-center justify-between gap-3 text-xs">
          <span className="text-slate-700 dark:text-slate-200">
            Signed in privately as <strong>{profile.privateAlias}</strong>.
          </span>
          <button
            type="button"
            onClick={() => navigate('/home')}
            className="rounded-xl bg-cyan-600 dark:bg-cyan-500 px-3.5 py-1.5 font-semibold text-white dark:text-slate-950 cursor-pointer shrink-0"
          >
            Open App
          </button>
        </div>
      )}

      {error && (
        <p className="text-sm text-rose-500" role="alert">
          {error}
        </p>
      )}

      <div className="space-y-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={handleGoogleSignIn}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2.5 rounded-xl bg-cyan-600 dark:bg-cyan-500 px-5 py-3 text-sm font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 disabled:opacity-50 transition-colors cursor-pointer"
        >
          {busy ? 'Connecting to Google...' : primaryLabel}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => navigate('/home')}
          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-indigo-900 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer"
        >
          <Compass className="h-3.5 w-3.5" />
          Browse Public Questions
        </button>
      </div>

      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        {footerText}{' '}
        <Link
          to={footerLinkTo}
          className="font-semibold text-cyan-600 dark:text-cyan-400 hover:underline"
        >
          {footerLinkLabel}
        </Link>
      </p>
    </div>
  );
}

export function SignUpPage() {
  return (
    <AuthShell
      title="Create Private Account"
      subtitle="Join safely with Google. Your public questions and answers remain anonymous."
    >
      <GoogleSignInPanel
        primaryLabel="Continue with Google"
        footerText="Already signed in before?"
        footerLinkLabel="Sign In"
        footerLinkTo="/signin"
      />
    </AuthShell>
  );
}

export function SignInPage() {
  return (
    <AuthShell
      title="Welcome Back"
      subtitle="Sign in with Google to sync your saved wisdom, drafts, and private activity."
    >
      <GoogleSignInPanel
        primaryLabel="Continue with Google"
        footerText="New to Stranger’s Wisdom?"
        footerLinkLabel="Get Started"
        footerLinkTo="/signup"
      />
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const { loginWithGoogle } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell
      title="Account Access"
      subtitle="Stranger’s Wisdom uses Google Sign-In so you do not need a separate password here."
    >
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          Your private sanctuary data is linked to your Google Account. If you need to recover access to your Google email or password, manage it directly in your Google Account settings, then sign back in below.
        </p>

        {error && (
          <p className="text-sm text-rose-500" role="alert">
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setError(null);
            setBusy(true);
            try {
              await loginWithGoogle();
              navigate('/home');
            } catch (err) {
              setError(
                err instanceof Error ? err.message : 'Unable to sign in with Google.'
              );
            } finally {
              setBusy(false);
            }
          }}
          className="w-full min-h-[46px] rounded-xl bg-cyan-600 dark:bg-cyan-500 px-5 py-3 text-sm font-semibold text-white dark:text-slate-950 hover:bg-cyan-500 disabled:opacity-50 cursor-pointer"
        >
          {busy ? 'Connecting...' : 'Continue with Google'}
        </button>

        <button
          type="button"
          onClick={() => navigate('/signin')}
          className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-indigo-900 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 cursor-pointer"
        >
          Return to Sign In
        </button>
      </div>
    </AuthShell>
  );
}
