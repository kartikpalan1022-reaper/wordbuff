# Wordbuff

A daily five-letter word game. Everyone gets the same hidden word each UTC day and six tries
to find it. Built for Freebuff Community, where signed-in players play under their Freebuff
handle.

## How to play

- Type a real five-letter word and press Enter. Each letter is marked:
  - **◆ Set** (violet, solid diamond): right letter, right spot.
  - **◈ Loose** (apricot, stripes and a dotted diamond): in the word, another spot.
  - **◇ Out** (pale, flat): not in the word.
- A repeated letter is marked loose only as many times as the word still has it unmatched, so
  two Es in a guess against one E in the word give one mark, not two.
- The keyboard shows the best thing known about each letter.
- **Hard mode** (Settings): every revealed hint must be used. Set letters stay in place and
  loose letters appear in each later guess. It is chosen with your first guess of a day.
- A new word at 00:00 UTC, puzzle No. 1 on 2026-12-12. A countdown shows when the next opens.
- After you finish: the answer, today's guess distribution and solve rate, the most popular
  first guesses, your stats and a share card.
- **Boards**: today's board ranks the players who solved on the day by fewest guesses, then
  fastest time (from opening the puzzle to the last guess). The streaks board ranks the longest
  runs of days solved in a row. Your stats (played, solved, streak, best) are on the home screen.
- **Past puzzles**: any earlier day can be played. Archive plays never rank or count toward
  streaks.
- **Share** copies (or, on a phone, shares) a grid of glyphs with no letters, the puzzle number
  and the link: the Community post inside Community, otherwise the site.

## Run it

```sh
bun install
bun run dev        # site + Worker + a local D1 database on http://127.0.0.1:5401 (PORT=... to move it)
bun run test       # marking, schedule, content, Worker, accounts and share tests
bun run typecheck
bun run build      # dist/client (site) and dist/wordbuff/index.js (Worker)
```

No secrets are needed. Freebuff Sites creates the D1 database from `wrangler.jsonc` on deploy and
sets `APP_ORIGIN`.

## How it works

The Worker (`src/worker/`) holds the answers and the dictionary, decides which day it is, and
marks every guess. The browser never sees an answer until that player has solved or failed the
day, and never sees a future day: the Worker refuses them. `bun run build` fails if the answers
ever end up in the browser bundle.

| Route | What it does |
| --- | --- |
| `POST /api/session` | A guest session (resumed from this browser on every visit), or a Freebuff sign-in verified from Community's signed `fb-game-v1` token. A guest who signs in hands their days to the account once. |
| `GET /api/state?day=N` | The player's game for a day (today by default), stats, the day's board, streaks, and the crowd once they have finished. |
| `POST /api/start` | Opens a day and starts its clock. |
| `POST /api/guess` | Checks the word against the dictionary (and hard mode), marks it, saves it, and on the last guess records the result. |
| `GET /api/archive` | The player's result for each past day. |

D1 tables (created on first use): `players` (handle and stats), `progress` (today's guesses, so a
reload resumes), `results` (one per player per day; `counted` is 1 only for a play started on
its own day), `openers` (first guesses per day), `rate` (rate limits: 30 guesses a minute per
player, 20 new sessions a minute per address), `guest_merges` and `fb_game_sessions`.

Identity (`src/client/sdk.ts`, `src/worker/verify-game-token.ts`, `src/worker/guest-merge.ts`)
follows the Freebuff Community bridge: a signed-in player is `fb:<id>` under their Freebuff
handle; a visitor is a lasting guest with a generated handle like `witty_vowel_42` (renamable in
Settings); when a guest signs in, each day the account had not finished moves over, and a day
both finished keeps the first finish.

## Remix it

- **Puzzles**: `src/worker/data/puzzles.ts`. `SCHEDULE` is one word per day from day 1 in order:
  append words to add days. `ANSWERS` is the pool (970 words). After the schedule runs out, the
  days continue through the answers not yet scheduled in a fixed shuffled order, then through
  the whole pool again, one shuffled cycle at a time (`src/worker/puzzles.ts`), so a day is never
  blank and never changes. `bun run test` checks that the schedule has no repeats, that every
  answer is a valid guess, a common word (SCOWL size 50 or below), not a plural ending in S and
  not offensive.
- **First day**: `EPOCH_MS` in `src/shared/day.ts`.
- **Brand**: `src/brand.ts` holds the name, the lockup tiles, the words for each mark, the share
  glyphs, the praise lines and both palettes. Also change `<title>` in `index.html` and
  `public/favicon.svg`.
- **Dictionary**: `bun run words` rebuilds `src/worker/data/dictionary.ts` from SCOWL. To accept
  more or fewer words, change the sizes in `scripts/build-dictionary.ts`.
- **Blocked words**: `src/worker/data/blocked.ts` (stored ROT13). They are never answers and never
  accepted as guesses.

## Sources and licences

- **Word list**: SCOWL (Spell Checker Oriented Word Lists) by Kevin Atkinson, sizes 10 to 70,
  through the `wordlist-english` npm package (MIT). SCOWL's licence is permissive (use, copy,
  modify, distribute and sell, with its notice kept): see `WORDLIST-COPYRIGHT.txt`. Its sources
  include the public-domain Moby and 12dicts lists.
- **Answers and the schedule**: chosen for this game.
- **Font**: Google Sans Flex, SIL Open Font License (`public/fonts/google-sans-flex/OFL.txt`).
- **Icons**: Lucide (ISC), inlined in `src/client/dom.ts`.
