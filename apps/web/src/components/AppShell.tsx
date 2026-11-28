import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BadgeCheck,
  Bot,
  Building2,
  ChevronDown,
  CreditCard,
  Gauge,
  KanbanSquare,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatNumber, initials } from '@/lib/utils';
import { useSession } from '@/lib/session';
import { Badge, Button, Modal } from './ui';

const NAV = [
  { group: 'Discover', items: [
    { to: '/dashboard', label: 'Dashboard', icon: Gauge },
    { to: '/find-leads', label: 'Find leads', icon: Search },
    { to: '/map', label: 'Map explorer', icon: MapPin },
  ]},
  { group: 'Work', items: [
    { to: '/leads', label: 'Leads', icon: Building2 },
    { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare },
    { to: '/contacts', label: 'Contacts', icon: Users },
    { to: '/assistant', label: 'Assistant', icon: Bot },
  ]},
  { group: 'Reach out', items: [
    { to: '/campaigns', label: 'Campaigns', icon: Send },
    { to: '/integrations', label: 'Integrations', icon: Mail },
  ]},
  { group: 'Account', items: [
    { to: '/credits', label: 'Credits', icon: Sparkles },
    { to: '/billing', label: 'Billing', icon: CreditCard },
    { to: '/settings', label: 'Settings', icon: Settings },
  ]},
];

export function AppShell({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ notifications: { id: string; title: string; body: string; readAt: string | null; createdAt: string }[] }>('/notifications'),
    refetchInterval: 60_000,
  });

  const activeOrg = useMemo(
    () => session?.organizations.find((org) => org.id === session.activeOrgId) ?? session?.organizations[0],
    [session],
  );

  useEffect(() => setMobileOpen(false), [location.pathname]);

  const unread = notifications.data?.notifications.filter((n) => !n.readAt).length ?? 0;

  const switchOrg = async (orgId: string) => {
    await api('/orgs/switch', { method: 'POST', body: { orgId } });
    setSwitcherOpen(false);
    await queryClient.invalidateQueries();
    navigate('/dashboard');
  };

  const signOut = async () => {
    await api('/auth/logout', { method: 'POST' });
    queryClient.clear();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen bg-ink-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[236px] flex-col border-r border-ink-200 bg-white lg:flex">
        <SidebarContent session={session} activeOrg={activeOrg} unread={unread} onSwitch={() => setSwitcherOpen(true)} onSignOut={signOut} />
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/40" onClick={() => setMobileOpen(false)} />
          <aside className="relative flex h-full w-[272px] flex-col border-r border-ink-200 bg-white">
            <button className="absolute right-3 top-3 rounded-md p-1.5 text-ink-500 hover:bg-ink-100" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="h-4 w-4" />
            </button>
            <SidebarContent session={session} activeOrg={activeOrg} unread={unread} onSwitch={() => setSwitcherOpen(true)} onSignOut={signOut} />
          </aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col lg:pl-[236px]">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-ink-200 bg-white/90 px-4 backdrop-blur lg:px-6">
          <button className="rounded-md p-1.5 text-ink-600 hover:bg-ink-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 items-center gap-2 text-[13px] text-ink-500">
            <Building2 className="h-4 w-4 shrink-0" />
            <button onClick={() => setSwitcherOpen(true)} className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 font-medium text-ink-800 hover:bg-ink-100">
              <span className="truncate">{activeOrg?.name ?? 'Workspace'}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-400" />
            </button>
            <Badge tone="neutral" className="hidden capitalize sm:inline-flex">{activeOrg?.planSlug ?? 'free'}</Badge>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {session?.needsEmailVerification ? (
              <Link to="/settings/security" className="hidden sm:block">
                <Badge tone="warning" dot>Email unverified</Badge>
              </Link>
            ) : null}
            <Link to="/credits" className="inline-flex items-center gap-1.5 rounded-md border border-ink-200 px-2.5 py-1.5 text-[12.5px] font-medium text-ink-700 hover:bg-ink-50">
              <Sparkles className="h-3.5 w-3.5 text-accent-600" />
              {formatNumber(session?.credits ?? 0)}
              <span className="hidden text-ink-400 sm:inline">credits</span>
            </Link>
            <Link to="/assistant" className="rounded-md p-1.5 text-ink-500 hover:bg-ink-100" aria-label="Assistant">
              <Bot className="h-4.5 w-4.5" />
            </Link>
            {session?.user.isAdmin ? (
              <Link to="/admin" className="hidden rounded-md border border-ink-200 px-2 py-1.5 text-[12px] font-medium text-ink-700 hover:bg-ink-50 sm:inline-flex sm:items-center sm:gap-1">
                <ShieldCheck className="h-3.5 w-3.5" /> Admin
              </Link>
            ) : null}
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-6">{children}</main>
      </div>

      <Modal open={switcherOpen} onClose={() => setSwitcherOpen(false)} title="Workspaces" description="Each workspace has isolated leads, credits and campaigns." width="sm">
        <div className="space-y-1.5">
          {session?.organizations.map((org) => (
            <button
              key={org.id}
              onClick={() => switchOrg(org.id)}
              className={cn(
                'flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-[13px] hover:bg-ink-50',
                org.id === session.activeOrgId ? 'border-ink-900 bg-ink-50' : 'border-ink-200',
              )}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-md bg-ink-900 text-[11px] font-semibold text-white">{initials(org.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink-900">{org.name}</span>
                <span className="text-[11.5px] capitalize text-ink-500">{org.role.toLowerCase()} · {org.planSlug}</span>
              </span>
              {org.id === session.activeOrgId ? <BadgeCheck className="h-4 w-4 text-accent-600" /> : null}
            </button>
          ))}
          <Link to="/settings/team" onClick={() => setSwitcherOpen(false)} className="mt-2 block text-[12.5px] font-medium text-accent-700 hover:underline">
            Create or join a workspace →
          </Link>
        </div>
      </Modal>
    </div>
  );
}

