// src/worker/d1-libsql.ts
import { createClient } from "@libsql/client";
var toValue = (value) => value === undefined ? null : typeof value === "boolean" ? value ? 1 : 0 : value;
var toArgs = (args) => args.map(toValue);
var prepared = new WeakMap;
function makeStatement(client, sql, args) {
  const stmt = { sql, args: toArgs(args) };
  const object = {
    bind: (...next) => makeStatement(client, sql, next),
    async first() {
      const result = await client.execute(stmt);
      const row = result.rows[0];
      return row ? row : null;
    },
    async all() {
      const result = await client.execute(stmt);
      return { success: true, results: result.rows };
    },
    async run() {
      const result = await client.execute(stmt);
      return { success: true, meta: { changes: result.rowsAffected } };
    },
    raw: async () => {
      const result = await client.execute(stmt);
      return result.rows;
    }
  };
  prepared.set(object, { stmt });
  return object;
}
function createLibsqlD1(options) {
  const client = createClient({ url: options.url, authToken: options.authToken });
  return {
    prepare: (sql) => makeStatement(client, sql, []),
    async batch(statements) {
      const list = statements.map((statement) => {
        const entry = prepared.get(statement);
        if (!entry)
          throw new Error("Statement was not made by this database.");
        return entry.stmt;
      });
      const results = await client.batch(list, "write");
      return results.map((result) => ({
        success: true,
        results: result.rows,
        meta: { changes: result.rowsAffected }
      }));
    },
    exec: async (sql) => {
      await client.executeMultiple(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0)
  };
}

// src/shared/day.ts
var DAY_MS = 86400000;
var EPOCH_MS = Date.UTC(2026, 11, 12);
var dayNumber = (nowMs) => Math.floor((nowMs - EPOCH_MS) / DAY_MS) + 1;
var dayStartsAt = (day) => EPOCH_MS + (day - 1) * DAY_MS;
var dayDate = (day) => new Date(dayStartsAt(day)).toISOString().slice(0, 10);

// src/shared/marks.ts
var WORD_LENGTH = 5;
var MAX_GUESSES = 6;
function markGuess(guess, answer) {
  const marks = Array.from({ length: guess.length }, () => "out");
  const unmatched = new Map;
  for (let i = 0;i < guess.length; i++) {
    if (guess[i] === answer[i])
      marks[i] = "set";
    else
      unmatched.set(answer[i], (unmatched.get(answer[i]) ?? 0) + 1);
  }
  for (let i = 0;i < guess.length; i++) {
    if (marks[i] === "set")
      continue;
    const left = unmatched.get(guess[i]) ?? 0;
    if (left > 0) {
      marks[i] = "loose";
      unmatched.set(guess[i], left - 1);
    }
  }
  return marks;
}
var isSolved = (marks) => marks.every((mark) => mark === "set");
var ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"];
function hardModeProblem(guess, earlier) {
  const needed = new Map;
  for (const { word, marks } of earlier) {
    for (let i = 0;i < word.length; i++) {
      if (marks[i] === "set" && guess[i] !== word[i]) {
        return `${ORDINALS[i]} letter must be ${word[i].toUpperCase()}`;
      }
    }
    const shown = new Map;
    for (let i = 0;i < word.length; i++) {
      if (marks[i] !== "out")
        shown.set(word[i], (shown.get(word[i]) ?? 0) + 1);
    }
    for (const [letter, count] of shown)
      needed.set(letter, Math.max(needed.get(letter) ?? 0, count));
  }
  for (const [letter, count] of needed) {
    const have = [...guess].filter((c) => c === letter).length;
    if (have < count) {
      return count > 1 ? `Use ${letter.toUpperCase()} ${count} times` : `Use the ${letter.toUpperCase()}`;
    }
  }
  return null;
}

// src/worker/store.ts
var SCHEMA = [
  "CREATE TABLE IF NOT EXISTS fb_game_sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT NOT NULL, authenticated INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL, expires_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS players (player_id TEXT PRIMARY KEY, handle TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, played INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, streak_day INTEGER NOT NULL DEFAULT 0, best_streak INTEGER NOT NULL DEFAULT 0, dist TEXT NOT NULL DEFAULT '0,0,0,0,0,0', updated_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS players_streak ON players(streak_day, streak)",
  "CREATE TABLE IF NOT EXISTS progress (player_id TEXT NOT NULL, day INTEGER NOT NULL, words TEXT NOT NULL DEFAULT '', hard INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (player_id, day))",
  "CREATE TABLE IF NOT EXISTS results (player_id TEXT NOT NULL, day INTEGER NOT NULL, solved INTEGER NOT NULL, guesses INTEGER NOT NULL, ms INTEGER NOT NULL, hard INTEGER NOT NULL, counted INTEGER NOT NULL, finished_at INTEGER NOT NULL, PRIMARY KEY (player_id, day))",
  "CREATE INDEX IF NOT EXISTS results_board ON results(day, counted, solved, guesses, ms, finished_at)",
  "CREATE TABLE IF NOT EXISTS openers (day INTEGER NOT NULL, word TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, word))",
  "CREATE TABLE IF NOT EXISTS rate (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS rate_expiry ON rate(expires_at)",
  "CREATE TABLE IF NOT EXISTS guest_merges (guest_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, merged_at INTEGER NOT NULL)"
];
var ready = new WeakMap;
function ensureSchema(db) {
  let pending = ready.get(db);
  if (!pending) {
    pending = db.batch(SCHEMA.map((sql) => db.prepare(sql))).then(() => {
      return;
    }).catch((error) => {
      ready.delete(db);
      throw error;
    });
    ready.set(db, pending);
  }
  return pending;
}
async function bump(db, key, windowMs, nowMs) {
  const window = Math.floor(nowMs / windowMs);
  const row = await db.prepare("INSERT INTO rate (bucket, n, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET n = n + 1 RETURNING n").bind(`${key}:${window}`, (window + 1) * windowMs).first();
  return row?.n ?? 1;
}
async function sweepExpired(db, nowMs) {
  await db.batch([
    db.prepare("DELETE FROM rate WHERE expires_at < ?").bind(nowMs),
    db.prepare("DELETE FROM fb_game_sessions WHERE expires_at < ?").bind(nowMs)
  ]);
}
async function upsertPlayer(db, player, nowMs) {
  await db.prepare("INSERT INTO players (player_id, handle, verified, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET handle = excluded.handle, verified = excluded.verified").bind(player.playerId, player.handle, player.verified ? 1 : 0, nowMs).run();
}
var splitWords = (words) => words ? words.split(",") : [];
async function loadGame(db, playerId, day, answer) {
  const [progress, result] = await Promise.all([
    db.prepare("SELECT words, hard, counted, started_at FROM progress WHERE player_id = ? AND day = ?").bind(playerId, day).first(),
    db.prepare("SELECT solved, guesses, ms FROM results WHERE player_id = ? AND day = ?").bind(playerId, day).first()
  ]);
  const rows = splitWords(progress?.words ?? "").map((word) => ({ word, marks: markGuess(word, answer) }));
  const game = {
    day,
    rows,
    status: result ? result.solved ? "won" : "lost" : progress ? "playing" : "new",
    hard: Boolean(progress?.hard),
    counted: Boolean(progress?.counted)
  };
  if (result) {
    game.answer = answer;
    game.ms = result.ms;
  }
  return game;
}
async function startGame(db, playerId, day, today, nowMs) {
  await db.prepare("INSERT INTO progress (player_id, day, words, hard, counted, started_at, updated_at) VALUES (?, ?, '', 0, ?, ?, ?) ON CONFLICT(player_id, day) DO NOTHING").bind(playerId, day, day === today ? 1 : 0, nowMs, nowMs).run();
}
async function saveGuess(db, input) {
  const words = [...input.before, input.word].join(",");
  const update = await db.prepare("UPDATE progress SET words = ?, hard = ?, updated_at = ? WHERE player_id = ? AND day = ? AND words = ?").bind(words, input.hard ? 1 : 0, input.nowMs, input.playerId, input.day, input.before.join(",")).run();
  if (!update.meta.changes)
    return false;
  const writes = [];
  if (input.before.length === 0 && input.counted) {
    writes.push(db.prepare("INSERT INTO openers (day, word, n) VALUES (?, ?, 1) ON CONFLICT(day, word) DO UPDATE SET n = n + 1").bind(input.day, input.word));
  }
  if (input.finished) {
    writes.push(db.prepare("INSERT INTO results (player_id, day, solved, guesses, ms, hard, counted, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, day) DO NOTHING").bind(input.playerId, input.day, input.finished.solved ? 1 : 0, input.before.length + 1, Math.max(1000, input.nowMs - input.startedAt), input.hard ? 1 : 0, input.counted ? 1 : 0, input.nowMs));
  }
  if (writes.length)
    await db.batch(writes);
  if (input.finished && input.counted)
    await refreshStats(db, input.playerId, input.nowMs);
  return true;
}
async function readProgress(db, playerId, day) {
  const row = await db.prepare("SELECT words, hard, counted, started_at FROM progress WHERE player_id = ? AND day = ?").bind(playerId, day).first();
  if (!row)
    return null;
  const done = await db.prepare("SELECT 1 AS done FROM results WHERE player_id = ? AND day = ?").bind(playerId, day).first();
  return {
    words: splitWords(row.words),
    hard: Boolean(row.hard),
    counted: Boolean(row.counted),
    startedAt: row.started_at,
    finished: Boolean(done)
  };
}
function computeStats(rows) {
  const dist = [0, 0, 0, 0, 0, 0];
  let wins = 0;
  let best = 0;
  let run = 0;
  let previous = 0;
  let streak = 0;
  let streakDay = 0;
  for (const row of [...rows].sort((a, b) => a.day - b.day)) {
    if (row.solved) {
      wins += 1;
      dist[Math.min(MAX_GUESSES, Math.max(1, row.guesses)) - 1] += 1;
      run = previous === row.day - 1 && run > 0 ? run + 1 : 1;
      best = Math.max(best, run);
    } else {
      run = 0;
    }
    previous = row.day;
    streak = run;
    streakDay = row.day;
  }
  return { played: rows.length, wins, dist, best, streak, streakDay };
}
async function refreshStats(db, playerId, nowMs) {
  const { results } = await db.prepare("SELECT day, solved, guesses FROM results WHERE player_id = ? AND counted = 1").bind(playerId).all();
  const stats = computeStats(results ?? []);
  await db.prepare("UPDATE players SET played = ?, wins = ?, streak = ?, streak_day = ?, best_streak = ?, dist = ?, updated_at = ? WHERE player_id = ?").bind(stats.played, stats.wins, stats.streak, stats.streakDay, stats.best, stats.dist.join(","), nowMs, playerId).run();
}
var liveStreak = (streak, streakDay, today) => streakDay >= today - 1 ? streak : 0;
async function loadStats(db, playerId, today) {
  const row = await db.prepare("SELECT played, wins, streak, streak_day, best_streak, dist FROM players WHERE player_id = ?").bind(playerId).first();
  if (!row)
    return { played: 0, wins: 0, streak: 0, best: 0, dist: [0, 0, 0, 0, 0, 0] };
  const dist = row.dist.split(",").map((n) => Number(n) || 0);
  return {
    played: row.played,
    wins: row.wins,
    streak: liveStreak(row.streak, row.streak_day, today),
    best: row.best_streak,
    dist: [0, 1, 2, 3, 4, 5].map((i) => dist[i] ?? 0)
  };
}
async function loadBoard(db, day, playerId, limit = 10) {
  const [top, mine, count] = await Promise.all([
    db.prepare("SELECT r.player_id, p.handle, p.verified, r.guesses, r.ms FROM results r JOIN players p ON p.player_id = r.player_id WHERE r.day = ? AND r.counted = 1 AND r.solved = 1 ORDER BY r.guesses, r.ms, r.finished_at LIMIT ?").bind(day, limit).all(),
    db.prepare("SELECT guesses, ms, finished_at FROM results WHERE player_id = ? AND day = ? AND counted = 1 AND solved = 1").bind(playerId, day).first(),
    db.prepare("SELECT COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 AND solved = 1").bind(day).first()
  ]);
  let me = null;
  if (mine) {
    const ahead = await db.prepare("SELECT COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 AND solved = 1 AND (guesses < ? OR (guesses = ? AND (ms < ? OR (ms = ? AND finished_at < ?))))").bind(day, mine.guesses, mine.guesses, mine.ms, mine.ms, mine.finished_at).first();
    me = { rank: (ahead?.n ?? 0) + 1, guesses: mine.guesses, ms: mine.ms };
  }
  return {
    day,
    entries: (top.results ?? []).map((row, i) => ({
      rank: i + 1,
      handle: row.handle,
      verified: Boolean(row.verified),
      guesses: row.guesses,
      ms: row.ms,
      me: row.player_id === playerId
    })),
    me,
    solvers: count?.n ?? 0
  };
}
async function loadStreaks(db, today, playerId, limit = 10) {
  const [top, mine] = await Promise.all([
    db.prepare("SELECT player_id, handle, verified, streak FROM players WHERE streak_day >= ? AND streak > 0 ORDER BY streak DESC, streak_day DESC, updated_at LIMIT ?").bind(today - 1, limit).all(),
    db.prepare("SELECT streak, streak_day FROM players WHERE player_id = ?").bind(playerId).first()
  ]);
  let me = null;
  const mineLive = mine ? liveStreak(mine.streak, mine.streak_day, today) : 0;
  if (mineLive > 0) {
    const ahead = await db.prepare("SELECT COUNT(*) AS n FROM players WHERE streak_day >= ? AND streak > ?").bind(today - 1, mineLive).first();
    me = { rank: (ahead?.n ?? 0) + 1, streak: mineLive };
  }
  return {
    entries: (top.results ?? []).map((row, i) => ({
      rank: i + 1,
      handle: row.handle,
      verified: Boolean(row.verified),
      streak: row.streak,
      me: row.player_id === playerId
    })),
    me
  };
}
async function loadCrowd(db, day) {
  const [groups, openers] = await Promise.all([
    db.prepare("SELECT solved, guesses, COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 GROUP BY solved, guesses").bind(day).all(),
    db.prepare("SELECT word, n, (SELECT SUM(n) FROM openers WHERE day = ?) AS total FROM openers WHERE day = ? ORDER BY n DESC, word LIMIT 3").bind(day, day).all()
  ]);
  const dist = [0, 0, 0, 0, 0, 0];
  let players = 0;
  let solved = 0;
  for (const row of groups.results ?? []) {
    players += row.n;
    if (row.solved) {
      solved += row.n;
      dist[Math.min(MAX_GUESSES, Math.max(1, row.guesses)) - 1] += row.n;
    }
  }
  return {
    players,
    solved,
    dist,
    openers: (openers.results ?? []).map((row) => ({ word: row.word, share: row.total ? row.n / row.total : 0 }))
  };
}
async function loadArchive(db, playerId) {
  const [results, progress] = await Promise.all([
    db.prepare("SELECT day, solved, guesses, counted FROM results WHERE player_id = ?").bind(playerId).all(),
    db.prepare("SELECT day FROM progress WHERE player_id = ? AND words != ''").bind(playerId).all()
  ]);
  const days = {};
  for (const row of progress.results ?? [])
    days[row.day] = { status: "playing" };
  for (const row of results.results ?? []) {
    days[row.day] = { status: row.solved ? "won" : "lost", guesses: row.guesses, counted: Boolean(row.counted) };
  }
  return days;
}

// src/worker/guest-merge.ts
async function mergeGuestIntoAccount(db, guestId, accountId, nowMs) {
  if (!guestId.startsWith("guest:") || !accountId.startsWith("fb:"))
    return { merged: false, days: 0 };
  const prior = await db.prepare("SELECT account_id FROM guest_merges WHERE guest_id = ?").bind(guestId).first();
  if (prior)
    return { merged: false, days: 0 };
  const moving = await db.prepare("SELECT COUNT(*) AS n FROM results g LEFT JOIN results a ON a.player_id = ? AND a.day = g.day WHERE g.player_id = ? AND (a.day IS NULL OR g.finished_at < a.finished_at)").bind(accountId, guestId).first();
  await db.batch([
    db.prepare("DELETE FROM progress WHERE player_id = ?1 AND day IN (SELECT g.day FROM results g LEFT JOIN results a ON a.player_id = ?1 AND a.day = g.day WHERE g.player_id = ?2 AND (a.day IS NULL OR g.finished_at < a.finished_at))").bind(accountId, guestId),
    db.prepare("DELETE FROM results WHERE player_id = ?1 AND day IN (SELECT g.day FROM results g JOIN results a ON a.player_id = ?1 AND a.day = g.day WHERE g.player_id = ?2 AND g.finished_at < a.finished_at)").bind(accountId, guestId),
    db.prepare("UPDATE results SET player_id = ?1 WHERE player_id = ?2 AND day NOT IN (SELECT day FROM results WHERE player_id = ?1)").bind(accountId, guestId),
    db.prepare("UPDATE progress SET player_id = ?1 WHERE player_id = ?2 AND day NOT IN (SELECT day FROM progress WHERE player_id = ?1)").bind(accountId, guestId),
    db.prepare("DELETE FROM results WHERE player_id = ?").bind(guestId),
    db.prepare("DELETE FROM progress WHERE player_id = ?").bind(guestId),
    db.prepare("DELETE FROM players WHERE player_id = ?").bind(guestId),
    db.prepare("DELETE FROM fb_game_sessions WHERE player_id = ?").bind(guestId),
    db.prepare("INSERT INTO guest_merges (guest_id, account_id, merged_at) VALUES (?, ?, ?) ON CONFLICT(guest_id) DO NOTHING").bind(guestId, accountId, nowMs)
  ]);
  await refreshStats(db, accountId, nowMs);
  return { merged: true, days: moving?.n ?? 0 };
}

// src/worker/data/dictionary.ts
var DICTIONARY_WORDS = "aaliiabacaabackabaftabaseabashabateabbesabbeyabbotabeamabeleabetsabhorabideabies" + "ablerabmhoabodeabohmabortaboutaboveabuseabutsabuzzabysmabyssacariacerbachedaches" + "achooacidsacingaciniacmesacnedacornacredacresacridactedactinactoracuteadageadapt" + "addaxaddedadderaddleadeptadieuadiosaditsadmanadmenadmitadmixadobeadoptadoreadorn" + "adownadultadustadzesaeciaaedesaegisaeonsaerieaffixafireafootaforeafoulafritafter" + "aftieaftosagainagamaagapeagateagaveagentaggeraggieaggroagileagingagiosagistagita" + "agletagleyaglowagoneagonyagoraagreeaheadaidedaideraidesailedaimedaioliairedairts" + "aisleaitchakeesakenealackalarmalaryalatealbumalderaldolalephalertalgaealgalalgid" + "alginalgoraliasalibialienalignalikealivealkydalkylallayalleealleyallotallowalloy" + "allylaloesaloftalohaaloinalonealongaloofaloudalphaaltaralteraltosalulaalumsamahs" + "amainamassamazeamberambitambleambosambryamendamentamiceamideamigoamineaminoamiss" + "amityamnioamongamourampleamplyamuseanconanearaneleanentangelangerangleangryangst" + "anileanilsanimaanimeanionaniseankhsankleankusannalannasannexannoyannulanoasanode" + "anoleanonsantedantesanticantisantreantsyanvilaortaapaceapartapeakaperyaphidaphis" + "apianapingapishapneaaportappalappelappleapplyapronapsesapsisapteraptlyaquasaraks" + "arborarcedardebardorarealareasarecaarenaareteargalargilargolargonargotarguearias" + "arielarilsarisearmedarmetarmoraroidaromaarosearrasarrayarrisarrowarsedarsisarson" + "artelartsyarumsarvosascotascusasdicashedashenashesasideaskedaskeraskewaspenasper" + "aspicassaiassayassetasterastiratiltatlasatmanatollatomsatomyatoneatonyatriaatrip" + "attaratticaudioauditaugeraughtauguraulicaulosauntsauralauraraurasauricaurumautos" + "auxinavailavastavensaversavertavianavionavoidavowsawaitawakeawardawareawashawful" + "awingawnedawokeaxialaxilsaxingaxiomaxlesaxonsayahsayinsazideazineazoicazoleazote" + "azothazurebaaedbabasbabelbabesbabulbaccybacksbaconbadgebadlybaelsbagelbaggybahts" + "bailsbairnbaitsbaizabaizebakedbakerbakesbalasbaldsbaldybaledbalerbalesbalksbalky" + "ballsballybalmsbalmybalsabanalbandsbandybanesbangsbanjobanksbannsbarbsbardebards" + "baredbarerbaresbarfsbargebaricbarksbarmsbarmybarnsbaronbarrebaryebasalbasedbaser" + "basesbasicbasilbasinbasisbasksbassobastebatchbatedbatesbathebathsbatikbatonbatty" + "baulkbawdsbawdybawlsbayedbayoubazarbeachbeadsbeadybeaksbeamsbeamybeanobeansbeard" + "bearsbeastbeatsbeausbeautbebopbecksbedelbedewbedimbeechbeefsbeefybeepsbeersbeery" + "beetsbefitbefogbeganbegatbegetbeginbegotbegumbegunbeigebeingbelaybelchbelgabelie" + "bellebellsbellybelowbeltsbemasbenchbendsbendybennebennybentsberetbergsberksberms" + "berryberthberylbesetbesombesotbestsbetasbetelbethsbettabevelbevvybezelbhajibhang" + "bialybiblebicepbiddybidesbidetbieldbiersbiffobiffsbifidbightbigotbijoubikedbiker" + "bikesbilbobilgebilksbillsbillybimahbimbobinalbindsbinesbingebingobiomebiotabiped" + "bipodbirchbirdsbirlsbirrsbirthbisesbisonbiterbitesbittsbittyblabsblackbladeblags" + "blahsblainblameblandblankblareblaseblastblateblatsblazebleakblearbleatblebsbleed" + "bleepblendblessblimpblindblingbliniblinkblipsblissblitzbloatblobsblockblocsblogs" + "blokeblondbloodbloombloopblotsblownblowsblowybluedbluerbluesbluetblueybluffblunt" + "blurbblursblurtblushboardboarsboartboastboatsbobbybodedbodesbodgeboffoboganbogey" + "boggybogieboglebogusboilsbolasbolesbollsbolosboltsbolusbombebombsboncebondsboned" + "bonesbongobongsbonksbonnebonnybonusbonzabonzeboobybooedbooksboomsboongboonsboors" + "boostboothbootsbootyboozeboozyborakboraxboredborerboresboricborneboronboskybosom" + "bosonbossybotchbotelbothyboughbouleboundbourgbouseboutsbovidbowedbowelbowerbowls" + "bowseboxedboxerboxesboyarboylabozosbracebrachbractbradsbraesbragsbraidbrailbrain" + "brakebrandbrantbrashbrassbratsbravebravobrawlbrawnbraxybraysbrazebreadbreakbream" + "bredebreedbrentbrevebrewsbriarbribebrickbridebriefbrierbrigsbrillbrimsbrinebring" + "brinkbrinybriskbritsbroadbrochbrockbroilbrokebroncbroodbrookbroombrosebrothbrown" + "browsbruinbruitbrumebruntbrushbrutebubalbubbabuckobucksbuddybudgebuenobuffobuffs" + "buggybuglebuhlsbuildbuiltbulbsbulgebulgybulksbulkybullabullsbullybumphbumpsbumpy" + "bunchbuncobundybungsbunksbunnybuntsbuoysburanburbsburetburghburgsburinburkaburke" + "burlsburlyburnsburntburpsburqaburroburrsburrybursaburseburstbusbybusedbusesbushy" + "busksbustsbustybutchbuteobuttebuttsbuttybututbutylbuxombuyerbwanabylawbyresbytes" + "bywaycabalcabbycabercabincablecabobcacaocachecacticadetcadgecadrecafescaffscaged" + "cagercagescageycairdcairncakedcakescalkscallacallscalmscalvecalyxcamelcameocampo" + "campscampycanalcandycanedcanercanescannacannycanoecanoncansocanstcantocantscanty" + "capedcapercapescaponcaposcaputcaratcarbscardscaredcarercarescaretcargocarkscarny" + "carobcarolcaromcarpicarpscarrycarsecartecartscarvecasedcasescaskscastecastscatch" + "catercattycaudacaulkcaulscausecavedcavercavescaviecavilcawedceasececalcecumcedar" + "cededcedercedescedisceibacelebcellacellocellscelomcensecentocentsceorlceredceres" + "ceriacericceroscertscesarcestachafechaffchainchairchalkchampchantchaoschapechaps" + "chardcharecharmcharrcharschartcharychasechasmchatschawscheapcheatcheckcheekcheep" + "cheerchefschelachemochertchesschestchevychewschewychiaochickchicochidechiefchild" + "chilichillchimbchimechimpchinachinechingchinochinschipschirkchirmchirpchirrchits" + "chivechivychockchocschoirchokecholichompchookchopschordchorechosechowschubschuck" + "chufachuffchugschumpchumschunkchurlchurnchurrchutechylechymeciaoscidercigarcilia" + "cimexcinchcircacirriciscocitedcitescivetciviccivilclackclaimclampclamsclangclank" + "clansclapsclaroclaryclashclaspclassclaveclaviclawsclayscleanclearcleatcleekclefs" + "cleftclepeclerkclewsclickcliffclimbclimeclineclingclinkclipsclitscloakclockclods" + "clogsclombclompcloneclonkclopscloseclothclotscloudcloutcloveclowncloysclubscluck" + "cluedcluesclumpclungclunkcoachcoactcoalscoalycoastcoaticoatscobiacoblecobracocci" + "cockscockycocoacocoscodascodedcodercodescodexcodoncoedscogoncohoscoifscoigncoils" + "coinscoirscokedcokescolascoldscolescoleycoliccollycoloncolorcoltscolzacomascombe" + "combocombscomercomescometcomfycomiccommacompocompsconchcondoconedconescongaconic" + "conksconnscontecontocooedcooeecookscoolscoombcoopscootscopalcopaycopedcopercopes" + "copracopsecoralcordscoredcorercorescorgicoriacorkscorkycormscornscornucornycorps" + "corsecosetcostacostecostscotescottacouchcoughcouldcountcoupecoupscourtcouthcoven" + "covercovescovetcoveycovincowedcowercowlscoxaecoxedcoxescoyercoylycoypucozencraal" + "crabscrackcraftcragscrakecrampcramscranecrankcrapecrapscrapycrashcrasscratecrave" + "crawlcrawscrazecrazycreakcreamcredocreedcreekcreelcreepcreescremecrepecreptcress" + "crestcrewscribscrickcriedcriercriescrimecrimpcrinecrispcroakcrockcrocscroftcrone" + "cronkcronycrookcrooncropscrorecrosscroupcrowdcrowncrowscrozecruckcrudecruelcruet" + "crumbcrumpcrusecrushcrustcrwthcryptcubbycubebcubedcubercubescubiccubitcuddycuffs" + "cuingcukesculchculetculexcullscullyculmsculpacultscumincupelcupidcuppacurbscurch" + "curdscurdycuredcurercurescuretcuriacuriecuriocurlscurlycurrycursecurvecurvycusec" + "cushycuskscuspscutchcutercuteycutiecutincutiscuttycutupcycadcyclecylixcymaecymar" + "cymascymescyniccystscytonczarsdacesdachadadasdaddydaevadaffydahlsdailydairydaisy" + "dalesdallydamandamardamesdamnsdampsdancedandydangsdaniodareddarerdaresdaricdarns" + "dartsdateddaterdatesdatumdaubedaubsdauntdavitdawnsdazeddazesdealsdealtdeansdears" + "dearydeathdebagdebardebitdebtsdebugdebusdebutdecafdecaldecaydecksdecordecoydecry" + "dedaldeedsdeemsdeepsdeferdefogdegasdeicedeifydeigndeismdeistdeitydekkodelaydelft" + "delisdellsdeltadelvedemitdemobdemondemosdemurdenardenimdensedentsdepotdepthderby" + "dermaderrydesexdesksdeterdetoxdeucedevildewandhobidholedhotidhowsdialsdiarydiazo" + "diceddicerdicesdiceydicotdictadidstdietsdightdigitdikeddikesdillsdillydimerdimes" + "dimlydinardineddinerdinesdingedingodingsdingydinkydintsdiodedippydipsodirerdirge" + "dirksdirtydiscodiscsdishydisksditchditsydittodittydivandivasdiveddiverdivesdivot" + "divvydiwandixiedizendizzydobbydobladobradobrodocksdodgedodgydodosdoersdoffsdoges" + "doggodoggydogiedogmadoilydoingdolcedoleddolesdollsdollydolordoltsdomeddomesdonas" + "doneedongadongsdonnadonnedonordoomsdoonadoorsdoozydopeddoperdopesdopeydorksdorky" + "dormsdortydoseddosesdoteddoterdotesdottydoubtdoucedoughdoumadouradousedovesdowdy" + "doweldowerdowiedownsdownydowrydowsedoyendozeddozendozerdozesdrabsdraffdraftdrags" + "draindrakedramadramsdrankdrapedrawldrawndrawsdraysdreaddreamdreardregsdressdried" + "drierdriesdriftdrilldrilydrinkdripsdrivedroitdrolldronedrooldroopdropsdrossdrove" + "drowndrubsdrugsdruiddrumsdrunkdrupedrusedryaddryerdrylyduadsdualsducalducatduchy" + "ducksduckyductsdudeddudesduelsduetsduffsdukesduliadullsdullydulsedumbodummydumps" + "dumpyduncedunesdungsdunksdunnodunnyduomodupedduperdupesdupleduppydurradurstdurum" + "duskydustsdustydutchduvetdwarfdweebdwelldweltdyadsdyersdyingdyneseagereagleeagre" + "earedearlsearlyearnseartheasedeaseleaseseateneatereavesebbedebonyeclatedemaedged" + "edgeredgesedictedifyeditseduceeducteerieeffedegadsegesteggedeggeregreteidereidos" + "eighteikonejectekingelandelateelbowelderelectelegyelemielfinelideeliteelopeelude" + "eluteelverelvesemailembayembedemberembowembusemceeemendemeryemirsemitsemmeremmet" + "emojiemoteemptyenactenateendedendowendueenemaenemyenjoyennuienrolensueenterentry" + "envoienvoyenzedeosinepactepeesephahephodephorepicsepochepodeepoxyequalequiperase" + "erectergoterneserodeeroseerrederroreructerugoerupteskeressayesterestopetherethic" + "ethosethyletnasetudeetuiseurosevadeevenseventeverteveryevictevilseviteevokeewers" + "exactexaltexamsexcelexeatexecsexertexileexineexistexitsexonsexpatexpelexposextol" + "extraexudeexultexurbeyraseyrirfablefacedfacerfacesfacetfactsfaddyfadedfaderfades" + "fadgefaenafaffsfailsfaintfairsfairyfaithfakedfakerfakesfakirfallsfalsefamedfancy" + "fangofangsfannyfanonfaqirfaradfarcefarcifarcyfaredfarerfaresfarmsfartsfastsfatal" + "fatedfatesfatlyfatsofattyfatwafaughfaultfaunafaunsfauvefavesfavorfavusfawnsfaxed" + "faxesfayerfayrefazedfazesfearsfeastfeatsfecalfecesfecitfeedsfeelsfeezefeignfeint" + "felidfellafellsfellyfelonfeltsfemmefemurfencefendsfennyfeoffferalferiafermiferns" + "fernyferryfestsfetalfetchfetedfetesfetidfetorfetusfeuarfeudsfeverfewerfeylyfiats" + "fiberfibrefichefichuficusfidgefiefsfieldfiendfieryfiferfifesfifthfiftyfightfilar" + "filchfiledfilerfilesfiletfillsfillyfilmsfilmyfilthfilumfinalfinchfindsfinedfiner" + "finesfinisfinksfinnyfiredfirerfiresfirmsfirryfirstfirthfiscsfishyfistsfitchfitly" + "fiverfivesfixedfixerfixesfizzyfjeldfjordflackflagsflailflairflakeflakyflameflank" + "flansflapsflareflashflaskflatsflawsflawyflaysfleamfleasfleckfleerfleesfleetflesh" + "flewsflickfliedflierfliesflingflintflipsflirtfliteflitsfloatflockflocsfloesflogs" + "flongfloodfloorflopsflorafloryflossflourfloutflownflowsflubsfluesflufffluidfluke" + "flukyflumeflumpflungflunkfluorflushfluteflutyflybyflyerflytefoalsfoamsfoamyfocal" + "focusfoehnfogeyfoggyfoilsfoistfoldsfoliafolicfoliefoliofolksfollyfontsfoodsfools" + "footsfootyforayforbyforcefordofordsforesforgeforgoforksformeformsforteforthforts" + "fortyforumfossafossefoulsfoundfountfourbfoursfoveafowlsfoxedfoxesfoyerfrackfrail" + "framefrancfrankfrapsfratsfraudfraysfreakfreedfreerfreesfremdfrenafreshfretsfriar" + "friedfriesfrigsfrillfrisefriskfrithfritzfrizefrizzfrockfrogsfrondfronsfrontfrore" + "froshfrostfrothfrownfrozefruitfrumpfryerfubsyfucusfudgefuelsfugalfuggyfuguefulls" + "fullyfumedfumesfundsfungifungofunksfunkyfunnyfuranfurlsfurorfurryfurzefurzyfused" + "fuseefusesfusilfussyfustyfutonfuzzygabbygablegadidgaffegaffsgailygainsgaitsgalah" + "galasgaleagalesgallsgalopgambagamedgamergamesgamicgamingammagammygampsgamutganef" + "gangsganjaganofgapedgapesgappygarbogarbsgarthgasesgaspsgassygatedgatergatesgator" + "gaudsgaudygaugegauntgaursgaussgauzegauzygavelgawksgawkygawpsgayergazedgazergazes" + "geansgearsgeckogeeksgeekygeesegeestgeldsgelidgemmagemmygemotgenesgenetgenicgenie" + "geniigenipgenoagenregenrogentsgenusgeodegeoidgerahgermsgermygessogetupghatsghazi" + "gheesghostghoulghyllgiantgibedgibergibesgiddygiftsgigotgiguegildsgillsgiltsgimel" + "gimmegimpsgimpyginnygipongirdsgirlsgirlygirosgirthgirtsgitesgivengivergivesgizmo" + "glacegladegladsglairglandglansglareglaryglassglazegleamgleanglebegledegleetglens" + "gliasglideglintglitzgloamgloatglobeglobsglomsgloomgloryglossgloveglowsglozeglued" + "gluesglueyglumegluonglutsglyphgnarlgnashgnatsgnawsgnomegoadsgoalsgoatsgodlygoers" + "gofergoinggoldsgolemgolfsgollygonadgonergongsgonifgonnagonzogoodogoodsgoodygooey" + "goofsgoofygoonsgoosegoosygopakgoralgoredgoresgorgegorsegothsgottagougegourdgouty" + "gowangownsgoyimgrabsgracegradegradsgraftgrailgraingramsgrandgransgrantgrapegraph" + "graspgrassgrategravegravygraysgrazegreatgrebegreedgreengreetgreysgridegridsgrief" + "griftgrillgrimegrimygrindgrinsgripegripsgristgrithgritsgroangroatgroingroomgrope" + "grossgroszgrotsgroupgroutgrovegrowlgrowngrowsgrubsgruelgruffgrumegrumpgruntguaco" + "guanoguansguardguarsguavagucksguessguestguideguildguileguiltguisegulaggulasgulch" + "gulesgulfsgullsgullygulpsgumbogummagummygungegungygunkygunnyguppygurgegurusgushy" + "gussygustogustsgustygutsyguttaguttyguyedguyotgybedgybesgyralgyresgyrongyrosgyrus" + "gyvedgyveshabithacekhackshadeshadsthafizhaftshaikuhailshairshairyhajeshajjihakes" + "hakimhalalhaledhalerhaleshallshalmshalonhaloshaltshalvehamalhameshammyhamzahance" + "handshandyhangshankshankyhaolehaplyhappyhardshardyharedharemharesharksharmsharps" + "harpyharryharshhartshaspshastehastyhatchhatedhaterhateshaughhaulmhaulshaunthaven" + "haverhaveshavochawedhawkshawsehayedhazanhazedhazelhazerhazesheadsheadyhealsheaps" + "heardhearsheartheathheatsheaveheavyhederhedgeheedsheelsheftsheftyheirsheisthelix" + "hellohellshelmshelothelpshelvehemalhemicheminhencehengehennahenryherbsherbyherds" + "heresheronhertzhethshewedhewerhexadhexedhexerhexeshexylhickshidedhiderhideshighs" + "highthijabhikedhikerhikeshillshillyhiltshilumhindshingehinnyhintshippohippyhired" + "hirerhireshitchhivedhiveshoardhoarshoaryhobbyhoboshockshocushoershoganhoickhoist" + "hokedhokeshokeyhokkuhokumholdsholedholesholeyhollyhomedhomerhomeshomeyhonedhoner" + "honeshoneyhonkshonorhoochhoodshooeyhoofshookshookyhoonshoopshootshopedhopeshorah" + "horalhorashordehormehornshorsehorsthosedhoseshostahostshotelhotlyhoughhoundhouri" + "hourshousehovelhoverhowdyhowlshubbyhuffshuffyhugerhulashulkshulkyhullshumanhumic" + "humidhumorhumphhumpshumpyhumushunchhunkshunkyhuntshurdshurlshurryhursthurtshusks" + "huskyhussyhutchhydrahydrohyenahyinghymenhymnshyoidhypedhyperhypeshyphahyposhyrax" + "hysoniambiiambsichoriciericilyicingiconsictusidealideasidiomidiotidledidleridles" + "idolsidylliglooihramileacilealileumileusiliaciliumimageimagoimamsimbueimideimine" + "immiximpelimplyinaneinaptinboxincurincusindexindieineptinertinferinfixinfraingle" + "ingotinioninkedinkleinlayinletinnerinnitinputinsetinterintisinureinurniodicionic" + "iotasiradeirateirkedironsironyislesisletisseiissueistleitchyitemsiviediviesivory" + "ixtleizardjabotjacaljacksjadedjadesjaggyjailsjakesjalapjambsjammyjapanjapedjaper" + "japesjatosjauntjawedjazzyjeansjebeljeepsjeersjellsjellyjemmyjennyjeridjerksjerky" + "jerryjestsjettyjeweljibedjibesjiffsjiffyjihadjiltsjimmyjingojinksjinnijivedjiver" + "jivesjiveyjockojocksjoeysjohnsjoinsjointjoistjokedjokerjokesjokeyjollyjoltsjolty" + "jorumjoulejoustjowlsjowlyjoyedjudgejugaljugumjuicejuicyjujusjulepjumbojumpsjumpy" + "juncojunksjuntajuponjuraljuratjureljurorjuttykafirkaiakkailskakiskalifkaliskalpa" + "kangakanjikanzukaonskaphskapokkappakaputkaratkarmakarstkartskashakaurikavaskayak" + "kayoskazookebabkedgekeelskeenskeepskellykenafkendokentekepiskerbskerneketchkevel" + "keyedkhakikhanskhedakhoumkiangkibeskickskickykiddokillskilnskiloskiltskinaskinda" + "kindskineskingskininkinkskinkykinoskioskkitedkiteskittykiwisklongkloofklutzknack" + "knapsknavekneadkneedkneelkneesknellkneltknifeknishknitsknobsknockknollknotsknout" + "knownknowsknurlkoalakoboskohlskoinekolaskookskookykopjekormakoseskotoskraalkraft" + "kraitkrillkronakronekroonkudoskuduskudzukukrikulakkuruskvasskyatskyleskyliekylix" + "labellabialaborlacedlacerlaceslacksladedladenladesladlelaganlagerlairdlairslaity" + "lakerlakeslakhslamaslambslamedlamerlameslamialampslanailancelandslaneslankylapel" + "lapinlapselarchlardslardylareslargelargolarkslarumlarvalaserlassolastslatchlated" + "laterlatexlathelathilathslathylatkelattelaudslaughlavaslavedlaverlaveslawnslaxer" + "laxlylayerlayuplazarlazedlazesleachleadsleafsleafyleaksleakyleansleapsleaptlearn" + "leaseleashleastleaveledgeleechleeksleersleeryleftsleftylegallegesleggylegitleman" + "lemmalemmelemonlemurlendslenislentoleoneleperleptaletheletupleveelevelleverlevin" + "lewislexislianaliardliarslibelliberlibralicitlickslidosliegeliensliferliftsligan" + "ligerlightlikedlikenlikerlikeslilaclillylilosliltslimbolimbslimedlimenlimeslimey" + "limitlimnslimoslimpslindylinedlinenlinerlineslingolingslininlinkslintylionslipid" + "lippylislelispslistslitasliterlithelitrelivedlivenliverliveslividlivrellamallano" + "loachloadsloafsloamsloamyloansloathlobarlobbylobedlobeslocallockslocoslocumlocus" + "lodenlodeslodgeloessloftsloftyloganlogesloggylogialogicloginlogonlogosloinslolls" + "lollylonerlongelongsloobylooksloomsloonsloonyloopsloopylooselootslopedloperlopes" + "loppyloranlordslorislorryloselloserloseslotasloticlottolotusloughlouisloupelours" + "lourylouselousyloutslovedloverlovesloveylowedlowerlowlyloyalluauslubedlubeslubra" + "lucidlucksluckylucreludicluffaluffslugedlugeslullsluluslumenlumpslumpylunarlunch" + "lungelungilungslupinlupuslurchluredlureslurexlurgyluridlurkslushylustslustylutes" + "luxeslweislyinglymphlynchlyreslyriclyseslysinlysislyssalyticlyttamacawmacedmaces" + "machomaclemacromadammadlymafiamagesmagicmagmamagusmaidsmailsmaimsmainsmaizemajor" + "makermakesmakosmalarmalesmallsmaltsmaltymamasmambamambomameymammamammymanasmanat" + "manedmanesmangamangemangomangymaniamanicmankymanlymannamanormansemantamaplemaras" + "marchmarcsmaresmargemariamarkamarksmarlsmarlymarrymarshmartsmasermasksmasonmassy" + "mastsmatchmatedmatermatesmateymatinmattemattsmatzomaulsmaundmauvemavenmavismaxed" + "maxesmaximmaxismaybemayormaystmazermazesmealsmealymeansmeantmeanymeatsmeatymecca" + "medalmediamedicmeetsmeinymeldsmeleemelicmelonmeltsmemesmemosmendsmenusmeowsmercy" + "meresmergemeritmerlemerrymesasmesicmesnemesonmessymetalmetedmetermetesmethsmetic" + "metismetremetromewedmewlsmezzomiaowmicksmicromiddymidgemidismidstmiensmiffsmiffy" + "mightmikedmikesmikvamilchmilermilesmilfsmiliamilksmilkymillsmilosmiltsmimedmimer" + "mimesmimicmincemindsminedminerminesmingyminimminisminkeminksminormintsmintyminus" + "miredmiresmirinmirthmirzamisdomisermissymistsmistymitermitesmitismitremittsmixed" + "mixermixesmnememoansmoatsmochamocksmodalmodelmodemmodesmoggymogulmohurmoilsmoire" + "moistmokesmolalmolarmolasmoldsmoldymolesmollsmollymoltsmommymonadmonasmondemoney" + "mongomonksmontemonthmoochmoodsmoodymooedmoonsmoonymoorsmoosemootsmopedmopermopes" + "mopeymoralmoraymorelmoresmornsmoronmorsemoseymossymotelmotesmotetmothsmothymotif" + "motormottemottomouesmouldmoultmoundmountmournmousemousymouthmovedmovermovesmovie" + "mowedmowermoxiemucinmucksmuckymucormucromucusmuddymudramuffsmuftimuggymujikmulch" + "mulctmulesmuleymullamullsmultimummymumpsmunchmuonsmuralmurexmurksmurkymurremused" + "musermusesmushymusicmuskymussymusthmustsmustymutedmutermutesmuttsmuzakmuzzymyall" + "mynahmynasmyrrhmythsnaansnabobnachonacrenadirnaevinaiadnaifsnailsnairanaivenaked" + "nakernakfanamednamernamesnanasnancenancynannynapesnappenappynarcsnardsnaresnaris" + "narkynasalnastynatalnatchnatesnattynavalnavarnavelnavesnavvynawabneapsnearsneath" + "necksneedsneedynegusneighnellyneperneralnerdsnerdynervenervynestsnettyneumenever" + "nevusnewelnewernewlynewsynewtsnexusngweenicernichenicksnidusnieceniffyniftynight" + "nihilnimbinimbyninesninjaninnyninonninthnipasnippyniseinisusniternitidnitrenitro" + "nittynivalnixednixesnobbynoblenoblynocksnodalnoddynodesnodusnoelsnohownoisenoisy" + "nomadnomennoncenonesnonetnongsnooksnookynoonsnoosenorianormsnorthnosednosesnotch" + "notednotesnotumnounsnovaenovasnovelnowaynubbynudernudesnudgenukednukesnullanulls" + "numbsnumennursenuttynyalanylonnymphoakenoakumoaredoasesoasisoastsoatenoathsobeah" + "obeliobeseobeysobitsobjetoboesobolioccuroceanocherochreockerocreaoctadoctaloctan" + "octetoculiodderoddlyodeonodeumodiumodorsodouroecusoffaloffedofferoftenogeedogham" + "ogiveogledogleroglesogresohmicoiledoileroinksokapiokaysokrasoldenolderoldieoleic" + "oleinoleumoliveollasologyomasaomberombreomegaomensomitsoniononsetonticonyasoohed" + "oomphootidoozedoozesopahsopalsopensoperaopineopingopiumoptedopticoralsorangorate" + "orbitorcasorderoreadorganorielorlopornisorrisosierosmicotherottarotteroughtounce" + "oupheouseloustsoutdooutedouteroutgooutreouttaouzelouzosovalsovaryovateovensovers" + "overtovineovoidovoloovuleowingowletownedowneroxbowoxideoximeozonepacedpacerpaces" + "paceypachapackspactspaddypadrepaeanpaeonpaganpagedpagerpagespailspainspaintpairs" + "paisapaledpalerpalespallspallypalmspalmypalsypampapandapanedpanelpanespangapangs" + "panicpannepansypantopantspapalpapaspaperpappyparasparchparedparerparespareuparka" + "parksparkyparolparrsparryparsepartspartyparvepashapashmpassepastapastepastspasty" + "patchpatenpatespathspatinpatiopatlypatsypattypausepavanpavedpavespavidpavispawed" + "pawlspawnspaxespayedpayeepayerpeacepeachpeagspeakspeakypealspeanspearlpearspeart" + "peatypebaspecanpeckspedalpeekspeelspeenspeepspeerspeevepekanpekespekoepeltspenal" + "pencependspenispennapennepennipennypeonspeonypeppyperchperduperilperisperksperky" + "permsperrypersepervspeskypesospestopestspestypetalpeterpetitpettypeweepewitphage" + "phasepheonphialphishphloxphonephonsphonyphotophotsphylaphylepianopickspickypicot" + "piculpiecepierspietapietypiggypiingpikaspikedpikerpikespilafpilchpiledpileipiles" + "pillspillypilotpimpspinchpinedpinespineypingspinkopinkspinnapinnypinonpintapinto" + "pintspinuppionspiouspipedpiperpipespipitpiquepirogpistepitaspitchpithspithypiton" + "pittapivotpixelpixiepizzaplaceplageplaidplainplaitplaneplankplansplantplashplasm" + "plateplatsplatyplayaplaysplazapleadpleaspleatplebeplebsplenaplicapliedplierplies" + "ploceplodsplonkplopsplotsplowsployspluckplugsplumbplumeplumpplumsplumyplunkplush" + "poachpockspockypoddypoemspoesypoetspogeypoggepoilupointpoisepokedpokerpokespokey" + "pokiepolarpoledpolerpolespoliopolispolkapollspolyppolyspomespommyponceponcyponds" + "ponespongspoochpoodspooedpoofspoohspookapoolspoonspoopspopespoppapoppypopupporch" + "poredporerporesporgyporkyportsposedposerposespositpossepostspottopottypouchpoufs" + "poultpoundpourspoutspoutypowerpoxespramspranaprangprankprasepratepratsprawnprays" + "preenprepspresapresepressprexypreyspricepridepriedprierpriesprigsprimeprimoprimp" + "prinkprintprionpriorpriseprismprivyprizeprobeprodsproemprofsprolepromopromsprone" + "prongproofpropsproseprosyproudproveprowlprowsproxyprudeprunepsalmpshawpsoaspsych" + "pubespubicpubispuckapuckspudgypuffspuffypukedpukespukkapulaspuledpulerpulespulls" + "pulpspulpypulsepumaspumpspunchpungspungypunkspuntspupaepupalpupilpuppypureepurer" + "purgepurlspurrspursepursypushyputtoputtsputtypwnedpygmypylonpyoidpyrespyxespyxie" + "pzazzqiblaqophsquackquadsquaffquailquakequakyqualequalmquantquarkquartquashquasi" + "quassquaysqueanqueenqueerquellquernqueryquestqueuequickquidsquietquiffquillquilt" + "quinsquintquipsquipuquirequirkquirtquitequitsquoinquoitquotaquotequothrabbirabid" + "racedracerracesracksraconradarradiiradioradixradonraftsragasragedragerragesragga" + "ragisraidsrailsrainsrainyraiserajahrajesrakedrakerrakesralesrallyramenramieramps" + "ranceranchrandyraneerangerangyranksrantsrapedraperrapesrapidraredrarerraresrasps" + "raspyratalratanratedratelraterratesratheratiorattyravedravelravenraverravesravin" + "rawerrayonrazedrazeerazesrazoorazorreachreactreadsreadyrealmrealsreamsreapsrearm" + "rearsreatareaverebecrebelrebidrebusrebutrecapreccereconrectirectorecurrecutredan" + "redidredlyreduxredyereedsreedyreefsreeksreekyreelsreestreevereferrefitrefixrefry" + "regalregexregosrehabreifyreignreinsreiverejigrelaxrelayrelicremapremexremitremix" + "renalrendsrenesrenewreninrentsreorgrepayrepelreplyreppsreproreranrerunresatreset" + "resewresinresitresowrestsretchretieretroretryreuserevelrevetrevuerewedrheasrheum" + "rhinorhombrhumbrhymerialsriantriataricedricerricesricksriderridesridgeridgyriels" + "riferriffsrifleriftsrightrigidrigorriledrilesrillerillsrimedrimesrindsringsrinks" + "rinseriotsripenriperrisenriserrisesrishirisksriskyritesritzyrivalrivedrivenriver" + "rivesrivetriyalroachroadsroamsroansroarsroastrobedrobesrobinroblerobotrocksrocky" + "rodeorogerrogueroilsroilyrolesrollsromanromeorompsronderondoroodsroofsrooksrooky" + "roomsroomyrooseroostrootsropedroperropesroquerortsrosesrosinrotasrotlsrotorroues" + "rougeroughroundrouseroustrouteroutsrovedroverrovesrowanrowdyrowedrowelrowerroyal" + "rubelrubesrublerucherucksruddsruddyruderruffsrugbyruingruinsruledrulerrulesrumal" + "rumbarumenrummyrumorrumpsrunesrungsrunicrunnyruntsruntyrupeeruralrusesrushyrusks" + "rustsrustyruthsruttysabersabinsablesabotsabrasabresackssacrasadessadhusadlysaeta" + "safersafessagassagersagessaggysahibsaigasailssaintsaithsakersakessakissaladsalep" + "salessallysalmisalolsalonsalpasalsasaltssaltysalvesalvosambasamessameysandssandy" + "sanersangssapidsaporsappysaransardssargesarissarkysarossasinsassysataysatedsatem" + "satessatinsatyrsaucesaucysaunasaurysautesavedsaversavessavorsavoysavvysawedsawer" + "saxessayerscabsscadsscaldscalescalpscalyscampscamsscansscantscapescarescarfscarp" + "scarsscaryscatsscendscenescentschmoschwascionscoffscoldsconescoopscootscopescore" + "scornscourscoutscowlscowsscragscramscrapscreescrewscrimscripscrodscrubscrumscuba" + "scudoscudsscuffscullscumsscupsscurfscutascutescutssealsseamsseamysearsseatssebum" + "seccosectssedansedgesedgysedumseedsseedyseeksseelsseemsseepsseerssegnosegueseine" + "seiseseismseizeselahsellssemensemissendssennasenorsensesentesepalsepiasepoysepta" + "septsseraisererserfssergeserifserinserowserumserveservosetaesettssetupsevensever" + "sewansewedsewersexedsexessextsshackshadeshadsshadyshaftshagsshahsshakeshakoshaky" + "shaleshallshaltshameshamsshankshapeshardsharesharksharpshaveshawlshawmshayssheaf" + "shearshedssheensheepsheersheetsheikshelfshellshendshewnshewsshiedshiershiesshift" + "shillshimsshineshinsshinyshipsshireshirkshirrshirtshivashiveshivsshoalshoatshock" + "shoershoesshoneshonkshookshoolshoosshootshopsshoreshortshoteshotsshoutshoveshown" + "showsshowyshredshrewshrubshrugshuckshunsshuntshushshutsshyershylysibylsickosicks" + "sidedsidessidlesiegesievesiftssighssightsigilsigmasignssikassildssilkssilkysills" + "sillysilossiltssiltysilvasimarsimbasincesinessinewsingesingssinkssinussiredsiren" + "siressisalsisessissysitarsitedsitessitussixessixthsixtysizarsizedsizersizesskald" + "skateskeanskeetskegsskeinskelpskepsskewsskidsskiedskierskiesskiffskillskimpskims" + "skinkskinsskintskipsskirlskirrskirtskiteskitsskiveskoalskoshskuasskulkskullskunk" + "slabsslackslagsslainslakeslamsslangslantslapsslashslateslatsslatyslaveslayssleds" + "sleeksleepsleetsleptslewssliceslickslideslierslimeslimsslimyslingslinkslipsslits" + "slobssloesslogssloopslopeslopssloshslothslotsslowsslubssluedsluessluffslugsslump" + "slumsslungslunkslurpslursslushslyerslylyslypesmacksmallsmaltsmarmsmartsmashsmaze" + "smearsmellsmeltsmewssmilesmirksmitesmithsmocksmogssmokesmokosmokysmoltsmotesmuts" + "snacksnafusnagssnailsnakesnakysnapssnaresnarlsnathsneaksnecksneersnicksnidesniff" + "snipesnipssnitssnobssnogssnoodsnooksnoopsnootsnoresnortsnotssnoutsnowssnowysnubs" + "snuffsnugssoakssoapssoapysoarssoavesobersockssoclesodassofarsofassoftasoftysoggy" + "soilssolansolarsoldosoledsolessolidsolonsolossolussolvesomassonarsondesonessongs" + "sonicsonlysonnysookssookysoothsootysoporsoppysorbssorersoressorgosorrysortasorts" + "sorussoughsoukssoulssoundsoupssoupysourssousesouthsowedsowerspacespadespahispake" + "spallspamsspangspankspanssparesparksparsspasmspatespatsspawnspaysspeakspearspeck" + "specsspeedspellspeltspendspentspeosspermspewsspicaspicespicyspiedspielspierspies" + "spiffspikespikyspilespillspiltspinespinsspinyspirespiryspitespitsspitzspivssplat" + "splaysplitspoilspokespoofspookspoolspoonspoorsporesportspotsspoutspragspratspray" + "spreesprigspritsprogspruespudsspuedspuesspumespumyspunkspurnspursspurtsputasquab" + "squadsquatsquibsquidsrutistabsstackstaffstagestagsstagystaidstainstairstakestale" + "stalkstallstampstandstanestangstankstaphstarestarkstarsstartstashstatestatsstave" + "stayssteadsteakstealsteamsteedsteelsteepsteersteinstelastelestemsstenostentsteps" + "steresternstetsstewsstichstickstiesstiffstilestillstiltstingstinkstintstipestirk" + "stirsstoatstockstoicstokestolestomastompstonestonystoodstookstoolstoopstopestops" + "storestorkstormstorystossstoupstourstoutstovestowsstrapstrawstraystreestrepstrew" + "striastripstropstrowstroystrumstrutstubsstuckstudsstudystuffstullstumpstungstunk" + "stunsstuntstupastupestylestylisuavesuckssucresudorsudsysuedesuetysugarsuingsuint" + "suitesuitssulcisulfasulkssulkysullysumacsummasumpssunnysunupsupersuprasurahsural" + "surassurdssurersurfssurgesurgysurlysurrasushisutraswabsswageswagsswainswaleswami" + "swampswankswansswapsswardswarmswartswashswathswatsswaysswearsweatswedesweepsweet" + "swellsweptswiftswigsswillswimsswineswingswinkswipeswirlswishswizzswoonswoopsword" + "sworeswornswotsswungsyceesylphsyncssynodsynthsyruptabbytabestablatabletabootabor" + "tacettachetacittackstackytacostaelstaffytafiataigatailstainttakastakentakertakes" + "takintalastalertalestalkstalkytallytalontaluktalustamedtamertamestamistammytamps" + "tangotangstangytankatankstansytantotapastapedtapertapestapirtapistardytaredtares" + "targetarnstarostarottarpstarrytarsitartstartytasertaskstassetastetastytatertatty" + "taunttaupetawnytaxedtaxertaxestaxistaxontayratazzateachteakstealsteamstearsteary" + "teaseteatstechstechyteddyteemsteensteenyteethtelextelictellstellytempotempstempt" + "tenchtendstenettengeteniatennetennotenontenortensetenthtentstepeetepidterceterms" + "ternsterraterryterseteslatestateststestytethstetratextsthanethankthawsthebetheca" + "theestheftthegntheirthemetherethesethetathewsthewythickthiefthighthillthinething" + "thinkthinsthiolthirdtholethongthornthorpthosethousthreethrewthrobthroethrowthrum" + "thudsthugsthujathumbthumpthuyathymetiaratibiaticaltickstidaltidedtidestierstiffs" + "tigertighttigontildetiledtilertilestillstilthtiltstimedtimertimestimidtineatined" + "tinestingetingstinnytintstipsytiredtirestitantitchtitertithetitistitletitretizzy" + "toadstoadytoasttodaytoddytoeastoffstogastoiletoilstokaytokedtokentokestolantolar" + "tollstollytolustolyltombstomestonaltonedtonertonestongatongstonictonnetonustools" + "toothtootstopaztopedtopeetopertopestopictoquetorchtoriitorrstorsetorsktorsotorte" + "tortstorustotaltotedtotemtotertotestouchtoughtourstoutstowedtoweltowertownstoxic" + "toxintoyedtracetracktracttradetrailtraintraittramptramstrapstrashtrasstravetrawl" + "traystreadtreattreedtreentreestrekstrendtresstrewstreystriadtrialtribetricetrick" + "triedtriertriestriketrilltrimstrinetriostripetripstritetroattrolltromptronatroop" + "tropetrothtrotstrouttrovetrowstroystrucetrucktruedtruertruestrugstrulltrulytrump" + "trunktrusstrusttruthtrymatrysttsarstubaltubastubbytubedtubertubestuckstuftstufty" + "tuliptulletumidtummytumortunastunedtunertunestunictunnytupletuqueturboturdsturfs" + "turfyturnsturpstushytuskstutortuttituttytutustuxestwaintwangtweaktweedtweentweet" + "twerktwerptwicetwigstwilltwinetwinktwinstwirltwisttwitstwixttyingtykestypaltyped" + "typestypostyrestyrosudderuhlanukaseulcerulemaulnaeulnarultraumbelumberumbraumiak" + "umpedunaptunarmunbarunbiduncapuncleuncutunderundidundueunfedunfitunfixunifyunion" + "uniteunitsunityunjamunlayunlitunmanunmetunpegunpenunpinunrigunsayunsetunsexuntie" + "untilunwedunwonunzipupenduppedupperupseturbanuredourgedurgerurgesurialurineusage" + "usersusherusingusualusurpusuryuteriutileutteruveasuvulavagalvaguevagusvalesvalet" + "validvalorvalsevaluevalvevampsvampyvandavanesvapedvapesvapidvaporvarasvariavarix" + "varusvarvevasesvastsvastyvaticvaultvauntvedicveepsveersveeryveganvegesveilsveins" + "veinyvelarveldsvelumvenaevenalvendsvengeveninvenomventsvenueverbsvereyvergeversa" + "verseversoverstvertuvervevestavestsvetchvetervexedvexesvialsviandvibesvicarviced" + "vicesvideoviewsviewyvigilvigorvilervillavillivimenvinesvinicvinylviolaviolsviper" + "viralvireovirgavirtuvirusvisasvisedvisesvisitvisorvistavitaevitalvittavivasvivid" + "vixenvocalvodkavoguevoicevoidsvoilavoilevolarvolesvoltsvolvavomervomitvotedvoter" + "votesvouchvougevowedvowelvowervulvavyingwackewackowackswackywadedwaderwadeswadge" + "wadiswaferwaftswagedwagerwageswagonwahoowaifswailswainswaistwaitswaivewakedwaken" + "wakeswaledwaleswalkswallswallywaltzwandswanedwaneswanlywannawantswardswareswarms" + "warnswarpswartswartywashywaspswastewatchwaterwattswavedwaverwaveswaxedwaxenwaxes" + "wazoowealdwealsweanswearswearyweavewebbyweberwedgeweedsweedyweeksweensweenyweeps" + "weepyweestweftsweighweirdweirswekasweldswellswellywelshweltswenchwendswershwetly" + "whackwhalewhamswhapswharfwhatswhealwheatwheelwheenwhelkwhelmwhelpwhenswherewhets" + "whichwhiffwhilewhimswhinewhinswhinywhipswhiptwhirlwhirrwhirswhishwhiskwhistwhite" + "whitswhitywhizzwholewhompwhoopwhopswhorlwhosewhosowhupswickswidenwiderwideswidow" + "widthwieldwightwikiswildswiledwileswillswillywiltswimpswimpywincewinchwindswindy" + "winedwineswingswinkswinoswinzewipedwiperwipeswiredwirerwireswirrawisedwisenwiser" + "wiseswispswispywitchwithewithywittywivedwiveswizenwoaldwodgewokenwoldswolfswoman" + "wombswomenwonkswonkywoodswoodywooedwooerwoofswoolswoopswoozywordswordyworksworld" + "wormswormyworryworseworstworthwouldwoundwovenwowedwrackwrapswrathwreakwreckwrens" + "wrestwringwristwritewritswrongwrotewrothwrungwryerwrylywurstwussyxebecxeniaxenon" + "xericxeroxxylemxylolyabbyyachtyahooyakkayamenyanksyapokyaponyappyyardsyarnsyawed" + "yawlsyawnsyawpsyeahsyeansyearnyearsyeastyeggsyellsyelpsyentayesesyetisyieldyikes" + "yobboyodelyodleyogicyogisyokedyokelyokesyolksyonksyoungyoursyouseyouthyowlsyucca" + "yuckyyukkyyulanyummyyurtszackszairezamiazappyzarfszayinzazenzebeczebrazebuszeros" + "zestszestyzetaszibetzilchzincszineszingszingyzippyzitiszlotyzonalzonedzoneszooid" + "zoomszoril" + "";

// src/worker/data/puzzles.ts
var SCHEDULE = [
  "spark",
  "brave",
  "cloud",
  "mango",
  "quilt",
  "frost",
  "otter",
  "pixel",
  "maple",
  "solar",
  "cocoa",
  "chime",
  "jolly",
  "merry",
  "relax",
  "scarf",
  "piano",
  "wheat",
  "lunar",
  "toast",
  "fresh",
  "habit",
  "brisk",
  "giant",
  "honey",
  "vivid",
  "crumb",
  "zebra",
  "flute",
  "storm",
  "cabin",
  "dough",
  "knack",
  "orbit",
  "jewel",
  "swirl",
  "tulip",
  "quest",
  "ember",
  "plume",
  "kayak",
  "glide"
];
var ANSWERS = [
  "abide",
  "actor",
  "acorn",
  "acute",
  "adapt",
  "admit",
  "adopt",
  "adult",
  "agent",
  "agile",
  "agree",
  "ahead",
  "aisle",
  "alarm",
  "album",
  "alert",
  "alien",
  "align",
  "alive",
  "alley",
  "allow",
  "alloy",
  "alone",
  "along",
  "aloud",
  "alpha",
  "altar",
  "alter",
  "amber",
  "amaze",
  "amend",
  "ample",
  "amuse",
  "angel",
  "anger",
  "angle",
  "angry",
  "ankle",
  "apart",
  "apple",
  "apply",
  "apron",
  "arena",
  "argue",
  "arise",
  "aroma",
  "arrow",
  "aside",
  "asset",
  "atlas",
  "attic",
  "audio",
  "audit",
  "avoid",
  "awake",
  "award",
  "aware",
  "awful",
  "bacon",
  "badge",
  "bagel",
  "baker",
  "basic",
  "basin",
  "batch",
  "beach",
  "beard",
  "beast",
  "begin",
  "belly",
  "below",
  "bench",
  "berry",
  "birth",
  "black",
  "blade",
  "blame",
  "bland",
  "blank",
  "blast",
  "blaze",
  "bleak",
  "blend",
  "bless",
  "blind",
  "blink",
  "bliss",
  "block",
  "blond",
  "blood",
  "bloom",
  "bluff",
  "blunt",
  "blush",
  "board",
  "boast",
  "bonus",
  "boost",
  "booth",
  "bossy",
  "bound",
  "brain",
  "brake",
  "brand",
  "brass",
  "brave",
  "bread",
  "break",
  "breed",
  "brick",
  "bride",
  "brief",
  "bring",
  "brink",
  "brisk",
  "broad",
  "brook",
  "broom",
  "broth",
  "brown",
  "brush",
  "buddy",
  "budge",
  "build",
  "bulky",
  "bunch",
  "bunny",
  "burst",
  "buyer",
  "cabin",
  "cable",
  "camel",
  "candy",
  "canoe",
  "canal",
  "cargo",
  "carry",
  "carve",
  "catch",
  "cause",
  "cedar",
  "chain",
  "chair",
  "chalk",
  "champ",
  "chant",
  "chaos",
  "charm",
  "chart",
  "chase",
  "cheap",
  "cheat",
  "check",
  "cheek",
  "cheer",
  "chess",
  "chest",
  "chick",
  "chief",
  "child",
  "chill",
  "chime",
  "chirp",
  "choir",
  "chord",
  "chore",
  "chunk",
  "cider",
  "cinch",
  "civic",
  "civil",
  "claim",
  "clamp",
  "clash",
  "clasp",
  "class",
  "clean",
  "clear",
  "clerk",
  "click",
  "cliff",
  "climb",
  "cling",
  "cloak",
  "clock",
  "clone",
  "close",
  "cloth",
  "cloud",
  "clown",
  "coach",
  "coast",
  "cobra",
  "cocoa",
  "comet",
  "comic",
  "coral",
  "couch",
  "cough",
  "count",
  "court",
  "cover",
  "crack",
  "craft",
  "crane",
  "crash",
  "crate",
  "crawl",
  "crazy",
  "cream",
  "creek",
  "crest",
  "crisp",
  "crowd",
  "crown",
  "crude",
  "crumb",
  "crush",
  "crust",
  "cubic",
  "curly",
  "curve",
  "cycle",
  "daily",
  "dairy",
  "daisy",
  "dance",
  "decay",
  "decor",
  "delay",
  "delta",
  "dense",
  "depth",
  "diary",
  "digit",
  "diner",
  "dirty",
  "ditch",
  "diver",
  "dizzy",
  "dodge",
  "donor",
  "doubt",
  "dough",
  "draft",
  "drain",
  "drama",
  "drape",
  "dread",
  "dream",
  "dress",
  "drift",
  "drill",
  "drink",
  "drive",
  "drone",
  "dryer",
  "dusty",
  "dwell",
  "eager",
  "eagle",
  "early",
  "earth",
  "easel",
  "ebony",
  "eerie",
  "eight",
  "elbow",
  "elder",
  "elect",
  "elite",
  "ember",
  "empty",
  "enemy",
  "enjoy",
  "enter",
  "entry",
  "equal",
  "equip",
  "erase",
  "error",
  "erupt",
  "essay",
  "event",
  "exact",
  "exile",
  "exist",
  "extra",
  "fable",
  "facet",
  "faint",
  "fairy",
  "faith",
  "false",
  "fancy",
  "fault",
  "feast",
  "fence",
  "ferry",
  "fetch",
  "fever",
  "field",
  "fiery",
  "fifth",
  "fifty",
  "fight",
  "final",
  "flair",
  "flame",
  "flash",
  "flask",
  "fleet",
  "flick",
  "fling",
  "float",
  "flock",
  "flood",
  "floor",
  "flora",
  "flour",
  "fluff",
  "fluid",
  "flute",
  "focus",
  "foggy",
  "force",
  "forge",
  "forty",
  "forum",
  "found",
  "frame",
  "frank",
  "fraud",
  "fresh",
  "frost",
  "fruit",
  "fudge",
  "funny",
  "fussy",
  "fuzzy",
  "gauge",
  "giant",
  "glare",
  "glass",
  "gleam",
  "glide",
  "globe",
  "gloom",
  "glory",
  "gloss",
  "glove",
  "gnome",
  "goose",
  "grace",
  "grade",
  "grain",
  "grand",
  "grant",
  "grape",
  "graph",
  "grasp",
  "grass",
  "grave",
  "gravy",
  "great",
  "greed",
  "green",
  "greet",
  "grill",
  "grind",
  "groan",
  "groom",
  "gross",
  "group",
  "grove",
  "growl",
  "guard",
  "guess",
  "guest",
  "guide",
  "guild",
  "guilt",
  "gusto",
  "habit",
  "happy",
  "hardy",
  "harsh",
  "haste",
  "hatch",
  "haunt",
  "haven",
  "heart",
  "heavy",
  "hedge",
  "hefty",
  "hello",
  "hinge",
  "hippo",
  "hobby",
  "hoist",
  "honey",
  "horse",
  "hotel",
  "hound",
  "house",
  "hover",
  "human",
  "humid",
  "hurry",
  "husky",
  "icing",
  "ideal",
  "idiom",
  "igloo",
  "image",
  "imply",
  "inbox",
  "index",
  "inner",
  "input",
  "irony",
  "issue",
  "ivory",
  "jelly",
  "jewel",
  "joint",
  "joker",
  "jolly",
  "judge",
  "juice",
  "juicy",
  "jumbo",
  "jumpy",
  "kayak",
  "kebab",
  "knack",
  "knead",
  "kneel",
  "knock",
  "koala",
  "label",
  "ladle",
  "lance",
  "large",
  "laser",
  "latch",
  "later",
  "laugh",
  "layer",
  "learn",
  "lease",
  "leash",
  "least",
  "leave",
  "ledge",
  "lemon",
  "level",
  "lever",
  "light",
  "lilac",
  "limit",
  "linen",
  "liner",
  "lodge",
  "lofty",
  "logic",
  "loose",
  "lotus",
  "lower",
  "loyal",
  "lucky",
  "lunar",
  "lunch",
  "lyric",
  "magic",
  "major",
  "maker",
  "mango",
  "maple",
  "march",
  "marsh",
  "match",
  "mayor",
  "medal",
  "media",
  "melon",
  "mercy",
  "merit",
  "merry",
  "metal",
  "mimic",
  "mince",
  "minor",
  "minus",
  "mirth",
  "model",
  "moist",
  "money",
  "month",
  "moose",
  "moral",
  "motor",
  "motto",
  "mound",
  "mount",
  "mouse",
  "mouth",
  "movie",
  "muddy",
  "mural",
  "music",
  "naive",
  "naval",
  "nerve",
  "never",
  "niche",
  "night",
  "ninja",
  "noble",
  "noise",
  "north",
  "notch",
  "novel",
  "nudge",
  "nurse",
  "nylon",
  "oasis",
  "ocean",
  "offer",
  "often",
  "olive",
  "onion",
  "opera",
  "orbit",
  "order",
  "organ",
  "otter",
  "ounce",
  "outer",
  "owner",
  "oxide",
  "ozone",
  "paint",
  "panel",
  "panic",
  "paper",
  "party",
  "pasta",
  "paste",
  "patch",
  "patio",
  "pause",
  "peace",
  "peach",
  "pearl",
  "pedal",
  "penny",
  "perch",
  "peril",
  "petal",
  "phase",
  "phone",
  "photo",
  "piano",
  "piece",
  "pilot",
  "pinch",
  "pitch",
  "pixel",
  "pizza",
  "place",
  "plain",
  "plane",
  "plank",
  "plant",
  "plate",
  "plaza",
  "plead",
  "pluck",
  "plumb",
  "plume",
  "plump",
  "plush",
  "point",
  "poise",
  "polar",
  "porch",
  "pouch",
  "pound",
  "power",
  "prank",
  "press",
  "price",
  "pride",
  "prime",
  "print",
  "prior",
  "prism",
  "prize",
  "probe",
  "prone",
  "proof",
  "proud",
  "prove",
  "prune",
  "pulse",
  "punch",
  "pupil",
  "puppy",
  "purse",
  "quack",
  "quail",
  "quake",
  "queen",
  "query",
  "quest",
  "queue",
  "quick",
  "quiet",
  "quilt",
  "quirk",
  "quota",
  "quote",
  "radar",
  "radio",
  "rainy",
  "raise",
  "rally",
  "ranch",
  "range",
  "rapid",
  "raven",
  "razor",
  "reach",
  "react",
  "ready",
  "realm",
  "rebel",
  "refer",
  "reign",
  "relax",
  "relay",
  "renew",
  "reply",
  "rhyme",
  "ridge",
  "right",
  "rigid",
  "rinse",
  "ripen",
  "risky",
  "rival",
  "river",
  "roast",
  "robin",
  "robot",
  "rocky",
  "rodeo",
  "rogue",
  "rough",
  "round",
  "route",
  "royal",
  "rugby",
  "ruler",
  "rural",
  "rusty",
  "salad",
  "salon",
  "salsa",
  "salty",
  "sandy",
  "sauce",
  "sauna",
  "scale",
  "scare",
  "scarf",
  "scary",
  "scene",
  "scent",
  "scold",
  "scone",
  "scoop",
  "scope",
  "score",
  "scout",
  "scrap",
  "screw",
  "scrub",
  "seize",
  "sense",
  "serve",
  "setup",
  "seven",
  "shade",
  "shady",
  "shaft",
  "shake",
  "shaky",
  "shape",
  "share",
  "shark",
  "sharp",
  "shave",
  "shawl",
  "sheep",
  "sheer",
  "sheet",
  "shelf",
  "shell",
  "shift",
  "shine",
  "shiny",
  "shirt",
  "shock",
  "shore",
  "short",
  "shout",
  "shove",
  "shrug",
  "siege",
  "sight",
  "silky",
  "silly",
  "siren",
  "sixty",
  "skate",
  "skill",
  "skirt",
  "skull",
  "slate",
  "sleek",
  "sleep",
  "sleet",
  "slice",
  "slide",
  "slime",
  "sling",
  "slope",
  "sloth",
  "smart",
  "smash",
  "smell",
  "smile",
  "smoke",
  "snack",
  "snail",
  "snake",
  "snare",
  "sneak",
  "sniff",
  "snore",
  "snowy",
  "solar",
  "solid",
  "solve",
  "sonic",
  "sorry",
  "sound",
  "south",
  "space",
  "spade",
  "spare",
  "spark",
  "speak",
  "spear",
  "speed",
  "spell",
  "spend",
  "spice",
  "spicy",
  "spike",
  "spill",
  "spine",
  "split",
  "spoil",
  "spoon",
  "sport",
  "spray",
  "squad",
  "squid",
  "stack",
  "staff",
  "stage",
  "stain",
  "stair",
  "stake",
  "stale",
  "stall",
  "stamp",
  "stand",
  "stare",
  "start",
  "state",
  "steak",
  "steal",
  "steam",
  "steel",
  "steep",
  "steer",
  "stern",
  "stick",
  "stiff",
  "still",
  "sting",
  "stock",
  "stomp",
  "stone",
  "stool",
  "store",
  "storm",
  "story",
  "stove",
  "straw",
  "stray",
  "strip",
  "study",
  "stuff",
  "stump",
  "style",
  "sugar",
  "suite",
  "sunny",
  "super",
  "surge",
  "swamp",
  "swarm",
  "sweat",
  "sweep",
  "sweet",
  "swell",
  "swift",
  "swing",
  "swirl",
  "sword",
  "syrup",
  "table",
  "tally",
  "tango",
  "taste",
  "tasty",
  "teach",
  "teeth",
  "tempo",
  "tense",
  "tenth",
  "thank",
  "theft",
  "theme",
  "thick",
  "thief",
  "thing",
  "think",
  "third",
  "thorn",
  "three",
  "throw",
  "thumb",
  "thump",
  "tiger",
  "tight",
  "timer",
  "title",
  "toast",
  "today",
  "token",
  "topaz",
  "topic",
  "torch",
  "total",
  "totem",
  "touch",
  "tough",
  "towel",
  "tower",
  "toxic",
  "trace",
  "track",
  "trade",
  "trail",
  "train",
  "trait",
  "trash",
  "tread",
  "treat",
  "trend",
  "trial",
  "tribe",
  "trick",
  "troop",
  "trout",
  "truck",
  "trunk",
  "trust",
  "truth",
  "tulip",
  "twist",
  "uncle",
  "under",
  "unify",
  "union",
  "unite",
  "unity",
  "upper",
  "upset",
  "urban",
  "usage",
  "usher",
  "usual",
  "utter",
  "vague",
  "valid",
  "value",
  "valve",
  "vault",
  "vegan",
  "venom",
  "venue",
  "verse",
  "video",
  "vinyl",
  "viola",
  "viper",
  "virus",
  "visit",
  "visor",
  "vital",
  "vivid",
  "vocal",
  "voice",
  "voter",
  "vowel",
  "wafer",
  "wagon",
  "waist",
  "waltz",
  "watch",
  "water",
  "weary",
  "weave",
  "wedge",
  "weigh",
  "weird",
  "whale",
  "wheat",
  "wheel",
  "whirl",
  "whisk",
  "white",
  "whole",
  "width",
  "wield",
  "windy",
  "witch",
  "world",
  "worry",
  "worth",
  "wrath",
  "wreck",
  "wrist",
  "write",
  "wrong",
  "yacht",
  "yearn",
  "yeast",
  "yield",
  "young",
  "youth",
  "yummy",
  "zebra"
];

// src/worker/puzzles.ts
var dictionary = null;
function isValidGuess(word) {
  if (!dictionary) {
    dictionary = new Set;
    for (let i = 0;i < DICTIONARY_WORDS.length; i += 5)
      dictionary.add(DICTIONARY_WORDS.slice(i, i + 5));
  }
  return dictionary.has(word);
}
function rng(seed) {
  let h = 2166136261;
  for (let i = 0;i < seed.length; i++)
    h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function seededShuffle(items, seed) {
  const out = [...items];
  const next = rng(seed);
  for (let i = out.length - 1;i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
var rest = null;
var cycles = new Map;
function unscheduled() {
  if (!rest) {
    const scheduled = new Set(SCHEDULE);
    rest = seededShuffle(ANSWERS.filter((word) => !scheduled.has(word)), "wordbuff:after-schedule");
  }
  return rest;
}
function cycle(n) {
  let order = cycles.get(n);
  if (!order) {
    order = seededShuffle(ANSWERS, `wordbuff:cycle:${n}`);
    const before = n === 0 ? unscheduled().at(-1) ?? SCHEDULE.at(-1) : cycle(n - 1).at(-1);
    if (order[0] === before && order.length > 1)
      [order[0], order[1]] = [order[1], order[0]];
    if (cycles.size > 8)
      cycles.clear();
    cycles.set(n, order);
  }
  return order;
}
function answerForDay(day) {
  if (!Number.isInteger(day) || day < 1)
    throw new Error(`No puzzle for day ${day}`);
  if (day <= SCHEDULE.length)
    return SCHEDULE[day - 1];
  let k = day - SCHEDULE.length - 1;
  const after = unscheduled();
  if (k < after.length)
    return after[k];
  k -= after.length;
  return cycle(Math.floor(k / ANSWERS.length))[k % ANSWERS.length];
}

// src/worker/verify-game-token.ts
var FREEBUFF_GAME_TOKEN_ISSUER = "https://freebuff.com/community-games";
var FREEBUFF_GAME_TOKEN_TYP = "fb-game+jwt";
var FREEBUFF_JWKS_URL = "https://freebuff.com/oidc/jwks";
var FREEBUFF_FRAME_ANCESTORS_CSP = "frame-ancestors 'self' https://freebuff.com https://*.freebuff.com http://localhost:* http://127.0.0.1:*";
var OFFICIAL_FREEBUFF_HOST_PATTERN = /^[a-z0-9-]+\.freebuff\.(site|page|app)$/i;
var BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;
var SUB_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var MAX_TOKEN_BYTES = 4096;
var MAX_TOKEN_TTL_SECONDS = 3600;
var CLOCK_SKEW_SECONDS = 30;
var JWKS_CACHE_TTL_MS = 15 * 60000;
var JWKS_REFRESH_COOLDOWN_MS = 30000;
var DEFAULT_SESSION_TTL_MS = 7 * 86400000;
var jwksCache = new Map;
function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0;i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(input) {
  if (!input || !BASE64URL_SEGMENT.test(input))
    return null;
  const padLen = (4 - input.length % 4) % 4;
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  try {
    const binary = atob(base64);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0;i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}
function decodeJsonSegment(segment) {
  const bytes = fromBase64Url(segment);
  if (!bytes)
    return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    return parsed;
  } catch {
    return null;
  }
}
function isLoopbackHostname(hostname) {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}
function isOfficialFreebuffSiteOrigin(origin) {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) {
      return false;
    }
    return OFFICIAL_FREEBUFF_HOST_PATTERN.test(parsed.hostname);
  } catch {
    return false;
  }
}
function resolveExpectedOrigin(request, env) {
  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return null;
  }
  const configured = env?.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.username || parsed.password)
        return null;
      if (parsed.protocol === "https:")
        return parsed.origin;
      if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
        return parsed.origin;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (reqUrl.protocol === "http:" && isLoopbackHostname(reqUrl.hostname)) {
    return reqUrl.origin;
  }
  if (isOfficialFreebuffSiteOrigin(reqUrl.origin)) {
    return reqUrl.origin;
  }
  return null;
}
function isSameOriginWrite(request, expectedOrigin) {
  if (!expectedOrigin)
    return false;
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    return originHeader === expectedOrigin;
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  return true;
}
function extractBearerToken(request) {
  const auth = request.headers.get("authorization");
  if (!auth || !auth.toLowerCase().startsWith("bearer "))
    return null;
  const token = auth.slice(7).trim();
  if (!token || token.length > MAX_TOKEN_BYTES)
    return null;
  return token;
}
function isBridgeJwtFormat(token) {
  if (!token || token.length > MAX_TOKEN_BYTES || !token.startsWith("eyJ"))
    return false;
  const parts = token.split(".");
  return parts.length === 3 && BASE64URL_SEGMENT.test(parts[0]) && BASE64URL_SEGMENT.test(parts[1]) && BASE64URL_SEGMENT.test(parts[2]);
}
function sanitizePlayerHandle(raw, fallback) {
  if (typeof raw !== "string")
    return fallback;
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 24);
  return cleaned.length >= 2 ? cleaned : fallback;
}
function sanitizeDisplayName(raw, fallback) {
  if (typeof raw !== "string")
    return fallback;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 32);
  return cleaned.length >= 1 ? cleaned : fallback;
}
async function sha256Hex(value) {
  const encoded = new TextEncoder().encode(value);
  const buf = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  buf.set(encoded);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function createOpaqueSessionToken() {
  const bytes = new Uint8Array(new ArrayBuffer(32));
  crypto.getRandomValues(bytes);
  const token = `fbs_${toBase64Url(bytes)}`;
  const tokenHash = await sha256Hex(token);
  return { token, tokenHash };
}
async function importRsaVerifyKey(jwk) {
  if (jwk.kty !== "RSA")
    return null;
  if (jwk.use && jwk.use !== "sig")
    return null;
  if (jwk.alg && jwk.alg !== "RS256")
    return null;
  if (typeof jwk.n !== "string" || typeof jwk.e !== "string")
    return null;
  try {
    return await crypto.subtle.importKey("jwk", {
      kty: "RSA",
      n: jwk.n,
      e: jwk.e,
      alg: "RS256",
      ext: false
    }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  } catch {
    return null;
  }
}
async function importJwkSet(set) {
  const map = new Map;
  if (!set || !Array.isArray(set.keys))
    return map;
  for (const jwk of set.keys) {
    if (!jwk || typeof jwk.kid !== "string" || !jwk.kid)
      continue;
    const key = await importRsaVerifyKey(jwk);
    if (key)
      map.set(jwk.kid, key);
  }
  return map;
}
async function loadVerificationKey(kid, options, nowMs) {
  if (options.jwks) {
    const keys = await importJwkSet(options.jwks);
    return keys.get(kid) ?? null;
  }
  const url = options.jwksUrl ?? FREEBUFF_JWKS_URL;
  const cached = jwksCache.get(url);
  const cacheFresh = cached && nowMs - cached.fetchedAt < JWKS_CACHE_TTL_MS;
  if (cacheFresh) {
    const hit = cached.keysByKid.get(kid);
    if (hit)
      return hit;
    if (nowMs - cached.fetchedAt < JWKS_REFRESH_COOLDOWN_MS) {
      return null;
    }
  }
  const doFetch = options.fetchImpl ?? fetch;
  try {
    const response = await doFetch(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok)
      return cached?.keysByKid.get(kid) ?? null;
    const parsed = await response.json();
    const keysByKid = await importJwkSet(parsed);
    jwksCache.set(url, { fetchedAt: nowMs, keysByKid });
    return keysByKid.get(kid) ?? null;
  } catch {
    return cached?.keysByKid.get(kid) ?? null;
  }
}
async function verifyFreebuffGameToken(token, options) {
  if (!options.expectedOrigin || !isBridgeJwtFormat(token))
    return null;
  const parts = token.split(".");
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJsonSegment(headerB64);
  if (!header)
    return null;
  if (header.alg !== "RS256")
    return null;
  if (header.typ !== FREEBUFF_GAME_TOKEN_TYP)
    return null;
  if (typeof header.kid !== "string" || !header.kid || header.kid.length > 128)
    return null;
  const payload = decodeJsonSegment(payloadB64);
  if (!payload)
    return null;
  if (payload.iss !== FREEBUFF_GAME_TOKEN_ISSUER)
    return null;
  if (typeof payload.aud !== "string" || payload.aud !== options.expectedOrigin)
    return null;
  if (typeof payload.sub !== "string" || !SUB_PATTERN.test(payload.sub))
    return null;
  if (typeof payload.postId !== "string" || !UUID_PATTERN.test(payload.postId))
    return null;
  const nowMs = options.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp))
    return null;
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat))
    return null;
  if (payload.exp <= nowSec - CLOCK_SKEW_SECONDS)
    return null;
  if (payload.iat > nowSec + 60)
    return null;
  const lifetime = payload.exp - payload.iat;
  if (lifetime <= 0 || lifetime > MAX_TOKEN_TTL_SECONDS)
    return null;
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf))
      return null;
    if (payload.nbf > nowSec + CLOCK_SKEW_SECONDS)
      return null;
  }
  const signatureBytes = fromBase64Url(sigB64);
  if (!signatureBytes)
    return null;
  const key = await loadVerificationKey(header.kid, options, nowMs);
  if (!key)
    return null;
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signingBuf = new Uint8Array(new ArrayBuffer(signingInput.byteLength));
  signingBuf.set(signingInput);
  let valid = false;
  try {
    valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signatureBytes, signingBuf);
  } catch {
    return null;
  }
  if (!valid)
    return null;
  const fallbackHandle = `player_${payload.sub.slice(0, 8).toLowerCase()}`;
  const handle = sanitizePlayerHandle(payload.handle, fallbackHandle);
  const displayName = sanitizeDisplayName(payload.name ?? payload.displayName, handle);
  const avatarUrl = typeof payload.avatar === "string" && payload.avatar.startsWith("https://") ? payload.avatar.slice(0, 512) : null;
  const league = payload.league === "bronze" || payload.league === "silver" || payload.league === "gold" ? payload.league : null;
  return {
    sub: payload.sub,
    postId: payload.postId,
    handle,
    displayName,
    avatarUrl,
    league,
    exp: payload.exp,
    iat: payload.iat,
    aud: payload.aud
  };
}
function createGameSessionStore(config) {
  const ttlMs = config?.ttlMs ?? DEFAULT_SESSION_TTL_MS;
  const guestPrefix = config?.guestPrefix ?? "player";
  const readyDbs = new WeakMap;
  const memorySessions = new Map;
  async function ensureSessionsTable(db) {
    let pending = readyDbs.get(db);
    if (!pending) {
      pending = db.prepare("CREATE TABLE IF NOT EXISTS fb_game_sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT NOT NULL, authenticated INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL, expires_at INTEGER NOT NULL)").run().then(() => {
        return;
      }).catch((err) => {
        readyDbs.delete(db);
        throw err;
      });
      readyDbs.set(db, pending);
    }
    await pending;
  }
  async function saveSession(row, db) {
    if (db) {
      await ensureSessionsTable(db);
      await db.prepare("INSERT OR REPLACE INTO fb_game_sessions (token_hash, player_id, handle, display_name, authenticated, origin, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(row.token_hash, row.player_id, row.handle, row.display_name, row.authenticated, row.origin, row.expires_at).run();
      return;
    }
    if (memorySessions.size > 4096)
      memorySessions.clear();
    memorySessions.set(row.token_hash, row);
  }
  async function lookupSession(tokenHash, expectedOrigin, nowMs, db) {
    let row = null;
    if (db) {
      await ensureSessionsTable(db);
      row = await db.prepare("SELECT token_hash, player_id, handle, display_name, authenticated, origin, expires_at FROM fb_game_sessions WHERE token_hash = ? AND origin = ? AND expires_at > ?").bind(tokenHash, expectedOrigin, nowMs).first();
    } else {
      const mem = memorySessions.get(tokenHash);
      if (mem && mem.origin === expectedOrigin && mem.expires_at > nowMs) {
        row = mem;
      }
    }
    if (!row)
      return null;
    return {
      playerId: row.player_id,
      handle: row.handle,
      displayName: row.display_name,
      authenticated: row.authenticated === 1,
      origin: row.origin
    };
  }
  function verifyOpts(expectedOrigin, override) {
    return {
      expectedOrigin,
      jwksUrl: override?.jwksUrl ?? config?.jwksUrl,
      jwks: override?.jwks ?? config?.jwks,
      fetchImpl: override?.fetchImpl ?? config?.fetchImpl,
      nowMs: override?.nowMs ?? config?.nowMs?.()
    };
  }
  return {
    async authenticateRequest(request, expectedOrigin, db, override) {
      if (!expectedOrigin)
        return null;
      const bearer = extractBearerToken(request);
      if (!bearer)
        return null;
      if (isBridgeJwtFormat(bearer)) {
        const verified = await verifyFreebuffGameToken(bearer, verifyOpts(expectedOrigin, override));
        if (!verified)
          return null;
        return {
          playerId: `fb:${verified.sub}`,
          handle: verified.handle,
          displayName: verified.displayName,
          authenticated: true,
          origin: expectedOrigin,
          avatarUrl: verified.avatarUrl,
          league: verified.league
        };
      }
      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now();
      const tokenHash = await sha256Hex(bearer);
      return lookupSession(tokenHash, expectedOrigin, nowMs, db);
    },
    async issueSession(input, expectedOrigin, db, override) {
      if (!expectedOrigin) {
        return { ok: false, status: 403, error: "Untrusted site origin." };
      }
      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now();
      const rawBridge = typeof input.bridgeToken === "string" ? input.bridgeToken.trim() : "";
      let user;
      if (rawBridge) {
        const verified = await verifyFreebuffGameToken(rawBridge, verifyOpts(expectedOrigin, override));
        if (!verified) {
          return {
            ok: false,
            status: 401,
            error: "Invalid, expired, or wrong-site Freebuff game token."
          };
        }
        user = {
          playerId: `fb:${verified.sub}`,
          handle: verified.handle,
          displayName: verified.displayName,
          authenticated: true,
          origin: expectedOrigin,
          avatarUrl: verified.avatarUrl,
          league: verified.league
        };
      } else {
        const idBytes = new Uint8Array(new ArrayBuffer(12));
        crypto.getRandomValues(idBytes);
        const suffix = toBase64Url(idBytes);
        const shortTag = suffix.slice(0, 4).toLowerCase();
        const fallbackHandle = `${guestPrefix}_${shortTag}`;
        const handle = sanitizePlayerHandle(input.handle, fallbackHandle);
        const displayName = sanitizeDisplayName(input.displayName, handle);
        user = {
          playerId: `guest:${suffix}`,
          handle,
          displayName,
          authenticated: false,
          origin: expectedOrigin
        };
      }
      const { token, tokenHash } = await createOpaqueSessionToken();
      await saveSession({
        token_hash: tokenHash,
        player_id: user.playerId,
        handle: user.handle,
        display_name: user.displayName,
        authenticated: user.authenticated ? 1 : 0,
        origin: expectedOrigin,
        expires_at: nowMs + ttlMs
      }, db);
      return { ok: true, token, user };
    },
    async findGuestSession(token, expectedOrigin, db, override) {
      if (!expectedOrigin || typeof token !== "string" || !token || token.length > MAX_TOKEN_BYTES) {
        return null;
      }
      if (isBridgeJwtFormat(token))
        return null;
      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now();
      const existing = await lookupSession(await sha256Hex(token), expectedOrigin, nowMs, db);
      if (!existing || existing.authenticated || !existing.playerId.startsWith("guest:")) {
        return null;
      }
      return existing;
    },
    async resumeGuestSession(request, input, expectedOrigin, db, override) {
      if (!expectedOrigin)
        return null;
      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now();
      const existing = await this.findGuestSession(extractBearerToken(request), expectedOrigin, db, override);
      if (!existing)
        return null;
      const handle = sanitizePlayerHandle(input.handle, existing.handle);
      const user = {
        ...existing,
        handle,
        displayName: sanitizeDisplayName(input.displayName, handle)
      };
      const { token, tokenHash } = await createOpaqueSessionToken();
      await saveSession({
        token_hash: tokenHash,
        player_id: user.playerId,
        handle: user.handle,
        display_name: user.displayName,
        authenticated: 0,
        origin: expectedOrigin,
        expires_at: nowMs + ttlMs
      }, db);
      return { ok: true, token, user };
    }
  };
}

// src/worker/index.ts
var SESSION_TTL_MS = 180 * 86400000;
var GUESSES_PER_MINUTE = 30;
var SESSIONS_PER_MINUTE = 20;
var sessions = createGameSessionStore({ ttlMs: SESSION_TTL_MS, guestPrefix: "reader" });
var json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": FREEBUFF_FRAME_ANCESTORS_CSP
  }
});
var fail = (status, code, error) => json({ code, error }, status);
function withFraming(response) {
  const headers = new Headers(response.headers);
  headers.delete("X-Frame-Options");
  headers.set("Content-Security-Policy", FREEBUFF_FRAME_ANCESTORS_CSP);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
async function readJson(request, maxBytes = 4096) {
  const text = await request.text().catch(() => "");
  if (!text || text.length > maxBytes)
    return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
function pickDay(raw, today) {
  if (raw === undefined || raw === null || raw === "")
    return today;
  const day = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(day) || day < 1)
    return null;
  if (day > today)
    return "future";
  return day;
}
function publicGame(game) {
  return {
    day: game.day,
    date: dayDate(game.day),
    rows: game.rows,
    status: game.status,
    hard: game.hard,
    counted: game.counted,
    ...game.answer ? { answer: game.answer, ms: game.ms } : {}
  };
}
async function standings(db, user, game, today) {
  const over = game.status === "won" || game.status === "lost";
  const [stats, board, streaks, crowd] = await Promise.all([
    loadStats(db, user.playerId, today),
    loadBoard(db, game.day, user.playerId),
    loadStreaks(db, today, user.playerId),
    over ? loadCrowd(db, game.day) : Promise.resolve(null)
  ]);
  return { stats, board, streaks, crowd };
}
async function handleWorkerRequest(request, env, options) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/")) {
    if (!env.ASSETS)
      return new Response("Not found", { status: 404 });
    return withFraming(await env.ASSETS.fetch(request));
  }
  const nowMs = options?.nowMs?.() ?? Date.now();
  const today = dayNumber(nowMs);
  const origin = resolveExpectedOrigin(request, env);
  const verify = options ? { jwks: options.jwks, fetchImpl: options.fetchImpl, nowMs } : undefined;
  if (request.method !== "GET" && !isSameOriginWrite(request, origin)) {
    return fail(403, "origin", "Cross-origin request refused.");
  }
  if (path === "/api/health")
    return json({ ok: true, today, db: Boolean(env.DB) });
  if (!env.DB)
    return fail(503, "no-database", "This site has no database yet.");
  const db = env.DB;
  await ensureSchema(db);
  if (path === "/api/session") {
    if (request.method !== "POST")
      return fail(405, "method", "Use POST.");
    const address = request.headers.get("CF-Connecting-IP") ?? "local";
    if (await bump(db, `s:${await sha256Hex(address)}`, 60000, nowMs) > SESSIONS_PER_MINUTE) {
      return fail(429, "slow-down", "Too many sign-ins. Try again in a minute.");
    }
    await sweepExpired(db, nowMs);
    const body = await readJson(request);
    const handle = typeof body.handle === "string" && body.handle.toLowerCase() !== "guest" ? body.handle : undefined;
    if (body.resume === true && typeof body.bridgeToken !== "string") {
      const presented = extractBearerToken(request);
      const resumed = await sessions.resumeGuestSession(request, { handle }, origin, db, verify);
      if (resumed) {
        if (presented) {
          await db.prepare("UPDATE fb_game_sessions SET expires_at = MIN(expires_at, ?) WHERE token_hash = ?").bind(nowMs + 3600000, await sha256Hex(presented)).run();
        }
        await upsertPlayer(db, { playerId: resumed.user.playerId, handle: resumed.user.handle, verified: false }, nowMs);
        return json({
          playerId: resumed.user.playerId,
          handle: resumed.user.handle,
          authenticated: false,
          token: resumed.token,
          expiresAt: nowMs + SESSION_TTL_MS
        });
      }
    }
    const issued = await sessions.issueSession({ bridgeToken: typeof body.bridgeToken === "string" ? body.bridgeToken : undefined, handle }, origin, db, verify);
    if (!issued.ok)
      return fail(issued.status, "session", issued.error);
    const user = issued.user;
    await upsertPlayer(db, { playerId: user.playerId, handle: user.handle, verified: user.authenticated }, nowMs);
    let guestMerged = false;
    if (user.authenticated && typeof body.guestToken === "string") {
      const guest = await sessions.findGuestSession(body.guestToken, origin, db, verify);
      if (guest)
        guestMerged = (await mergeGuestIntoAccount(db, guest.playerId, user.playerId, nowMs)).merged;
    }
    return json({
      playerId: user.playerId,
      handle: user.handle,
      authenticated: user.authenticated,
      token: issued.token,
      expiresAt: nowMs + SESSION_TTL_MS,
      guestMerged
    });
  }
  const user = await sessions.authenticateRequest(request, origin, db, verify);
  if (!user)
    return fail(401, "session", "Sign in again.");
  if (today < 1) {
    return json({ code: "not-yet", error: "The first puzzle opens soon.", now: nowMs, opensAt: dayStartsAt(1) }, 425);
  }
  const clock = { now: nowMs, today, nextAt: dayStartsAt(today + 1) };
  if (path === "/api/state" && request.method === "GET") {
    const day = pickDay(url.searchParams.get("day"), today);
    if (day === "future")
      return fail(400, "future", "That puzzle is not out yet.");
    if (day === null)
      return fail(400, "day", "No such puzzle.");
    const game = await loadGame(db, user.playerId, day, answerForDay(day));
    return json({
      ...clock,
      me: { handle: user.handle, verified: user.authenticated },
      game: publicGame(game),
      ...await standings(db, user, game, today)
    });
  }
  if (path === "/api/archive" && request.method === "GET") {
    return json({ ...clock, days: await loadArchive(db, user.playerId) });
  }
  if (path === "/api/start" && request.method === "POST") {
    const body = await readJson(request);
    const day = pickDay(body.day, today);
    if (day === "future")
      return fail(400, "future", "That puzzle is not out yet.");
    if (day === null)
      return fail(400, "day", "No such puzzle.");
    await startGame(db, user.playerId, day, today, nowMs);
    const game = await loadGame(db, user.playerId, day, answerForDay(day));
    return json({ ...clock, game: publicGame(game) });
  }
  if (path === "/api/guess" && request.method === "POST") {
    if (await bump(db, `g:${user.playerId}`, 60000, nowMs) > GUESSES_PER_MINUTE) {
      return fail(429, "slow-down", "Slow down a little.");
    }
    const body = await readJson(request);
    const day = pickDay(body.day, today);
    if (day === "future")
      return fail(400, "future", "That puzzle is not out yet.");
    if (day === null)
      return fail(400, "day", "No such puzzle.");
    const word = typeof body.word === "string" ? body.word.trim().toLowerCase() : "";
    if (!new RegExp(`^[a-z]{${WORD_LENGTH}}$`).test(word)) {
      return fail(400, "length", `Guesses are ${WORD_LENGTH} letters.`);
    }
    await startGame(db, user.playerId, day, today, nowMs);
    const progress = await readProgress(db, user.playerId, day);
    if (!progress)
      return fail(500, "progress", "Could not open the puzzle.");
    if (progress.finished || progress.words.length >= MAX_GUESSES) {
      return fail(409, "over", "This puzzle is finished.");
    }
    if (!isValidGuess(word))
      return fail(422, "not-a-word", "Not in the word list");
    const answer = answerForDay(day);
    const earlier = progress.words.map((w) => ({ word: w, marks: markGuess(w, answer) }));
    const hard = progress.words.length === 0 ? body.hard === true : progress.hard && body.hard !== false;
    if (hard) {
      const problem = hardModeProblem(word, earlier);
      if (problem)
        return fail(422, "hard", problem);
    }
    const marks = markGuess(word, answer);
    const solved = isSolved(marks);
    const over = solved || progress.words.length + 1 >= MAX_GUESSES;
    const saved = await saveGuess(db, {
      playerId: user.playerId,
      day,
      before: progress.words,
      word,
      hard,
      counted: progress.counted,
      startedAt: progress.startedAt,
      finished: over ? { solved } : null,
      nowMs
    });
    if (!saved)
      return fail(409, "stale", "This puzzle changed in another tab. Reload to carry on.");
    const game = await loadGame(db, user.playerId, day, answer);
    return json({
      ...clock,
      row: { word, marks },
      game: publicGame(game),
      ...over ? await standings(db, user, game, today) : {}
    });
  }
  return fail(404, "route", "No such route.");
}

