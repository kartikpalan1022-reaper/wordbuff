// Puzzle numbers. Day 1 is 2026-12-12 and every day starts at 00:00 UTC, so the whole world
// switches together. The Worker's clock decides which day it is; the browser only displays it.

export const DAY_MS = 86_400_000
export const EPOCH_MS = Date.UTC(2026, 11, 12)

/** The puzzle number at this moment (0 or less before day 1). */
export const dayNumber = (nowMs: number) => Math.floor((nowMs - EPOCH_MS) / DAY_MS) + 1

/** When a day's puzzle opens, in epoch milliseconds. */
export const dayStartsAt = (day: number) => EPOCH_MS + (day - 1) * DAY_MS

/** A day's date as YYYY-MM-DD (UTC). */
export const dayDate = (day: number) => new Date(dayStartsAt(day)).toISOString().slice(0, 10)
