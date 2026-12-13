# Playability, Preview UX & Cross-Device Synced Comments

## Goal
1. Eliminate false-positive `"只拿到试听片段"` errors when an upstream source returns a placeholder or copyright block (e.g. Kuwo `588957081.mp3` for `Michita - Cry For Me (feat. Ami)`).
2. Prevent cross-version / cross-song mismatches (串歌) during fallback matching, restore NetEase (`wy`) search on Web via `cloudsearch/pc` fallback, short-circuit Kugou rate limits, and allow member script subscriptions to fetch through platform HTTP (`/api/px`).
3. Keep legitimate platform-authorized preview clips playable on-demand with a clear `试听` badge instead of terminating playback, without ever bypassing platform licensing.
4. Provide cross-device synced in-site song comments bound to canonical `<source>:<id>` track keys, enforced Lilyco login authentication, and two-layer deduplication.

## Design & Why
- **Anti-mismatch (`packages/core/src/fallback.ts`)**: `extractVariantTags()` compares DJ/remix/speed/live/instrumental/cover/clip qualifiers, `durationCompatible()` enforces duration tolerance (`max(30s, 20%)`), and `artistAliases()` supports parenthetical artist aliases (`Michita (ミチタ)`).
- **Honest preview vs. failure classification (`packages/core/src/fallback.ts`, `apps/desktop/src/lib/player.ts`, `play-error.ts`)**: `ResolveOptions.excludeReason` separates `'trial'` from `'failed'`. Resolve-stage deterministic failures stop immediately instead of repeating 4x. Legitimate previews (`MusicUrlInfo.isPreview` or `<audio>` `isTrialClip`) search other authorized sources for a full version first; if none exists, the legitimate preview stays playable and is badged `试听` in `PlayBar.vue` and `Player.vue`.
- **Cross-device synced comments (`packages/core/src/comment-track-id.ts`, `apps/desktop/src/lib/site-comments.ts`, `lyco-music-live/src/site-comments.js`)**:
  - Canonical key `<source>:<id>` isolates same-name tracks (e.g. `kw:396482335` vs `kw:78361308` vs `wy:1805304924`) and rejects `local:` files.
  - `POST/DELETE /api/comments` require verified Lilyco session cookies (`resourceUser`) plus same-origin CSRF validation.
  - `TrackDO` SQLite upgrades safely in-place (`client_id`, `body_hash`) with unique `(uid, client_id)` index and 120s normalized-content burst deduplication, plus `after=<id>` incremental sync.
