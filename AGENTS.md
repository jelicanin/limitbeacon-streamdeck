# LimitBeacon

## Scope and approval

- Confirm the checkout and branch for `jelicanin/limitbeacon-streamdeck`. Preserve unrelated work. Keep private plans and verification records in the ignored `.local/` directory.
- Present a concrete plan before editing. A direct request for local changes authorizes local preparation only. Otherwise obtain approval first.
- Show the diff and local results before requesting publication approval. Commit, push, PR creation, merge, tag creation, tag push, GitHub Release publication and Marketplace submission each require explicit approval. One approval can cover multiple named operations. Never post comments or other external messages without authorization.

## Making changes

- For quota selection or display states, read the [glossary](GLOSSARY.md). An explicit selection must never silently switch groups or windows. A missing reading and 0% remaining have different meanings.
- For Codex data, caching, logging or inspector messages, follow [Privacy](PRIVACY.md). Use synthetic fixtures. Account identifiers stay in memory and out of logs, displays and inspector messages.
- Use Node.js 24 and the committed lockfile. Choose a [focused test](CONTRIBUTING.md#run-a-focused-check) that observes the result through the caller's interface. Run `npm run check` on macOS and Windows or `npm run check:portable` on Linux. Apply the relevant global security checks before Git operations.
- Report automated checks, previews, live Codex checks and physical device acceptance separately. A Neo preview cannot establish hardware acceptance.
- Use English for checked-in documentation, comments and release notes. Write Croatian, Serbian and Bosnian replies in Latin script unless Cyrillic is requested.

## Distribution

- Before packaging, releasing or handling a Marketplace update, confirm the version and channel and follow [RELEASING.md](RELEASING.md) through its evidence checklist. Report each stage separately with dated evidence. For missing approvals, finish authorized work and present the exact version, commit, assets and outstanding action.
- Reconcile any reported Marketplace upload or publication with that version's GitHub tag, Release and installer. Report gaps and request missing authorization. Preserve tags, published bytes and actual dates. Changed code requires a new version.
- Keep submission status private unless explicitly requested. Promo images must show one quota window, one percentage and one indicator per key. Label mockups and obtain visual approval before publication.
