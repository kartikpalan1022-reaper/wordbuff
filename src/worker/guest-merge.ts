// A guest who signs in with Freebuff keeps what they played as a guest. Each day the account
// has not finished moves over from the guest; a day both finished keeps whichever finished
// first (the first completed attempt is the one that counts). Then the account's stats and
// streaks are worked out again and the guest is retired, so nothing can be moved twice or into
// a second account.

import { refreshStats } from './store'

export async function mergeGuestIntoAccount(
  db: D1Database,
  guestId: string,
  accountId: string,
  nowMs: number,
): Promise<{ merged: boolean; days: number }> {
  if (!guestId.startsWith('guest:') || !accountId.startsWith('fb:')) return { merged: false, days: 0 }
  const prior = await db
    .prepare('SELECT account_id FROM guest_merges WHERE guest_id = ?')
    .bind(guestId)
    .first<{ account_id: string }>()
  if (prior) return { merged: false, days: 0 }

  const moving = await db
    .prepare(
      'SELECT COUNT(*) AS n FROM results g LEFT JOIN results a ON a.player_id = ? AND a.day = g.day WHERE g.player_id = ? AND (a.day IS NULL OR g.finished_at < a.finished_at)',
    )
    .bind(accountId, guestId)
    .first<{ n: number }>()

  await db.batch([
    // Days the guest finished first (or the account never finished): the account's copy goes.
    db
      .prepare(
        'DELETE FROM progress WHERE player_id = ?1 AND day IN (SELECT g.day FROM results g LEFT JOIN results a ON a.player_id = ?1 AND a.day = g.day WHERE g.player_id = ?2 AND (a.day IS NULL OR g.finished_at < a.finished_at))',
      )
      .bind(accountId, guestId),
    db
      .prepare(
        'DELETE FROM results WHERE player_id = ?1 AND day IN (SELECT g.day FROM results g JOIN results a ON a.player_id = ?1 AND a.day = g.day WHERE g.player_id = ?2 AND g.finished_at < a.finished_at)',
      )
      .bind(accountId, guestId),
    // Then the guest's days move wherever the account has nothing left.
    db
      .prepare('UPDATE results SET player_id = ?1 WHERE player_id = ?2 AND day NOT IN (SELECT day FROM results WHERE player_id = ?1)')
      .bind(accountId, guestId),
    db
      .prepare('UPDATE progress SET player_id = ?1 WHERE player_id = ?2 AND day NOT IN (SELECT day FROM progress WHERE player_id = ?1)')
      .bind(accountId, guestId),
    db.prepare('DELETE FROM results WHERE player_id = ?').bind(guestId),
    db.prepare('DELETE FROM progress WHERE player_id = ?').bind(guestId),
    db.prepare('DELETE FROM players WHERE player_id = ?').bind(guestId),
    // Retire the guest: its sessions end, so its days cannot be moved again.
    db.prepare('DELETE FROM fb_game_sessions WHERE player_id = ?').bind(guestId),
    db
      .prepare('INSERT INTO guest_merges (guest_id, account_id, merged_at) VALUES (?, ?, ?) ON CONFLICT(guest_id) DO NOTHING')
      .bind(guestId, accountId, nowMs),
  ])
  await refreshStats(db, accountId, nowMs)
  return { merged: true, days: moving?.n ?? 0 }
}
