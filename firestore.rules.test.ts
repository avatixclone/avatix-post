// Phase 0 Security Specification Test Suite (Dirty Dozen Invariant Assertions)
// Validates against the schema and rules defined in security_spec.md and firestore.rules.

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expected: 'PERMISSION_DENIED';
  description: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Account Read',
    operation: 'get',
    path: '/users/userA/accounts/acc_1',
    expected: 'PERMISSION_DENIED',
    description: 'Anonymous requests must be denied by Master Gate and isOwner().',
  },
  {
    id: 2,
    name: 'Cross-Tenant Account List',
    operation: 'list',
    path: '/users/userA/accounts',
    expected: 'PERMISSION_DENIED',
    description: 'userB listing userA accounts must be denied.',
  },
  {
    id: 3,
    name: 'Admin Privilege Escalation',
    operation: 'create',
    path: '/users/userB',
    expected: 'PERMISSION_DENIED',
    description: 'Self-assigning role=admin on signup must be denied.',
  },
  {
    id: 4,
    name: 'Unverified Email Spoofing',
    operation: 'create',
    path: '/users/userB',
    expected: 'PERMISSION_DENIED',
    description: 'Email matching admin with email_verified=false must be denied.',
  },
  {
    id: 5,
    name: 'Shadow Update Ghost Field',
    operation: 'update',
    path: '/users/userA/accounts/acc_1',
    expected: 'PERMISSION_DENIED',
    description: 'Extra undocumented fields must fail hasOnly() check.',
  },
  {
    id: 6,
    name: 'ID Poisoning 1.5KB Key',
    operation: 'create',
    path: '/users/userA/posts/' + 'a'.repeat(1500),
    expected: 'PERMISSION_DENIED',
    description: 'Oversized document IDs must fail isValidId().',
  },
  {
    id: 7,
    name: 'Ownership Spoofing in Subcollection',
    operation: 'create',
    path: '/users/userA/accounts/acc_2',
    expected: 'PERMISSION_DENIED',
    description: 'Writing data.userId=userB under /users/userA must fail.',
  },
  {
    id: 8,
    name: 'Timestamp Forgery',
    operation: 'create',
    path: '/users/userA/posts/post_1',
    expected: 'PERMISSION_DENIED',
    description: 'Client-forged createdAt != request.time must fail.',
  },
  {
    id: 9,
    name: 'Terminal Published Post Tampering',
    operation: 'update',
    path: '/users/userA/posts/post_pub',
    expected: 'PERMISSION_DENIED',
    description: 'Mutating a published post back to scheduled must fail.',
  },
  {
    id: 10,
    name: 'Terminal Revoked MCP Key Un-revoke',
    operation: 'update',
    path: '/users/userA/mcpKeys/key_1',
    expected: 'PERMISSION_DENIED',
    description: 'Mutating a revoked MCP key must fail.',
  },
  {
    id: 11,
    name: 'Oversized Caption / Unbounded Account List',
    operation: 'create',
    path: '/users/userA/posts/post_big',
    expected: 'PERMISSION_DENIED',
    description: 'Strings exceeding maxLength or arrays exceeding bound must fail.',
  },
  {
    id: 12,
    name: 'Public Plan Catalog Tampering',
    operation: 'update',
    path: '/plans/pro',
    expected: 'PERMISSION_DENIED',
    description: 'Non-admin writes to /plans must fail.',
  },
];
