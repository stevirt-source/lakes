/**
 * Double Acquire - Multiplayer Server
 * Steve and Grok
 * Handles:
 * - Player connections
 * - 6-seat lobby
 * - Name setting
 * - Seat selection / standing up
 * - Ready status
 * - Broadcasting lobby state
 */

import { WebSocketServer } from 'ws';
import fs from 'fs';

const HOTELS = ['Worldwide', 'Sackson', 'Festival', 'Imperial', 'American', 'Continental', 'Tower', 'Luxor'];

const FOUNDING_PRICES = {
  Tower: 200,
  Festival: 300,
  Worldwide: 300,
  Continental: 400,
  Luxor: 200,
  American: 300,
  Imperial: 400,
};

function getPriceForSize(hotel, size) {
  if (size <= 2) {
    return FOUNDING_PRICES[hotel] || 200;
  }

  const isTowerLuxor = hotel === 'Tower' || hotel === 'Luxor';
  const isImperialCont = hotel === 'Imperial' || hotel === 'Continental';

  let base;
  if (size === 3) base = 300;
  else if (size === 4) base = 400;
  else if (size === 5) base = 500;
  else if (size <= 10) base = 600;
  else if (size <= 20) base = 700;
  else if (size <= 30) base = 800;
  else if (size <= 40) base = 900;
  else if (size <= 51) base = 1000; // 41-51
  else if (size === 52) base = 1100;
  else if (size === 53) base = 1200;
  else if (size === 54) base = 1300;
  else if (size === 55) base = 1400;
  else if (size <= 60) base = 1500; // 56-60
  else if (size <= 70) base = 1600;
  else if (size <= 80) base = 1700;
  else if (size <= 90) base = 1800;
  else if (size <= 101) base = 1900; // 91-101
  else if (size === 102) base = 2000;
  else if (size === 103) base = 2100;
  else if (size === 104) base = 2200;
  else if (size === 105) base = 2300;
  else if (size <= 110) base = 2400; // 106-110
  else if (size <= 120) base = 2500;
  else if (size <= 130) base = 2600;
  else if (size <= 140) base = 2700;
  else if (size <= 151) base = 2800; // 141-151
  else if (size === 152) base = 2900; 
  else if (size === 153) base = 3000;
  else if (size === 154) base = 3100;
  else if (size === 155) base = 3200;  
  else if (size <= 160) base = 3300; // 156-160
  else if (size <= 170) base = 3400;
  else if (size <= 180) base = 3500;
  else if (size <= 190) base = 3600;
  else if (size <= 201) base = 3700; // 191-201 
  else if (size === 202) base = 3800;
  else if (size === 203) base = 3900;
  else if (size === 204) base = 4000;
  else if (size === 205) base = 4100;
  else if (size <= 210) base = 4200; // 206-210
  else base = 4300; // 211+

  if (isTowerLuxor) return base;
  if (isImperialCont) return base + 200;
  return base + 100; // American, Festival, Worldwide
}

// Resolve a player's display name durably — prefers the game's captured name snapshot (which
// survives disconnects), then the live players map, then bots, then a safe fallback. Avoids
// the "Unknown" that used to appear when a player disconnected mid-merger.
// A game can be left behind as a "zombie": currentGame is still set, but every player who was
// in it has disconnected (crash, closed tab, server hiccup). Without this, the in-progress
// guards would block everyone from ever sitting/starting again until someone manually cleared
// the table. If nobody from the game is still connected, the game is dead — drop it.
function clearGameIfAbandoned() {
  if (!currentGame || currentGame.gameOver) return;
  const seatedIds = (currentGame.seatedPlayers || []).map(id => String(id));
  if (seatedIds.length === 0) {
    currentGame = null;
    console.log('[Cleanup] Cleared a game with no seated players.');
    return;
  }
  const connectedIds = new Set(Array.from(players.values()).map(p => String(p.id)));
  const anyoneStillHere = seatedIds.some(id => connectedIds.has(id) || bots[id]);
  if (!anyoneStillHere) {
    currentGame = null;
    console.log('[Cleanup] Cleared abandoned game — none of its players are still connected.');
  }
}

function resolvePlayerName(id) {
  const sid = String(id);
  if (currentGame && currentGame.playerNames && currentGame.playerNames[sid]) {
    return currentGame.playerNames[sid];
  }
  const p = Array.from(players.values()).find(pl => String(pl.id) === sid);
  if (p) return p.name;
  if (bots[sid]) return bots[sid].name;
  return `Player-${sid.slice(0, 4)}`;
}

// Builds the resolution queue for one absorbed hotel. Order is ALWAYS table/turn order,
// beginning with the causer (the player whose placement took the chain off), then the next
// seated player, and so on around the table. Only players who actually hold shares in this
// hotel are included — but the ordering is derived from the full seated order, never from the
// arbitrary iteration order of the shares object. This guarantees: causer decides first, then
// the next player by turn, etc. — even if the causer themselves holds zero shares (in which
// case they're simply skipped, and the next shareholder in turn order goes first).
function buildResolvingQueueForHotel(hotel, causerId) {
  const seated = (currentGame && currentGame.seatedPlayers ? currentGame.seatedPlayers : []).map(id => String(id));
  if (seated.length === 0) return [];

  // Rotate seated order so it starts at the causer (or stays as-is if causer not seated).
  let ordered = seated;
  if (causerId) {
    const cId = String(causerId);
    const idx = seated.indexOf(cId);
    if (idx >= 0) ordered = seated.slice(idx).concat(seated.slice(0, idx));
  }

  // Keep only players who currently hold shares in this hotel, preserving turn order.
  return ordered.filter(pid => ((currentGame.playerShares[pid] || {})[hotel] || 0) > 0);
}

// Scans absorbed[] starting at fromIndex for the first hotel that has at least one
// shareholder, building its resolving queue in proper turn order. Returns null if nobody
// holds shares in any remaining absorbed hotel (nothing left to resolve).
function findNextResolvableHotel(absorbedList, fromIndex, causerId) {
  for (let i = fromIndex; i < (absorbedList || []).length; i++) {
    const hotel = absorbedList[i].hotel;
    const queue = buildResolvingQueueForHotel(hotel, causerId);
    if (queue.length > 0) {
      return { index: i, hotel, queue };
    }
  }
  return null;
}

// Merger bonus helpers (server-authoritative for mp stock resolution disclosure + awards)
function getFirstPlaceBonus(hotel, size) {
  // 1st place bonus is 10x the sell price of the chain at the size it is absorbed/liquidated.
  const price = getPriceForSize(hotel, size);
  return price * 10;
}

function getHotelTotalSize(boardObj, hotel) {
  if (!boardObj) return 0;
  let count = 0;
  for (const val of Object.values(boardObj)) {
    if (val === hotel) count++;
  }
  return count;
}

function calculateBonusRecipients(shareholders, firstPlaceAmount) {
  const secondPlaceAmount = Math.floor(firstPlaceAmount / 2);
  const totalBonus = firstPlaceAmount + secondPlaceAmount;
  const roundUpToNearestHundred = (n) => Math.ceil(n / 100) * 100;
  const owners = (shareholders || []).filter(s => s.count > 0);
  if (owners.length === 0) return [];
  if (owners.length === 1) {
    return [{ playerName: owners[0].playerName, amount: totalBonus, label: "1st + 2nd (sole holder)", playerId: owners[0].playerId }];
  }
  const sorted = [...owners].sort((a, b) => b.count - a.count);
  const topCount = sorted[0].count;
  const firstPlacePlayers = sorted.filter(p => p.count === topCount);
  if (firstPlacePlayers.length > 1) {
    // Tie: (1st + 2nd) / N , round UP to nearest 100
    const perPlayerRaw = totalBonus / firstPlacePlayers.length;
    const perPlayer = roundUpToNearestHundred(perPlayerRaw);
    return firstPlacePlayers.map(p => ({ playerName: p.playerName, amount: perPlayer, label: "Tied for 1st (split)", playerId: p.playerId }));
  }
  const results = [];
  results.push({ playerName: firstPlacePlayers[0].playerName, amount: firstPlaceAmount, label: "1st place", playerId: firstPlacePlayers[0].playerId });
  const secondCountPlayers = sorted.filter(p => p.count < topCount);
  if (secondCountPlayers.length > 0) {
    const secondTopCount = secondCountPlayers[0].count;
    const secondPlacePlayers = secondCountPlayers.filter(p => p.count === secondTopCount);
    const perSecondRaw = secondPlaceAmount / secondPlacePlayers.length;
    const perSecond = roundUpToNearestHundred(perSecondRaw);
    secondPlacePlayers.forEach(p => {
      results.push({ playerName: p.playerName, amount: perSecond, label: "2nd place", playerId: p.playerId });
    });
  }
  return results;
}

function appendGameLog(message, dedupKey) {
  if (!currentGame) return;
  if (!currentGame.gameLog) currentGame.gameLog = [];
  // Optional dedup: if a dedupKey is supplied and matches the last one used, skip — this
  // guards against a single event (e.g. a merger) being logged by multiple code paths.
  if (dedupKey) {
    if (currentGame._lastLogDedupKey === dedupKey) return;
    currentGame._lastLogDedupKey = dedupKey;
  } else {
    currentGame._lastLogDedupKey = null;
  }
  currentGame.gameLog.push(message);
  const msg = JSON.stringify({ type: 'appendLog', message });
  for (const client of players.keys()) {
    if (client.readyState === 1) client.send(msg);
  }
}

function getAdjacentPositionsServer(col, r) {
  const dirs = [[0,1],[0,-1],[1,0],[-1,0]];
  const res = [];
  for (const [dc, dr] of dirs) {
    const nc = col + dc;
    const nr = r + dr;
    if (nc >= 1 && nc <= 12 && nr >= 0 && nr <= 17) {
      res.push({ col: nc, r: nr });
    }
  }
  return res;
}

function getAllChainGroupsServer(board) {
  // board is plain object { 'col-r': hotelStr , ... }  r is numeric
  const visited = new Set();
  const groups = [];
  const keys = Object.keys(board || {});
  for (const key of keys) {
    if (visited.has(key)) continue;
    const hotel = board[key];
    if (!hotel || hotel === 'unconnected') continue;
    const [cs, rs] = key.split('-');
    const startCol = parseInt(cs, 10);
    const startR = parseInt(rs, 10);
    if (isNaN(startCol) || isNaN(startR)) continue;
    const group = [];
    const stack = [{ col: startCol, r: startR }];
    visited.add(key);
    while (stack.length > 0) {
      const cur = stack.pop();
      group.push(cur);
      const adjs = getAdjacentPositionsServer(cur.col, cur.r);
      for (const a of adjs) {
        const ak = `${a.col}-${a.r}`;
        if (board[ak] === hotel && !visited.has(ak)) {
          visited.add(ak);
          stack.push(a);
        }
      }
    }
    groups.push({ hotel, size: group.length });
  }
  return groups;
}

function getHotelSize(board, hotel) {
  const groups = getAllChainGroupsServer(board || {});
  const sizes = groups.filter(g => g.hotel === hotel).map(g => g.size);
  return sizes.length > 0 ? Math.max(...sizes) : 0;
}

function getHotelMinSize(board, hotel) {
  const groups = getAllChainGroupsServer(board || {});
  const sizes = groups.filter(g => g.hotel === hotel).map(g => g.size);
  return sizes.length > 0 ? Math.min(...sizes) : 0;
}

function formatTileLabel(tile) {
  if (!tile || typeof tile.col !== 'number' || typeof tile.letter !== 'number') return 'a tile';
  const letterChar = String.fromCharCode(65 + tile.letter); // 0=A, 1=B...
  return `${tile.col}${letterChar.toLowerCase()}`;
}

function broadcastSharesUpdate() {
  if (!currentGame || !players) return;
  const msg = JSON.stringify({
    type: 'sharesUpdate',
    bankShares: currentGame.bankShares,
    playerShares: currentGame.playerShares,
    playerCash: currentGame.playerCash,
    usedSellBack: currentGame.usedSellBack || {}
  });
  for (const c of players.keys()) {
    if (c.readyState === 1) c.send(msg);
  }
}

// Simple deck utilities (duplicated from client for now)
function createFullDeck() {
  const deck = [];
  for (let letter = 0; letter <= 8; letter++) {
    for (let c = 1; c <= 12; c++) {
      const label = { col: c, letter };
      deck.push(label);
      deck.push(label); // two copies
    }
  }
  return deck;
}

