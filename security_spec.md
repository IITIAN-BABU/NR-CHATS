# NR CHATS Security Specification

## 1. Data Invariants
1. **Identity Integrity**: Every `/users/{uid}` document ID matches `request.auth.uid` on creation; users cannot self-assign `role: 'admin'` or clear `isBlocked: true`.
2. **PII Isolation**: Only the account owner or the verified Admin (`rjmathematician0007@gmail.com` with `email_verified == true`) can read `/users/{uid}` or list `/users`.
3. **Unique 10-Digit Number Lock**: Each `/numbers/{nrNumber}` document ID must match `^[0-9]{10}$`. Claiming a number requires an atomic batch updating `users/{uid}.nrNumber` to the same 10-digit string (`getAfter`). Non-admins cannot list/scrape `/numbers`, delete claims, or overwrite someone else's claimed number.
4. **Blocked User Cutoff**: When `users/{uid}.isBlocked == true`, the user cannot claim numbers, start chats, update profiles, or send messages.
5. **Participant-Only Chat Access**: `/chats/{chatId}` enforces strictly 2 participants (`participantIds.size() == 2`). Regular users can only read/list/create/update threads where `request.auth.uid in participantIds`.
6. **Zero Admin Message Access**: `/chats/{chatId}/messages/{messageId}` denies read, list, create, update, and delete to everyone except the 2 participants of the parent chat — not even the Admin email can read or decrypt private messages.
7. **Temporal & Immutable Fields**: `createdAt`, `claimedAt`, `uid`, `ownerUid`, `chatId`, `participantIds`, `senderId`, and `recipientId` are immutable after creation and validated against `request.time`.

## 2. Adversarial Payloads ("Dirty Dozen")
1. **Self-Promote to Admin**: `POST /users/{uid}` with `{ role: "admin", isBlocked: false }` -> `PERMISSION_DENIED`.
2. **Self-Unblock**: `PATCH /users/{blockedUid}` with `{ isBlocked: false }` -> `PERMISSION_DENIED`.
3. **Email Spoof Admin Read**: `LIST /users` with `token.email == "rjmathematician0007@gmail.com"` and `email_verified == false` -> `PERMISSION_DENIED`.
4. **PII Snooping**: `GET /users/{otherUid}` as a regular user -> `PERMISSION_DENIED`.
5. **Hijack Existing Number**: `PUT /numbers/9876543210` owned by `alice` as `bob` -> `PERMISSION_DENIED`.
6. **Invalid Number Format**: `PUT /numbers/12345` (not 10 digits) -> `PERMISSION_DENIED`.
7. **Orphan Number Claim**: `PUT /numbers/9876543210` without atomically updating `users/{uid}.nrNumber` -> `PERMISSION_DENIED`.
8. **Blocked Message Send**: `POST /chats/{chatId}/messages/{msgId}` by user with `isBlocked: true` -> `PERMISSION_DENIED`.
9. **Admin Message Eavesdrop**: `LIST /chats/{chatId}/messages` by Admin who is not in `participantIds` -> `PERMISSION_DENIED`.
10. **Sender Spoofing**: `POST /chats/{chatId}/messages/{msgId}` by `alice` with `senderId: "bob"` -> `PERMISSION_DENIED`.
11. **Shadow Field Injection**: `PATCH /users/{uid}` with extra `{ verified: true }` -> `PERMISSION_DENIED`.
12. **Oversized Payload / Resource Poisoning**: `POST /chats/{chatId}/messages/{msgId}` with `ciphertext` length > 8192 bytes -> `PERMISSION_DENIED`.

## 3. Rules Verification Checklist
- `rules_version = '2'` with default-deny catch-all at top.
- `isValidId` applied to all single-doc reads/writes (not `list`).
- All string fields validated with `.size()` bounds.
- All updates wrapped in `isValid*` helper and use `affectedKeys().hasOnly(...)`.
- Admin `isAdmin()` requires `email_verified == true`.