// src/worker/vercel.ts
var cached = null;
function databaseFromEnv(env) {
  const url = env.TURSO_DATABASE_URL?.trim();
  if (!url)
    return;
  const token = env.TURSO_AUTH_TOKEN?.trim() ?? "";
  if (!cached || cached.url !== url || cached.token !== token) {
    cached = { url, token, db: createLibsqlD1({ url, authToken: token || undefined }) };
  }
  return cached.db;
}
function originFor(request, env) {
  const configured = env.APP_ORIGIN?.trim();
  if (configured)
    return configured;
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production)
    return `https://${production}`;
  const url = new URL(request.url);
  return url.hostname.endsWith(".vercel.app") ? url.origin : undefined;
}
async function webRequestFromNode(req) {
  const headers = new Headers;
  for (const [name, value] of Object.entries(req.headers ?? {})) {
    if (value === undefined)
      continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const host = req.headers?.["x-forwarded-host"] ?? req.headers?.host ?? "localhost";
  const protoHeader = req.headers?.["x-forwarded-proto"] ?? "https";
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : String(protoHeader).split(",")[0].trim()) === "http" ? "http" : "https";
  const hostName = Array.isArray(host) ? host[0] : String(host).split(",")[0].trim();
  const url = `${proto}://${hostName}${req.url ?? "/"}`;
  let body;
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD" && req[Symbol.asyncIterator]) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
    }
    if (chunks.length) {
      const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
    }
  }
  return new Request(url, {
    method,
    headers,
    body: body ? new Uint8Array(body) : undefined
  });
}
async function handleVercelNodeRequest(input, response, env = process.env) {
  if (response) {
    const result = await handleVercelRequest(await webRequestFromNode(input), env);
    response.statusCode = result.status;
    result.headers.forEach((value, name) => response.setHeader(name, value));
    const body = new Uint8Array(await result.arrayBuffer());
    response.end(body);
    return;
  }
  return handleVercelRequest(input, env);
}
function handleVercelRequest(request, env = process.env) {
  const headers = new Headers(request.headers);
  if (!headers.has("CF-Connecting-IP")) {
    const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const real = headers.get("x-real-ip")?.trim();
    const address = forwarded || real;
    if (address)
      headers.set("CF-Connecting-IP", address);
  }
  const adapted = new Request(request, { headers });
  const workerEnv = {
    APP_ORIGIN: originFor(request, env),
    DB: databaseFromEnv(env)
  };
  return handleWorkerRequest(adapted, workerEnv);
}

// src/worker/vercel-entry.ts
var vercel_entry_default = handleVercelNodeRequest;
export {
  vercel_entry_default as default
};
