# Simulation Platform — stouras.com/simulation

Students register once, receive instructor approval, and launch the selected class simulations. A platform launch carries a snapshot of the complete registration into the simulation. The simulation saves that snapshot alongside its own participant, response, or firm membership record; gameplay remains in that simulation’s backend.

The platform uses vanilla HTML/CSS/JavaScript with no build step. Its production Firebase project is `simulation-platform-233cf`. The website publishes this independent source repository at `/simulation/`.

## Registration and launch contract

The registration contains 12 fields: `name`, `email`, `studentId`, `age`, `gender`, `nationality`, `country`, `levelOfStudy`, `workExperience`, `occupation`, `industry`, and `englishFluency`, plus registration creation/update timestamps. `answers.js` supplies and normalizes dropdown values so translated page labels cannot change the saved answers.

All required platform fields must be complete before launching. The instructor’s approval is separate from the profile and is stored against the normalized email/student-ID pair. The same pair can recover a registration on another device without another approval. Firestore verifies both supplied identity fields before returning the private recovery record; knowledge of an email or its hash alone is insufficient.

Each same-origin launch gets an opaque `simpLaunch` token and its own immutable local snapshot. `prefill.js` exposes `simpReadHandoff(expectedSimulation)` to the consuming application. This prevents a second launch from replacing the first tab’s registration. The legacy handoff slot remains for compatibility; new integrations must use the shared reader and load it before consuming the handoff.

A snapshot includes the simulation key, session, launch ID, platform UID, and full registration. It is not a grant of instructor privileges. Each simulation retains its own authentication, access rules, and gameplay storage. Simulation-specific questions that cannot be answered from the platform may still be shown.

A completed game calls `simpMarkCompleted()` only after its required data has been saved. The platform tracks completion by simulation and session. A new pinned session unlocks a new class run. A completion from an old tab cannot be assigned to a different student who subsequently logged into the platform on the shared computer.

## Connected simulations

| Simulation | Saved registration and gameplay relationship | Instructor access |
|---|---|---|
| Ideation Challenge | Full `platform` snapshot on the session participant, with mapped registration answers in `demographics`; ideas, votes and survey remain linked to that participant | Session participant export includes the platform fields |
| PortfolioFit | Full `platform` snapshot on the participant before training, including when the registration page is disabled; rounds/events/survey use the same participant UID | Participants export includes `platform_*` columns |
| Answer Arena | Full `platform` snapshot on the participant even if the intake asks fewer questions; responses and surveys use the participant UID | Participants export includes `platform_*` columns |
| Search for Knowledge | Full profile on the participant and run summary, plus registration events; gameplay is scoped by run and participant code | Run export includes `platform_*` fields; completion verification can match student ID or email |
| Problem Solving | Private `problemSolvingProfiles/{submissionId}` record paired with the exact public gameplay response ID | **Download CSV with registration** requires instructor authentication and joins the profile to its response; public reports and ordinary CSV remain anonymous |
| Sustainable Supply Chains | Private participant registration under the session, linked to the participant’s firm | Data view plus **Participants** and **ParticipantRounds** exports link full registration to firm results |
| Fast Fashion Ops | Full platform registration is attached to the authenticated participant and session records | Its own instructor admin and exports join registration to play data |
| Newsvendor | External origin; launch and optional class code are supported | The external application is administered separately; no automatic profile transfer |
| Trust the AI? | No data backend or participant logging | No registration/gameplay export is implemented |

Newsvendor and Trust the AI? do **not** satisfy automatic full-profile persistence. The platform does not claim that they do. Adding them requires a supported receiving integration and, for Trust the AI?, a data backend.

PortfolioFit, Answer Arena, and Search isolate their Firebase authentication by the normalized participant identity and class session. Reopening the same participant/session in the same browser resumes its account; another student or session cannot silently reuse it. Search also refuses to take over a code claimed by another browser. The instructor must release that code when such a transfer is intended.

## Instructor workflow

Use **Add simulation** in the admin panel to add another student URL, admin URL, stable key, and session-code convention. New entries start inactive. **Apply to list** stages a change; **Save** publishes it to students through the existing configuration. Added simulations can be edited or removed without changing the source code. Removing a listing leaves registrations and gameplay untouched. Custom session codes retain their exact case.

A link alone does not save registration data in another application. For a simulation hosted on this website, install the shared SDK and attach the complete snapshot to its existing authenticated participant. The [integration guide](integration-guide.html), [developer notes](INTEGRATION.md), and tested [Firestore attachment adapter](integration-firestore.js) provide the reusable contract. The adapter preserves existing results, checks the participant owner, and refuses conflicting identities. Other databases can save the same snapshot with equivalent ownership and transaction checks. Keep incomplete integrations inactive until a real round and export have been verified.

