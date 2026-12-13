# Multi-Source Playback, Anti-Mismatch & Source Selection

## Goal
1. Move beyond bare copyright errors by providing compliant multi-source playback across NetEase (`wy`), Kuwo (`kw`), Kugou (`kg`), Migu (`mg`), Audius public open catalog (`au`), and Apple iTunes official 30s previews (`it`), plus official LX Music custom source script compatibility.
2. Support both automatic fallback and manual source selection while transparently displaying the actual playback source and per-source failure diagnostics.
3. Enforce strict anti-mismatch rules (artist aliases, NFKC/Traditional-to-Simplified/Japanese Kanji folding, `featuring`/`ft.` stripping, variant tags, duration tolerance, album tie-break) so remixes, speed edits, covers, placeholders, or 30s previews are never disguised as full originals.
4. Fix the stale `playingItem` replay race in `player.ts` and Cloudflare overseas geo-blocking on free NetEase tracks via same-origin `/api/play`.

## Design & Why
- **Strict Compliance**: Zero VIP/paywall/DRM bypass (no car/OEM APK spoofing on Kuwo, no unreviewed third-party SVIP proxies, no auto-execution of unreviewed remote scripts, no credential leakage).
- **Compliant Source Improvements**:
  - `wy` (Web): falls back to same-origin `/api/play?key=wy:<id>` (Worker domestic resolver calling official `music.163.com/song/media/outer/url`) when Cloudflare overseas edge returns `code: 404` on free domestic tracks.
  - `kw`: uses official plain `mobi.kuwo.cn/mobi.s?f=web` (320k -> 128k) with strict `rid`/`type`/`bitrate`/`duration` placeholder guards before falling back to `antiserver.kuwo.cn`.
  - `mg`: adds `toneFlag` quality downgrade chain (`ZQ24 -> SQ -> HQ -> PQ -> LQ`).
  - `kg`: adds artist alias folding in `findFreeVersions` and a 15s rate-limit cooldown guard when `errcode: 1002` is returned.
  - `au` (Audius): publicly licensed, zero-auth, CORS-enabled artist full streams (skips `is_stream_gated` / non-streamable tracks).
  - `it` (Apple iTunes Official Preview): publicly licensed, zero-auth, CORS-enabled 30s official master previews; ALWAYS marked `isPreview: true` and tried only after all full-track sources fail.
- **Anti-Mismatch & Diagnostics (`packages/core/src/fallback.ts`)**:
  - `foldCjk()` unifies NFKC, Traditional -> Simplified, and Japanese Kanji variants (`久石譲` = `久石让`, `たぶん` = `たぶん`).
  - `normTitle()` strips `feat.` / `featuring` / `ft.` before removing spaces (`CRY FOR ME featuring AMI` = `Cry For Me (feat. Ami)`).
  - `FallbackOutcome.attempts` and `FallbackError.attempts` record every source's exact status and failure reason.
- **Stale-Track Fix & Manual Source UI (`apps/desktop/src/lib/player.ts`, `PlayBar.vue`, `Player.vue`)**:
  - Monotonic `playToken` discards out-of-order async resolves; `play()` clears `playingItem` immediately; `retry()` always retries `current.value`.
  - `player.selectSource(target)` unifies manual source switching (`allowCrossSource: false`) and returning to `auto` fallback.
  - Both `PlayBar.vue` and `Player.vue` display the actual playback source (`data-actual-source`) and provide a responsive, mobile-safe source switcher panel showing live per-source diagnostics.
