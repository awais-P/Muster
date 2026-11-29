import { queryOptions, useQuery } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { api, ApiError, hasAccessToken, refreshAccessToken, unwrap } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && count < 2,
    },
  },
});

async function fetchSession() {
  if (!hasAccessToken() && !(await refreshAccessToken())) return null;
  try {
    return await unwrap(api.me.$get());
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export type Session = NonNullable<Awaited<ReturnType<typeof fetchSession>>>;
export type OrgSummary = Session['organizations'][number];

export const sessionQuery = queryOptions({ queryKey: ['session'], queryFn: fetchSession, staleTime: 5 * 60_000 });
export const useSession = () => useQuery(sessionQuery);

export const orgQuery = (slug: string) =>
  queryOptions({ queryKey: ['org', slug], queryFn: () => unwrap(api.o[':slug'].$get({ param: { slug } })) });
const fetchMembers = (slug: string) => unwrap(api.o[':slug'].members.$get({ param: { slug } }));
const fetchTeams = (slug: string) => unwrap(api.o[':slug'].teams.$get({ param: { slug } }));
export type Member = Awaited<ReturnType<typeof fetchMembers>>['members'][number];
export type TeamInfo = Awaited<ReturnType<typeof fetchTeams>>['teams'][number];

export const membersQuery = (slug: string) => queryOptions({ queryKey: ['org', slug, 'members'], queryFn: () => fetchMembers(slug) });
export const teamsQuery = (slug: string) => queryOptions({ queryKey: ['org', slug, 'teams'], queryFn: () => fetchTeams(slug) });
export const invitationsQuery = (slug: string) =>
  queryOptions({ queryKey: ['org', slug, 'invitations'], queryFn: () => unwrap(api.o[':slug'].invitations.$get({ param: { slug } })) });
export const sessionsQuery = queryOptions({ queryKey: ['me', 'sessions'], queryFn: () => unwrap(api.me.sessions.$get()) });

const LAST_ORG = 'muster.lastOrg';
export const rememberOrg = (slug: string) => { try { localStorage.setItem(LAST_ORG, slug); } catch { /* private mode */ } };
export const lastOrg = () => { try { return localStorage.getItem(LAST_ORG); } catch { return null; } };
