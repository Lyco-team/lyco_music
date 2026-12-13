import { describe, expect, it } from 'vitest'
import {
  ACTIVE_LIBRARY_STORAGE_KEY,
  WEB_ACCOUNT_LIBRARY_PREFIX,
  WEB_ACCOUNT_OWNER_KEY,
  WEB_GUEST_LIBRARY_KEY,
  isSyntheticListenerNick,
  reconcileWebAccountScope,
  resolveWebDisplayName,
  type StorageLike,
} from '../apps/desktop/src/lib/web-account-isolation'

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem(k: string) { return map.has(k) ? map.get(k)! : null },
    setItem(k: string, v: string) { map.set(k, v) },
    removeItem(k: string) { map.delete(k) },
    dump() { return Object.fromEntries(map.entries()) },
  }
}

describe('P0 web account identity & isolation', () => {
  it('detects synthetic listener fallback nicks and prioritizes trusted usernames', () => {
    const subject = 'a3e75c99-0000-4000-8000-111111111111'
    expect(isSyntheticListenerNick('听众a3e75c', subject)).toBe(true)
    expect(isSyntheticListenerNick('听众647138')).toBe(true)
    expect(isSyntheticListenerNick('lilyco42ovo', subject)).toBe(false)

    // Verified membership username overrides synthetic /api/me nick
    expect(resolveWebDisplayName({
      membershipUsername: 'member_real',
      meNick: '听众a3e75c',
      subject,
    })).toEqual({ username: 'member_real', isFallback: false })

    // Verified /api/me username works before /api/membership arrives
    expect(resolveWebDisplayName({
      meUsername: 'member_real',
      meNick: '听众a3e75c',
      subject,
    })).toEqual({ username: 'member_real', isFallback: false })

    // Unlinked Lilyco user without custom nick gets clean fallback, never 听众xxxxxx
    expect(resolveWebDisplayName({
      meNick: '听众a3e75c',
      subject,
    })).toEqual({ username: 'Lilyco 账号', isFallback: true })

    // Explicit custom nick is respected when not synthetic
    expect(resolveWebDisplayName({
      customNick: '夜航船',
      meNick: '听众a3e75c',
      subject,
    })).toEqual({ username: '夜航船', isFallback: false })
  })

  it('preserves playlists on upgrade and refresh for the same account', () => {
    const libA = JSON.stringify({ playlists: [{ id: 'p1', name: 'A 的歌单', items: [] }] })
    const store = memoryStorage({ [ACTIVE_LIBRARY_STORAGE_KEY]: libA })
    const subjectA = 'a3e75c00-1111-4222-8333-444455556666'

    // First restore after upgrade adopts existing local playlists without loss
    const first = reconcileWebAccountScope(subjectA, store)
    expect(first.changed).toBe(true)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBe(libA)
    expect(store.getItem(WEB_ACCOUNT_OWNER_KEY)).toBe(subjectA)

    // Subsequent page refresh keeps playlists untouched and reports changed=false
    const refresh = reconcileWebAccountScope(subjectA, store)
    expect(refresh.changed).toBe(false)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBe(libA)
  })

  it('isolates playlists on logout and account switching, and restores A on re-login', () => {
    const libA = JSON.stringify({ playlists: [{ id: 'pA', name: 'A 专属歌单', items: [] }] })
    const libB = JSON.stringify({ playlists: [{ id: 'pB', name: 'B 专属歌单', items: [] }] })
    const store = memoryStorage({
      [ACTIVE_LIBRARY_STORAGE_KEY]: libA,
      [WEB_ACCOUNT_OWNER_KEY]: 'sub-a',
      'lxmn.account.profile.v1': '{"username":"stale"}',
    })

    // 1. A logs out -> A archived, active slot clean (isolated from guest), desktop cache cleared
    const out = reconcileWebAccountScope(null, store)
    expect(out.changed).toBe(true)
    expect(store.getItem(WEB_ACCOUNT_LIBRARY_PREFIX + 'sub-a')).toBe(libA)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBeNull()
    expect(store.getItem(WEB_ACCOUNT_OWNER_KEY)).toBeNull()
    expect(store.getItem('lxmn.account.profile.v1')).toBeNull()

    // 2. B logs in -> B gets clean slate (NOT A's playlists)
    const loginB = reconcileWebAccountScope('sub-b', store)
    expect(loginB.changed).toBe(true)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBeNull()

    // B creates playlists
    store.setItem(ACTIVE_LIBRARY_STORAGE_KEY, libB)

    // 3. Direct cookie switch B -> A (even without explicit logout) isolates B and restores A!
    const switchToA = reconcileWebAccountScope('sub-a', store)
    expect(switchToA.changed).toBe(true)
    expect(store.getItem(WEB_ACCOUNT_LIBRARY_PREFIX + 'sub-b')).toBe(libB)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBe(libA)

    // 4. Switching back to B restores B's playlists, preserving both accounts independently
    const switchToB = reconcileWebAccountScope('sub-b', store)
    expect(switchToB.changed).toBe(true)
    expect(store.getItem(ACTIVE_LIBRARY_STORAGE_KEY)).toBe(libB)
    expect(store.getItem(WEB_GUEST_LIBRARY_KEY)).toBeNull()
  })
})