function shuffleDeck(deck) {
  const shuffled = [...deck];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function drawTile(deck) {
  if (deck.length === 0) return undefined;
  const remaining = [...deck];
  const drawn = remaining.shift();
  return { drawn, remaining };
}

function drawTiles(deck, count) {
  const remaining = [...deck];
  const drawn = [];
  for (let i = 0; i < count && remaining.length > 0; i++) {
    const tile = remaining.shift();
    drawn.push(tile);
  }
  return { drawn, remaining };
}

/**
 * Called when the last First Piece is placed.
 * Evaluates the determiner tiles using the official rules and sets the starting player.
 * Also rotates seatedPlayers so the winner is at index 0 (for clean round-robin from the winner).
 */
function determineAndSetFirstPlayer() {
  if (!currentGame || !currentGame.firstPiecePlacements || !currentGame.seatedPlayers) return;

  const placements = currentGame.seatedPlayers.map(id => {
    const rec = currentGame.firstPiecePlacements[id];
    if (!rec || !rec.pos) return null;
    const row = rec.pos.row ?? 0;
    return {
      playerId: id,
      col: rec.pos.col,
      letter: row % 9,     // 0=A ... 8=I within the half-board
      isTopBoard: row < 9
    };
  }).filter(Boolean);

  if (placements.length === 0) return;

  // Determine order: lowest column number ( "low number" ) goes first.
  // Tie-break: top board beats bottom, then lower letter (A closer wins).
  const sorted = [...placements].sort((a, b) => {
    if (a.col !== b.col) {
      return a.col - b.col;           // LOW number (col) wins first
    }
    if (a.isTopBoard !== b.isTopBoard) {
      return b.isTopBoard ? 1 : -1;   // top board preferred
    }
    return a.letter - b.letter;       // lower letter wins
  });

  const winnerId = sorted[0].playerId;
  const winnerRec = Array.from(players.values()).find(p => p.id === winnerId);
  const winnerName = winnerRec ? winnerRec.name : winnerId;

  console.log(`[First Player] Determined: ${winnerName} (id ${winnerId}) from First Pieces. Rotating turn order.`);

  // Rotate seatedPlayers so winner is at [0]. This makes the existing +1 % round-robin
  // start at the winner and then follow physical table order (clockwise).
  const winIdx = currentGame.seatedPlayers.indexOf(winnerId);
  if (winIdx > 0) {
    currentGame.seatedPlayers = [
      ...currentGame.seatedPlayers.slice(winIdx),
      ...currentGame.seatedPlayers.slice(0, winIdx)
    ];
  }

  currentGame.currentPlayerId = winnerId;

  // Re-broadcast all first piece placements so late or out-of-order clients definitely see the determiner tiles as unconnected on the board.
  // (Some clients may have missed earlier 'firstPiecePlaced' if timing with their own phase.)
  if (currentGame.firstPiecePlacements) {
    Object.keys(currentGame.firstPiecePlacements).forEach(pid => {
      const rec = currentGame.firstPiecePlacements[pid];
      if (rec && rec.pos) {
        const fpMsg = JSON.stringify({ type: 'firstPiecePlaced', playerId: pid, pos: rec.pos, hotel: 'unconnected' });
        const fpTileMsg = JSON.stringify({ type: 'placeTile', playerId: pid, pos: rec.pos, hotel: 'unconnected' });
        for (const client of players.keys()) {
          if (client.readyState === 1) {
            client.send(fpMsg);
            client.send(fpTileMsg);
          }
        }
      }
    });
  }

  // Broadcast the winner info (clients can log it) + the authoritative setCurrentPlayer
  const winnerMsg = JSON.stringify({
    type: 'firstPlayerDetermined',
    winnerId,
    winnerName,
    // optional: include the winning placement details if client wants to show why
  });
  const turnMsg = JSON.stringify({
    type: 'setCurrentPlayer',
    playerId: winnerId
  });

  for (const client of players.keys()) {
    if (client.readyState === 1) {
      client.send(winnerMsg);
      client.send(turnMsg);
    }
  }
  appendGameLog(`First player determined: ${winnerName} (best First Piece per rules).`);
}

const PORT = process.env.PORT || 8080;
const wss = new WebSocketServer({ port: PORT });

console.log(`\n=== Double Acquire Multiplayer Server ===`);
console.log(`Listening on port ${PORT}`);
console.log(`\nOn other computers, when clicking "Join Multiplayer Lobby", enter this machine's IP address.`);
console.log(`Example: 10.0.0.72 or 192.168.1.105\n`);

// === Lobby State ===
let players = new Map(); // ws -> { id, name, seat, ready }

// --- Persistent player records (wins / 2nd / 3rd place, across all games) ---
//
// Render's default filesystem is wiped on every redeploy, so a plain local file doesn't
// survive. Instead, when a GITHUB_TOKEN env var is set, records are read/written straight
// to a JSON file committed in your GitHub repo (via the Contents API) — that persists
// forever and gives you a commit history of every game's results as a side benefit.
// Without a token, it falls back to a local file (fine for local dev, but will NOT survive
// a Render redeploy).
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_REPO = process.env.GITHUB_REPO || 'stevirt-source/acquire-game';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_RECORDS_PATH = process.env.GITHUB_RECORDS_PATH || 'game-records.json';
const GITHUB_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_RECORDS_PATH}`;

const LOCAL_RECORDS_FILE = './game-records.json';
let playerRecords = {}; // { [playerName]: { wins, second, third, gamesPlayed } }
let githubRecordsSha = null; // required by GitHub's Contents API to update an existing file

function loadRecordsLocalFallback() {
  try {
    if (fs.existsSync(LOCAL_RECORDS_FILE)) {
      playerRecords = JSON.parse(fs.readFileSync(LOCAL_RECORDS_FILE, 'utf8'));
      console.log(`[Records] Loaded records for ${Object.keys(playerRecords).length} player(s) from local file.`);
    }
  } catch (e) {
    console.warn('[Records] Could not load local game-records.json, starting fresh:', e.message);
    playerRecords = {};
  }
}
function saveRecordsLocalFallback() {
  try {
    fs.writeFileSync(LOCAL_RECORDS_FILE, JSON.stringify(playerRecords, null, 2));
  } catch (e) {
    console.warn('[Records] Could not save local game-records.json:', e.message);
  }
}

async function loadRecordsFromGitHub() {
  try {
    const res = await fetch(`${GITHUB_API_URL}?ref=${encodeURIComponent(GITHUB_BRANCH)}`, {
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json'
      }
    });
    if (res.status === 404) {
      console.log('[Records] No game-records.json in the repo yet — starting fresh (will be created on first save).');
      githubRecordsSha = null;
      playerRecords = {};
      return true;
    }
    if (!res.ok) {
      console.warn(`[Records] GitHub load failed: ${res.status} ${res.statusText}`);
      return false;
    }
    const data = await res.json();
    githubRecordsSha = data.sha;
    playerRecords = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
    console.log(`[Records] Loaded records for ${Object.keys(playerRecords).length} player(s) from GitHub (${GITHUB_REPO}).`);
    return true;
  } catch (e) {
    console.warn('[Records] GitHub load error:', e.message);
    return false;
  }
}

async function saveRecordsToGitHub() {
  try {
    const body = {
      message: `Update game records — ${new Date().toISOString()}`,
      content: Buffer.from(JSON.stringify(playerRecords, null, 2)).toString('base64'),
      branch: GITHUB_BRANCH
    };
    if (githubRecordsSha) body.sha = githubRecordsSha;

    const res = await fetch(GITHUB_API_URL, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[Records] GitHub save failed: ${res.status} ${errText}`);
      if (res.status === 409) {
        // Someone else (or another instance) changed the file — re-sync sha and try once more.
        await loadRecordsFromGitHub();
      }
      return;
    }
    const data = await res.json();
    githubRecordsSha = data.content?.sha || githubRecordsSha;
    console.log('[Records] Saved to GitHub successfully.');
  } catch (e) {
    console.warn('[Records] GitHub save error:', e.message);
  }
}

async function saveRecords() {
  if (GITHUB_TOKEN) {
    await saveRecordsToGitHub();
  } else {
    saveRecordsLocalFallback();
  }
}

// Kick off the initial load in the background at startup.
(async () => {
  if (GITHUB_TOKEN) {
    console.log(`[Records] GITHUB_TOKEN found — persisting records to ${GITHUB_REPO}/${GITHUB_RECORDS_PATH}.`);
    const ok = await loadRecordsFromGitHub();
    if (!ok) {
      console.warn('[Records] Falling back to local file for this session (records will not survive a redeploy).');
      loadRecordsLocalFallback();
    }
  } else {
    console.warn('[Records] No GITHUB_TOKEN set — using a local file. Records will be WIPED on the next Render redeploy. Set GITHUB_TOKEN to persist them in your repo instead.');
    loadRecordsLocalFallback();
  }
})();

// Ranks players by final cash and tallies wins/2nd/3rd by NAME (names persist across
// sessions/reconnects; player ids are per-connection and are not stable enough to key on).
function recordFinalResults(playerCash, seatedPlayers) {
  const ranked = (seatedPlayers || [])
    .map(id => {
      const p = Array.from(players.values()).find(pl => pl.id === id);
      const name = resolvePlayerName(id);
      return { id, name, cash: (playerCash || {})[id] || 0 };
    })
    .sort((a, b) => b.cash - a.cash);

  // Only record competitive games. A 1- or 2-player game doesn't count toward records
  // (still return the ranking so the end-of-game results screen displays normally).
  if ((seatedPlayers || []).length < 3) {
    console.log(`[Records] Skipping record — only ${(seatedPlayers || []).length} player(s); need 3+ to count.`);
    return ranked;
  }

  ranked.forEach((r, i) => {
    if (!playerRecords[r.name]) {
      playerRecords[r.name] = { wins: 0, second: 0, third: 0, gamesPlayed: 0, points: 0 };
    }
    playerRecords[r.name].gamesPlayed++;
    if (i === 0) playerRecords[r.name].wins++;
    else if (i === 1) playerRecords[r.name].second++;
    else if (i === 2) playerRecords[r.name].third++;
    // Points: 5 for 1st, 3 for 2nd, 1 for 3rd. Recomputed from tallies so it's always consistent.
    const rec = playerRecords[r.name];
    rec.points = (rec.wins * 5) + (rec.second * 3) + (rec.third * 1);
  });
  saveRecords().catch(e => console.warn('[Records] save failed:', e.message));
  return ranked;
}


const LOBBY_SIZE = 6;
let seats = Array(LOBBY_SIZE).fill(null);
let bots = {}; // { botId: {id, name, seat, ready} }
const creativeBotNames = [
  "HAL 9000", "Deep Blue", "AlphaGo", "Skynet", "WALL-E", "R2-D2", "C-3PO", "GrokBot", "Optimus", "Data",
  "Bender", "Marvin", "TARS", "KITT", "ED-209", "Iron Giant", "Ultron", "Vision", "JARVIS", "Friday",
  "GLaDOS", "Wheatley", "SHODAN", "Cortana", "Siri", "Alexa", "Borg", "Dalek", "Terminator", "RoboCop"
];
function positionToKey(p) { return `${p.col}-${p.row}`; }
function getAdjacentPositions(pos) {
  const res = [];
  const deltas = [[-1,0],[1,0],[0,-1],[0,1]];
  for (const [dc, dr] of deltas) {
    const nc = pos.col + dc;
    const nr = pos.row + dr;
    if (nc >= 1 && nc <= 12 && nr >= 0 && nr <= 17) {
      res.push({ col: nc, row: nr });
    }
  }
  return res;
}
// HOTELS declared earlier; removed duplicate here to keep syntax clean

// === Current Game State (simple single-game for now) ===
let currentGame = null; 
// Structure when active:
// {
//   deck: TileLabel[],
//   board: Record<string, string>,   // key -> hotel or 'unconnected'
//   seatedPlayers: string[],         // playerIds in physical table order (may be rotated after FP determination so winner is [0])
//   currentPlayerId: string | null,
//   firstPiecePlacements: Record<string, {pos: {row:number, col:number}, tile: any}>   // for determiner winner eval
// }

function broadcastLobbyState() {
  const lobbyData = {
    type: 'lobbyState',
    seats: seats.map((playerId, index) => {
      if (!playerId) {
        return { seat: index, playerId: null, name: '', ready: false };
      }
      const p = Array.from(players.values()).find(pl => pl.id === playerId);
      if (p) {
        return {
          seat: index,
          playerId,
          name: p.name,
          ready: p.ready
        };
      }
      const b = bots[playerId];
      if (b) {
        return {
          seat: index,
          playerId,
          name: b.name,
          ready: b.ready
        };
      }
      return {
        seat: index,
        playerId,
        name: '???',
        ready: false
      };
    }),
    connectedCount: players.size
  };

  const message = JSON.stringify(lobbyData);

  for (const ws of players.keys()) {
    if (ws.readyState === 1) { // OPEN
      ws.send(message);
    }
  }
}

