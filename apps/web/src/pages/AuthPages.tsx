import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Building2, CheckCircle2, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import { api, ApiRequestError } from '@/lib/api';
import { formatNumber } from '@/lib/utils';
import { Button, Input, Label, useToast } from '@/components/ui';

function AuthLayout({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_480px]">
      <div className="flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="mx-auto w-full max-w-[380px]">
          <Link to="/login" className="mb-8 flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink-900">
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="#43b999" strokeWidth="1.8" strokeLinecap="round">
                <path d="M6 18V8.5a3 3 0 0 1 3-3h9" />
                <path d="M18 6v9h-9" />
              </svg>
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-ink-900">Mantis Grid</span>
          </Link>
          {children}
        </div>
      </div>
      <div className="hidden border-l border-ink-200 bg-ink-900 p-10 lg:flex lg:flex-col lg:justify-between">
        {aside ?? <DefaultAside />}
      </div>
    </div>
  );
}

function DefaultAside() {
  const points = [
    { icon: Sparkles, title: 'Describe the customer', body: 'One sentence replaces a filter tree. The planner validates location, category and website conditions before anything runs.' },
    { icon: ShieldCheck, title: 'Evidence, not guesses', body: 'Every signal is tied to an HTTP response we recorded: missing analytics, no booking flow, no HTTPS. Confidence is shown next to each one.' },
    { icon: Building2, title: 'Built for workspaces', body: 'Leads, credits, campaigns and audit trails are isolated per organization with role-based access on every query.' },
  ];
  return (
    <>
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-300">Sales intelligence</p>
        <h2 className="mt-3 max-w-sm text-[26px] font-semibold leading-tight tracking-tight text-white">
          Find businesses with a reason to buy right now.
        </h2>
        <div className="mt-8 space-y-5">
          {points.map((point) => (
            <div key={point.title} className="flex gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-accent-300">
                <point.icon className="h-4 w-4" />
              </span>
              <div>
                <p className="text-[13px] font-medium text-white">{point.title}</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-300">{point.body}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
      <p className="text-[11.5px] leading-relaxed text-ink-400">
        Live discovery uses OpenStreetMap data with attribution. Contact details are only ever taken from pages a business published itself.
      </p>
    </>
  );
}

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const login = useMutation({
    mutationFn: () => api<{ orgId: string | null }>('/auth/login', { method: 'POST', body: { email, password } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      navigate(params.get('next') || '/dashboard');
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not sign in'),
  });

  return (
    <AuthLayout>
      <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">Sign in</h1>
      <p className="mt-1 text-[13px] text-ink-500">Continue to your workspace.</p>
      <form
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          login.mutate();
        }}
      >
        <div>
          <Label htmlFor="email">Work email</Label>
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        </div>
        <div>
          <div className="flex items-center justify-between">
            <Label htmlFor="password">Password</Label>
            <Link to="/forgot-password" className="mb-1.5 text-[12px] font-medium text-accent-700 hover:underline">
              Forgot?
            </Link>
          </div>
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••••" />
        </div>
        {error ? <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{error}</p> : null}
        <Button type="submit" size="lg" className="w-full" loading={login.isPending}>
          Sign in <ArrowRight className="h-4 w-4" />
        </Button>
      </form>
      <p className="mt-6 text-center text-[13px] text-ink-500">
        New here?{' '}
        <Link to="/register" className="font-medium text-accent-700 hover:underline">
          Create a workspace
        </Link>
      </p>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ name: '', email: params.get('email') ?? '', password: '', organizationName: '' });
  const [error, setError] = useState('');
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null);

  const register = useMutation({
    mutationFn: () =>
      api<{ verification: { url: string | null } | null }>('/auth/register', {
        method: 'POST',
        body: { ...form, inviteToken: params.get('invite') ?? undefined },
      }),
    onSuccess: async (data) => {
      await queryClient.invalidateQueries();
      if (data.verification?.url) setVerificationUrl(data.verification.url);
      else navigate('/dashboard');
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not create the account'),
  });

  if (verificationUrl) {
    return (
      <AuthLayout>
        <CheckCircle2 className="h-8 w-8 text-accent-600" />
        <h1 className="mt-4 text-[22px] font-semibold tracking-tight text-ink-900">Workspace created</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
          No email provider is configured on this deployment, so the verification link is shown here instead of being sent. Verification is not required to explore your own workspace.
        </p>
        <div className="mt-4 break-all rounded-md border border-ink-200 bg-ink-50 p-3 font-mono text-[11.5px] text-ink-700">{verificationUrl}</div>
        <Button className="mt-4 w-full" size="lg" onClick={() => navigate('/dashboard')}>
          Go to dashboard
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">Create your workspace</h1>
      <p className="mt-1 text-[13px] text-ink-500">500 starter credits are added to the free plan.</p>
      <form
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          register.mutate();
        }}
      >
        <div>
          <Label htmlFor="name">Your name</Label>
          <Input id="name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Aarti Sharma" />
        </div>
        <div>
          <Label htmlFor="org">Workspace name</Label>
          <Input id="org" required value={form.organizationName} onChange={(e) => setForm({ ...form, organizationName: e.target.value })} placeholder="Northline Studio" />
        </div>
        <div>
          <Label htmlFor="email">Work email</Label>
          <Input id="email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@company.com" />
        </div>
        <div>
          <Label htmlFor="password" hint="10+ characters, letters and numbers">
            Password
          </Label>
          <Input id="password" type="password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="••••••••••" />
        </div>
        {error ? <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{error}</p> : null}
        <Button type="submit" size="lg" className="w-full" loading={register.isPending}>
          Create workspace
        </Button>
        <p className="text-[11.5px] leading-relaxed text-ink-400">
          By creating an account you agree to only contact businesses where you have a lawful basis for outreach.
        </p>
      </form>
      <p className="mt-5 text-center text-[13px] text-ink-500">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-accent-700 hover:underline">
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [devToken, setDevToken] = useState<string | null>(null);
  const reset = useMutation({
    mutationFn: () => api<{ devToken: string | null }>('/auth/forgot-password', { method: 'POST', body: { email } }),
    onSuccess: (data) => {
      setSent(true);
      setDevToken(data.devToken);
    },
  });
  return (
    <AuthLayout>
      <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">Reset your password</h1>
      <p className="mt-1 text-[13px] text-ink-500">We will send a reset link if the address exists.</p>
      {sent ? (
        <div className="mt-6 space-y-3">
          <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-800">
            If that email has an account, a reset link has been issued.
          </p>
          {devToken ? (
            <div className="break-all rounded-md border border-ink-200 bg-ink-50 p-3 font-mono text-[11.5px] text-ink-700">
              No email provider configured. Reset link: {window.location.origin}/reset-password?token={devToken}
            </div>
          ) : null}
          <Link to="/login" className="block text-[13px] font-medium text-accent-700 hover:underline">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form
          className="mt-6 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            reset.mutate();
          }}
        >
          <div>
            <Label htmlFor="email">Work email</Label>
            <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <Button type="submit" size="lg" className="w-full" loading={reset.isPending}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const reset = useMutation({
    mutationFn: () => api('/auth/reset-password', { method: 'POST', body: { token: params.get('token'), password } }),
    onSuccess: () => {
      toast.push({ title: 'Password updated', description: 'Sign in with the new password.', tone: 'success' });
      navigate('/login');
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Reset failed'),
  });
  return (
    <AuthLayout>
      <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">Choose a new password</h1>
      <form
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          reset.mutate();
        }}
      >
        <div>
          <Label htmlFor="password">New password</Label>
          <Input id="password" type="password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error ? <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{error}</p> : null}
        <Button type="submit" size="lg" className="w-full" loading={reset.isPending}>
          Update password
        </Button>
      </form>
    </AuthLayout>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const [state, setState] = useState<'working' | 'done' | 'error'>('working');
  const token = params.get('token');

  useEffect(() => {
    if (!token) {
      setState('error');
      return;
    }
    api('/auth/verify-email', { method: 'POST', body: { token } })
      .then(() => setState('done'))
      .catch(() => setState('error'));
  }, [token]);

  return (
    <AuthLayout>
      {state === 'working' ? <Mail className="h-7 w-7 text-ink-400" /> : null}
      {state === 'done' ? <CheckCircle2 className="h-7 w-7 text-accent-600" /> : null}
      <h1 className="mt-4 text-[22px] font-semibold tracking-tight text-ink-900">
        {state === 'working' ? 'Verifying your email' : state === 'done' ? 'Email verified' : 'Verification failed'}
      </h1>
      <p className="mt-1 text-[13px] text-ink-500">
        {state === 'done' ? 'Your address is confirmed.' : state === 'error' ? 'That link is invalid or has expired. Sign in and request a new one from Settings → Security.' : 'One moment.'}
      </p>
      <Link to={state === 'done' ? '/dashboard' : '/login'} className="mt-5 inline-block text-[13px] font-medium text-accent-700 hover:underline">
        {state === 'done' ? 'Go to dashboard' : 'Back to sign in'}
      </Link>
    </AuthLayout>
  );
}

export function OnboardingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [step, setStep] = useState(1);
  const [error, setError] = useState('');

  const create = useMutation({
    mutationFn: async () => {
      const org = await api<{ id: string }>('/orgs', { method: 'POST', body: { name } });
      if (prompt.trim().length > 8) {
        await api('/searches/plan', { method: 'POST', body: { prompt }, orgId: org.id });
      }
      return org;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      navigate('/dashboard');
    },
    onError: (err) => setError(err instanceof ApiRequestError ? err.message : 'Could not create the workspace'),
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50 px-4">
      <div className="w-full max-w-lg rounded-xl border border-ink-200 bg-white p-7 shadow-card">
        <div className="mb-6 flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink-900 text-[12px] font-semibold text-white">{step}</span>
          <div>
            <p className="text-[13px] font-medium text-ink-900">Workspace setup</p>
            <p className="text-[11.5px] text-ink-400">Step {step} of 2</p>
          </div>
        </div>
        {step === 1 ? (
          <>
            <h1 className="text-[20px] font-semibold tracking-tight text-ink-900">Name your workspace</h1>
            <p className="mt-1 text-[13px] text-ink-500">This holds your leads, pipeline, credits and team.</p>
            <div className="mt-5">
              <Label htmlFor="org">Workspace name</Label>
              <Input id="org" value={name} onChange={(e) => setName(e.target.value)} placeholder="Northline Studio" />
            </div>
            <Button className="mt-5 w-full" size="lg" disabled={name.trim().length < 2} onClick={() => setStep(2)}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-[20px] font-semibold tracking-tight text-ink-900">Who do you sell to?</h1>
            <p className="mt-1 text-[13px] text-ink-500">Optional. Describe it in plain words; we will draft a search you can review.</p>
            <div className="mt-5">
              <Label htmlFor="prompt">Ideal customer</Label>
              <Input id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Restaurants in Pune without a professional website" />
              <p className="mt-2 text-[11.5px] text-ink-400">Nothing runs and no credits are spent while drafting.</p>
            </div>
            {error ? <p className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{error}</p> : null}
            <div className="mt-5 flex gap-2">
              <Button variant="secondary" size="lg" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button size="lg" className="flex-1" loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate()}>
                Finish setup
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-ink-50">
      <p className="font-mono text-[12px] uppercase tracking-widest text-ink-400">404</p>
      <h1 className="text-[20px] font-semibold text-ink-900">That page does not exist</h1>
      <Link to="/dashboard" className="text-[13px] font-medium text-accent-700 hover:underline">
        Back to dashboard
      </Link>
    </div>
  );
}

export function EmptyInvitePage() {
  return <AuthLayout><p className="text-[13px] text-ink-500">Invitation required.</p></AuthLayout>;
}

export { formatNumber };
