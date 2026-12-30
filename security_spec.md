# Security Specification & Red Team Payloads (`Avatix Post`)

## Data Invariants
1. **User Isolation & PII Protection**: `/users/{userId}` and all subcollections (`/accounts`, `/media`, `/media/{mediaId}/chunks`, `/posts`, `/hashtags`, `/payments`, `/mcpKeys`, `/mcpLogs`) are accessible ONLY to `request.auth.uid == userId` (with `email_verified == true`) or a verified Admin.
2. **No Self-Assigned Privilege Escalation**: Users creating `/users/{userId}` can only create with `role == 'user'`, `planId == 'free'`, `subscriptionStatus == 'demo'`. Non-admins cannot mutate `role`, `email`, `id`, or `createdAt`.
3. **Immutable Ownership & Temporal Integrity**: Every subcollection document must have `userId == userId` path variable == `request.auth.uid`, `createdAt == request.time` on create, and `createdAt == existing().createdAt` + `updatedAt == request.time` on update.
4. **Parent Existence Gate**: Subcollections enforce `exists(/databases/$(database)/documents/users/$(userId))` on create.
5. **Terminal State Locking**:
   - `posts` with `status == 'published'` are locked against further non-admin mutations.
   - `payments` with `status == 'CONFIRMED' || status == 'REFUNDED'` are locked against non-admin mutations.
   - `mcpKeys` with `revokedAt != null` cannot be un-revoked.
6. **Encrypted OAuth Secrets & Hashed MCP Keys**: `encryptedAccessToken` and `encryptedRefreshToken` are bounded strings (`<= 8192` chars); `keyHash` is SHA-256 hex (`32..128` chars).

## The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Account Read**: `GET /users/userA/accounts/acc_1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Cross-Tenant Account Theft**: `LIST /users/userA/accounts` authenticated as `userB` -> `PERMISSION_DENIED`.
3. **Admin Privilege Escalation on Signup**: `CREATE /users/userB` as `userB` with `{ role: 'admin', ... }` -> `PERMISSION_DENIED`.
4. **Unverified Email Spoofing**: `CREATE /users/userB` with `auth.token.email = 'comercial@avatix.com.br'` and `auth.token.email_verified = false` -> `PERMISSION_DENIED`.
5. **Shadow Update / Ghost Field Injection**: `UPDATE /users/userA/accounts/acc_1` with extra field `isBypassed: true` -> `PERMISSION_DENIED`.
6. **ID Poisoning (1.5KB Document ID)**: `CREATE /users/userA/posts/<1500_chars>` -> `PERMISSION_DENIED`.
7. **Ownership Spoofing in Subcollection**: `CREATE /users/userA/accounts/acc_2` by `userA` with `data.userId = 'userB'` -> `PERMISSION_DENIED`.
8. **Timestamp Forgery**: `CREATE /users/userA/posts/post_1` with `createdAt: '2020-01-01T00:00:00Z'` instead of `request.time` -> `PERMISSION_DENIED`.
9. **Terminal State Violation (Published Post Tampering)**: `UPDATE /users/userA/posts/post_pub` (currently `status == 'published'`) back to `status: 'scheduled'` -> `PERMISSION_DENIED`.
10. **Terminal State Violation (Un-revoking MCP Key)**: `UPDATE /users/userA/mcpKeys/key_1` clearing `revokedAt` after revocation -> `PERMISSION_DENIED`.
11. **Unbounded Array / Denial-of-Wallet String**: `CREATE /users/userA/posts/post_big` with `baseCaption` > 4000 chars or 50 `accountIds` -> `PERMISSION_DENIED`.
12. **Blanket Plan Tampering**: `WRITE /plans/pro` by a non-admin customer -> `PERMISSION_DENIED`.