function SidebarContent({
  session,
  activeOrg,
  unread,
  onSwitch,
  onSignOut,
}: {
  session: ReturnType<typeof useSession>['session'];
  activeOrg?: { name: string; planSlug: string };
  unread: number;
  onSwitch: () => void;
  onSignOut: () => void;
}) {
  return (
    <>
      <div className="flex h-14 items-center gap-2.5 border-b border-ink-200 px-4">
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-ink-900">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="#43b999" strokeWidth="1.8" strokeLinecap="round">
            <path d="M6 18V8.5a3 3 0 0 1 3-3h9" />
            <path d="M18 6v9h-9" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="truncate text-[13.5px] font-semibold tracking-tight text-ink-900">Mantis Grid</p>
          <p className="truncate text-[10.5px] uppercase tracking-wider text-ink-400">Sales intelligence</p>
        </div>
      </div>

      <div className="border-b border-ink-100 p-3">
        <button onClick={onSwitch} className="flex w-full items-center gap-2 rounded-lg border border-ink-200 px-2.5 py-2 text-left hover:bg-ink-50">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink-900 text-[10.5px] font-semibold text-white">
            {initials(activeOrg?.name ?? 'W')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-medium text-ink-900">{activeOrg?.name ?? 'Workspace'}</span>
            <span className="block truncate text-[11px] capitalize text-ink-400">{activeOrg?.planSlug ?? 'free'} plan</span>
          </span>
          <ChevronDown className="h-3.5 w-3.5 text-ink-400" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3">
        {NAV.map((group) => (
          <div key={group.group} className="mb-4">
            <p className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">{group.group}</p>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors',
                      isActive ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900',
                    )
                  }
                >
                  <item.icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                  {item.to === '/assistant' ? <span className="ml-auto rounded bg-accent-100 px-1 text-[9.5px] font-semibold uppercase text-accent-800">beta</span> : null}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
        {session?.user.isAdmin ? (
          <div className="mb-2">
            <p className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">Platform</p>
            <NavLink
              to="/admin"
              className={({ isActive }) =>
                cn('flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium', isActive ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-100')
              }
            >
              <ShieldCheck className="h-4 w-4" /> Administration
            </NavLink>
          </div>
        ) : null}
      </nav>

      <div className="border-t border-ink-200 p-3">
        <div className="mb-2 flex items-center gap-2 px-1">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink-100 text-[11px] font-semibold text-ink-700">
            {initials(session?.user.name ?? 'U')}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium text-ink-900">{session?.user.name}</p>
            <p className="truncate text-[11px] text-ink-400">{session?.user.email}</p>
          </div>
          {unread > 0 ? <span className="rounded-full bg-accent-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">{unread}</span> : null}
        </div>
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onSignOut}>
          <LogOut className="h-3.5 w-3.5" /> Sign out
        </Button>
      </div>
    </>
  );
}
