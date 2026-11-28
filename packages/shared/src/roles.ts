export const ROLES = ['owner', 'admin', 'supervisor', 'member'] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more authority. */
export const ROLE_RANK: Record<Role, number> = { member: 1, supervisor: 2, admin: 3, owner: 4 };

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  supervisor: 'Supervisor',
  member: 'Member',
};

export const atLeast = (role: Role, min: Role) => ROLE_RANK[role] >= ROLE_RANK[min];

/** Roles a person with `role` may grant in an invitation (BR-14: never above your own; never Owner). */
export function grantableRoles(role: Role): Role[] {
  if (role === 'owner' || role === 'admin') return ['admin', 'supervisor', 'member'];
  if (role === 'supervisor') return ['member'];
  return [];
}
