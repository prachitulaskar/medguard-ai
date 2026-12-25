# MedGuard AI — Firestore Security Specification (Phase 0)

## 1. Master Source of Truth & Data Invariants
- **Master Entity:** `/users/{userId}` owns all user-scoped data.
- **Invariant 1 (Strict PII Isolation):** Only the owning authenticated user (`request.auth.uid == userId`) can `get` their `/users/{userId}` document. Collection-level `list` on `/users` is permanently denied (`false`).
- **Invariant 2 (Verified Writes Only):** All `create`, `update`, and `delete` operations require `request.auth.token.email_verified == true`.
- **Invariant 3 (Master Gate on Subcollection):** `/users/{userId}/analyses/{analysisId}` documents can only be created or updated when the parent `/users/{userId}` document exists and belongs to `request.auth.uid`.
- **Invariant 4 (Immutable Ownership & Temporal Integrity):** `uid`, `userId`, `analysisId`, and `createdAt` cannot change after creation. `createdAt` (on create) and `updatedAt` (on create/update) must equal `request.time`.
- **Invariant 5 (No Shadow Fields / Bounded Payloads):** Every write validates exact required/allowed keys, types, numeric ranges, array bounds (`medicineNames.size() <= 40`), string length caps, and ID regex (`^[a-zA-Z0-9_\-]+$`).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Cross-User Profile Read:** User B attempts `get /users/{userA}` -> DENIED (`isOwner`).
2. **User Enumeration Scrape:** Authenticated user attempts `list /users` -> DENIED (`allow list: if false`).
3. **Unverified Profile Write:** Unverified user (`email_verified: false`) attempts `create /users/{self}` -> DENIED (`isVerifiedOwner`).
4. **UID Spoofing on Create:** User A attempts `create /users/{userA}` with `uid: "userB"` -> DENIED (`data.uid == userId`).
5. **Shadow Field Injection:** User A attempts `create /users/{userA}` with extra field `isAdmin: true` -> DENIED (`keys().hasOnly(...)`).
6. **Email Spoofing:** User A attempts `create /users/{userA}` with `email: "victim@example.com"` when `request.auth.token.email` differs -> DENIED (`emailMatchesAuth`).
7. **Timestamp Forgery:** User A attempts `update /users/{userA}` with client-supplied past `updatedAt` -> DENIED (`incoming().updatedAt == request.time`).
8. **Immutable `createdAt` Tampering:** User A attempts `update /users/{userA}` changing `createdAt` -> DENIED (`incoming().createdAt == existing().createdAt`).
9. **ID Poisoning:** User A attempts `create /users/{userA}/analyses/{150-char-invalid-id$!}` -> DENIED (`isValidId(analysisId)`).
10. **Orphaned Analysis Write:** User A attempts `create /users/{userA}/analyses/a1` before `/users/{userA}` exists -> DENIED (`parentUserExists(userId)`).
11. **Value Poisoning on Allowed Update Key:** User A attempts `update /users/{userA}` setting `age: 999` or `fullName: 12345` -> DENIED (`isValidUserProfile(incoming(), userId)`).
12. **Cross-Tenant Analysis List / Unbounded Array:** User B attempts `list /users/{userA}/analyses`, or User A attempts `create` with `medicineNames` containing 100 entries -> DENIED (`resource.data.userId == request.auth.uid` and `size() <= 40`).
