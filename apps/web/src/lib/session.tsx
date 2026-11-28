import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useLocation } from 'react-router-dom';
import { api } from './api';
import { Spinner } from '@/components/ui';

export type SessionUser = { id: string; email: string; name: string; isAdmin: boolean; emailVerifiedAt: string | null };
export type Organization = { id: string; name: string; slug: string; role: string; planSlug: string; suspended: boolean };
export type Session = {
  user: SessionUser;
  activeOrgId: string | null;
  role: string | null;
  credits: number;
  organizations: Organization[];
  needsEmailVerification: boolean;
};

export const sessionKey = ['session'] as const;

export function useSessionQuery() {
  return useQuery({
    queryKey: sessionKey,
    queryFn: () => api<Session>('/auth/me'),
    retry: false,
  });
}

const SessionContext = createContext<{ session: Session | null }>({ session: null });
export const useSession = () => useContext(SessionContext);
export function SessionProvider({ session, children }: { session: Session | null; children: ReactNode }) {
  return <SessionContext.Provider value={{ session }}>{children}</SessionContext.Provider>;
}

export function ProtectedRoute({ children, adminOnly }: { children: ReactNode; adminOnly?: boolean }) {
  const { data, isLoading, error } = useSessionQuery();
  const location = useLocation();
  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center gap-2 text-sm text-ink-500">
        <Spinner /> Loading workspace
      </div>
    );
  }
  if (!data || (error as { status?: number })?.status === 401) {
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  }
  if (adminOnly && !data.user.isAdmin) return <Navigate to="/dashboard" replace />;
  return <SessionProvider session={data}>{children}</SessionProvider>;
}

export function usePermission() {
  const { session } = useSession();
  const role = session?.role ?? 'VIEWER';
  const rank: Record<string, number> = { VIEWER: 1, MEMBER: 2, ADMIN: 3, OWNER: 4 };
  return {
    role,
    canWrite: (rank[role] ?? 0) >= 2,
    canAdmin: (rank[role] ?? 0) >= 3,
    isOwner: role === 'OWNER',
    isPlatformAdmin: !!session?.user.isAdmin,
  };
}