function simulateBotTurn() {
  // Bot simulation disabled to go back to pure human multiplayer (per user request to remove bot feature)
  return;
  if (!currentGame || !currentGame.currentPlayerId || !bots[currentGame.currentPlayerId]) return;
  const botId = currentGame.currentPlayerId;
  // First piece / determine phase for bot - place its special first piece on a valid spot for its tile.
  if (currentGame.firstPiecePlacements && !currentGame.firstPiecePlacements[botId]) {
    const myFirst = (currentGame.botFirstPieces && currentGame.botFirstPieces[botId]) || null;
    // For bots in determine phase: pick any empty spot (determination uses the position chosen)
    let pos = null;
    for (let i = 0; i < 100; i++) {
      const r = Math.floor(Math.random() * 18);
      const c = 1 + Math.floor(Math.random() * 12);
      const k = `${c}-${r}`;
      if (!currentGame.board[k]) {
        pos = { col: c, row: r };
        break;
      }
    }
    if (pos) {
      if (!currentGame.firstPiecePlacements) currentGame.firstPiecePlacements = {};
      currentGame.firstPiecePlacements[botId] = { pos, tile: myFirst };
      const fmsg = JSON.stringify({ type: 'firstPiecePlaced', playerId: botId, pos });
      for (const c of players.keys()) if (c.readyState === 1) c.send(fmsg);
      const placedCount = Object.keys(currentGame.firstPiecePlacements).length;
      if (placedCount === currentGame.seatedPlayers.length && currentGame.seatedPlayers.length >= 1) {
        determineAndSetFirstPlayer();
      }
    }
    // bot sim disabled
    return;
  }
  // Normal play for bot: place random empty, simple buy, end turn
  if (!currentGame.botHands) currentGame.botHands = {};
  let hand = currentGame.botHands[botId] || [];
  if (hand.length === 0) {
    // force end
    // advance
    const idx = currentGame.seatedPlayers.indexOf(botId);
    const next = (idx + 1) % currentGame.seatedPlayers.length;
    currentGame.currentPlayerId = currentGame.seatedPlayers[next];
    const tmsg = JSON.stringify({ type: 'setCurrentPlayer', playerId: currentGame.currentPlayerId });
    for (const c of players.keys()) if (c.readyState === 1) c.send(tmsg);
    // bot sim disabled
    return;
  }
  const tIdx = 0;
  const tile = hand[tIdx];
  hand.splice(tIdx, 1);
  let pos = null;
  for (let i = 0; i < 200; i++) {
    const r = Math.floor(Math.random() * 18);
    const c = 1 + Math.floor(Math.random() * 12);
    const k = `${c}-${r}`;
    if (!currentGame.board[k]) {
      pos = { col: c, row: r };
      break;
    }
  }
  if (pos) {
    const k = `${pos.col}-${pos.row}`;
    currentGame.board[k] = 'unconnected';
    const pmsg = JSON.stringify({ type: 'placeTile', playerId: botId, pos, tile, hotel: 'unconnected' });
    for (const c of players.keys()) if (c.readyState === 1) c.send(pmsg);

    // handle merger or founding for bot placement
    const touchedB = new Set();
    for (const a of getAdjacentPositions(pos)) {
      const v = currentGame.board[positionToKey(a)];
      if (v && v !== 'unconnected') touchedB.add(v);
    }
    if (touchedB.size === 0) {
      const av = HOTELS.filter(h => (currentGame.bankShares[h] || 0) > 0);
      if (av.length > 0) {
        const h = av[Math.floor(Math.random() * av.length)];
        currentGame.board[k] = h;
        const pmsg2 = JSON.stringify({ type: 'placeTile', playerId: botId, pos, tile, hotel: h });
        for (const c of players.keys()) if (c.readyState === 1) c.send(pmsg2);
        // direct found
        if (!currentGame.playerShares[botId]) currentGame.playerShares[botId] = {};
        const bankLeft = currentGame.bankShares[h] || 0;
        if (bankLeft > 0) {
          currentGame.bankShares[h] = bankLeft - 1;
          currentGame.playerShares[botId][h] = (currentGame.playerShares[botId][h] || 0) + 1;
        }
        const fmsg = JSON.stringify({ type: 'chainUpdate', hotel: h, positions: [pos], isNewChain: true, by: botId });
        for (const c of players.keys()) if (c.readyState === 1) c.send(fmsg);
      }
    } else if (touchedB.size > 1) {
      const tList = Array.from(touchedB);
      const surv = tList[Math.floor(Math.random() * tList.length)];
      const absDefs = tList.filter(h => h !== surv).map(h => ({ hotel: h, size: 2 }));
      const rmsg = {
        type: 'resolveMerger',
        survivor: surv,
        absorbed: absDefs,
        involvedHotels: tList,
        touchedSizes: {},
        pos
      };
      // direct resolveMerger for bot
      const player = { id: botId, name: bots[botId].name };
      let absorbedDefs = rmsg.absorbed;
      const survivor = rmsg.survivor;
      const absorbed = absorbedDefs
        .filter(def => def.hotel !== survivor)
        .map(def => {
          const hotel = def.hotel;
          const size = def.size || getHotelTotalSize(currentGame.board, hotel) || 2;
          const price = getPriceForSize ? getPriceForSize(hotel, size) : 200;
          const pids = new Set((currentGame.seatedPlayers || []));
          if (currentGame.playerShares) {
            Object.keys(currentGame.playerShares).forEach(pid => {
              if ((currentGame.playerShares[pid] || {})[hotel] > 0) pids.add(pid);
            });
          }
          const allPS = [];
          Array.from(pids).forEach(pid => {
            const ct = (currentGame.playerShares[pid] || {})[hotel] || 0;
            const pp = Array.from(players.values()).find(pl => pl.id === pid) || bots[pid];
            allPS.push({ playerId: pid, playerName: resolvePlayerName(pid), count: ct });
          });
          const fpa = getFirstPlaceBonus(hotel, size);
          const br = calculateBonusRecipients(allPS, fpa);
          return { hotel, size, price, allPlayerShares: allPS, bonusRecipients: br };
        });
      if (!currentGame.currentMergerResolution) {
        if (!currentGame.playerCash) currentGame.playerCash = {};
        absorbed.forEach(ab => (ab.bonusRecipients || []).forEach(r => {
          if (r.playerId) currentGame.playerCash[r.playerId] = (currentGame.playerCash[r.playerId] ?? 12000) + (r.amount || 0);
        }));
        broadcastSharesUpdate();
      }
      currentGame.currentMergerResolution = { survivor, absorbed, currentAbsorbedIndex: 0, resolvingPlayerQueues: {}, currentResolvingPlayerId: null, causerId: botId, actionLog: [] };
      if (absorbed.length > 0) {
        const firstResolvable = findNextResolvableHotel(absorbed, 0, botId);
        if (firstResolvable) {
          currentGame.currentMergerResolution.currentAbsorbedIndex = firstResolvable.index;
          currentGame.currentMergerResolution.resolvingPlayerQueues[firstResolvable.hotel] = firstResolvable.queue;
          currentGame.currentMergerResolution.currentResolvingPlayerId = firstResolvable.queue[0] || null;
        } else {
          currentGame.currentMergerResolution = null;
        }
      }
      currentGame.currentMergerResolution.actionLog = [];
      const sm = JSON.stringify({
        type: 'startMergerResolution',
        survivor,
        absorbed,
        currentAbsorbedIndex: 0,
        currentResolvingPlayerId: currentGame.currentMergerResolution.currentResolvingPlayerId,
        actionLog: currentGame.currentMergerResolution.actionLog
      });
      for (const c of players.keys()) if (c.readyState === 1) c.send(sm);
      appendGameLog(`**${survivor}** overtook ${(absorbed||[]).map(a=>a.hotel).filter((h,i,arr)=>arr.indexOf(h)===i).join(' and ')}.`, `merger:${survivor}:${(absorbed||[]).map(a=>a.hotel).join(',')}`);
    }

    // simple buy 1 of random available
    const av = HOTELS.filter(h => (currentGame.bankShares[h] || 0) > 0);
    if (av.length > 0) {
      const h = av[Math.floor(Math.random() * av.length)];
      const bankLeft = currentGame.bankShares[h] || 0;
      if (bankLeft > 0) {
        currentGame.bankShares[h] = bankLeft - 1;
        if (!currentGame.playerShares[botId]) currentGame.playerShares[botId] = {};
        currentGame.playerShares[botId][h] = (currentGame.playerShares[botId][h] || 0) + 1;
        broadcastSharesUpdate();
      }
    }
    // end turn for bot
    const drawRes = drawTile(currentGame.deck);
    if (drawRes) {
      currentGame.deck = drawRes.remaining;
      if (!currentGame.botHands[botId]) currentGame.botHands[botId] = [];
      currentGame.botHands[botId].push(drawRes.drawn);
    }
    const cidx = currentGame.seatedPlayers.indexOf(botId);
    const nidx = (cidx + 1) % currentGame.seatedPlayers.length;
    currentGame.currentPlayerId = currentGame.seatedPlayers[nidx];
    const tmsg = JSON.stringify({ type: 'setCurrentPlayer', playerId: currentGame.currentPlayerId });
    for (const c of players.keys()) if (c.readyState === 1) c.send(tmsg);
    // bot sim disabled
  } else {
    // end anyway
    const cidx = currentGame.seatedPlayers.indexOf(botId);
    const nidx = (cidx + 1) % currentGame.seatedPlayers.length;
    currentGame.currentPlayerId = currentGame.seatedPlayers[nidx];
    const tmsg = JSON.stringify({ type: 'setCurrentPlayer', playerId: currentGame.currentPlayerId });
    for (const c of players.keys()) if (c.readyState === 1) c.send(tmsg);
    // bot sim disabled
  }
}

function simulateBotStockResolution() {
  // Bot simulation disabled
  return;
  const res = currentGame && currentGame.currentMergerResolution;
  if (!res || !res.currentResolvingPlayerId || !bots[res.currentResolvingPlayerId]) return;
  const botId = res.currentResolvingPlayerId;
  const curr = res.absorbed[res.currentAbsorbedIndex];
  if (!curr) return;
  const hotel = curr.hotel;
  const mySh = (currentGame.playerShares[botId] || {})[hotel] || 0;
  let act = 'done';
  let pr = curr.price || 0;
  const surv = res.survivor;
  if (mySh > 0) {
    const sb = currentGame.bankShares[surv] || 0;
    if (mySh >= 2 && sb > 0) act = 'trade';
    else act = 'sell';
  }
  // process directly
  const player = { id: botId, name: bots[botId].name };
  // minimal process like the case
  if (act === 'sell') {
    if (!currentGame.playerShares[botId]) currentGame.playerShares[botId] = {};
    const cur = currentGame.playerShares[botId][hotel] || 0;
    if (cur > 0) {
      currentGame.playerShares[botId][hotel] = cur - 1;
      currentGame.bankShares[hotel] = (currentGame.bankShares[hotel] || 0) + 1;
      if (!currentGame.playerCash) currentGame.playerCash = {};
      currentGame.playerCash[botId] = (currentGame.playerCash[botId] ?? 12000) + pr;
    }
  } else if (act === 'trade') {
    const mySh2 = (currentGame.playerShares[botId] || {})[hotel] || 0;
    if (mySh2 >= 2) {
      const sb = currentGame.bankShares[surv] || 0;
      if (sb > 0) {
        currentGame.playerShares[botId][hotel] = mySh2 - 2;
        currentGame.playerShares[botId][surv] = ((currentGame.playerShares[botId] || {})[surv] || 0) + 1;
        currentGame.bankShares[hotel] = (currentGame.bankShares[hotel] || 0) + 2;
        currentGame.bankShares[surv] = sb - 1;
      }
    }
  }
  // append log
  if (!res.actionLog) res.actionLog = [];
  res.actionLog.push({ playerName: player.name, hotel, action: act === 'done' ? 'Done with this hotel' : (act === 'sell' ? `sold 1 for $${pr}` : `traded 2 for 1 ${surv}`) });
  // advance like the case (simplified, always advance for bot)
  const rem = (currentGame.playerShares[botId] || {})[hotel] || 0;
  const q = res.resolvingPlayerQueues[hotel] || [];
  const pIdStr = String(botId);
  const idxInQ = q.indexOf(pIdStr);
  let nextR = null;
  if (idxInQ >= 0 && idxInQ + 1 < q.length) nextR = q[idxInQ + 1];
  if (nextR) {
    res.currentResolvingPlayerId = String(nextR);
  } else {
    const nextResolvable = findNextResolvableHotel(res.absorbed, res.currentAbsorbedIndex + 1, String(res.causerId || ''));
    if (nextResolvable) {
      res.currentAbsorbedIndex = nextResolvable.index;
      res.resolvingPlayerQueues[nextResolvable.hotel] = nextResolvable.queue;
      res.currentResolvingPlayerId = nextResolvable.queue[0] || null;
    } else {
      delete currentGame.currentMergerResolution;
    }
  }
  // broadcast update
  broadcastSharesUpdate();
  if (currentGame.currentMergerResolution) {
    const rNow = currentGame.currentMergerResolution;
    const adv = JSON.stringify({
      type: 'mergerResolutionAdvanced',
      survivor: rNow.survivor,
      absorbed: rNow.absorbed,
      currentIndex: rNow.currentAbsorbedIndex,
      currentResolvingPlayerId: rNow.currentResolvingPlayerId,
      actionLog: rNow.actionLog || [],
      isComplete: false
    });
    for (const c of players.keys()) if (c.readyState === 1) c.send(adv);
  } else {
    const comp = JSON.stringify({
      type: 'mergerResolutionAdvanced',
      survivor: res.survivor,
      absorbed: res.absorbed,
      currentIndex: (res.absorbed || []).length,
      actionLog: res.actionLog || [],
      isComplete: true
    });
    for (const c of players.keys()) if (c.readyState === 1) c.send(comp);
  }
  // bot sim disabled
}

