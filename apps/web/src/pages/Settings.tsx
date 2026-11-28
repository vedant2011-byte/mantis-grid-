import { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, UserPlus, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, initials, relativeTime } from '@/lib/utils';
import { usePermission, useSession } from '@/lib/session';
import { Badge, Button, Card, CardHeader, ErrorState, Input, Label, PageHeader, Select, Skeleton, Tabs, Textarea, useToast } from '@/components/ui';

type OrgSettings = { id: string; name: string; slug: string; planSlug: string; icpDescription: string; offerDescription: string; defaultCountry: string; scoringWeights: Record<string, number>; role: string };
type Members = { members: { id: string; userId: string; name: string; email: string; role: string; lastLoginAt: string | null; joinedAt: string }[]; invitations: { id: string; email: string; role: string; expiresAt: string }[]; role: string };

const TABS = [
  { key: 'profile', label: 'Workspace' },
  { key: 'team', label: 'Team' },
  { key: 'scoring', label: 'Scoring' },
  { key: 'security', label: 'Security' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

export default function SettingsPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { session } = useSession();
  const { canAdmin, isOwner } = usePermission();
  const active = (TABS.find((item) => item.key === tab)?.key ?? 'profile') as TabKey;

  const settings = useQuery({ queryKey: ['org-settings'], queryFn: () => api<OrgSettings>('/orgs/settings') });
  const members = useQuery({ queryKey: ['org-members'], queryFn: () => api<Members>('/orgs/members'), enabled: active === 'team' });

  const [form, setForm] = useState<{ name: string; icpDescription: string; offerDescription: string; defaultCountry: string } | null>(null);
  const [weights, setWeights] = useState<Record<string, number> | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('MEMBER');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  useEffect(() => {
    if (settings.data && !form) {
      setForm({
        name: settings.data.name,
        icpDescription: settings.data.icpDescription,
        offerDescription: settings.data.offerDescription,
        defaultCountry: settings.data.defaultCountry,
      });
    }
    if (settings.data && !weights) setWeights(settings.data.scoringWeights);
  }, [settings.data, form, weights]);

  const save = useMutation({
    mutationFn: () =>
      api('/orgs', {
        method: 'PATCH',
        body: {
          ...(form ?? {}),
          ...(weights ? { scoringWeights: weights } : {}),
        },
      }),
    onSuccess: () => {
      toast.push({ tone: 'success', title: 'Workspace settings saved' });
      void queryClient.invalidateQueries({ queryKey: ['org-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['session'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not save', description: error.message }),
  });

  const invite = useMutation({
    mutationFn: () => api<{ id: string; delivery: string; inviteUrl: string | null }>('/orgs/invites', { method: 'POST', body: { email: inviteEmail.trim().toLowerCase(), role: inviteRole } }),
    onSuccess: (result) => {
      setInviteEmail('');
      setInviteUrl(result.inviteUrl);
      toast.push({
        tone: result.delivery === 'SENT' ? 'success' : 'info',
        title: result.delivery === 'SENT' ? 'Invitation emailed' : `Invitation created (email ${result.delivery.toLowerCase()})`,
        description: result.inviteUrl ? 'Copy the invite link below — email delivery is not configured.' : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: ['org-members'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Invite failed', description: error.message }),
  });

  const changeRole = useMutation({
    mutationFn: (input: { id: string; role: string }) => api(`/orgs/members/${input.id}`, { method: 'PATCH', body: { role: input.role } }),
    onSuccess: () => {
      toast.push({ tone: 'success', title: 'Role updated' });
      void queryClient.invalidateQueries({ queryKey: ['org-members'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not change the role', description: error.message }),
  });

  const removeMember = useMutation({
    mutationFn: (id: string) => api(`/orgs/members/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.push({ tone: 'info', title: 'Member removed' });
      void queryClient.invalidateQueries({ queryKey: ['org-members'] });
    },
    onError: (error: Error) => toast.push({ tone: 'error', title: 'Could not remove the member', description: error.message }),
  });

  const resendVerification = useMutation({
    mutationFn: () => api<{ delivery: string; verification: { url: string } | null }>('/auth/resend-verification', { method: 'POST' }),
    onSuccess: (result) => toast.push({ tone: 'info', title: `Verification email: ${result.delivery.toLowerCase()}`, description: result.verification?.url }),
  });

  const sendReset = useMutation({
    mutationFn: () => api<{ sent: boolean; devToken: string | null }>('/auth/forgot-password', { method: 'POST', body: { email: session?.user.email } }),
    onSuccess: (result) =>
      toast.push({ tone: 'info', title: 'Reset link sent if the account exists', description: result.devToken ? `Development token: ${result.devToken}` : undefined }),
  });

  const weightTotal = weights ? Object.values(weights).reduce((sum, value) => sum + value, 0) : 0;
  const validWeights = Math.abs(weightTotal - 1) < 0.001;

  return (
    <div>
      <PageHeader title="Settings" description={`Workspace ${session?.organizations.find((org) => org.id === session.activeOrgId)?.name ?? ''} · your role is ${session?.role?.toLowerCase() ?? 'viewer'}`} />

      <Tabs tabs={TABS.map((item) => ({ key: item.key, label: item.label }))} value={active} onChange={(key) => navigate(`/settings/${key}`)} className="mb-4" />

      {settings.isLoading ? (
        <Skeleton className="h-64" />
      ) : settings.error ? (
        <ErrorState message={(settings.error as Error).message} onRetry={() => settings.refetch()} />
      ) : active === 'profile' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Workspace" subtitle="Name and defaults used across discovery and outreach" />
            <div className="space-y-3 px-5 py-4">
              <div><Label>Name</Label><Input value={form?.name ?? ''} disabled={!canAdmin} onChange={(event) => setForm((prev) => prev && { ...prev, name: event.target.value })} /></div>
              <div><Label>Default country</Label><Input value={form?.defaultCountry ?? ''} disabled={!canAdmin} onChange={(event) => setForm((prev) => prev && { ...prev, defaultCountry: event.target.value })} /></div>
              <div>
                <Label hint="used when drafting pitches">Ideal customer profile</Label>
                <Textarea value={form?.icpDescription ?? ''} disabled={!canAdmin} onChange={(event) => setForm((prev) => prev && { ...prev, icpDescription: event.target.value })} placeholder="Independent dental clinics in tier-1 Indian cities with 10+ reviews and no online booking." />
              </div>
              <div>
                <Label hint="used when drafting pitches">What you sell</Label>
                <Textarea value={form?.offerDescription ?? ''} disabled={!canAdmin} onChange={(event) => setForm((prev) => prev && { ...prev, offerDescription: event.target.value })} placeholder="A booking-first website plus local SEO for clinics." />
              </div>
              {canAdmin ? <Button loading={save.isPending} onClick={() => save.mutate()}>Save workspace</Button> : <p className="text-[11.5px] text-ink-400">Admins and the owner can edit these fields.</p>}
            </div>
          </Card>

          <Card>
            <CardHeader title="Your account" subtitle="Identity used for sessions and audit logs" />
            <div className="space-y-3 px-5 py-4 text-[12.5px] text-ink-600">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-ink-100 text-[13px] font-semibold text-ink-700">{initials(session?.user.name ?? 'U')}</span>
                <div>
                  <p className="text-[13px] font-medium text-ink-900">{session?.user.name}</p>
                  <p className="text-[11.5px] text-ink-500">{session?.user.email}</p>
                </div>
              </div>
              <p className="flex items-center gap-2">
                Email status{' '}
                {session?.user.emailVerifiedAt ? <Badge tone="success">verified</Badge> : <Badge tone="warning">unverified</Badge>}
                {!session?.user.emailVerifiedAt ? (
                  <Button size="sm" variant="ghost" loading={resendVerification.isPending} onClick={() => resendVerification.mutate()}>Resend</Button>
                ) : null}
              </p>
              <p>Platform role: <Badge tone={session?.user.isAdmin ? 'accent' : 'neutral'}>{session?.user.isAdmin ? 'administrator' : 'user'}</Badge></p>
              <p>Workspace role: <Badge tone="neutral">{session?.role?.toLowerCase()}</Badge></p>
              <p className="text-[11.5px] text-ink-400">Plan: {settings.data?.planSlug} · workspace slug: {settings.data?.slug}</p>
              <div className="border-t border-ink-100 pt-3">
                <p className="mb-2 font-medium text-ink-800">Password</p>
                <p className="mb-2 text-[11.5px] text-ink-500">We email a signed, single-use reset link. Existing sessions are revoked when the password changes.</p>
                <Button variant="secondary" size="sm" loading={sendReset.isPending} onClick={() => sendReset.mutate()}>
                  <Mail className="h-3.5 w-3.5" /> Email me a reset link
                </Button>
              </div>
            </div>
          </Card>
        </div>
      ) : active === 'team' ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Members" subtitle={`${members.data?.members.length ?? 0} people in this workspace`} action={<Badge tone="neutral">you are {members.data?.role?.toLowerCase()}</Badge>} />
            {members.isLoading ? (
              <div className="space-y-2 p-4">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-12" />)}</div>
            ) : (
              <div className="divide-y divide-ink-100">
                {members.data?.members.map((member) => (
                  <div key={member.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-ink-100 text-[11px] font-semibold text-ink-700">{initials(member.name)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium text-ink-900">{member.name}{member.userId === session?.user.id ? ' (you)' : ''}</p>
                      <p className="truncate text-[11px] text-ink-500">{member.email} · joined {formatDate(member.joinedAt)} · {member.lastLoginAt ? `last seen ${relativeTime(member.lastLoginAt)}` : 'never signed in'}</p>
                    </div>
                    {member.role === 'OWNER' ? (
                      <Badge tone="accent">owner</Badge>
                    ) : isOwner ? (
                      <>
                        <Select value={member.role} onChange={(event) => changeRole.mutate({ id: member.id, role: event.target.value })} className="h-8 w-[112px] py-0 text-[12px]">
                          <option value="ADMIN">Admin</option>
                          <option value="MEMBER">Member</option>
                          <option value="VIEWER">Viewer</option>
                        </Select>
                        <button onClick={() => removeMember.mutate(member.id)} className="text-[11.5px] font-medium text-rose-600 hover:underline">Remove</button>
                      </>
                    ) : (
                      <Badge tone="neutral">{member.role.toLowerCase()}</Badge>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Invite someone" subtitle="They join with the role you choose" />
            <div className="space-y-3 px-5 py-4">
              <div><Label>Email</Label><Input value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="colleague@company.com" /></div>
              <div>
                <Label>Role</Label>
                <Select value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}>
                  <option value="MEMBER">Member — can run discovery and edit leads</option>
                  <option value="ADMIN">Admin — can manage the team and settings</option>
                  <option value="VIEWER">Viewer — read only</option>
                </Select>
              </div>
              <Button className="w-full" loading={invite.isPending} disabled={!canAdmin || !inviteEmail.includes('@')} onClick={() => invite.mutate()}>
                <UserPlus className="h-4 w-4" /> Send invitation
              </Button>
              {inviteUrl ? (
                <div className="rounded-lg border border-ink-200 bg-ink-50 p-2.5">
                  <p className="text-[11px] font-medium text-ink-700">Invite link</p>
                  <p className="mt-0.5 break-all font-mono text-[10.5px] text-ink-600">{inviteUrl}</p>
                </div>
              ) : null}
              {members.data?.invitations.length ? (
                <div className="border-t border-ink-100 pt-2.5">
                  <p className="mb-1 text-[11.5px] font-medium text-ink-700">Pending invitations</p>
                  {members.data.invitations.map((invitation) => (
                    <p key={invitation.id} className="text-[11px] text-ink-500">{invitation.email} · {invitation.role.toLowerCase()} · expires {formatDate(invitation.expiresAt)}</p>
                  ))}
                </div>
              ) : null}
            </div>
          </Card>
        </div>
      ) : active === 'scoring' ? (
        <Card>
          <CardHeader title="Scoring weights" subtitle="Explainable 0–100 score. Weights must total 100%." />
          <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
            <div className="space-y-3">
              {['icp', 'signals', 'opportunity', 'contact', 'confidence'].map((key) => (
                <div key={key}>
                  <div className="flex items-center justify-between">
                    <Label>{key === 'icp' ? 'ICP fit' : key === 'signals' ? 'Buying signals' : key === 'opportunity' ? 'Opportunity' : key === 'contact' ? 'Contact quality' : 'Data confidence'}</Label>
                    <span className="text-[12px] tabular-nums text-ink-600">{Math.round((weights?.[key] ?? 0) * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    value={Math.round((weights?.[key] ?? 0) * 100)}
                    disabled={!canAdmin}
                    onChange={(event) => setWeights((prev) => (prev ? { ...prev, [key]: Number(event.target.value) / 100 } : prev))}
                    className="w-full accent-[#127e67]"
                  />
                </div>
              ))}
              <div className="flex items-center justify-between border-t border-ink-100 pt-2 text-[12px]">
                <span className={validWeights ? 'text-emerald-700' : 'text-rose-700'}>Total {Math.round(weightTotal * 100)}%</span>
                <Button size="sm" disabled={!validWeights || !canAdmin} loading={save.isPending} onClick={() => save.mutate()}>Save weights</Button>
              </div>
            </div>
            <div className="rounded-lg border border-ink-200 bg-ink-50/60 px-3 py-3 text-[12px] leading-relaxed text-ink-600">
              <p className="mb-1 font-medium text-ink-800">How the score is built</p>
              <p>Each component is scored 0–100 from stored evidence, multiplied by its weight and summed. Changing weights does not alter stored signals — it changes how the score is aggregated.</p>
              <p className="mt-2">Existing scores are recomputed when new evidence arrives or when a lead is analysed.</p>
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Sessions and passwords" />
            <div className="space-y-3 px-5 py-4 text-[12.5px] text-ink-600">
              <p>Sessions are stored server-side as hashed opaque tokens in an httpOnly cookie, expire after 7 days, and are revoked on password change or when an admin suspends the account.</p>
              <p>Password hashes use scrypt with a per-user salt. Reset links are single-use, expire in 24 hours and are stored only as hashes.</p>
              <Button variant="secondary" size="sm" loading={sendReset.isPending} onClick={() => sendReset.mutate()}>Email a password reset link</Button>
            </div>
          </Card>
          <Card>
            <CardHeader title="Requests" subtitle="What the server enforces" />
            <ul className="list-disc space-y-1.5 px-9 py-4 text-[12.5px] text-ink-600">
              <li>Every org-scoped query filters by the membership-resolved workspace; a client-supplied org id never grants access.</li>
              <li>State-changing requests require a matching Origin header.</li>
              <li>Roles are enforced per endpoint: viewers read, members write, admins manage, the owner bills.</li>
              <li>Audit entries are written for lead changes, campaigns, exports and admin actions.</li>
            </ul>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Workspace shortcuts" />
            <div className="flex flex-wrap gap-2 px-5 py-4">
              <Link to="/credits"><Button variant="secondary" size="sm">Credits ledger</Button></Link>
              <Link to="/billing"><Button variant="secondary" size="sm">Plans and payments</Button></Link>
              <Link to="/integrations"><Button variant="secondary" size="sm">Integrations</Button></Link>
              {session?.user.isAdmin ? <Link to="/admin"><Button variant="secondary" size="sm">Administration</Button></Link> : null}
              <Button variant="ghost" size="sm" onClick={() => navigator.clipboard.writeText(settings.data?.slug ?? '')}>
                <Copy className="h-3.5 w-3.5" /> Copy workspace slug
              </Button>
            </div>
          </Card>
        </div>
      )}

      <p className="mt-4 flex items-center gap-1.5 text-[11.5px] text-ink-400">
        <Users className="h-3.5 w-3.5" /> Roles are enforced by the API on every request, not only in this interface.
      </p>
    </div>
  );
}
