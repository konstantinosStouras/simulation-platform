# Cross-browser participant recovery

The receiving app restores identity before reading or writing gameplay. `resume.js` supplies `SimpResume.token({simulation,project,session})` to an approved platform launch. Sign the receiving app's isolated Firebase Auth instance in with the returned custom token; keep instructor Auth separate.

## Server contract

`tools/participant-resume-server.cjs` is the shared server factory. Copy it into the receiving project's functions source and provide a session-scoped resolver. Existing adapters live in the PortfolioFit, Answer Arena, Ideation and Sustainable Supply Chains source repositories. Deploy a v2 callable named `resumePlatformParticipant` in europe-west1 with public HTTP invocation; the handler itself requires a verified platform ID token, the student's own canonical registration, and the matching instructor approval. It reads platform data with that student's token, so no cross-project service-account data access is needed.

The runtime may sign custom tokens for its own project only. Grant its service account Token Creator on that same service-account resource, not on the project or another project's service accounts. Do not expose private signing keys.

The resolver must resolve exactly one actual class, return its participant collection, restrict candidates to that class, and identify closed sessions. Recover one matching legacy account using the normalized email/student-ID pair. Never accept a browser handoff as ownership proof. Preserve the existing UID, gameplay, groups and experiment assignment. Ambiguous or conflicting records stop for instructor review. Real-email accounts and instructor accounts cannot be claimed by the anonymous recovery path.

`platformResumeAccounts` and `platformResumeOwners` are server-only collections; leave client access denied. Bind the canonical platform registration to the receiving UID. A newly generated deterministic UID is permitted only when no saved attempt matches. Existing accounts can be authenticated for review after closure; the receiving app must prevent new play in closed sessions.

## Progress contract

Recovering an account does not save browser-only drafts. The receiving app must load an authoritative checkpoint before play, preserve item order/treatment, and persist changes. Store complex nested board structures as JSON when Firestore cannot encode nested arrays. Commit each submitted answer/round and its progress pointer atomically. Use unique or deterministic response IDs, acknowledge retries idempotently, and reject outdated browser checkpoints. Do not reset progress after a failed read.

PortfolioFit saves the main puzzle board, placements, notes, active timer and completed-round summaries. Answer Arena saves session-specific order, flips, treatment, index, preference draft and spending, with atomic answer/checkpoint commits. Problem Solving stores private canonical progress in the platform project and immutable response/profile pairs. Sustainable Supply Chains resumes its existing firm, decisions and asynchronous game instance by preserving UID. Fast Fashion continues to use its verified account login. Search uses its dedicated verified recovery implementation.

## Verification

Run `node tools/participant-resume-guard.cjs` for approval, ownership, ambiguity, legacy preservation and concurrent-login regressions. Also test the actual receiving UI with separate browser contexts, confirmed saved gameplay, current rules, failed saves, foreign-user denial, instructor isolation and matching exports. New integrations require their own tests; adding a catalog entry alone does not provide account recovery.

Never merge ambiguous research attempts or discard original gameplay automatically. Work that was never stored in the cloud cannot be recovered from a different browser. Newsvendor and Trust the AI? are outside this recovery integration at the owner's request.