External sites can be added as launch links. They require a separate receiving integration to accept private profiles; the platform does not put those profiles in URLs. Newsvendor opens on its existing Firebase site and can receive an optional class code.

1. Open `/simulation/admin/` and sign in.
2. Create/configure class sessions in each simulation’s own admin console.
3. Activate the simulations and pin their session codes on the platform.
4. Invite students to `/simulation/`; approve their registrations when ready.
5. Review the simulation’s own participant records and exports for registration plus gameplay.

The console picker embeds the existing simulation admin pages. Each Firebase-backed simulation uses its own project and instructor account. The credential locker can use the same email/password across projects when those instructor accounts have actually been created; it does not create accounts or share authorization between projects.

Each student has one stable roster record. Exact email/student-ID identities resolve through `simPlatformStudentIdentities`; authenticated browser sessions bind through `simPlatformStudentSessions`. Returning logins update that record instead of creating another roster row. Existing sessions can follow a consolidation redirect without changing the authentication UID used by an already-open simulation.

When one student ID appears with conflicting nonempty emails, the registrations remain separate unless those aliases have been explicitly reviewed and consolidated. Admin approval and completion changes cover all recorded aliases of a consolidated student. Ambiguous completion matches are reported without assigning a completion or suggesting that either identity be deleted.

**Verify from…** currently has adapters for Ideation Challenge, PortfolioFit, Answer Arena, and Search. Verification reads the simulations and updates only platform completion markers. It does not rewrite simulation registrations or results. Problem Solving has private matched registration exports but no platform verification adapter yet. Sustainable Supply Chains remains rejoinable during ongoing team play and is not subject to a play-once completion gate.

Normal profile editing affects the platform and future launch snapshots. Deleting a platform registration preserves existing simulation records. **Update data**, or **Update data for all users**, is the explicit action that copies corrected profile fields into safely matched completed records in the four simulations with update adapters. It preserves gameplay, scores, surveys, and completion timestamps. Conflicting matches are skipped and reported. Historical identity metadata supports matching corrected IDs/emails.

### Clearing the student roster safely

Use a row's **Delete** button for one student, or **Delete all students** for the whole roster. With column filters active, the bulk action is labelled **Delete shown students** and applies only to those rows. Bulk removal requires a confirmation and typing `DELETE`. Repeated login records grouped under the selected identity are included.

Removal affects only platform registrations, matching recovery records and platform approval. Existing simulation profiles, answers, scores, surveys and other gameplay remain unchanged, including Problem Solving records stored in the same Firebase project. It does not call the simulation update or deletion adapters. Removed students must register again and obtain approval before launching from the platform.

Before removing each registration, the same Firestore transaction saves the exact source registration, its matching recovery copy and original approval in `simPlatformDeletedStudents/{uniqueId}`, with removal time and administrator UID. These safety copies include all stored fields and completion history, even for inactive simulations. Only the administrator can read or create them; client updates and deletion are denied. A failed archive write prevents removal of that registration. Restoration is a maintenance operation; there is no restore button in the roster. A retry of an already removed registration does not replace its original backup.

This safety copy matters for older data: preserving simulation records cannot add demographics that those simulations never received. The existing CSV export is useful for review but is not a full backup of duplicate registrations or completion metadata. The private safety copy retains that source material. A shared email with a different student ID does not authorize removal of the other identity's recovery record.

Large removals commit per registration, so a connection or permission failure can leave some rows in place. The panel waits for all attempts, removes only confirmed successes, and reports the failed count. Remaining rows can be retried. Deploy the archive Firestore rules **before** publishing this client; if they are missing, deletion fails safely without removing the registration.

## Files

| File | Purpose |
|---|---|
| `index.html` | Student registration, recovery, approval waiting state and launch cards |
| `platform.js` | Profiles, configuration, launch snapshots, completion and Firebase access |
| `prefill.js` | Shared handoff reader, legacy form prefill and completion callback |
| `catalog.js` | Simulation launch/admin URLs and completion adapters |
| `answers.js` | Canonical registration options and known translation repairs |
| `approvals.js` | Durable approval identity keys and decisions |
| `completions.js` | Safe registration grouping and completion-history merging |
| `admin/admin.js` | Instructor configuration, roster, exports and explicit actions |
| `admin/match.js` | Completion matching and ambiguous/duplicate identity reporting |
| `admin/verify.js` | Read-only simulation completion readers |
| `admin/profile-update.js` | Explicit, profile-only simulation updates |
| `firestore.rules` | Platform access controls and the colocated Problem Solving collections |

The admin uses `.wrap.wide` because its roster needs room for per-simulation columns. The student page uses the narrower `.wrap`.

## Configuration and deployment

`firebase-config.js` currently configures the live Firebase backend. In Firebase mode, configuration and registrations are shared through Firestore. Placeholder credentials switch to LOCAL mode: registrations remain in the browser, configuration comes from `config.json`, and there is no shared instructor roster. LOCAL mode is for previews, not a centrally managed class.