function generateId() {
  return Math.random().toString(36).substring(2, 10);
}

wss.on('connection', (ws, req) => {
  const ip = req.socket.remoteAddress;
  const playerId = generateId();

  console.log(`New connection: ${ip} (id: ${playerId})`);

  // Initialize player
  players.set(ws, {
    id: playerId,
    name: `Player-${playerId.slice(0, 4)}`,
    seat: null,
    ready: false
  });

  // Send welcome + current state
  ws.send(JSON.stringify({
    type: 'welcome',
    playerId,
    message: 'Connected to Double Acquire lobby'
  }));

  broadcastLobbyState();

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      const player = players.get(ws);
      if (!player) return;

      switch (msg.type) {
        case 'setName': {
          if (typeof msg.name === 'string' && msg.name.trim().length > 0) {
            player.name = msg.name.trim().slice(0, 20);
          }
          break;
        }

        case 'rejoin': {
          // A client's connection died mid-game (e.g. laptop slept, tab backgrounded a long
          // time) and it opened a fresh WebSocket. Reattach this new socket to the SAME
          // player identity it had before, so it resumes its seat, shares, cash, and turn
          // order instead of showing up as a brand-new player. No game state is altered.
          const oldId = typeof msg.playerId === 'string' ? msg.playerId : null;
          if (!oldId) break;

          const wasSeatedInGame = !!(currentGame && (currentGame.seatedPlayers || []).includes(oldId));
          const seatIdx = seats.indexOf(oldId);
          const wasInLobby = seatIdx !== -1;

          if (wasSeatedInGame || wasInLobby) {
            // Drop any stale connection entry still claiming the old id (the dead socket
            // may not have fired a 'close' event yet).
            for (const [client, p] of players.entries()) {
              if (p.id === oldId && client !== ws) {
                players.delete(client);
              }
            }
            player.id = oldId;
            if (typeof msg.name === 'string' && msg.name.trim()) {
              player.name = msg.name.trim().slice(0, 20);
            }
            if (wasInLobby) {
              player.seat = seatIdx;
            }
            ws.send(JSON.stringify({ type: 'rejoined', playerId: oldId }));
            console.log(`[Rejoin] Reattached connection to existing player ${oldId}`);
          } else {
            // Server doesn't recognize this id (game reset, or it was never seated) —
            // just leave them on their freshly-assigned id from the 'welcome' message.
            console.log(`[Rejoin] Unknown/expired player id ${oldId}, keeping fresh identity`);
          }
          break;
        }

        case 'chat': {
          if (typeof msg.message === 'string' && msg.message.trim().length > 0) {
            const text = msg.message.trim().slice(0, 200);
            const chatMsg = {
              type: 'chat',
              playerName: player.name || 'Player',
              message: text
            };
            // Broadcast chat to everyone (lobby + in game)
            for (const [client] of players.entries()) {
              if (client.readyState === 1) {
                client.send(JSON.stringify(chatMsg));
              }
            }
          }
          break;
        }

        case 'chooseSeat': {
          const seatIndex = parseInt(msg.seat);
          if (isNaN(seatIndex) || seatIndex < 0 || seatIndex >= LOBBY_SIZE) return;

          clearGameIfAbandoned(); // drop a dead/zombie game so it can't block seating forever
          // A game is actively in progress: don't let a newcomer take a seat and disrupt it.
          // Players already part of the running game (reconnecting) are allowed, and once the
          // game is over, anyone can sit again for the next one.
          if (currentGame && !currentGame.gameOver && !(currentGame.seatedPlayers || []).includes(player.id)) {
            ws.send(JSON.stringify({ type: 'seatDenied', reason: 'gameInProgress' }));
            break;
          }

          // Already sitting here?
          if (player.seat === seatIndex) return;

          // Stand up from current seat if any
          if (player.seat !== null) {
            seats[player.seat] = null;
          }

          // Is the seat free?
          if (seats[seatIndex] === null) {
            seats[seatIndex] = player.id;
            player.seat = seatIndex;
            player.ready = false; // sitting down resets ready
          }
          break;
        }

        case 'standUp': {
          if (player.seat !== null) {
            seats[player.seat] = null;
            player.seat = null;
            player.ready = false;
          }
          break;
        }

        case 'debugUnlock': {
          const expected = process.env.RESET_PASSWORD || 'acquire';
          const ok = !!msg.password && msg.password === expected;
          ws.send(JSON.stringify({ type: 'debugUnlockResult', ok }));
          if (ok) {
            appendGameLog(`[DEBUG] **DEBUG MENU OPENED** by ${player.name}.`);
          }
          break;
        }

        case 'debugAdjustCash': {
          const expected = process.env.RESET_PASSWORD || 'acquire';
          if (!msg.password || msg.password !== expected) break;
          if (!currentGame || !currentGame.playerCash) break;
          const tid = String(msg.targetId);
          const delta = Number(msg.delta) || 0;
          const cur = currentGame.playerCash[tid] ?? 0;
          currentGame.playerCash[tid] = Math.max(0, cur + delta); // never below 0
          console.log(`[Debug] ${player.name} adjusted cash for ${resolvePlayerName(tid)} by ${delta}.`);
          {
            const verb = delta >= 0 ? 'added' : 'removed';
            const amt = Math.abs(delta);
            const dir = delta >= 0 ? 'to' : 'from';
            appendGameLog(`[DEBUG] ${verb} $${amt} ${dir} **${resolvePlayerName(tid)}**.`);
          }
          broadcastSharesUpdate();
          break;
        }

        case 'debugAdjustShares': {
          const expected = process.env.RESET_PASSWORD || 'acquire';
          if (!msg.password || msg.password !== expected) break;
          if (!currentGame) break;
          const tid = String(msg.targetId);
          const hotel = msg.hotel;
          const delta = Number(msg.delta) || 0;
          if (!HOTELS.includes(hotel)) break;
          if (!currentGame.playerShares[tid]) currentGame.playerShares[tid] = {};
          const held = currentGame.playerShares[tid][hotel] || 0;
          const bank = currentGame.bankShares[hotel] ?? 0;

          let shareChanged = false;
          if (delta > 0) {
            // Give a share: must come from the bank. Silent no-op if bank empty (keeps it blind).
            if (bank > 0) {
              currentGame.playerShares[tid][hotel] = held + 1;
              currentGame.bankShares[hotel] = bank - 1;
              shareChanged = true;
            }
          } else if (delta < 0) {
            // Take a share back to the bank. Silent no-op if they hold none.
            if (held > 0) {
              currentGame.playerShares[tid][hotel] = held - 1;
              if (currentGame.playerShares[tid][hotel] <= 0) delete currentGame.playerShares[tid][hotel];
              currentGame.bankShares[hotel] = bank + 1;
              shareChanged = true;
            }
          }
          console.log(`[Debug] ${player.name} adjusted ${hotel} shares for ${resolvePlayerName(tid)} by ${delta}.`);
          if (shareChanged) {
            const verb = delta > 0 ? 'gave' : 'took';
            const prep = delta > 0 ? 'to' : 'from';
            appendGameLog(`[DEBUG] ${verb} 1 ${hotel} share ${prep} **${resolvePlayerName(tid)}**.`);
          }
          broadcastSharesUpdate();
          break;
        }

        case 'debugPaintTile': {
          const expected = process.env.RESET_PASSWORD || 'acquire';
          if (!msg.password || msg.password !== expected) break;
          if (!currentGame || !msg.pos) break;
          const k = positionToKey(msg.pos);
          if (msg.occupied) {
            // Dumb paint: mark the cell as an unconnected wildcard tile. No founding/merger logic.
            currentGame.board[k] = 'unconnected';
            const pmsg = JSON.stringify({ type: 'placeTile', playerId: player.id, pos: msg.pos, hotel: 'unconnected' });
            for (const c of players.keys()) if (c.readyState === 1) c.send(pmsg);
          } else {
            // Erase a painted cell.
            delete currentGame.board[k];
            const emsg = JSON.stringify({ type: 'debugClearCell', pos: msg.pos });
            for (const c of players.keys()) if (c.readyState === 1) c.send(emsg);
          }
          break;
        }

        case 'resetTable': {
          // Password-gated so a random person can't wipe an in-progress game. The expected
          // password is read from an env var (RESET_PASSWORD) so it's never in the public repo.
          // Falls back to a default if unset, but you should set the env var on Render.
          const expected = process.env.RESET_PASSWORD || 'acquire';
          if (!msg.password || msg.password !== expected) {
            ws.send(JSON.stringify({ type: 'resetTableDenied' }));
            console.log(`[Reset] Denied table reset attempt by ${player.name} (bad/no password).`);
            break;
          }
          // Nuclear "clear the table" — wipes ALL seats, ready flags, bots, and any
          // in-progress game. Meant as an escape hatch when a ghost/zombie seat is stuck
          // (e.g. after someone's PC crashed without cleanly disconnecting).
          seats = Array(LOBBY_SIZE).fill(null);
          bots = {};
          currentGame = null;
          for (const p of players.values()) {
            p.seat = null;
            p.ready = false;
          }
          console.log(`[Reset] Table cleared by ${player.name}. All seats emptied, game reset.`);
          const resetMsg = JSON.stringify({ type: 'tableReset' });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(resetMsg);
          }
          broadcastLobbyState();
          break;
        }

        case 'toggleReady': {
          if (player.seat !== null) {
            player.ready = !player.ready;
          }
          break;
        }

        case 'startGame': {
          clearGameIfAbandoned(); // drop a dead/zombie game so it can't block starting forever
          // A game is actively running — do NOT let anyone restart it out from under the
          // players. Once the game is over (gameOver flag set), a fresh start is allowed.
          if (currentGame && !currentGame.gameOver) {
            ws.send(JSON.stringify({ type: 'startDenied', reason: 'gameInProgress' }));
            console.log(`[Start] Denied start attempt by ${player.name} — a game is already in progress.`);
            break;
          }

          // Always clear any previous game state when starting fresh
          currentGame = null;

          // Force ALL seated players to ready when anyone clicks Start.
          // This eliminates race conditions.
          const currentSeated = Object.values(seats).filter(id => id !== null);
          currentSeated.forEach(id => {
            const p = Array.from(players.values()).find(pl => pl.id === id);
            if (p) p.ready = true;
          });

          // Re-check
          const finalSeated = Object.values(seats).filter(id => id !== null);
          // When someone explicitly clicks Start Game, we trust the lobby UI that everyone is ready.
          // Allow 1 for solo testing/debug. (>=1)
          if (finalSeated.length >= 1) {
            console.log('Game starting with', finalSeated.length, 'players — entering First Piece phase');

            // Explicitly broadcast gameStart to everyone
            const gameStartMsg = JSON.stringify({ 
              type: 'gameStart', 
              phase: 'firstPiece' 
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) {
                client.send(gameStartMsg);
              }
            }

            // Create and shuffle deck
            let deck = shuffleDeck(createFullDeck());

            // Classic first piece / determiner deal:
            // - One special "First Piece" tile per player (used only for determining who goes first; placed on one of its two spots).
            // - 7 normal tiles in hand.
            // No extra draw after placing the first piece.
            const firstPieces = {};
            finalSeated.forEach(id => {
              const result = drawTile(deck);
              if (result) {
                firstPieces[id] = result.drawn;
                deck = result.remaining;
              }
            });

            const initialHands = {};
            finalSeated.forEach(id => {
              const handResult = drawTiles(deck, 7);
              initialHands[id] = handResult.drawn;
              deck = handResult.remaining;
            });

            // Bot hands removed for clean human-only state (per user request)

            // Initialize central game state
            currentGame = {
              deck: deck,
              board: {},
              seatedPlayers: [...finalSeated],
              currentPlayerId: null,           // will be set to the real winner after all First Pieces are placed
              firstPiecePlacements: {},
              // Central authoritative stock state (50 per hotel total, across bank + all players)
              bankShares: HOTELS.reduce((acc, h) => { acc[h] = 50; return acc; }, {}),
              playerShares: {},                // playerId -> { [Hotel]: count }
              playerCash: {},                  // playerId -> number (authoritative cash for end-game + sync)
              usedSellBack: {},                // playerId -> true once used (one-time sell back per game)
              playerNames: {},                 // playerId -> name, captured at game start so a disconnect can't turn someone into "Unknown"
              gameLog: []
            };
            finalSeated.forEach(id => { currentGame.playerCash[id] = 12000; });
            // Snapshot names durably (the live `players` map loses entries on disconnect).
            finalSeated.forEach(id => {
              const p = Array.from(players.values()).find(pl => pl.id === id);
              currentGame.playerNames[id] = p ? p.name : (bots[id] ? bots[id].name : `Player-${String(id).slice(0,4)}`);
            });

            // Authoritative player list with seat for consistent table layout (names for in-game table)
            const playersInGame = [];
            for (let seat = 0; seat < LOBBY_SIZE; seat++) {
              const id = seats[seat];
              if (id !== null) {
                const p = Array.from(players.values()).find(pl => pl.id === id);
                playersInGame.push({ playerId: id, name: resolvePlayerName(id), seat });
              }
            }

            // Send each (non-bot) player their special First Piece tile + 7-tile hand.
            Object.keys(firstPieces).forEach(playerId => {
              const tile = firstPieces[playerId];
              const hand = initialHands[playerId] || [];
              if (!bots[playerId]) {
                for (const [client, p] of players.entries()) {
                  if (p.id === playerId && client.readyState === 1) {
                    client.send(JSON.stringify({
                      type: 'firstPieceDealt',
                      tile,
                      initialHand: hand,
                      playersInGame,
                      remaining: deck.length
                    }));
                    break;
                  }
                }
              }
            });
            // botFirstPieces handling removed (bots ignored per user)

            const phaseMsg = JSON.stringify({ 
              type: 'gameStart', 
              phase: 'firstPiece',
              playersInGame,
              bankShares: currentGame.bankShares,
              playerShares: currentGame.playerShares,
              playerCash: currentGame.playerCash,
              remaining: deck.length
            });

            // Also broadcast a full shares snapshot so late-joining or re-synced clients get it
            const sharesSnapshot = JSON.stringify({
              type: 'sharesUpdate',
              bankShares: currentGame.bankShares,
              playerShares: currentGame.playerShares,
              playerCash: currentGame.playerCash,
              usedSellBack: currentGame.usedSellBack || {}
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(sharesSnapshot);
            }
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(phaseMsg);
            }

            appendGameLog(`Game started with ${finalSeated.length} players. First pieces being placed...`);

            // NOTE: We do NOT set an initial currentPlayerId here.
            // The real first player is determined from the actual placed First Pieces (determiner tiles)
            // using the official rules (top board > bottom, lower col, higher letter).
            // When the last player places their First Piece, the server evaluates and broadcasts
            // the correct setCurrentPlayer(winnerId). Until then FP placement is not turn-gated.
          } else {
            console.log('startGame received but conditions not met on server');
          }
          break;
        }

        case 'placeFirstPiece': {
          // Record for determiner evaluation (who goes first)
          if (currentGame) {
            if (!currentGame.firstPiecePlacements) currentGame.firstPiecePlacements = {};
            currentGame.firstPiecePlacements[player.id] = {
              pos: msg.pos,
              tile: msg.tile
            };
            // Mark on server board
            const rr = (msg.pos.row != null ? msg.pos.row : 0);
            currentGame.board[`${msg.pos.col}-${rr}`] = 'unconnected';

            // If everyone seated has now placed their First Piece, determine the real first player
            const placedCount = Object.keys(currentGame.firstPiecePlacements).length;
            if (placedCount === currentGame.seatedPlayers.length && currentGame.seatedPlayers.length >= 1) {
              determineAndSetFirstPlayer();
            }

            // Auto place first piece for any bots (simple random empty spot; names ignored per user request to remove bot button)
            finalSeated.forEach(id => {
              if (bots[id] && !currentGame.firstPiecePlacements[id]) {
                let pos = null;
                for (let i = 0; i < 50; i++) {
                  const r = Math.floor(Math.random() * 18);
                  const c = 1 + Math.floor(Math.random() * 12);
                  const k = `${c}-${r}`;
                  if (!currentGame.board[k]) {
                    pos = { col: c, row: r };
                    break;
                  }
                }
                if (pos) {
                  currentGame.firstPiecePlacements[id] = { pos, tile: null };
                  const fmsg = JSON.stringify({ type: 'firstPiecePlaced', playerId: id, pos, hotel: 'unconnected' });
                  for (const c of players.keys()) if (c.readyState === 1) c.send(fmsg);
                  // also as placeTile for visibility
                  const tmsg = JSON.stringify({ type: 'placeTile', playerId: id, pos, hotel: 'unconnected' });
                  for (const c of players.keys()) if (c.readyState === 1) c.send(tmsg);
                }
              }
            });
            const pc2 = Object.keys(currentGame.firstPiecePlacements || {}).length;
            if (pc2 === currentGame.seatedPlayers.length && currentGame.seatedPlayers.length >= 1) {
              determineAndSetFirstPlayer();
            }
          }

          // Basic broadcast of first piece placements so everyone sees them on the board
          const placementMsg = JSON.stringify({
            type: 'firstPiecePlaced',
            playerId: player.id,
            pos: msg.pos,
            tile: msg.tile,
            hotel: 'unconnected'   // ensure remote clients treat as unconnected marker
          });

          for (const client of players.keys()) {
            if (client.readyState === 1) {
              client.send(placementMsg);
            }
          }

          // Also broadcast as placeTile (unconnected) so that the proven normal placement
          // sync path on clients definitely shows the determiner piece on all screens.
          const tileLikeMsg = JSON.stringify({
            type: 'placeTile',
            playerId: player.id,
            pos: msg.pos,
            tile: msg.tile,
            hotel: 'unconnected'
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) {
              client.send(tileLikeMsg);
            }
          }
          break;
        }

        case 'placeTile': {
          // Basic enforcement: only current player can place during normal play
          if (currentGame && currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            // Ignore placement from non-current player
            return;
          }

          // Record on server board (simple) — prefer explicit hotel if the client sent the result
          if (currentGame) {
            const hotel = msg.hotel || 'unconnected';
            // Always use full row (0-17) for board keys to match client and getAllChainGroupsServer flood fill.
            const r = (msg.pos.row !== undefined) ? msg.pos.row : (msg.pos.letter !== undefined ? msg.pos.letter : 0);
            const key = `${msg.pos.col}-${r}`;
            currentGame.board[key] = hotel;

            // If bulk positions provided (e.g. join/growth sending the full unconnected group + played tile), set them all.
            // This ensures server board has full chain sizes for getHotelMinSize etc, so buy prices match client button.
            if (msg.positions && Array.isArray(msg.positions)) {
              msg.positions.forEach((p) => {
                const pr = (p.row !== undefined) ? p.row : (p.letter !== undefined ? p.letter : 0);
                const pk = `${p.col}-${pr}`;
                currentGame.board[pk] = hotel;
              });
            }
          }

          // Broadcast (include hotel if present so remotes can color correctly)
          const tileMsg = JSON.stringify({
            type: 'placeTile',
            playerId: player.id,
            pos: msg.pos,
            tile: msg.tile,
            hotel: msg.hotel || undefined
          });

          for (const client of players.keys()) {
            if (client.readyState === 1) {
              client.send(tileMsg);
            }
          }
          appendGameLog(`**${player.name}** played ${formatTileLabel(msg.tile)}.`);
          break;
        }

        case 'foundChain': {
          if (!currentGame) break;

          // Basic turn enforcement
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            return;
          }

          const hotel = msg.hotel;
          if (!hotel || !Array.isArray(msg.positions)) break;

          // Record the actual colored chain on the server's board (use full row if available)
          msg.positions.forEach((p) => {
            const r = (p.row !== undefined) ? p.row : (p.letter !== undefined ? p.letter : 0);
            const key = `${p.col}-${r}`;
            currentGame.board[key] = hotel;
          });

          // Track founded chains on server if we want (optional for now)
          if (!currentGame.activeChains) currentGame.activeChains = {};
          currentGame.activeChains[hotel] = (currentGame.activeChains[hotel] ?? 0) + 1;

          // Founder free share rule (central): give 1 share to the founder and drop bank by 1 if available
          if (!currentGame.playerShares[player.id]) currentGame.playerShares[player.id] = {};
          const bankLeft = currentGame.bankShares[hotel] ?? 0;
          if (bankLeft > 0) {
            currentGame.bankShares[hotel] = bankLeft - 1;
            currentGame.playerShares[player.id][hotel] = (currentGame.playerShares[player.id][hotel] ?? 0) + 1;

            broadcastSharesUpdate();
          }

          appendGameLog(`**${player.name}** founded ${hotel}.`);

          // Broadcast rich update so everyone gets correct colors + updates Available Chains
          const foundedMsg = JSON.stringify({
            type: 'chainUpdate',
            hotel,
            positions: msg.positions,
            isNewChain: true,
            by: player.id
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(foundedMsg);
          }
          break;
        }

        case 'buyShares': {
          if (!currentGame) break;

          // Only current player can buy on their turn
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            return;
          }

          const hotel = msg.hotel;
          const count = msg.count || 1;

          if (!HOTELS.includes(hotel)) break;

          const bankLeft = currentGame.bankShares[hotel] ?? 0;
          if (bankLeft < count) break;

          // Compute current price from *smallest* active chain (for cash deduct) -- must match buy button price exactly
          const size = getHotelMinSize(currentGame.board, hotel);
          const price = getPriceForSize(hotel, size || 2);
          const cost = price * count;

          // Apply purchase on server (authoritative)
          currentGame.bankShares[hotel] = bankLeft - count;

          if (!currentGame.playerShares[player.id]) currentGame.playerShares[player.id] = {};
          currentGame.playerShares[player.id][hotel] = (currentGame.playerShares[player.id][hotel] ?? 0) + count;

          // Deduct from authoritative cash
          if (!currentGame.playerCash) currentGame.playerCash = {};
          currentGame.playerCash[player.id] = (currentGame.playerCash[player.id] ?? 12000) - cost;

          console.log(`[Shares] ${player.name} bought ${count} ${hotel}. Bank now: ${currentGame.bankShares[hotel]}`);

          appendGameLog(`**${player.name}** bought 1 ${hotel}.`);

          // Broadcast the authoritative new stock state + cash to everyone
          broadcastSharesUpdate();
          break;
        }

        case 'undoBuyShares': {
          if (!currentGame) break;

          // Only current player can undo on their turn
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            return;
          }

          const hotel = msg.hotel;
          if (!HOTELS.includes(hotel)) break;

          const currentOwned = (currentGame.playerShares[player.id] || {})[hotel] || 0;
          if (currentOwned < 1) break;

          // Compute the price the same way as buy (based on current smallest chain)
          const size = getHotelMinSize(currentGame.board, hotel);
          const price = getPriceForSize(hotel, size || 2);

          // Reverse the purchase on server (authoritative)
          currentGame.bankShares[hotel] = (currentGame.bankShares[hotel] ?? 0) + 1;

          currentGame.playerShares[player.id][hotel] = currentOwned - 1;
          if (currentGame.playerShares[player.id][hotel] <= 0) {
            delete currentGame.playerShares[player.id][hotel];
          }

          if (!currentGame.playerCash) currentGame.playerCash = {};
          currentGame.playerCash[player.id] = (currentGame.playerCash[player.id] ?? 12000) + price;

          console.log(`[Shares] ${player.name} undid buy of 1 ${hotel}. Bank now: ${currentGame.bankShares[hotel]}`);

          appendGameLog(`${player.name} undid purchase of 1 ${hotel}.`);

          broadcastSharesUpdate();
          break;
        }

        case 'sellBackShares': {
          if (!currentGame) break;

          // Gate to current player's turn (if a turn is active), like buys/undos
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            return;
          }

          // Enforce one-time per player per game
          if (currentGame.usedSellBack && currentGame.usedSellBack[player.id]) {
            return;
          }

          const sales = msg.sales || {};
          let totalCash = 0;
          let valid = true;
          const soldParts = [];

          const myShares = (currentGame.playerShares[player.id] || {});
          const newMyShares = { ...myShares };
          const newBank = { ...currentGame.bankShares };

          Object.entries(sales).forEach(([hotel, qtyRaw]) => {
            const qty = Number(qtyRaw) || 0;
            if (qty <= 0) return;
            if (!HOTELS.includes(hotel)) { valid = false; return; }
            const owned = myShares[hotel] || 0;
            if (qty > owned) { valid = false; return; }

            // Price uses LARGEST active chain (same as client sellPrices), and one-time sell
            // back only pays HALF that — computed per-share so the amount always matches
            // exactly what was shown to the player in the sell-back window.
            const maxSz = getHotelSize(currentGame.board, hotel);
            const fullPrice = getPriceForSize(hotel, Math.max(2, maxSz || 2));
            const halfPrice = Math.floor(fullPrice / 2);
            totalCash += qty * halfPrice;
            soldParts.push(`${qty} share${qty === 1 ? '' : 's'} of ${hotel}`);

            newMyShares[hotel] = owned - qty;
            if (newMyShares[hotel] <= 0) delete newMyShares[hotel];
            newBank[hotel] = (newBank[hotel] ?? 50) + qty;
          });

          if (!valid || totalCash <= 0) break;

          // Payout always rounds UP to the nearest $100 (e.g. 3 Tower shares at $150 each = $450 raw -> $500).
          totalCash = Math.ceil(totalCash / 100) * 100;

          // Apply authoritative
          currentGame.playerShares[player.id] = newMyShares;
          currentGame.bankShares = newBank;

          if (!currentGame.playerCash) currentGame.playerCash = {};
          currentGame.playerCash[player.id] = (currentGame.playerCash[player.id] ?? 12000) + totalCash;

          currentGame.usedSellBack = currentGame.usedSellBack || {};
          currentGame.usedSellBack[player.id] = true;

          console.log(`[Shares] ${player.name} used one-time sell back for $${totalCash}`);
          appendGameLog(`**${player.name}** sold ${soldParts.join(', ')}, at half price for a total of $${totalCash}.`);

          broadcastSharesUpdate();
          break;
        }

        case 'mergerResolved': {
          // Apply to server's authoritative board too (use row if present, fall back to letter for key compat)
          if (currentGame && currentGame.board && Array.isArray(msg.positions) && msg.survivor) {
            msg.positions.forEach((p) => {
              const row = (p.row !== undefined) ? p.row : (p.letter !== undefined ? p.letter : 0);
              const key = `${p.col}-${row}`;
              currentGame.board[key] = msg.survivor;
            });
          }
          // Simple relay so all clients get the survivor recoloring (board sync).
          const relayMsg = JSON.stringify({
            type: 'mergerResolved',
            survivor: msg.survivor,
            positions: msg.positions,
            absorbedHotels: msg.absorbedHotels || null,
            absorbed: msg.absorbed || null
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(relayMsg);
          }

          // If this mergerResolved carries absorbed info and we don't have an active resolution yet,
          // and the sender is (or we treat as) the current player, start the authoritative stock resolution
          // right here from the relay. This makes the board sync message itself reliably kick off the
          // full rich startMergerResolution for *all* players (with correct shares, bonuses, queues)
          // without depending on a separate 'resolveMerger' roundtrip for the common auto-survivor case.
          // The 'resolveMerger' path remains for survivor/absorbed-order choice flows.
          if (!currentGame.currentMergerResolution && msg.absorbedHotels && Array.isArray(msg.absorbedHotels) && msg.absorbedHotels.length > 0 && msg.survivor) {
            try {
              const survivor = msg.survivor;
              let absorbedDefs = [];
              if (msg.absorbed && Array.isArray(msg.absorbed) && msg.absorbed.length > 0) {
                absorbedDefs = msg.absorbed;
              } else {
                const involved = msg.absorbedHotels || [];
                const sizes = msg.touchedSizes || {};
                absorbedDefs = involved.filter(h => h !== survivor).map(hotel => ({ hotel, size: sizes[hotel] ?? 2 }));
              }

              // Force correct chain size: use authoritative count from server board of tiles of each unique absorbed hotel.
              // Collect unique losing hotels, compute total size from board (pre-absorption count for losing colors).
              // This forces the count to what is actually on the board when the chain "comes off".
              const uniqueHotels = [];
              const seenHotels = new Set();
              absorbedDefs.filter(def => def.hotel !== survivor).forEach(def => {
                if (!seenHotels.has(def.hotel)) {
                  seenHotels.add(def.hotel);
                  uniqueHotels.push(def.hotel);
                }
              });
              const absorbed = absorbedDefs
                .filter(def => def.hotel !== survivor)
                .map(def => {
                  const hotel = def.hotel;
                  const size = def.size || getHotelTotalSize(currentGame.board, hotel) || 2;
                  const price = getPriceForSize ? getPriceForSize(hotel, size) : 200;

                  const pids = new Set((currentGame.seatedPlayers || []));
                  if (currentGame.playerShares) {
                    Object.keys(currentGame.playerShares).forEach(pid => {
                      if ((currentGame.playerShares[pid] || {})[hotel] > 0) pids.add(pid);
                    });
                  }
                  const allPlayerShares = [];
                  Array.from(pids).forEach(pid => {
                    const count = (currentGame.playerShares[pid] || {})[hotel] || 0;
                    const p = Array.from(players.values()).find(pl => pl.id === pid);
                    allPlayerShares.push({ playerId: pid, playerName: resolvePlayerName(pid), count });
                  });

                  const firstPlaceAmount = getFirstPlaceBonus(hotel, size);
                  const bonusRecipients = calculateBonusRecipients(allPlayerShares, firstPlaceAmount);

                  return { hotel, size, price, allPlayerShares, bonusRecipients };
                });

              if (!currentGame.currentMergerResolution) {
                if (!currentGame.playerCash) currentGame.playerCash = {};
                absorbed.forEach(abs => {
                  (abs.bonusRecipients || []).forEach(rec => {
                    if (rec.playerId) {
                      currentGame.playerCash[rec.playerId] = (currentGame.playerCash[rec.playerId] ?? 12000) + (rec.amount || 0);
                    }
                  });
                });
                broadcastSharesUpdate();
              }

              currentGame.currentMergerResolution = {
                survivor,
                absorbed,
                currentAbsorbedIndex: 0,
                resolvingPlayerQueues: {},
                currentResolvingPlayerId: null,
                causerId: player.id
              };

              const actorId = String(player.id);
              const firstResolvable = findNextResolvableHotel(absorbed, 0, actorId);
              if (firstResolvable) {
                currentGame.currentMergerResolution.currentAbsorbedIndex = firstResolvable.index;
                currentGame.currentMergerResolution.resolvingPlayerQueues[firstResolvable.hotel] = firstResolvable.queue;
                currentGame.currentMergerResolution.currentResolvingPlayerId = firstResolvable.queue[0];
              } else {
                // Nobody holds any shares in any absorbed hotel — nothing to resolve.
                currentGame.currentMergerResolution = null;
              }
              if (currentGame.currentMergerResolution) {
                currentGame.currentMergerResolution.actionLog = [];
              }

              const startMsg = JSON.stringify({
                type: 'startMergerResolution',
                survivor,
                absorbed,
                currentAbsorbedIndex: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.currentAbsorbedIndex : absorbed.length,
                currentResolvingPlayerId: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.currentResolvingPlayerId : null,
                actionLog: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.actionLog : [],
                isComplete: !currentGame.currentMergerResolution
              });
              for (const client of players.keys()) {
                if (client.readyState === 1) client.send(startMsg);
              }

              appendGameLog(`**${survivor}** overtook ${(absorbed||[]).map(a=>a.hotel).filter((h,i,arr)=>arr.indexOf(h)===i).join(' and ')}.`, `merger:${survivor}:${(absorbed||[]).map(a=>a.hotel).join(',')}`);
            } catch (e) {
              console.error('[Merger] auto-start from mergerResolved failed', e);
            }
          }

          break;
        }

        case 'resolveMerger': {
          if (!currentGame) break;

          // Only the current player can resolve the merger.
          // Relaxed slightly for recovery: if the trigger arrives from the seated player who just placed,
          // allow it even if currentPlayerId is momentarily off (prevents stuck resolution after tweaks).
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            console.log(`[Merger] resolveMerger received from ${player.name} but currentPlayerId is ${currentGame.currentPlayerId} — allowing to start stock resolution anyway.`);
            // Do not return; proceed so the window + bonuses + queue get started for everyone.
          }

          const survivor = msg.survivor;

          // Label of the tile that was played to cause this merger (e.g. "5E"), so every
          // client can show it in the resolution window, not just the player who placed it.
          const causingTileLabel = (msg.pos && msg.pos.col != null && msg.pos.row != null)
            ? `${msg.pos.col}${String.fromCharCode(65 + (msg.pos.row % 9))}`
            : null;
          // Raw position too — the label alone is ambiguous because the top and bottom board
          // halves reuse the same col/letter (e.g. row 4 and row 13 both read "4E"). The glow
          // needs the exact cell, so we send the unambiguous position.
          const causingTilePos = (msg.pos && msg.pos.col != null && msg.pos.row != null)
            ? { col: msg.pos.col, row: msg.pos.row }
            : null;

          // Support richer absorbed list with per-chain sizes (for multiple chains of same hotel absorbed in one play, e.g. two Imperials)
          let absorbedDefs = [];
          if (msg.absorbed && Array.isArray(msg.absorbed) && msg.absorbed.length > 0) {
            absorbedDefs = msg.absorbed;
          } else {
            const involved = msg.involvedHotels || [];
            const sizes = msg.touchedSizes || {};
            absorbedDefs = involved.filter(h => h !== survivor).map(hotel => ({ hotel, size: sizes[hotel] ?? 2 }));
          }

          // Build authoritative absorbed list using central playerShares (one resolution entry per absorbed *chain*)
          // Force correct chain size: unique absorbed hotels, size from current server board total tiles of the hotel.
          // This forces the count of tiles in the chain when it comes off.
          const uniqueHotels = [];
          const seenHotels = new Set();
          absorbedDefs.filter(def => def.hotel !== survivor).forEach(def => {
            if (!seenHotels.has(def.hotel)) {
              seenHotels.add(def.hotel);
              uniqueHotels.push(def.hotel);
            }
          });
          const absorbed = absorbedDefs
            .filter(def => def.hotel !== survivor)
            .map(def => {
              const hotel = def.hotel;
              const size = def.size || getHotelTotalSize(currentGame.board, hotel) || 2;
              const price = getPriceForSize ? getPriceForSize(hotel, size) : 200;

              // Include everyone in seatedPlayers PLUS anyone who actually holds shares in this absorbed hotel
              // (defensive for cases where a player bought in or joined after initial seating but before the merger).
              // This ensures "Everyone's shares" and bonus calc are complete, and the resolving queue will give them a turn.
              const pids = new Set((currentGame.seatedPlayers || []));
              if (currentGame.playerShares) {
                Object.keys(currentGame.playerShares).forEach(pid => {
                  if ((currentGame.playerShares[pid] || {})[hotel] > 0) pids.add(pid);
                });
              }
              const allPlayerShares = [];
              Array.from(pids).forEach(pid => {
                const count = (currentGame.playerShares[pid] || {})[hotel] || 0;
                const p = Array.from(players.values()).find(pl => pl.id === pid);
                allPlayerShares.push({
                  playerId: pid,
                  playerName: resolvePlayerName(pid),
                  count
                });
              });

              const firstPlaceAmount = getFirstPlaceBonus(hotel, size);
              const bonusRecipients = calculateBonusRecipients(allPlayerShares, firstPlaceAmount);

              return {
                hotel,
                size,
                price,
                allPlayerShares,
                bonusRecipients
              };
            });

          // Award bonuses centrally on server (authoritative cash) so all clients see correct money in end-game etc.
          // Guard to award only once per resolution (client sends resolveMerger once after board update).
          if (!currentGame.currentMergerResolution) {
            if (!currentGame.playerCash) currentGame.playerCash = {};
            absorbed.forEach(abs => {
              (abs.bonusRecipients || []).forEach(rec => {
                if (rec.playerId) {
                  currentGame.playerCash[rec.playerId] = (currentGame.playerCash[rec.playerId] ?? 12000) + (rec.amount || 0);
                }
              });
            });
            // Push cash update so clients sync before resolution UI shows
            broadcastSharesUpdate();
          }

          // Store the current merger resolution on the server
          const actorId = String(player.id);
          currentGame.currentMergerResolution = {
            survivor,
            absorbed,
            currentAbsorbedIndex: 0,
            resolvingPlayerQueues: {},
            currentResolvingPlayerId: null,
            causerId: actorId,
            causingTile: causingTileLabel,
            causingPos: causingTilePos
          };

          // Initialize queue and current resolver for the first absorbed hotel that actually
          // has a shareholder — hotels/players with nothing to resolve are skipped entirely.
          const firstResolvable = findNextResolvableHotel(absorbed, 0, actorId);
          if (firstResolvable) {
            currentGame.currentMergerResolution.currentAbsorbedIndex = firstResolvable.index;
            currentGame.currentMergerResolution.resolvingPlayerQueues[firstResolvable.hotel] = firstResolvable.queue;
            currentGame.currentMergerResolution.currentResolvingPlayerId = firstResolvable.queue[0];
          } else {
            // Nobody holds any shares in any absorbed hotel — nothing to resolve.
            currentGame.currentMergerResolution = null;
          }

          if (currentGame.currentMergerResolution) {
            currentGame.currentMergerResolution.actionLog = [];
          }

          // Tell everyone to enter stock resolution mode with authoritative data + who is resolving now
          const startMsg = JSON.stringify({
            type: 'startMergerResolution',
            survivor,
            absorbed,
            causingTile: causingTileLabel,
            causingPos: causingTilePos,
            currentAbsorbedIndex: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.currentAbsorbedIndex : absorbed.length,
            currentResolvingPlayerId: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.currentResolvingPlayerId : null,
            actionLog: currentGame.currentMergerResolution ? currentGame.currentMergerResolution.actionLog : [],
            isComplete: !currentGame.currentMergerResolution
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(startMsg);
          }

          console.log(`[Merger] ${player.name} chose ${survivor} as survivor. Starting stock resolution for ${absorbed.length} absorbed hotels.`);
          appendGameLog(`**${survivor}** overtook ${(absorbed||[]).map(a=>a.hotel).filter((h,i,arr)=>arr.indexOf(h)===i).join(' and ')}.`, `merger:${survivor}:${(absorbed||[]).map(a=>a.hotel).join(',')}`);
          break;
        }

        case 'mergerStockAction': {
          if (!currentGame) break;

          if (!currentGame.currentMergerResolution) {
            // Recovery path: the 'resolveMerger' trigger was never processed (or arrived out of order),
            // so no authoritative resolution state exists on server. This can leave clients with a stuck
            // stock resolution panel (especially after many code tweaks). For a 'done' action from a
            // seated/current player, broadcast a complete so all clients can clear their local pendingStockResolution
            // and the game can continue. (Sells/trades in this state are lost, but at least unblocks.)
            if (msg.action === 'done') {
              const p = Array.from(players.values()).find(pl => pl.id === player.id);
              const completeMsg = JSON.stringify({
                type: 'mergerResolutionAdvanced',
                survivor: 'Unknown',
                absorbed: [],
                currentIndex: 99,
                currentResolvingPlayerId: null,
                actionLog: [{ playerName: p ? p.name : 'Player', hotel: msg.hotel || '', action: 'Done with this hotel (recovery)' }],
                isComplete: true
              });
              for (const client of players.keys()) {
                if (client.readyState === 1) client.send(completeMsg);
              }
            }
            break;
          }

          const res = currentGame.currentMergerResolution;
          const action = msg.action;
          const hotel = msg.hotel;

          const currentAbs = res.absorbed[res.currentAbsorbedIndex];
          if (!currentAbs || currentAbs.hotel !== hotel) {
            return;
          }

          const currentResolver = res.currentResolvingPlayerId;
          if (currentResolver && String(currentResolver) !== String(player.id)) {
            console.log(`[Merger] Ignoring action from ${player.name} - current resolver is ${currentResolver}`);
            return;
          }

          let sharesChanged = false;

          if (action === 'sell') {
            const price = msg.price || 0;
            if (!currentGame.playerShares[player.id]) currentGame.playerShares[player.id] = {};
            const current = currentGame.playerShares[player.id][hotel] || 0;
            if (current <= 0) return;

            currentGame.playerShares[player.id][hotel] = current - 1;
            currentGame.bankShares[hotel] = (currentGame.bankShares[hotel] || 0) + 1;
            // Credit cash on server for the sale
            if (!currentGame.playerCash) currentGame.playerCash = {};
            currentGame.playerCash[player.id] = (currentGame.playerCash[player.id] ?? 12000) + price;
            sharesChanged = true;

          } else if (action === 'trade') {
            const survivor = msg.survivor;
            const myShares = (currentGame.playerShares[player.id] || {})[hotel] || 0;
            if (myShares < 2) return;

            const survivorBank = currentGame.bankShares[survivor] || 0;
            if (survivorBank <= 0) return;

            currentGame.playerShares[player.id][hotel] = myShares - 2;
            currentGame.playerShares[player.id][survivor] = ((currentGame.playerShares[player.id] || {})[survivor] || 0) + 1;
            currentGame.bankShares[hotel] = (currentGame.bankShares[hotel] || 0) + 2;
            currentGame.bankShares[survivor] = survivorBank - 1;
            sharesChanged = true;

          } else if (action === 'done') {
            sharesChanged = true;
          }

          if (action === 'sell' || action === 'trade') {
            const p = Array.from(players.values()).find(pl => pl.id === player.id);
            const price = (action === 'sell' ? (msg.price || (currentAbs.price || 0)) : null);
            const logAction = action === 'sell'
              ? `sold 1 for $${price}`
              : `traded 2 for 1 ${msg.survivor}`;
            res.actionLog = res.actionLog || [];
            res.actionLog.push({
              playerName: resolvePlayerName(player.id),
              hotel,
              action: logAction
            });
          }

          if (action === 'done') {
            const p = Array.from(players.values()).find(pl => pl.id === player.id);
            res.actionLog = res.actionLog || [];
            res.actionLog.push({
              playerName: resolvePlayerName(player.id),
              hotel,
              action: 'Done with this hotel'
            });
          }

          // After action, decide if we advance the resolver for this hotel
          const remainingForPlayer = (currentGame.playerShares[player.id] || {})[hotel] || 0;

          if (action === 'done' || remainingForPlayer <= 0) {
            const currentQueue = res.resolvingPlayerQueues[hotel] || [];
            const pId = String(player.id);
            let currentIdxInQueue = currentQueue.indexOf(pId);

            let nextResolver = null;
            if (currentIdxInQueue >= 0 && currentIdxInQueue + 1 < currentQueue.length) {
              nextResolver = currentQueue[currentIdxInQueue + 1];
            } else if (currentIdxInQueue === -1) {
              // Defensive for id type mismatch: since this player passed the currentResolver check, treat as finishing the slot
              nextResolver = null;
            }

            if (nextResolver) {
              res.currentResolvingPlayerId = String(nextResolver);
            } else {
              // No more for this hotel — advance to the next absorbed hotel that actually has
              // a shareholder, skipping any in between that don't (and completing if none do).
              const nextResolvable = findNextResolvableHotel(res.absorbed, res.currentAbsorbedIndex + 1, String(res.causerId || ''));
              if (nextResolvable) {
                res.currentAbsorbedIndex = nextResolvable.index;
                res.resolvingPlayerQueues[nextResolvable.hotel] = nextResolvable.queue;
                res.currentResolvingPlayerId = nextResolvable.queue[0];
              } else {
                delete currentGame.currentMergerResolution;
              }
            }
          } else {
            // Player can continue acting on this hotel
            res.currentResolvingPlayerId = String(player.id);
          }

          // Broadcast updated stock state + cash (sell credits cash)
          broadcastSharesUpdate();

          // Broadcast resolution progress (who is resolving now)
          if (currentGame.currentMergerResolution) {
            const resNow = currentGame.currentMergerResolution;
            const progressMsg = JSON.stringify({
              type: 'mergerResolutionAdvanced',
              survivor: resNow.survivor,
              absorbed: resNow.absorbed,
              currentIndex: resNow.currentAbsorbedIndex,
              currentResolvingPlayerId: resNow.currentResolvingPlayerId,
              actionLog: resNow.actionLog || [],
              isComplete: false
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(progressMsg);
            }
          } else {
            const completeMsg = JSON.stringify({
              type: 'mergerResolutionAdvanced',
              survivor: res.survivor,
              absorbed: res.absorbed,
              currentIndex: (res.absorbed || []).length,
              actionLog: res.actionLog || [],
              isComplete: true
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(completeMsg);
            }
          }

          if (currentGame && currentGame.currentPlayerId && bots[currentGame.currentPlayerId]) {
            setTimeout(() => {
              const botId = currentGame.currentPlayerId;
              const fake = { id: botId, name: bots[botId].name, isBot: true };
              // buy
              const av = HOTELS.filter(h => (currentGame.bankShares[h] || 0) > 0);
              if (av.length > 0) {
                const h = av[0];
                const bankLeft = currentGame.bankShares[h] || 0;
                if (bankLeft > 0) {
                  currentGame.bankShares[h] = bankLeft - 1;
                  if (!currentGame.playerShares[botId]) currentGame.playerShares[botId] = {};
                  currentGame.playerShares[botId][h] = (currentGame.playerShares[botId][h] || 0) + 1;
                  broadcastSharesUpdate();
                }
              }
              // end turn direct
              const drawRes = drawTile(currentGame.deck);
              if (drawRes) {
                currentGame.deck = drawRes.remaining;
                if (!currentGame.botHands) currentGame.botHands = {};
                currentGame.botHands[botId] = currentGame.botHands[botId] || [];
                currentGame.botHands[botId].push(drawRes.drawn);
              }
              const cidx = currentGame.seatedPlayers.indexOf(botId);
              const nidx = (cidx + 1) % currentGame.seatedPlayers.length;
              currentGame.currentPlayerId = currentGame.seatedPlayers[nidx];
              const tmsg = JSON.stringify({ type: 'setCurrentPlayer', playerId: currentGame.currentPlayerId });
              for (const c of players.keys()) if (c.readyState === 1) c.send(tmsg);
              // bot sim disabled
            }, 800);
          }

          if (currentGame.currentMergerResolution && currentGame.currentMergerResolution.currentResolvingPlayerId && bots[currentGame.currentMergerResolution.currentResolvingPlayerId]) {
            // bot sim disabled
          }

          break;
        }

        case 'endTurn': {
          if (!currentGame) break;

          // Basic turn check (we'll improve later)
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) {
            // Not your turn - ignore for now
            break;
          }

          // During determine phase (no current set yet), ignore endTurn -- no draws, no advance.
          // The determine placement itself advances the pre-game setup. Draws only happen in normal turns.
          if (!currentGame.currentPlayerId) {
            console.log(`[EndTurn] Ignored during determine phase for ${player.name}`);
            break;
          }

          // Draw one tile from the central deck
          const drawResult = drawTile(currentGame.deck);
          if (drawResult) {
            currentGame.deck = drawResult.remaining;

            if (bots[player.id]) {
              if (!currentGame.botHands) currentGame.botHands = {};
              currentGame.botHands[player.id] = currentGame.botHands[player.id] || [];
              currentGame.botHands[player.id].push(drawResult.drawn);
            } else {
              // Send the drawn tile only to this player (include remaining for central deck count display)
              const drawMsg = JSON.stringify({
                type: 'tileDrawn',
                tile: drawResult.drawn,
                remaining: currentGame.deck.length
              });
              ws.send(drawMsg);
            }

            console.log(`Drew tile for player ${player.name}`);
          } else {
            if (!bots[player.id]) {
              ws.send(JSON.stringify({ type: 'noMoreTiles' }));
            }
          }

          // Advance to next player (simple round-robin)
          const currentIndex = currentGame.seatedPlayers.indexOf(player.id);
          const nextIndex = (currentIndex + 1) % currentGame.seatedPlayers.length;
          currentGame.currentPlayerId = currentGame.seatedPlayers[nextIndex];

          // Broadcast new current player
          const turnMsg = JSON.stringify({
            type: 'setCurrentPlayer',
            playerId: currentGame.currentPlayerId
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(turnMsg);
          }

          setTimeout(() => {
            if (currentGame && currentGame.currentPlayerId && bots[currentGame.currentPlayerId]) {
              // bot sim disabled
            }
          }, 800);
          appendGameLog(`Turn ended.`);
          setTimeout(() => {
            if (currentGame && currentGame.currentPlayerId && bots[currentGame.currentPlayerId]) {
              // bot sim disabled
            }
          }, 900);
          break;
        }

        case 'discardUnplayable': {
          if (!currentGame) break;
          if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) break;

          const discardedTile = msg.tile;
          // The tile is destroyed (not returned to deck; it was already drawn out earlier).
          // Draw replacement from central remaining if any, send privately (like normal draw).
          const drawResult = drawTile(currentGame.deck);
          if (drawResult) {
            currentGame.deck = drawResult.remaining;
            const drawMsg = JSON.stringify({
              type: 'tileDrawn',
              tile: drawResult.drawn,
              remaining: currentGame.deck.length,
              wasDiscardReplacement: true,
              discarded: discardedTile
            });
            ws.send(drawMsg);
            console.log(`Player ${player.name} discarded unplayable ${formatTileLabel(discardedTile)}, drew replacement.`);
          } else {
            ws.send(JSON.stringify({ type: 'discardConfirmed', discarded: discardedTile }));
            console.log(`Player ${player.name} discarded unplayable ${formatTileLabel(discardedTile)} (no replacement left).`);
          }
          appendGameLog(`${player.name} discarded unplayable ${formatTileLabel(discardedTile)} (destroyed, not redrawn).`);
          break;
        }

        case 'resetGame': {
          console.log('Reset game requested by', player.name || player.id);
          currentGame = null;
          bots = {};
          // Tell everyone to clean their local game state and return to lobby/single
          const resetMsg = JSON.stringify({ type: 'gameReset' });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(resetMsg);
          }
          break;
        }

        case 'endGame': {
          if (!currentGame) break;
          // Only current player (or any for now) can end
          // if (currentGame.currentPlayerId && currentGame.currentPlayerId !== player.id) break;

          const groups = getAllChainGroupsServer(currentGame.board || {});
          if (groups.length === 0) {
            console.log('[EndGame] No chains to liquidate.');
            // Still broadcast so client shows clean final (no stuck "no chains" with old header)
            const playersList = (currentGame.seatedPlayers || []).map(id => {
              const p = Array.from(players.values()).find(pl => pl.id === id);
              const name = resolvePlayerName(id);
              return { playerId: id, name };
            });
            if (!currentGame.recordedResult) {
              recordFinalResults(currentGame.playerCash, currentGame.seatedPlayers);
              currentGame.recordedResult = true;
            }
            currentGame.gameOver = true; // finished — allow a fresh start/seating
            const emptyMsg = JSON.stringify({
              type: 'endGameComplete',
              steps: [],
              finalCash: currentGame.playerCash || {},
              finalPlayerShares: currentGame.playerShares || {},
              players: playersList,
              completed: true,
              records: playerRecords
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(emptyMsg);
            }
            appendGameLog('End game: no chains on board at trigger — immediate final rankings.');
            break;
          }

          // Group by hotel. For multi-chain hotels, we will sum the per-share values for ONE liquidation step.
          const playersList = (currentGame.seatedPlayers || []).map(id => {
            const p = Array.from(players.values()).find(pl => pl.id === id);
            const name = resolvePlayerName(id);
            return { playerId: id, name };
          });
          const byHotel = new Map();
          groups.forEach(g => {
            if (!byHotel.has(g.hotel)) byHotel.set(g.hotel, []);
            byHotel.get(g.hotel).push(g.size);
          });

          // Build one step per hotel: totalPerShareValue = sum of prices of its chains.
          // Sort hotels by *sum of their chain sizes* asc (per rules: add up pieces to see when the hotel "comes off").
          let steps = [];
          byHotel.forEach((sizes, hotel) => {
            const individualPrices = sizes.map(s => getPriceForSize(hotel, s));
            const totalPerShareValue = individualPrices.reduce((sum, p) => sum + p, 0);
            const firstPlaceBonus = totalPerShareValue * 10;
            const allPlayerShares = [];
            Object.keys(currentGame.playerShares || {}).forEach(pid => {
              const count = (currentGame.playerShares[pid] || {})[hotel] || 0;
              if (count > 0) {
                const p = Array.from(players.values()).find(pl => pl.id === pid);
                allPlayerShares.push({ playerId: pid, playerName: resolvePlayerName(pid), count });
              }
            });
            const bonusRecipients = calculateBonusRecipients(allPlayerShares, firstPlaceBonus);
            const sumSize = sizes.reduce((a, b) => a + b, 0);
            steps.push({
              hotel,
              sizes: [...sizes].sort((a, b) => b - a), // for display e.g. "4 + 20"
              sumSize,
              totalPerShareValue,
              firstPlaceBonus,
              allPlayerShares,
              bonusRecipients
            });
          });

          // Sort by summed size asc (smallest "total pieces" hotel first), then name.
          steps.sort((a, b) => {
            if (a.sumSize !== b.sumSize) return a.sumSize - b.sumSize;
            return a.hotel.localeCompare(b.hotel);
          });

          // Init cash
          if (!currentGame.playerCash) currentGame.playerCash = {};
          currentGame.seatedPlayers.forEach(pid => {
            if (currentGame.playerCash[pid] == null) currentGame.playerCash[pid] = 12000;
          });
          Object.keys(currentGame.playerShares || {}).forEach(pid => {
            if (currentGame.playerCash[pid] == null) currentGame.playerCash[pid] = 12000;
          });

          // Set up server-driven end game state for synchronized steps (all players must OK before next)
          currentGame.endGame = {
            steps,
            currentStepIndex: 0,
            confirmed: {},
            bonusesAwardedForStep: {},
            completed: false,
            startedBy: player.id,
            cashReviewConfirmed: {},   // playerId -> true; all seated must OK before liquidation begins
            cashReviewDone: false
          };

          // First show everyone a pre-liquidation cash summary. Liquidation only begins once
          // every seated player has clicked OK on it.
          const cashReviewMsg = JSON.stringify({
            type: 'endGameCashReview',
            playerCash: currentGame.playerCash,
            players: playersList,
            confirmedPlayerIds: []
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(cashReviewMsg);
          }

          console.log('[EndGame] Cash review phase — waiting for all players to OK before liquidation.');
          appendGameLog('Game ended — reviewing final cash before stock liquidation. All players must OK.');
          break;
        }

        case 'confirmCashReview': {
          if (!currentGame || !currentGame.endGame || currentGame.endGame.cashReviewDone) break;
          const eg = currentGame.endGame;
          if (!eg.cashReviewConfirmed) eg.cashReviewConfirmed = {};
          eg.cashReviewConfirmed[player.id] = true;

          // Which seated players are humans still connected? Bots auto-confirm.
          const seated = currentGame.seatedPlayers || [];
          const connectedHumanIds = new Set(
            Array.from(players.values()).map(p => p.id)
          );
          const needed = seated.filter(pid => connectedHumanIds.has(pid) && !bots[pid]);
          // Auto-confirm bots / disconnected seats so we never wait forever.
          seated.forEach(pid => {
            if (bots[pid] || !connectedHumanIds.has(pid)) eg.cashReviewConfirmed[pid] = true;
          });

          const confirmedIds = seated.filter(pid => eg.cashReviewConfirmed[pid]);
          const allConfirmed = needed.every(pid => eg.cashReviewConfirmed[pid]);

          const playersListCR = seated.map(id => {
            const p = Array.from(players.values()).find(pl => pl.id === id);
            const name = resolvePlayerName(id);
            return { playerId: id, name };
          });

          if (!allConfirmed) {
            // Broadcast updated confirmation progress
            const upd = JSON.stringify({
              type: 'endGameCashReview',
              playerCash: currentGame.playerCash,
              players: playersListCR,
              confirmedPlayerIds: confirmedIds
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(upd);
            }
            break;
          }

          // Everyone OK'd — now begin liquidation.
          eg.cashReviewDone = true;
          const initMsg = JSON.stringify({
            type: 'endGameStarted',
            steps: eg.steps,
            currentStepIndex: 0,
            confirmedPlayerIds: [],
            playerCash: currentGame.playerCash,
            playerShares: currentGame.playerShares,
            players: playersListCR
          });
          for (const client of players.keys()) {
            if (client.readyState === 1) client.send(initMsg);
          }

          console.log('[EndGame] All players confirmed cash review — starting liquidation.');
          appendGameLog('End game started — liquidating hotels from smallest total-size to largest. All players must OK each stock before next.');
          break;
        }

        case '__unused_endGameStartedInline__': {
          // (old inline start replaced by cash-review gating above)
          break;
        }

        case 'confirmEndGameStep': {
          if (!currentGame || !currentGame.endGame || currentGame.endGame.completed) break;
          const eg = currentGame.endGame;
          const stepIdx = (typeof msg.stepIndex === 'number') ? msg.stepIndex : eg.currentStepIndex;
          if (stepIdx !== eg.currentStepIndex) break;

          if (!eg.confirmed) eg.confirmed = {};
          eg.confirmed[player.id] = true;

          const seated = currentGame.seatedPlayers || [];
          const allConfirmed = seated.length > 0 && seated.every(id => !!eg.confirmed[id]);

          if (allConfirmed) {
            // Apply this step's effects now that everyone has confirmed: bonuses + stock liquidation at total value.
            const step = eg.steps[eg.currentStepIndex];
            const h = step.hotel;
            const totalP = step.totalPerShareValue;

            // Award bonuses (once)
            if (!eg.bonusesAwardedForStep) eg.bonusesAwardedForStep = {};
            if (!eg.bonusesAwardedForStep[stepIdx]) {
              (step.bonusRecipients || []).forEach(rec => {
                if (rec.playerId) {
                  currentGame.playerCash[rec.playerId] = (currentGame.playerCash[rec.playerId] ?? 12000) + (rec.amount || 0);
                }
              });
              eg.bonusesAwardedForStep[stepIdx] = true;
            }

            // Liquidate stock for this hotel at the summed totalPerShareValue, add cash for shares.
            // NEVER zero playerShares[h] (even for liquidated hotels) — leave the Stock Portfolio cards
            // showing the original "your totals" for the entire liquidation and finale (user request: "never remove them").
            let totalLiquidated = 0;
            Object.keys(currentGame.playerShares || {}).forEach(pid => {
              const owned = (currentGame.playerShares[pid] || {})[h] || 0;
              if (owned > 0) {
                const pay = owned * totalP;
                currentGame.playerCash[pid] = (currentGame.playerCash[pid] || 0) + pay;
                totalLiquidated += owned;
              }
            });

            // Bank back to 50 (all shares of this hotel now liquidated/sold)
            currentGame.bankShares[h] = 50;

            appendGameLog(`End game: ${h} (summed chains value $${totalP}/share) — bonuses + full stock liquidation applied after all OKs.`);

            // Advance
            eg.currentStepIndex++;
            eg.confirmed = {};
            const isLast = eg.currentStepIndex >= eg.steps.length;
            if (isLast) {
              eg.completed = true;
              currentGame.gameOver = true; // game is finished — allow a fresh start/seating
              if (!currentGame.recordedResult) {
                recordFinalResults(currentGame.playerCash, currentGame.seatedPlayers);
                currentGame.recordedResult = true;
              }
            }

            // Broadcast advance + updated state (pre for next step, or final)
            const playersListAdv = (currentGame.seatedPlayers || []).map(id => {
              const p = Array.from(players.values()).find(pl => pl.id === id);
              return { playerId: id, name: resolvePlayerName(id) };
            });
            const advMsg = JSON.stringify({
              type: 'endGameStepAdvanced',
              currentStepIndex: eg.currentStepIndex,
              confirmedPlayerIds: [],
              completed: !!eg.completed,
              playerCash: currentGame.playerCash,
              playerShares: currentGame.playerShares,
              bankShares: currentGame.bankShares,
              steps: eg.steps,  // include so client always has fresh list
              players: playersListAdv,
              records: eg.completed ? playerRecords : undefined
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(advMsg);
            }
          } else {
            // Just notify others of this confirm (so UI can show checkmarks)
            const confMsg = JSON.stringify({
              type: 'endGameConfirmUpdate',
              stepIndex: stepIdx,
              playerId: player.id,
              confirmedPlayerIds: Object.keys(eg.confirmed)
            });
            for (const client of players.keys()) {
              if (client.readyState === 1) client.send(confMsg);
            }
          }
          break;
        }

        case 'requestRecords': {
          // Send the full records table to whoever asked (so the Records button works any time).
          ws.send(JSON.stringify({ type: 'recordsData', records: playerRecords }));
          break;
        }

        case 'requestResync': {
          // A client thinks it's out of sync (missed a broadcast, etc). Send back a full
          // authoritative snapshot to THIS client only — no broadcast, no side effects,
          // nothing about the game state changes as a result of asking.
          if (!currentGame) break;
          const playersInGameForSync = (currentGame.seatedPlayers || []).map(id => {
            return { playerId: id, name: resolvePlayerName(id) };
          });

          // If a merger stock resolution is in progress, include its live state so a client
          // that got disconnected mid-merger can rebuild the resolution window correctly
          // (whose turn it is, which hotel, how far along) instead of showing a stale/stuck one.
          let mergerSnapshot = null;
          const mr = currentGame.currentMergerResolution;
          if (mr) {
            const curHotel = (mr.absorbed && mr.absorbed[mr.currentAbsorbedIndex])
              ? mr.absorbed[mr.currentAbsorbedIndex].hotel : null;
            mergerSnapshot = {
              survivor: mr.survivor,
              absorbed: mr.absorbed,
              causingTile: mr.causingTile || null,
              causingPos: mr.causingPos || null,
              currentAbsorbedIndex: mr.currentAbsorbedIndex,
              currentResolvingPlayerId: mr.currentResolvingPlayerId,
              currentResolvingPlayerName: mr.currentResolvingPlayerId ? resolvePlayerName(mr.currentResolvingPlayerId) : null,
              currentHotel: curHotel,
              actionLog: mr.actionLog || []
            };
          }

          ws.send(JSON.stringify({
            type: 'resyncState',
            board: currentGame.board || {},
            activeChains: currentGame.activeChains || {},
            currentPlayerId: currentGame.currentPlayerId ?? null,
            bankShares: currentGame.bankShares || {},
            playerShares: currentGame.playerShares || {},
            playerCash: currentGame.playerCash || {},
            usedSellBack: currentGame.usedSellBack || {},
            deckRemaining: (currentGame.deck || []).length,
            playersInGame: playersInGameForSync,
            mergerResolution: mergerSnapshot   // null when no merger is active
          }));
          break;
        }

        default:
          console.log('Unknown message type:', msg.type);
      }

      broadcastLobbyState();

    } catch (e) {
      console.warn('Bad message:', e.message);
    }
  });

  ws.on('close', () => {
    const player = players.get(ws);
    if (player && player.seat !== null) {
      seats[player.seat] = null;
    }
    players.delete(ws);
    console.log(`Player disconnected: ${player?.name || 'unknown'}`);
    // If that was the last player from an in-progress game, don't leave a zombie behind.
    clearGameIfAbandoned();
    broadcastLobbyState();
  });
});

wss.on('error', (err) => {
  console.error('Server error:', err);
});

console.log('Lobby server ready. Waiting for players...\n');