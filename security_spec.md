# Security Specification — Stranger's Wisdom

## 1. Data Invariants
1. **Strict PII Isolation**: Private user emails (`users/{userId}.email`), private aliases (`privateAlias`), notification preferences, and privacy settings are stored exclusively in `/users/{userId}` and are readable only by `request.auth.uid == userId` or verified admins. Public collections (`/questions`, `/answers`, `/oneVoiceDeliveries`) never store or expose user emails or real names.
2. **No Self-Assigned Roles**: Users cannot set `role` or `isAdmin` on `/users/{userId}`. Moderator/admin privileges are derived solely from `/admins/{uid}` or verified runtime admin email (`harikrishnareddy2801@gmail.com` with `email_verified == true`). Only existing admins can manage `/admins/{uid}`.
3. **Referential & Master Gate Integrity**:
   - An `/answers/{answerId}` document cannot be created unless its referenced `/questions/{questionId}` exists, is in `open` or `answered` status, and `questionAuthorId` matches the parent question's `authorId`.
   - A notification under `/users/{userId}/notifications/{notificationId}` created by another user must reference an existing `/questions/{relatedQuestionId}` whose `authorId == userId`.
   - A `/oneVoiceDeliveries/{deliveryId}` cannot be created without a corresponding `/questions/{questionId}` existing in the same batch (`existsAfter`).
4. **Immutable Ownership & Temporal Integrity**:
   - `authorId`, `userId`, `reporterId`, `askerId`, and `createdAt` are immutable after creation.
   - `createdAt` must equal `request.time` on creation; `updatedAt` must equal `request.time` on creation and every update.
5. **Terminal State Locking**:
   - Deleted/hidden questions (`status in ['deleted', 'hidden']`) and closed One Voice deliveries (`status == 'closed'`) cannot be updated by regular users; only verified admins can intervene.
6. **Strict Schema & Size Bounds (Anti-Update-Gap & Denial-of-Wallet Defense)**:
   - All document IDs match `^[a-zA-Z0-9_\-]+$` with length `1..128`.
   - Every string and array enforces explicit `.size()` bounds matching `firebase-blueprint.json`.
   - Every `create` enforces `keys().hasAll(...) && keys().hasOnly(...)`; every `update` uses action-specific `diff(existing()).affectedKeys().hasOnly(...)` wrapped by `isValid[Entity](incoming())`.
7. **Secure List Queries**:
   - Public `questions` and `answers` list queries require `resource.data.status` to be non-hidden/non-deleted (unless owner or admin).
   - User-owned subcollections (`drafts`, `savedQuestions`, `savedAnswers`, `collections`, `reactions`, `notifications`) enforce `isOwner(userId)` on both `get` and `list`.
   - `reports` and `oneVoiceDeliveries` enforce `resource.data` ownership/waiting-status checks inside `allow list`.

---

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection on User Profile Create**: `{ id: uid, ..., isAdmin: true, role: 'admin' }` -> Denied by `hasOnly` on `UserProfile`.
2. **Email Spoofing Admin Bypass**: Token with `email: 'harikrishnareddy2801@gmail.com'` and `email_verified: false` reading `/reports` or `/users/other` -> Denied because `isAdmin()` requires `email_verified == true`.
3. **Cross-User PII Read**: Authenticated non-owner reads `/users/{otherUid}` -> Denied (`isOwner(userId) || isAdmin()`).
4. **Identity Spoofing on Question Create**: User A posts `/questions/{id}` with `authorId: userB` -> Denied (`incoming().authorId == request.auth.uid`).
5. **Orphan Answer Creation**: Creating `/answers/{id}` pointing to nonexistent `questionId: 'nonexistent_q'` -> Denied (`exists` parent question check).
6. **Question Author Spoofing on Answer**: Creating `/answers/{id}` with `questionAuthorId` not matching the parent question's `authorId` -> Denied (`get(parent).data.authorId == incoming().questionAuthorId`).
7. **Update-Gap / Value Poisoning on Question Update**: Owner updates `/questions/{id}` with `title` > 220 chars or mutates `authorId` / `createdAt` -> Denied by `isValidQuestion(incoming())`, immutability, and `affectedKeys().hasOnly(...)`.
8. **Terminal State Bypass**: Responder updates `/oneVoiceDeliveries/{id}` after `status == 'closed'` -> Denied by terminal state lock.
9. **Path ID Poisoning**: Creating `/questions/{badId}` where `badId` is a 300-char string or contains spaces/dots -> Denied by `isValidId()`.
10. **Denial-of-Wallet Array Explosion**: Creating `/questions/{id}` with 20 tags or `/users/{uid}/collections/{id}` with 200 `answerIds` -> Denied by `.size()` array guards.
11. **Backdated Timestamp Spoofing**: Creating `/questions/{id}` with `createdAt: Timestamp(2020-01-01)` -> Denied (`incoming().createdAt == request.time`).
12. **Blanket List Scraping of Hidden Content / Other Users' Reports**: Non-admin listing `/reports` without `where('reporterId', '==', uid)` or listing `hidden` questions -> Denied by `allow list` `resource.data` enforcement.