Deploy platform rules to the confirmed project:

```sh
firebase deploy --only firestore:rules --project simulation-platform-233cf
```

`tools/check-project.mjs` rejects another deployment target. These rules also contain Problem Solving’s existing public response contract and its new private profile collection; preserve both when deploying.

Publish the platform’s `main` branch through the website’s **Publish independent projects** workflow. Receiving simulation changes must also be published from their own repositories; updating only this platform cannot make an older simulation save the additional fields. Deploy changed simulation rules before their corresponding clients. Validate the served pages after publication.

For an installation that still predates durable approvals, first preview `node tools/migrate-approvals.cjs --project simulation-platform-233cf`. Applying that migration requires `--apply --backup <private-file-outside-repository>`. It creates missing decisions without modifying registration or simulation data and preserves existing decisions, including revocations. It is not a routine step for an already migrated installation.

### Consolidating old login records

Deploy the current rules and client before running `node tools/consolidate-students.cjs --project simulation-platform-233cf`. The default is a read-only preview. Exact identity matches can be consolidated automatically. `--aliases <private-json-file>` accepts explicitly reviewed groups of `{email, studentId}` pairs; it refuses cross-ID groups or conflicting approval decisions.

Apply a reviewed plan with `--apply --backup <new-private-file-outside-repository>`. Every original roster document is saved in that backup and under the instructor-only `simPlatformStudentArchive/<run>/records` collection. The canonical record keeps the earliest registration date, current merged completion decisions, all historical completion entries with their source UIDs, and every original login UID. Approval and recovery documents are preserved. No simulation database is written.

The migration installs complete canonical records and login routes before conditionally removing duplicates. Version checks stop it if live source data changes. Keep both the backup and its `.result.json` verification snapshot for a reviewed rollback; never restore over newer student activity without reconciling those changes. Already-open legacy platform pages should be refreshed after rollout. Removed record IDs are retired permanently; explicit re-registration receives a fresh ID so old session links cannot expose a replacement profile.

Run `node tools/consolidation-audit.cjs --snapshot <private-snapshot> --aliases <reviewed-aliases> --projected` to rehearse every saved login and completion offline. Omit `--projected` to audit the migration’s `.result.json` snapshot.

## Validation

Self-contained regression checks:

```sh
node tools/approval-guard.cjs
node tools/consolidation-guard.cjs
node tools/recovery-guard.cjs
node tools/profile-isolation-guard.cjs
node tools/deletion-guard.cjs
node tools/deletion-ui-guard.cjs
node tools/completion-guard.mjs
node tools/match-guard.mjs
node tools/identity-collision-guard.cjs
node tools/launch-isolation-guard.cjs
node tools/profile-update-guard.cjs
node tools/bulk-profile-update-guard.cjs
node tools/profile-verification-guard.cjs
node tools/catalog-guard.cjs
node tools/integration-guard.cjs
```

Run `tools/approval-rules-guard.cjs` against a loopback Firestore emulator using project `demo-simulation-approval`. It checks actual backend enforcement, including profile recovery, approval ownership, and Problem Solving’s private profile isolation. The script refuses a non-loopback emulator host and does not use production credentials.

`node tools/deletion-rules-guard.cjs` uses its own `demo-simulation-deletion` emulator project to verify private immutable archives, atomic backup/removal, rollback on archive failure and preservation of colocated simulation profiles/results. It never writes production data.

`tools/approval-browser-server.cjs` provides an emulator-only synthetic instructor/student fixture. `tools/platform-browser-guard.mjs` exercises the browser workflow. Synthetic tests must remain separate from real classroom/research data.

Cross-repository persistence/export checks are `tools/simulation-profile-guard.cjs` (PortfolioFit/Answer Arena), `tools/arena-completion-guard.cjs`, `tools/problem-profile-guard.cjs`, and `tools/ssc-profile-guard.cjs`. They execute receiving source functions using synthetic stores, including rejected writes and idempotent retries. They default to staged source under `.integration-work`; the PortfolioFit/Answer Arena guards also accept `SIM_INTEGRATION_ROOT`. Receiving repositories have their own build and regression checks.

The shared receiver is checked by `tools/integration-guard.cjs` (310 contract checks), `tools/integration-emulator-guard.cjs` (21 real transaction/rules checks on a loopback emulator), and `tools/catalog-browser-guard.mjs` (actual admin-to-student launch, full-profile receipt, completion and listing removal). The emulator fixture uses only `demo-sdk-attachment`; it cannot target production.

Some older guards (`smoke.mjs`, `handoff-guard.mjs`, and related legacy integration checks) still assume the former website monorepo layout. Use a matching fixture layout or the current browser and cross-repository checks; a missing old path is not a passing integration test.
