import { useState, useMemo, useEffect, useRef, Fragment } from 'react'
import { ErrorBoundary } from './ErrorBoundary'
import './App.css'
import { HOTEL_COLORS, type Hotel, type Position, HOTELS, FOUNDING_PRICES, type TileLabel } from './game/types'
import { positionToKey, getAdjacentPositions, getPositionsForTileLabel, letterToDisplay } from './game/board'
import { canPlaceTile, getPlacementEffects, getLegalPlacementsForTileLabel, getConnectedUnconnectedGroup, getConnectedGroupForHotel } from './game/placement'
import { isPlacementLegal } from './game/rules'
import { getAvailableHotelsToFound, type ActiveChains } from './game/founding'
import { HOTEL_CHOICE_ORDER } from './game/types'
import { getChainSizeMap, getAllChainGroups } from './game/chains'
import { createFullDeck, shuffleDeck, drawTile as drawFromDeck, drawTiles } from './game/deck'

// Gradient fills for hotel headers/badges — same color stops used for the
// "Choose Hotel to Found" buttons, reused here so stock cards match.
const HOTEL_GRADIENTS: Record<Hotel, string> = {
  Tower: 'linear-gradient(#ffe66a,#ffd437 40%,#dca300)',
  Luxor: 'linear-gradient(#ff6a58,#f03f30 40%,#b71d14)',
  American: 'linear-gradient(#6db8ff,#3186ea 40%,#0b56bf)',
  Festival: 'linear-gradient(#62df68,#34bd45 40%,#147d28)',
  Worldwide: 'linear-gradient(#b97a43,#905623 40%,#603612)',
  Imperial: 'linear-gradient(#ff7ed1,#eb409f 40%,#b01469)',
  Continental: 'linear-gradient(#4fe1dc,#15b6b0 40%,#0a7470)',
};

// =====================================================
// DETERMINER / FIRST PLAYER RULES - 1
// =====================================================
// Low column number ("low number") goes first.
// Tie-break: top board preferred, then lower letter.
// The placed determiner tiles stay on the board as unconnected markers permanently.
export type DeterminerPlacement = {
  playerName: string
  col: number          // 1-12
  letter: number       // 0 = A (lowest) ... 8 = I (highest)
  isTopBoard: boolean  // row < 9
}

export function determineFirstPlayer(placements: DeterminerPlacement[]): string | null {
  if (placements.length === 0) return null

  const sorted = [...placements].sort((a, b) => {
    // Low number (column) goes first per current rule.
    if (a.col !== b.col) {
      return a.col - b.col
    }
    // Top board beats bottom
    if (a.isTopBoard !== b.isTopBoard) {
      return b.isTopBoard ? 1 : -1
    }
    // Lower letter
    return a.letter - b.letter
  })

  return sorted[0].playerName
}

// Visible build number for verifying deploys (increment on every code change + report to user)
const BUILD_NUMBER = 74; // build 74 - logo at top made same width as the board

// Board dimensions for consistent sizing (logo, etc.)
const CELL_SIZE = 42;
const BOARD_GAP = 3;
const BOARD_COLS = 12;
const BOARD_PADDING = 4; // inside .board
const WRAPPER_PADDING = 10;
const WRAPPER_BORDER = 2;

// Computed widths
const BOARD_INNER_WIDTH = BOARD_COLS * CELL_SIZE + (BOARD_COLS - 1) * BOARD_GAP + BOARD_PADDING * 2; // 545px
const BOARD_FRAME_WIDTH = BOARD_INNER_WIDTH + WRAPPER_PADDING * 2 + WRAPPER_BORDER * 2; // 569px

// Collapses a full merger-resolution actionLog (one entry per individual sell/trade/done click)
// into a single readable sentence per player, e.g.:
// "Steve traded 8 Tower for 4 Luxor, and sold 2 Tower for $400, keeping 6 Tower. Ann did nothing and kept 1 Tower."
function summarizeMergerResolution(
  actionLog: Array<{ playerName: string; hotel: string; action: string }>,
  absorbedList: Array<{ hotel: string; allPlayerShares?: Array<{ playerName: string; count: number }> }>,
  survivor: string
): string {
  const byPlayerHotel: Record<string, Record<string, { tradedAway: number; tradedGain: number; sold: number; cash: number }>> = {};

  (actionLog || []).forEach(entry => {
    const name = entry.playerName || 'Player';
    const hotel = entry.hotel || '';
    if (!byPlayerHotel[name]) byPlayerHotel[name] = {};
    if (!byPlayerHotel[name][hotel]) byPlayerHotel[name][hotel] = { tradedAway: 0, tradedGain: 0, sold: 0, cash: 0 };
    const action = entry.action || '';
    const soldMatch = action.match(/^sold 1 for \$(\d+)/);
    const tradeMatch = action.match(/^traded 2 for 1 /);
    if (soldMatch) {
      byPlayerHotel[name][hotel].sold += 1;
      byPlayerHotel[name][hotel].cash += parseInt(soldMatch[1], 10) || 0;
    } else if (tradeMatch) {
      byPlayerHotel[name][hotel].tradedAway += 2;
      byPlayerHotel[name][hotel].tradedGain += 1;
    }
    // "Done with this hotel" entries carry no share change — just marks that player's turn finished.
  });

  // Original share counts per player/hotel, from the snapshot taken when resolution started.
  const originalCounts: Record<string, Record<string, number>> = {};
  (absorbedList || []).forEach(abs => {
    (abs.allPlayerShares || []).forEach(ps => {
      if (!originalCounts[ps.playerName]) originalCounts[ps.playerName] = {};
      originalCounts[ps.playerName][abs.hotel] = (originalCounts[ps.playerName][abs.hotel] || 0) + (ps.count || 0);
    });
  });

  const allNames = new Set([...Object.keys(byPlayerHotel), ...Object.keys(originalCounts)]);
  const sentences: string[] = [];

  allNames.forEach(name => {
    const hotels = new Set([...Object.keys(byPlayerHotel[name] || {}), ...Object.keys(originalCounts[name] || {})]);
    hotels.forEach(hotel => {
      const orig = (originalCounts[name] && originalCounts[name][hotel]) || 0;
      if (orig <= 0) return; // they never actually held shares in this absorbed hotel
      const acts = (byPlayerHotel[name] && byPlayerHotel[name][hotel]) || { tradedAway: 0, tradedGain: 0, sold: 0, cash: 0 };
      const kept = Math.max(0, orig - acts.tradedAway - acts.sold);

      // Line 1: what they did (trade/sell), if anything. Line 2: what they kept.
      const actionParts: string[] = [];
      if (acts.tradedAway > 0) actionParts.push(`traded ${acts.tradedAway} ${hotel} for ${acts.tradedGain} ${survivor}`);
      if (acts.sold > 0) actionParts.push(`sold ${acts.sold} ${hotel} for $${acts.cash}`);

      const keptLine = `**${name}** kept **${kept}** ${hotel}`;
      if (actionParts.length === 0) {
        sentences.push(keptLine);
      } else {
        sentences.push(`**${name}** ${actionParts.join(', and ')}\n${keptLine}`);
      }
    });
  });

  return sentences.join('\n');
}

function App() {
  // Very basic game state for visual testing
  const [board, setBoard] = useState<Map<string, Hotel | 'unconnected'>>(new Map())
  const [hand, setHand] = useState<TileLabel[]>([
    { col: 1, letter: 0 },   // 1A (top or bottom)
    { col: 3, letter: 4 },   // 3E
    { col: 7, letter: 8 },   // 7I
    { col: 2, letter: 0 },   // 2A
    { col: 5, letter: 3 },   // 5D
    { col: 8, letter: 6 },   // 8G
    { col: 10, letter: 8 },  // 10I
  ])
  const [selectedTileIndex, setSelectedTileIndex] = useState<number | null>(null)
  const [carryStartPos, setCarryStartPos] = useState<{ x: number; y: number }>({ x: -100, y: -100 })
  const [carriedTile, setCarriedTile] = useState<TileLabel | null>(null)
  const carriedTileRef = useRef<HTMLDivElement | null>(null)

  // While a hand tile is picked up, have it follow the cursor. Updates the floating tile's
  // position directly (bypassing React state) so it tracks smoothly at full mouse speed.
  useEffect(() => {
    if (carriedTile === null) return
    const handleMove = (e: MouseEvent) => {
      if (carriedTileRef.current) {
        carriedTileRef.current.style.left = `${e.clientX}px`
        carriedTileRef.current.style.top = `${e.clientY}px`
      }
    }
    window.addEventListener('mousemove', handleMove)
    return () => window.removeEventListener('mousemove', handleMove)
  }, [carriedTile])
  const [hoveredTileIndex, setHoveredTileIndex] = useState<number | null>(null)
  const [message, setMessage] = useState("Select a tile from your hand to see legal placement spots. End Turn will automatically draw a card.");
  const [previewMessage, setPreviewMessage] = useState<string | null>(null);

  // Emergency error catcher for hard-to-see crashes
  const [fatalError, setFatalError] = useState<Error | null>(null);

  // Player name for logs
  const [playerName, setPlayerName] = useState<string>("Player");

  // Game Log (history of important actions)
  const [gameLog, setGameLog] = useState<string[]>([]);

  // Chat (multiplayer)
  const [chatMessages, setChatMessages] = useState<Array<{playerName: string, message: string}>>([]);
  const [chatInput, setChatInput] = useState('');

  const addLog = (entry: string) => {
    const prefixed = playerName ? `${playerName} ${entry}` : entry;
    setGameLog(prev => {
      const newLog = [...prev, prefixed];
      // Keep only last 30 entries so it doesn't grow forever
      return newLog.length > 30 ? newLog.slice(-30) : newLog;
    });
  };

  // Like addLog, but doesn't prepend the local player's name — for entries that already
  // describe other players (or several players at once), like a merger resolution summary.
  const addRawLog = (entry: string) => {
    setGameLog(prev => {
      const newLog = [...prev, entry];
      return newLog.length > 30 ? newLog.slice(-30) : newLog;
    });
  };

  // Send chat message
  const sendChat = () => {
    const msg = chatInput.trim();
    if (!msg) return;
    const mpMode = ws && ws.readyState === 1 && mpView !== 'single';
    if (mpMode) {
      ws.send(JSON.stringify({ type: 'chat', message: msg }));
    } else {
      // local demo chat
      setChatMessages(prev => [...prev, { playerName: myName || playerName || 'You', message: msg }].slice(-50));
    }
    setChatInput('');
  };

  // Track whether the player has already played their one tile this turn
  const [hasPlayedThisTurn, setHasPlayedThisTurn] = useState(false)

  // Track the last tile played this turn for log messages
  const [lastPlayedTile, setLastPlayedTile] = useState<string | null>(null)

  // Track how many chains of each hotel have been founded (max 2 per hotel)
  const [activeChains, setActiveChains] = useState<ActiveChains>({})

  // When a placement can found a chain, we store it here until the user chooses a hotel
  const [pendingFounding, setPendingFounding] = useState<{
    pos: Position
    affectedUnconnected: Position[]
  } | null>(null)

  // When a placement causes a merger, we store the details here
  const [pendingMerger, setPendingMerger] = useState<{
    pos: Position
    involvedHotels: Hotel[]
    touchedSizes?: Partial<Record<Hotel, number>>
    autoSurvivor?: Hotel | null
    survivor?: Hotel
    touchedGroups?: Array<{ hotel: Hotel; size: number; group: Position[] }>
    chooseAbsorbedOrder?: Array<{ hotel: Hotel; size: number; group: Position[] }>
    absorbedOrderPicked?: Array<{ hotel: Hotel; size: number; group: Position[] }>
    placementDone?: boolean
  } | null>(null)

  // After a merger board update, this holds the stock resolution steps for the absorbed hotels
  const [pendingStockResolution, setPendingStockResolution] = useState<{
    survivor: Hotel
    absorbed: Array<{
      hotel: Hotel
      size: number
      price: number
      bonus: number
      // Public share disclosure — shown to everyone when the merger window appears
      allPlayerShares: Array<{ playerName: string; count: number; playerId?: string }>
      // Who actually received what bonus for this eaten hotel
      bonusRecipients: Array<{ playerName: string; amount: number; label: string; playerId?: string }>
    }>
    currentIndex: number
    currentResolvingPlayerId?: string | null
    actionLog?: Array<{ playerName: string; hotel: string; action: string }>
    causingTile?: string | null
    causingPos?: { col: number; row: number } | null
  } | null>(null)

  // When this is true, the player is locked into the merger stock resolution panel.
  // They cannot play tiles, buy stock, draw, or end turn until they hit all "Done" buttons.
  const isResolvingMergerStock = !!pendingStockResolution

  // Confirmation before ending turn when player still has buying power
  const [showEndTurnConfirmation, setShowEndTurnConfirmation] = useState(false)

  // Confirmation for survivor choice in equal-size merger (per user request)
  const [confirmSurvivor, setConfirmSurvivor] = useState<Hotel | null>(null)

  // Confirmation to allow ending turn without founding a chain (when creators exhausted or user chooses not to)
  const [showSkipFoundingConfirm, setShowSkipFoundingConfirm] = useState(false)

  // Helper to keep hand sorted ascending (lowest col/num left, then letter)
  const sortHand = (h: TileLabel[]): TileLabel[] => [...h].sort((a, b) => (a.col - b.col) || (a.letter - b.letter))

  // Returns true if the player is still able to buy at least one more share this turn
  const canStillBuyMoreStock = () => {
    if (!hasPlayedThisTurn) return false;
    if (sharesBoughtThisTurn >= 3) return false;
    if (cash < 200) return false; // can't afford even the cheapest

    return HOTEL_CHOICE_ORDER.some(hotel => {
      const hasActive = (activeChains[hotel] ?? 0) > 0;
      if (!hasActive) return false;

      const price = buyPrices[hotel] ?? 200;
      if (cash < price) return false;

      // Real remaining shares in the bank (prefer central bankShares in mp)
      const totalHeld = players.reduce((sum, p) => sum + (p.shares[hotel] ?? 0), 0) + (playerShares[hotel] ?? 0);
      const computed = 50 - totalHeld;
      const bankLeft = mpView !== 'single' && bankShares[hotel] !== undefined ? bankShares[hotel] : computed;
      return bankLeft > 0;
    });
  };

  // === Multi-player model (starting simple for prototype) ===
  // Player 0 is always the human ("You").
  type Player = {
    id: number
    name: string
    shares: Partial<Record<Hotel, number>>
    cash: number
    isHuman: boolean
  }

  const [players] = useState<Player[]>([
    { id: 0, name: "You", shares: {}, cash: 12000, isHuman: true },
    { id: 1, name: "Player 2", shares: {}, cash: 12000, isHuman: false },
    { id: 2, name: "Player 3", shares: {}, cash: 12000, isHuman: false },
  ])

  // Basic player resources for the prototype (kept in sync with humanPlayer for now)
  const [cash, setCash] = useState(12000)
  const [sharesBoughtThisTurn, setSharesBoughtThisTurn] = useState(0)
  const [buysThisTurn, setBuysThisTurn] = useState<Hotel[]>([])
  const [hasUsedSellBack, setHasUsedSellBack] = useState(false)
  const [showSellBack, setShowSellBack] = useState(false)
  const [showStockCard, setShowStockCard] = useState(false)
  const [showRules, setShowRules] = useState(false)
  const [showCredits, setShowCredits] = useState(false)
  const [showRecords, setShowRecords] = useState(false)
  const [showConnectInfo, setShowConnectInfo] = useState(false)
  const [showRefreshWarning, setShowRefreshWarning] = useState(false)
  const [showBackWarning, setShowBackWarning] = useState(false)
  const [showEndGameConfirm, setShowEndGameConfirm] = useState(false)

  // Player's current share holdings (still used for the human in many places)
  const [playerShares, setPlayerShares] = useState<Partial<Record<Hotel, number>>>({})

  // Full authoritative shares by playerId (from server sharesUpdate broadcasts). Used for live "Everyone's shares" during resolution.
  const [fullPlayerShares, setFullPlayerShares] = useState<Record<string, Partial<Record<Hotel, number>>>>({})

  // Full authoritative cash by playerId (synced via sharesUpdate + used for end-game display of everyone's money)
  const [_fullPlayerCash, setFullPlayerCash] = useState<Record<string, number>>({})

  // Shares remaining in the bank (50 per hotel at start)
  const [bankShares, setBankShares] = useState<Partial<Record<Hotel, number>>>(() => {
    const initial: Partial<Record<Hotel, number>> = {}
    HOTELS.forEach(h => { initial[h] = 50 })
    return initial
  })

  // =====================================================
  // MULTIPLAYER LOBBY STATE (new)
  // =====================================================
  const [mpView, setMpView] = useState<'single' | 'connecting' | 'lobby'>('single')
  const [isSplash, setIsSplash] = useState(true)
  const [showBoardRoom, setShowBoardRoom] = useState(false)
  const [ws, setWs] = useState<WebSocket | null>(null)
  const [myPlayerId, setMyPlayerId] = useState<string | null>(null)
  const [lobbySeats, setLobbySeats] = useState<any[]>([])
  const [myName, setMyName] = useState("")
  const [serverIp, setServerIp] = useState("acquire-game-server.onrender.com") // default for local; for cloud (e.g. Render) use yourapp.onrender.com -- client will use wss:// automatically
  const [connectionStatus, setConnectionStatus] = useState("")

  // First Piece phase state (classic determiner with exactly two legal spots)
  const [firstPieceTile, setFirstPieceTile] = useState<TileLabel | null>(null)
  const [hasPlacedFirstPiece, setHasPlacedFirstPiece] = useState(false)
  const [firstPieceSelected, setFirstPieceSelected] = useState(false)
  const [isStartingGame, setIsStartingGame] = useState(false)
  const [lastDrawnTile, setLastDrawnTile] = useState(null) // for yellow highlight on newest draw

  // Temporary glow on tiles that just made their chain "safe" (>=15) while playing chain-safe.mp3
  const [glowingSafeKeys, setGlowingSafeKeys] = useState<Set<string>>(new Set())

  // Snapshot of players who are in the current game (set when game starts from lobby)
  const [gamePlayers, setGamePlayers] = useState<any[]>([])

  // Current player whose turn it is (playerId)
  const [currentPlayerId, setCurrentPlayerId] = useState<string | null>(null)

  // Refs for latest values inside WebSocket message handlers (avoids stale closures)
  const myPlayerIdRef = useRef<string | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const autoEndTurnFiredRef = useRef(false)
  const autoEndTurnTimeoutRef = useRef<number | null>(null)
  const mpViewRef = useRef(mpView)
  useEffect(() => {
    mpViewRef.current = mpView
  }, [mpView])
  const resyncTimeoutRef = useRef<number | null>(null)
  const [showResyncModal, setShowResyncModal] = useState(false)
  // Armed ONLY when a resync lands in a genuinely broken merger state (resolver can't be
  // identified). Shows a one-time "dismiss stuck window" escape hatch so the game isn't frozen.
  const [stuckMergerEscape, setStuckMergerEscape] = useState(false)
  // Debug menu (Ctrl+D). Gated behind the reset password. Blind cash/share editing + a board
  // paint tool for staging test scenarios. Never displays anyone's cash or share counts.
  const [showDebugMenu, setShowDebugMenu] = useState(false)
  const [debugUnlocked, setDebugUnlocked] = useState(false)
  const [debugPassword, setDebugPassword] = useState('')
  const [debugPaintMode, setDebugPaintMode] = useState(false)
  const debugPaintModeRef = useRef(false)
  useEffect(() => { debugPaintModeRef.current = debugPaintMode }, [debugPaintMode])
  const [resyncStatusText, setResyncStatusText] = useState<string | null>(null)
  const [gameLocked, setGameLocked] = useState(false)
  const [lastGameWinner, setLastGameWinner] = useState<{ name: string; cash: number } | null>(null)
  const [lastGameRanked, setLastGameRanked] = useState<{ name: string; cash: number }[]>([])
  const [showRecordsPanel, setShowRecordsPanel] = useState(false)
  const boardClearIntervalRef = useRef<number | null>(null)
  const boardClearDelayTimeoutRef = useRef<number | null>(null)
  const gamePlayersRef = useRef<any[]>([])
  const pendingStockResolutionRef = useRef<any>(null)
  const gameLogRef = useRef<HTMLDivElement>(null)
  const chatLogRef = useRef<HTMLDivElement>(null)
  const mergerBonusesAwardedRef = useRef(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const prevChainSizesRef = useRef<Partial<Record<Hotel, number>>>({})
  const safeGlowTimeoutRef = useRef<number | null>(null)

  const playSfx = (file: string) => {
    try {
      const a = new Audio(`/${file}`);
      a.volume = 0.65;
      a.play().catch(() => {});
    } catch (e) {}
  };

  // Keep ref in sync so onmessage handlers (which close over the handler fn created at connect time) always see latest
  useEffect(() => {
    pendingStockResolutionRef.current = pendingStockResolution
  }, [pendingStockResolution])

  // Auto-scroll game log to bottom when new entries added (newest at bottom)
  useEffect(() => {
    if (gameLogRef.current) {
      gameLogRef.current.scrollTop = gameLogRef.current.scrollHeight
    }
  }, [gameLog])

  // Auto-scroll chat log
  useEffect(() => {
    if (chatLogRef.current) {
      chatLogRef.current.scrollTop = chatLogRef.current.scrollHeight
    }
  }, [chatMessages])

  // Track when we've seen resolution data (server now awards bonuses + syncs cash via sharesUpdate to prevent double awards)
  useEffect(() => {
    if (pendingStockResolution && mpView !== 'single' && pendingStockResolution.absorbed) {
      mergerBonusesAwardedRef.current = true;
    }
  }, [pendingStockResolution, mpView])

  // Force activeChains to always match the actual board groups (for Available Chains UI to be correct on all clients after merges/founds)
  // This ensures that when a chain "comes off" (merger), absorbed hotels re-appear as available for founding on remotes too.
  useEffect(() => {
    if (!board || board.size === 0) return;
    const groups = getAllChainGroups(board);
    const counts = {};
    groups.forEach(g => {
      counts[g.hotel] = (counts[g.hotel] || 0) + 1;
    });
    setActiveChains(prev => {
      const prevStr = JSON.stringify(prev || {});
      const nextStr = JSON.stringify(counts);
      return prevStr === nextStr ? prev : counts;
    });
  }, [board]);

  // F5 protection: intercept refresh and show warning modal instead of immediate reload
  useEffect(() => {
    wsRef.current = ws;
  }, [ws]);

  useEffect(() => {
    return () => {
      if (boardClearIntervalRef.current) {
        window.clearInterval(boardClearIntervalRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'F5' || e.keyCode === 116) {
        e.preventDefault();
        setShowRefreshWarning(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Intercept the browser Back/Forward buttons and ask before actually leaving. We push an
  // extra history entry up front; the first Back press just lands on that entry (triggering
  // popstate) instead of actually navigating away, and we show our own confirmation instead.
  const allowLeaveRef = useRef(false)
  useEffect(() => {
    window.history.pushState(null, '', window.location.href);
    const handlePopState = () => {
      if (allowLeaveRef.current) return; // already confirmed — let it actually leave
      window.history.pushState(null, '', window.location.href);
      setShowBackWarning(true);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Safety net for any other way the page might unload (typing a new URL, an actual "Home"
  // browser button that navigates away, closing the tab, etc.) — triggers the browser's own
  // native "leave site?" confirmation. Text is controlled by the browser, not customizable.
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Block the special/multimedia keyboard buttons some keyboards have (Calculator, Mail,
  // Zoom, browser-Home, etc.) so an accidental bump doesn't yank you out of the game.
  // Note: this only works for keys the browser actually sees as key events — some hardware
  // keys launch a native OS app directly and never reach the page's JavaScript at all, so
  // there's no way for any website to intercept those.
  useEffect(() => {
    const specialKeys = new Set([
      'BrowserHome', 'BrowserBack', 'BrowserForward', 'BrowserRefresh',
      'BrowserSearch', 'BrowserFavorites', 'BrowserStop',
      'LaunchApplication1', 'LaunchApplication2', 'LaunchMail', 'LaunchMediaPlayer',
      'LaunchContacts', 'LaunchPhone', 'LaunchCalendar', 'LaunchScreenSaver',
      'ZoomToggle', 'ZoomIn', 'ZoomOut',
      'MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop',
      'MediaTrackNext', 'MediaTrackPrevious', 'Eject'
    ]);
    const handleSpecialKeys = (e: KeyboardEvent) => {
      // Some keyboards/drivers don't report a recognizable e.key for these buttons (some
      // report 'Unidentified'), but still populate the legacy numeric keyCode using the
      // standard Windows virtual-key range for browser/media/launch keys (166-183) — catch
      // both so an odd "Internet"/"Home"-shaped key gets blocked either way.
      const legacyCode = (e as any).keyCode ?? (e as any).which ?? 0;
      const isLegacyBrowserOrMediaKey = legacyCode >= 166 && legacyCode <= 183;
      if (specialKeys.has(e.key) || isLegacyBrowserOrMediaKey) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', handleSpecialKeys);
    return () => window.removeEventListener('keydown', handleSpecialKeys);
  }, []);

  // "r" hotkey: pop open a small "reconnect" window. Nothing happens to the game or the
  // connection until the person actually clicks the button in it — this makes the resync
  // visible (and debuggable) instead of silently doing something in the background.
  useEffect(() => {
    const handleResyncKey = (e) => {
      if (e.key !== 'r' && e.key !== 'R') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      // Allow this both while actively playing AND after a real disconnect (which resets
      // mpView back to 'single') — as long as we were actually in a multiplayer game, i.e.
      // we'd been assigned a player id at some point. Don't allow it for someone who never
      // left single-player mode in the first place.
      const wasInMultiplayerGame = mpView === 'playing' || mpView === 'firstPiece' || (mpView === 'single' && !!myPlayerIdRef.current);
      if (!wasInMultiplayerGame) return;
      setResyncStatusText(null);
      setShowResyncModal(true);
    };
    window.addEventListener('keydown', handleResyncKey);
    return () => window.removeEventListener('keydown', handleResyncKey);
  }, [mpView, myName]);

  // Ctrl+D opens the debug menu (host tool; unlock requires the reset password).
  useEffect(() => {
    const handleDebugKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault();
        setShowDebugMenu(v => !v);
      }
    };
    window.addEventListener('keydown', handleDebugKey);
    return () => window.removeEventListener('keydown', handleDebugKey);
  }, []);

  // Runs when the person clicks "Reconnect" in the modal. Tries a quick resync over the
  // existing connection first; if the server doesn't answer in time (a "zombie" connection —
  // looks open but is actually dead, e.g. after the laptop slept), falls back to opening a
  // real new connection that resumes the same seat/identity. Nothing about the game itself
  // is changed either way.
  const handleReconnectClick = () => {
    if (resyncTimeoutRef.current) {
      window.clearTimeout(resyncTimeoutRef.current);
      resyncTimeoutRef.current = null;
    }

    const doReconnect = () => {
      setResyncStatusText('Reconnecting...');
      const oldId = myPlayerIdRef.current;
      try { wsRef.current?.close(); } catch { /* ignore */ }
      connectToServer({ silent: true, resumePlayerId: oldId });
    };

    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'requestResync' }));
      setResyncStatusText('Resyncing with server...');
      // A dead/zombie socket can still report readyState OPEN — if we hear nothing back
      // in a few seconds, treat it as dead and reconnect for real.
      resyncTimeoutRef.current = window.setTimeout(doReconnect, 3000);
    } else {
      doReconnect();
    }
  };

  // === End Game Liquidation Process (stepper for chains, starting smallest) ===
  // For testing the button always works. Later: only when all chains are safe or have a safe sibling.
  type EndGameStep = {
    hotel: Hotel
    sizes: number[]               // the size(s) of the 1 or 2 chains this hotel has on the board
    perShareValue: number         // sum of getPriceForSize for each individual chain (NOT price of summed size)
    firstPlaceBonus: number       // 1st place bonus amount (perShareValue * 10 in the double-chain case)
  }

  const [endGameProcess, setEndGameProcess] = useState<{
    active: boolean
    steps: EndGameStep[]
    currentIndex: number
    // Live snapshots updated as we liquidate each hotel
    cash: Record<string, number>                              // playerName → current cash
    shares: Record<string, Partial<Record<Hotel, number>>>    // playerName → their remaining shares
    completed: boolean                                        // when true we show final rankings instead of the stepper
  } | null>(null)

  // Server-driven end game data (authoritative, for mp; falls back to local endGameProcess for single)
  const [endGameData, setEndGameData] = useState<any>(null)
  const [cashReviewData, setCashReviewData] = useState<any>(null)
  const [gameRecords, setGameRecords] = useState<Record<string, { wins: number; second: number; third: number; gamesPlayed: number }>>({})
  const [endGameViewIndex, setEndGameViewIndex] = useState(0)

  // Legal positions for the currently selected tile in hand
  const selectedTileLabel = selectedTileIndex !== null ? hand[selectedTileIndex] : null;
  const hoveredTileLabel = hoveredTileIndex !== null ? hand[hoveredTileIndex] : null;

  // For preview/highlighting: prefer the hovered tile, fall back to the selected one
  const activePreviewLabel = hoveredTileLabel ?? selectedTileLabel;

  // === Multiplayer turn authority ===
  // Enforce exclusive turns via server currentPlayerId once a game is active.
  // FP placement has its own early special case so it is not blocked by this.
  const isMultiplayerActive = (mpView === 'firstPiece' || mpView === 'playing') || (currentPlayerId !== null && mpView !== 'single' && mpView !== 'lobby' && mpView !== 'connecting');
  const isMyTurn = !isMultiplayerActive || !currentPlayerId || currentPlayerId === myPlayerId;

  const legalMoves = useMemo(() => {
    if (!activePreviewLabel) return new Set<string>();
    const totalChains = Object.values(activeChains).reduce((sum, n) => sum + (n ?? 0), 0);
    return getLegalPlacementsForTileLabel(board, activePreviewLabel, totalChains);
  }, [board, activePreviewLabel, activeChains]);

  // Legal spots for the special First Piece (determiner): exactly the two positions (top half + bottom half) for this tile label.
  const fpLegalKeys = useMemo(() => {
    if (mpView !== 'firstPiece' || hasPlacedFirstPiece || !firstPieceTile) return new Set<string>();
    try {
      const spots = getPositionsForTileLabel(firstPieceTile);
      return new Set(spots.map((p: Position) => `${p.col}-${p.row}`));
    } catch {
      return new Set<string>();
    }
  }, [mpView, hasPlacedFirstPiece, firstPieceTile]);

  // Map of board keys to the size of the chain they belong to
  const chainSizeMap = useMemo(() => {
    return getChainSizeMap(board);
  }, [board]);

  // Price table from Chain Value.txt
  // Base values are for Tower and Luxor.
  // American, Festival, Worldwide = base + 100
  // Imperial, Continental = base + 200
  // Size 2 always uses the founding price for that hotel.
  const getPriceForSize = (hotel: Hotel, size: number): number => {
    if (size <= 2) {
      return FOUNDING_PRICES[hotel];
    }

    const isTowerLuxor = hotel === 'Tower' || hotel === 'Luxor';
    const isImperialCont = hotel === 'Imperial' || hotel === 'Continental';

    let base: number;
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
  };

  // Helper: returns public share counts for a hotel across all players (used in merger disclosure)
  // Human player's shares come from the live playerShares state; dummies use their own.
  const getPublicSharesForHotel = (hotel: Hotel) => {
    return players.map(p => {
      let count = 0;
      if (p.isHuman) {
        count = playerShares[hotel] ?? 0;
      } else {
        count = p.shares[hotel] ?? 0;
      }
      return {
        playerName: p.name,
        count,
      };
    });
  }

  // Calculate who gets what merger bonus based on share counts (supports ties properly)
  // 1st = 10x the chain sell price at its size (when absorbed). 2nd = half of 1st.
  // Tie: (1st + 2nd) / N  (divide the sum). No doubling. Server + client use same.
  function calculateBonusRecipients(
    shareholders: Array<{ playerName: string; count: number; playerId?: string }>,
    firstPlaceAmount: number
  ): Array<{ playerName: string; amount: number; label: string; playerId?: string }> {
    const secondPlaceAmount = Math.floor(firstPlaceAmount / 2);
    const totalBonus = firstPlaceAmount + secondPlaceAmount;

    const roundUpToNearestHundred = (n: number) => Math.ceil(n / 100) * 100;

    // Filter to only players who actually own shares
    const owners = shareholders.filter(s => s.count > 0);
    if (owners.length === 0) return [];

    // If only one player owns any shares, they get everything (1st+2nd)
    if (owners.length === 1) {
      return [{
        playerName: owners[0].playerName,
        amount: totalBonus,
        label: "1st + 2nd (sole holder)",
        playerId: owners[0].playerId
      }];
    }

    // Sort by shares descending
    const sorted = [...owners].sort((a, b) => b.count - a.count);
    const topCount = sorted[0].count;

    const firstPlacePlayers = sorted.filter(p => p.count === topCount);

    if (firstPlacePlayers.length > 1) {
      // Tie for first — (1st + 2nd) / N , then round UP to nearest 100
      const perPlayerRaw = totalBonus / firstPlacePlayers.length;
      const perPlayer = roundUpToNearestHundred(perPlayerRaw);
      return firstPlacePlayers.map(p => ({
        playerName: p.playerName,
        amount: perPlayer,
        label: "Tied for 1st (split)",
        playerId: p.playerId
      }));
    }

    // One clear first place
    const results: Array<{ playerName: string; amount: number; label: string; playerId?: string }> = [];
    results.push({
      playerName: firstPlacePlayers[0].playerName,
      amount: firstPlaceAmount,
      label: "1st place",
      playerId: firstPlacePlayers[0].playerId
    });

    // Find second place (next highest unique count)
    const secondCountPlayers = sorted.filter(p => p.count < topCount);
    if (secondCountPlayers.length > 0) {
      const secondTopCount = secondCountPlayers[0].count;
      const secondPlacePlayers = secondCountPlayers.filter(p => p.count === secondTopCount);

      const perSecondRaw = secondPlaceAmount / secondPlacePlayers.length;
      const perSecond = roundUpToNearestHundred(perSecondRaw);
      secondPlacePlayers.forEach(p => {
        results.push({
          playerName: p.playerName,
          amount: perSecond,
          label: "2nd place",
          playerId: p.playerId
        });
      });
    }

    return results;
  }

  // 1st place bonus is exactly 10x the chain's sell value (price) at the size when it is absorbed/liquidated.
  const getFirstPlaceBonus = (hotel: Hotel, size: number): number => {
    const price = getPriceForSize(hotel, size);
    return price * 10;
  };

  // List of all current chains for the sidebar
  const currentChains = useMemo(() => {
    return getAllChainGroups(board);
  }, [board]);

  // The game is "officially" over when every hotel that has any chain on the board has at
  // least one "safe" chain. In this double-board variant a chain is safe at 15 tiles (matches
  // the board's safe glow/outline). Because a hotel can appear as two separate chains (e.g. a
  // 20-tile Tower and a 5-tile Tower), the rule is per-hotel: that hotel counts as safe if ANY
  // one of its chains is safe. This only controls the red "you may officially end" highlight —
  // the current player can still force an early end at any time on their turn.
  const SAFE_CHAIN_SIZE = 15;
  const allChainsSafeOrHaveSafeSibling = useMemo(() => {
    if (currentChains.length === 0) return false;
    const sizesByHotel = new Map<Hotel, number[]>();
    currentChains.forEach(chain => {
      if (!sizesByHotel.has(chain.hotel)) sizesByHotel.set(chain.hotel, []);
      sizesByHotel.get(chain.hotel)!.push(chain.size);
    });
    for (const sizes of sizesByHotel.values()) {
      const anySafe = sizes.some(sz => sz >= SAFE_CHAIN_SIZE);
      if (!anySafe) return false;
    }
    return true;
  }, [currentChains]);

  // Compute current buy price for each hotel (based on smallest active chain)
  const buyPrices = useMemo(() => {
    const prices: Partial<Record<Hotel, number>> = {};
    const chainsByHotel = new Map<Hotel, number[]>();

    currentChains.forEach(chain => {
      if (!chainsByHotel.has(chain.hotel)) {
        chainsByHotel.set(chain.hotel, []);
      }
      chainsByHotel.get(chain.hotel)!.push(chain.size);
    });

    HOTELS.forEach(hotel => {
      const sizes = chainsByHotel.get(hotel);
      if (sizes && sizes.length > 0) {
        const smallest = Math.min(...sizes);
        // A chain stays at founding price until it reaches 3 tiles
        if (smallest <= 2) {
          prices[hotel] = FOUNDING_PRICES[hotel];
        } else {
          prices[hotel] = getPriceForSize(hotel, smallest);
        }
      } else {
        prices[hotel] = FOUNDING_PRICES[hotel];
      }
    });

    return prices;
  }, [currentChains]);

  // If you've played your tile and there's genuinely nothing you could buy right now (no
  // active chain has bank shares left, or you can't afford any of them), end the turn
  // automatically. This deliberately ignores the 3-share-per-turn cap — buying your full 3
  // should NOT auto-end your turn, since you should still get a chance to reconsider/undo a
  // purchase before confirming. Only "there is truly nothing purchasable" auto-ends.
  //
  // A one-shot ref guards against firing more than once per placement: this effect can
  // legitimately re-run several times while hasPlayedThisTurn stays true (bankShares/cash
  // updates arrive from other players' actions too), and without this guard it would call
  // endTurn() again on every one of those re-runs.
  //
  // The check itself is debounced: right when merger stock resolution finishes, the server
  // sends "resolution done" (which clears isResolvingMergerStock) and your updated cash from
  // bonuses/sold shares as two separate messages that can land a beat apart. Checking
  // immediately could catch you between them and use stale, pre-payout cash. Waiting briefly
  // for things to settle (and re-arming if anything relevant changes again in that window)
  // avoids that.
  useEffect(() => {
    if (!hasPlayedThisTurn) {
      autoEndTurnFiredRef.current = false;
    }
  }, [hasPlayedThisTurn]);

  useEffect(() => {
    if (autoEndTurnTimeoutRef.current) {
      window.clearTimeout(autoEndTurnTimeoutRef.current);
      autoEndTurnTimeoutRef.current = null;
    }

    if (mpView !== 'playing') return;
    if (!hasPlayedThisTurn || !isMyTurn) return;
    if (gameLocked || isResolvingMergerStock || pendingFounding || pendingMerger || showEndTurnConfirmation) return;
    if (autoEndTurnFiredRef.current) return;
    if (buysThisTurn.length > 0) return; // never auto-end once you've bought anything this turn — that's your call to make
    if (allChainsSafeOrHaveSafeSibling) return; // once the game is officially endable, never auto-end — the player ending gets to play + decide manually

    autoEndTurnTimeoutRef.current = window.setTimeout(() => {
      autoEndTurnTimeoutRef.current = null;
      if (autoEndTurnFiredRef.current) return;

      const somethingIsBuyable = cash >= 200 && HOTEL_CHOICE_ORDER.some(hotel => {
        const hasActiveChain = (activeChains[hotel] ?? 0) > 0;
        if (!hasActiveChain) return false;
        const bankLeft = bankShares[hotel] ?? 0;
        if (bankLeft <= 0) return false;
        const price = buyPrices[hotel] ?? 200;
        return cash >= price;
      });

      if (!somethingIsBuyable) {
        autoEndTurnFiredRef.current = true;
        endTurn();
      }
    }, 400);

    return () => {
      if (autoEndTurnTimeoutRef.current) {
        window.clearTimeout(autoEndTurnTimeoutRef.current);
        autoEndTurnTimeoutRef.current = null;
      }
    };
  }, [hasPlayedThisTurn, isMyTurn, mpView, gameLocked, isResolvingMergerStock, pendingFounding, pendingMerger, showEndTurnConfirmation, activeChains, bankShares, cash, buyPrices, buysThisTurn, allChainsSafeOrHaveSafeSibling])

  // Sell prices use the LARGEST active chain of the hotel (important for one-time sell back)
  const sellPrices = useMemo(() => {
    const prices: Partial<Record<Hotel, number>> = {};
    const chainsByHotel = new Map<Hotel, number[]>();

    currentChains.forEach(chain => {
      if (!chainsByHotel.has(chain.hotel)) {
        chainsByHotel.set(chain.hotel, []);
      }
      chainsByHotel.get(chain.hotel)!.push(chain.size);
    });

    HOTELS.forEach(hotel => {
      const sizes = chainsByHotel.get(hotel);
      if (sizes && sizes.length > 0) {
        const largest = Math.max(...sizes);
        prices[hotel] = getPriceForSize(hotel, largest);
      } else {
        prices[hotel] = 0; // dead chain = $0 for selling
      }
    });

    return prices;
  }, [currentChains]);

  // Detect when any hotel's chain crosses into "safe" (>=15) and trigger sound + glow.
  // Runs whenever chains change (via board updates). Works for local and remote placements.
  useEffect(() => {
    const maxByHotel: Partial<Record<Hotel, number>> = {};
    currentChains.forEach(ch => {
      maxByHotel[ch.hotel] = Math.max(maxByHotel[ch.hotel] ?? 0, ch.size);
    });

    const prev = prevChainSizesRef.current;

    // On first population after game start/reset, just seed previous and skip announcement
    const hadPrev = Object.keys(prev).length > 0 || currentChains.length === 0;
    if (!hadPrev && currentChains.length > 0) {
      prevChainSizesRef.current = { ...maxByHotel };
      return;
    }

    const newlySafeHotels: Hotel[] = [];
    HOTELS.forEach(h => {
      const p = prev[h] ?? 0;
      const c = maxByHotel[h] ?? 0;
      if (p < 15 && c >= 15) {
        newlySafeHotels.push(h as Hotel);
      }
    });

    if (newlySafeHotels.length > 0) {
      playSfx('chain-safe.mp3');

      // Collect all positions in now-safe chains of these hotels for the glow
      const glowKeys = new Set<string>();
      currentChains.forEach(g => {
        if (newlySafeHotels.includes(g.hotel) && g.size >= 15) {
          g.positions.forEach((p: Position) => {
            glowKeys.add(positionToKey(p));
          });
        }
      });

      if (glowKeys.size > 0) {
        setGlowingSafeKeys(glowKeys);

        // Cancel any in-flight previous glow timeout so overlapping "become safe" events behave cleanly
        if (safeGlowTimeoutRef.current) {
          window.clearTimeout(safeGlowTimeoutRef.current);
        }
        // Let the glow (and sound) play for a short time then remove the extra glow class
        safeGlowTimeoutRef.current = window.setTimeout(() => {
          setGlowingSafeKeys(new Set<string>());
          safeGlowTimeoutRef.current = null;
        }, 1600);
      }
    }

    prevChainSizesRef.current = { ...maxByHotel };
  }, [currentChains]);

  // The remaining deck of tiles (now represented as TileLabels)
  const [deck, setDeck] = useState<TileLabel[]>([]);
  const [centralDeckRemaining, setCentralDeckRemaining] = useState<number>(0);

  // Initialize the game with a real deck and 7 tiles (classic MP first-piece flow deals +1 special determiner tile)
  useEffect(() => {
    const fullDeck = createFullDeck();
    const shuffledDeck = shuffleDeck(fullDeck);
    const { drawn: initialHand, remaining: remainingDeck } = drawTiles(shuffledDeck, 7);

    setBoard(new Map());
    setHand(sortHand(initialHand));
    setDeck(remainingDeck);
    setCentralDeckRemaining(remainingDeck.length);
    setSelectedTileIndex(null);
    setLastDrawnTile(null);
    setActiveChains({});
    setPendingFounding(null);
    setPendingMerger(null);
    setHasPlayedThisTurn(false);
    setSharesBoughtThisTurn(0);
    setLastPlayedTile(null);
    setCash(12000);
    setPlayerShares({});
    setFullPlayerShares({});
    setHasUsedSellBack(false);
    setShowSellBack(false);
    setBuysThisTurn([]);
    setGlowingSafeKeys(new Set());
    prevChainSizesRef.current = {};
    if (safeGlowTimeoutRef.current) {
      window.clearTimeout(safeGlowTimeoutRef.current);
      safeGlowTimeoutRef.current = null;
    }
    mergerBonusesAwardedRef.current = false;
    setFullPlayerShares({});
    setChatMessages([]);
    setChatInput('');

    const freshBank: Partial<Record<Hotel, number>> = {};
    HOTELS.forEach(h => { freshBank[h] = 50 });
    setBankShares(freshBank);

    setMessage(`Game started. You have ${initialHand.length} tiles. ${remainingDeck.length} tiles left in the deck.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const placeTile = (pos: Position) => {
    if (gameLocked) return
    const key = positionToKey(pos)

    if (isResolvingMergerStock) {
      setMessage("You must finish the merger stock resolution (click all Done buttons) before playing another tile.")
      return
    }

    // === Classic First Piece / Determiner phase: must use the special firstPieceTile on one of its TWO correct spots ===
    if (mpView === 'firstPiece' && firstPieceTile && !hasPlacedFirstPiece) {
      const result = canPlaceTile(board, pos)
      if (!result.success) {
        setMessage(result.message)
        return
      }

      // Must be exactly one of the two legal positions for this First Piece tile label.
      const fpSpots = getPositionsForTileLabel(firstPieceTile);
      const isCorrectSpot = fpSpots.some((p: Position) => p.col === pos.col && p.row === pos.row);
      if (!isCorrectSpot) {
        setMessage("Place your First Piece only on one of the two highlighted spots for this tile.");
        return;
      }

      // Place it as unconnected (stays on board permanently for the game).
      setBoard(prevBoard => {
        const newBoard = new Map(prevBoard)
        newBoard.set(key, 'unconnected')
        return newBoard
      })
      setHasPlacedFirstPiece(true)
      setFirstPieceSelected(false)
      setLastDrawnTile(null);

      setMessage("First Piece placed. Waiting for everyone else. The best position determines who starts (server decides).")

      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'placeFirstPiece',
          pos: pos,
          tile: firstPieceTile
        }))
        // Also send as placeTile (unconnected) so normal sync reliably shows it to remotes
        ws.send(JSON.stringify({
          type: 'placeTile',
          pos: pos,
          tile: firstPieceTile,
          hotel: 'unconnected'
        }))
      }
      return
    }

    // Block further placements if you've already done your determiner play in firstPiece phase (pre-turn).
    // But allow normal play as soon as server has set currentPlayerId (the determine is complete).
    // This fixes timing where mpView hasn't flipped yet but turn has started.
    if (mpView === 'firstPiece' && hasPlacedFirstPiece && !currentPlayerId) {
      setMessage("You have placed your determiner tile. Waiting for all players and server to determine first player / start normal turns.");
      return;
    }

    // === Normal play turn enforcement (multiplayer) ===
    // Use isMyTurn so it works even while mpView is still 'firstPiece' after FP placements.
    if (!isMyTurn) {
      setMessage("It's not your turn yet.")
      return
    }

    // Normal play
    if (selectedTileIndex === null || !selectedTileLabel) {
      setMessage("First select a tile from your hand.")
      return
    }

    // Enforce tile can only be placed in its two correct positions (top/bottom for its label)
    // (legalMoves already filters to the valid ones among them)
    if (!legalMoves.has(key)) {
      setMessage("You can only play this tile in its matching position(s) on the board.");
      return;
    }

    const result = canPlaceTile(board, pos)
    if (!result.success) {
      setMessage(result.message)
      return
    }

    // Placement confirmed — drop the floating cursor tile right away. This is purely visual
    // and does not touch selectedTileIndex, which other logic (hand removal, merger/founding
    // flow) still depends on further down.
    setCarriedTile(null)

    // Player can only play one tile per turn
    if (hasPlayedThisTurn) {
      setMessage("You've already played your tile this turn. End your turn first.")
      return
    }

    // Send normal placement to server so others see it (basic multiplayer sync)
    // Allow send if playing or if this is our turn (helps with phase transition timing after determine)
    if (ws && ws.readyState === 1 && (mpView === 'playing' || currentPlayerId === myPlayerId)) {
      ws.send(JSON.stringify({
        type: 'placeTile',
        pos: pos,
        tile: selectedTileLabel
      }))
    }

    // Use the central rule checker for richer feedback
    const totalChains = Object.values(activeChains).reduce((sum, n) => sum + (n ?? 0), 0);
    const legality = isPlacementLegal(board, pos, totalChains);
    if (!legality.legal) {
      setMessage(legality.reason || "Illegal placement.")
      return
    }

    const effects = getPlacementEffects(board, pos)
    const playedLabel = `${pos.col}${String.fromCharCode(65 + (pos.row % 9))}`

    // === Merger case ===
    if (effects.adjacentHotels.length >= 2) {
      // Collect *all distinct touched chain groups* (by flooding from every adjacent hotel tile).
      // This supports the case where one placement absorbs *multiple separate chains of the SAME hotel*
      // (e.g. one American tile placement eats two different Imperial chains of size 2 and 4).
      // We dedup by a signature of hotel + sorted position keys.
      const touchedGroups: Array<{ hotel: Hotel; size: number; group: Position[] }> = [];
      const groupSigs = new Set<string>();
      const adjsForCollect = getAdjacentPositions(pos);
      for (const adj of adjsForCollect) {
        const val = board.get(positionToKey(adj));
        if (val && typeof val === 'string' && val !== 'unconnected') {
          const h = val as Hotel;
          const grp = getConnectedGroupForHotel(board, adj, h);
          const sig = h + '|' + grp.map(p => positionToKey(p)).sort().join(',');
          if (!groupSigs.has(sig)) {
            groupSigs.add(sig);
            touchedGroups.push({ hotel: h, size: grp.length, group: grp });
          }
        }
      }

      // For legacy calc of largest (by hotel max size) and messages, build per-hotel max sizes
      const touchedSizes: Partial<Record<Hotel, number>> = {};
      touchedGroups.forEach(g => {
        touchedSizes[g.hotel] = Math.max(touchedSizes[g.hotel] ?? 0, g.size);
      });

      // Determine survivor hotel by largest *group* size among the touched groups (per rules)
      const sortedBySizeGroups = [...touchedGroups].sort((a, b) => b.size - a.size);
      const largestGroup = sortedBySizeGroups[0];
      const survivor = largestGroup ? largestGroup.hotel : effects.adjacentHotels[0];
      const secondGroup = sortedBySizeGroups[1];
      const hasClearLargest = !secondGroup || secondGroup.size < largestGroup.size;

      // The groups that will be absorbed (all chains of non-survivor hotels touched by this placement)
      const losingGroups = touchedGroups.filter(g => g.hotel !== survivor);

      // Re-verify/force the size for each specific losing group (the exact chain being absorbed in this placement)
      // by re-flooding the full connected component on the current board. This forces the count to the actual
      // number of tiles in the chain(s) that came off (disregards other separate chains of the same hotel on the board).
      // Fixes cases where the initial collection only got partial (e.g. 2 instead of 3 or 7).
      losingGroups.forEach(g => {
        if (g.group && g.group.length > 0) {
          const start = g.group[0];
          const full = getConnectedGroupForHotel(board, start, g.hotel);
          g.size = full.length;
          g.group = full;
        }
      });

      setHasPlayedThisTurn(true);
      setLastPlayedTile(playedLabel);

      if (hasClearLargest) {
        if (losingGroups.length > 1) {
          const sz0 = losingGroups[0].size;
          if (losingGroups.every(g => g.size === sz0)) {
            // equal size absorbed chains of same hotel — active player chooses order for resolution (affects trading)
            const newB = new Map(board);
            newB.set(key, 'unconnected');
            setBoard(newB);
            setPendingMerger({
              pos,
              survivor,
              involvedHotels: [survivor],
              touchedSizes,
              chooseAbsorbedOrder: losingGroups,
            });
            setMessage(`Equal-sized ${losingGroups[0].hotel} chains absorbed — choose which comes off first (for stock resolution order).`);
            return;
          }
        }
        // When one tile placement absorbs multiple chains (of different sizes), resolve smallest absorbed first, then next largest.
        if (losingGroups.length > 1) {
          losingGroups.sort((a, b) => a.size - b.size);
        }
        // Larger automatically eats smaller — resolve immediately, no choice UI

        // Perform the full absorption right now (no pending black tile, no choice panel)
        const newBoard = new Map(board);
        const fullUnconnectedGroup = getConnectedUnconnectedGroup(board, pos);
        fullUnconnectedGroup.forEach(p => newBoard.set(positionToKey(p), survivor));
        newBoard.set(key, survivor);

        // Convert *all* losing groups (supports multiple separate chains of the same absorbed hotel)
        losingGroups.forEach(lg => {
          lg.group.forEach(p => newBoard.set(positionToKey(p), survivor));
        });

        const newHand = [...hand];
        newHand.splice(selectedTileIndex!, 1);

        setBoard(new Map(newBoard));
        setHand(sortHand(newHand));
        setSelectedTileIndex(null);

        // Recount active chains from the new board state
        const groupsAfter = getAllChainGroups(newBoard);
        const newActiveChains: ActiveChains = {};
        groupsAfter.forEach(g => {
          newActiveChains[g.hotel] = (newActiveChains[g.hotel] ?? 0) + 1;
        });
        setActiveChains(newActiveChains);

        // For multiplayer auto-merger (clear largest): send board recolor + trigger server stock resolution
        // (the equal-size choice path already does this; auto was missing it, so only actor saw updates)
        if (ws && ws.readyState === 1 && mpView !== 'single') {
          const fullSurvivorGroup = getConnectedGroupForHotel(newBoard, pos, survivor);
          const positionsToSend = fullSurvivorGroup.map(p => ({ col: p.col, row: p.row }));
          ws.send(JSON.stringify({
            type: 'mergerResolved',
            survivor,
            positions: positionsToSend,
            absorbedHotels: losingGroups.map(g => g.hotel),
            touchedSizes: touchedSizes || {},
            absorbed: losingGroups.map(g => ({ hotel: g.hotel, size: g.size }))
          }));
          ws.send(JSON.stringify({
            type: 'resolveMerger',
            survivor,
            involvedHotels: losingGroups.map(g => g.hotel),
            touchedSizes: touchedSizes || {},
            absorbed: losingGroups.map(g => ({ hotel: g.hotel, size: g.size })),
            pos
          }));
        }

        if (mpView === 'single') {
          // Single-player local resolution (unchanged).
          let totalBonusThisMerger = 0;
          const absorbed = losingGroups.map(lg => {
            const size = lg.size;
            const price = getPriceForSize(lg.hotel, size);
            const firstPlaceAmount = getFirstPlaceBonus(lg.hotel, size);
            const publicShares = getPublicSharesForHotel(lg.hotel);
            const recipients = calculateBonusRecipients(publicShares, firstPlaceAmount);
            const humanBonus = recipients.filter(r => r.playerName === "You").reduce((sum, r) => sum + r.amount, 0);
            if (humanBonus > 0) totalBonusThisMerger += humanBonus;
            return { hotel: lg.hotel, size, price, bonus: humanBonus, allPlayerShares: publicShares, bonusRecipients: recipients };
          });
          if (totalBonusThisMerger > 0) {
            setCash(prev => prev + totalBonusThisMerger);
            addLog(`Merger bonuses received: +$${totalBonusThisMerger}`);
          }
          const playerOwnsAny = absorbed.some(a => (playerShares[a.hotel] ?? 0) > 0);
          if (absorbed.length > 0 && playerOwnsAny) {
            setPendingStockResolution({ survivor, absorbed, currentIndex: 0 });
          } else {
            setMessage(`Merger resolved! ${survivor} (largest) automatically absorbed the others.`);
          }
          addLog(`Played ${playedLabel} - Merger: ${effects.adjacentHotels.join(' + ')} → ${survivor} (auto, resolving stock)`);
        } else {
          // MP: send the triggers above. The server will start the authoritative resolution
          // (either from the resolveMerger or directly from the mergerResolved relay we enhanced).
          // All clients (including this one) will receive 'startMergerResolution' with the exact
          // same rich data: everyone's shares (incl 0), correct bonuses, turn order (causer first then around table).
          // No local MP panel here — prevents desync with server queue/state.
          setMessage(`Merger — stock resolution starting on server...`);
        }
        return;
      }

      // Equal sizes — player must choose survivor
      const newBoard = new Map(board);
      newBoard.set(key, 'unconnected');
      setBoard(newBoard);

      setPendingMerger({
        pos,
        involvedHotels: effects.adjacentHotels,
        touchedSizes,
        touchedGroups,  // store per-group info so that after survivor choice we can detect equal-size absorbed and prompt for resolve order
      });

      setMessage("Merger! Chains are the same size — choose which hotel survives.");
      return;
    }

    // Case 1: Touches exactly one existing hotel chain (normal join)
    if (effects.adjacentHotels.length === 1) {
      const hotel = effects.adjacentHotels[0]
      const fullUnconnectedGroup = getConnectedUnconnectedGroup(board, pos)
      const allToColor = [pos, ...fullUnconnectedGroup]

      const newBoard = new Map(board)
      allToColor.forEach(p => newBoard.set(positionToKey(p), hotel))

      const newHand = [...hand]
      newHand.splice(selectedTileIndex, 1)

      setBoard(newBoard)
      setHand(sortHand(newHand))
      setSelectedTileIndex(null)
      setLastDrawnTile(null);
      setHasPlayedThisTurn(true)
      setLastPlayedTile(playedLabel)
      setMessage(`Joined ${hotel}!`)
      if (mpView === 'single') addLog(`Played ${playedLabel} - Added to ${hotel}`)

      // Sync the full colored group to other clients so remote boards show the correct connected chain
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'placeTile',
          pos,
          tile: selectedTileLabel,
          hotel,
          positions: allToColor
        }))
      }
      return
    }

    // Case 2: Only touches unconnected tiles → founding opportunity
    if (effects.adjacentUnconnected.length > 0) {
      // Normal founding flow — do NOT write to board yet.
      // We will show the new tile as black only visually via pendingFounding.
      const fullGroup = getConnectedUnconnectedGroup(board, pos)

      setPendingFounding({
        pos,
        affectedUnconnected: fullGroup,
      })
      setLastPlayedTile(playedLabel)
      setHasPlayedThisTurn(true)
      setMessage("Choose which hotel to found. The black area shows where the new chain will be created.")
      return
    }

    // Case 3: No connections at all → plain unconnected tile (black)
    const newBoard = new Map(board)
    newBoard.set(key, 'unconnected')

    const newHand = [...hand]
    newHand.splice(selectedTileIndex, 1)

    setBoard(newBoard)
    setHand(newHand)
    setSelectedTileIndex(null)
    setLastDrawnTile(null);
    setHasPlayedThisTurn(true)
    setLastPlayedTile(playedLabel)
    setMessage(`Placed tile at ${pos.col}${String.fromCharCode(65 + (pos.row % 9))} (unconnected / black).`)
    if (mpView === 'single') addLog(`Played ${playedLabel} - placed (unconnected)`)
  }

  const selectTile = (index: number) => {
    if (gameLocked) return
    if (!isMyTurn) {
      setMessage("It's not your turn — wait for your turn.")
      return
    }
    if (isResolvingMergerStock) {
      setMessage("Finish resolving the merger stock first (click Done in the right panel).")
      return
    }
    if (hasPlayedThisTurn) {
      setMessage("You've already played your tile this turn. Click End Turn to continue.")
      return
    }
    if (mpView === 'firstPiece' && firstPieceTile && !hasPlacedFirstPiece) {
      setMessage("Click the First Piece box on the left (not a hand tile) to choose your determiner spot.");
      setSelectedTileIndex(null);
      setCarriedTile(null);
      return;
    }
    if (selectedTileIndex === index) {
      setSelectedTileIndex(null)
      setCarriedTile(null)
    } else {
      setSelectedTileIndex(index)
      setCarriedTile(hand[index] ?? null)
    }
  }

  // Called when the user chooses a hotel to found
  const foundChain = (hotel: Hotel) => {
    try {
      if (!pendingFounding) return

      const { pos, affectedUnconnected } = pendingFounding
      const allPositions = [pos, ...affectedUnconnected]

      const newBoard = new Map(board)
      allPositions.forEach(p => {
        newBoard.set(positionToKey(p), hotel)
      })

      const newHand = [...hand]
      if (selectedTileIndex !== null) {
        newHand.splice(selectedTileIndex, 1)
      }

      // Track that we now have one more chain of this hotel
      const newActiveChains = { ...activeChains }
      newActiveChains[hotel] = (newActiveChains[hotel] ?? 0) + 1

      // Founder gets 1 free share (per the original rules)
      // In multiplayer: let the server award the free share + decrement central bank via the foundChain handler,
      // then it will arrive via sharesUpdate broadcast. Only do local mutation in single-player.
      const newPlayerShares = { ...playerShares }
      if (mpView === 'single') {
        const bankLeft = bankShares[hotel] ?? 50
        if (bankLeft > 0) {
          newPlayerShares[hotel] = (newPlayerShares[hotel] ?? 0) + 1
          const newBank = { ...bankShares }
          newBank[hotel] = bankLeft - 1
          setBankShares(newBank)
        }
      } else {
        // In mp, give locally *only if bank has shares* for immediate UI; server will confirm or correct via sharesUpdate.
        const bankLeft = bankShares[hotel] ?? 50;
        if (bankLeft > 0) {
          newPlayerShares[hotel] = (newPlayerShares[hotel] ?? 0) + 1;
        }
      }

      // Defensive copy to ensure React sees the update
      setBoard(new Map(newBoard))
      setHand(sortHand(newHand))
      setSelectedTileIndex(null)
      setActiveChains(newActiveChains)
      setPlayerShares(newPlayerShares)
      setPendingFounding(null)

      setMessage(`Founded ${hotel}! All connected tiles are now ${hotel} colored.`)
      playSfx('chain-create.mp3')
      if (mpView === 'single') addLog(`Played ${lastPlayedTile} - Founded new ${hotel} chain`)

      // Tell the server + other clients about the new chain so board colors + Available Chains update everywhere
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'foundChain',
          hotel,
          positions: allPositions
        }))
      }
    } catch (err) {
      console.error("Crash in foundChain:", err)
      setFatalError(err as Error)
    }
  }

  const cancelFounding = () => {
    // We never wrote the tile to the board in the new flow, so just clear the pending state
    setPendingFounding(null)
    setMessage("Founding cancelled.")
  }

  // Resolve a merger by letting the player choose the surviving hotel (or auto)
  const resolveMerger = (survivor: Hotel) => {
    try {
      if (!pendingMerger) return
      setConfirmSurvivor(null)

      const { pos } = pendingMerger

      const newBoard = new Map(board)
      const recoloredPositions = new Set(); // collect everything we turn into survivor for broadcast

      // 1. Absorb all connected unconnected (black) tiles
      const fullUnconnectedGroup = getConnectedUnconnectedGroup(board, pos)
      fullUnconnectedGroup.forEach(p => {
        const k = positionToKey(p);
        newBoard.set(k, survivor);
        recoloredPositions.add(k);
      });
      const newTileKey = positionToKey(pos);
      newBoard.set(newTileKey, survivor);
      recoloredPositions.add(newTileKey);

      // Absorb the full connected groups of all losing hotels
      // Sort smallest first (standard), player can influence order for equal sizes in future UI
      const losingHotels = pendingMerger.involvedHotels.filter(h => h !== survivor).sort((a, b) => {
        const sizeA = (pendingMerger.touchedSizes || {})[a] ?? 0;
        const sizeB = (pendingMerger.touchedSizes || {})[b] ?? 0;
        return sizeA - sizeB;
      });

      for (const losingHotel of losingHotels) {
        // Find direct neighbors of the new tile that belong to this losing hotel
        const directNeighbors = getAdjacentPositions(pos).filter(adj => {
          const val = board.get(positionToKey(adj))
          return val === losingHotel
        })

        // For each such neighbor, flood fill the entire connected group of that hotel
        for (const neighbor of directNeighbors) {
          const group = getConnectedGroupForHotel(board, neighbor, losingHotel)
          group.forEach(p => {
            const k = positionToKey(p);
            newBoard.set(k, survivor);
            recoloredPositions.add(k);
          })
        }
      }

      const newHand = [...hand]
      newHand.splice(selectedTileIndex!, 1)

      // Defensive copy
      setBoard(new Map(newBoard))
      setHand(sortHand(newHand))
      setSelectedTileIndex(null)

      // Compute losing groups (per-chain) with accurate sizes
      let losingGroups = (pendingMerger.touchedGroups || []).filter(g => g.hotel !== survivor);
      if (losingGroups.length === 0 && pendingMerger.involvedHotels) {
        // fallback (e.g. no groups stored, or simple hotel list)
        losingGroups = pendingMerger.involvedHotels
          .filter(h => h !== survivor)
          .map(h => ({ hotel: h, size: (pendingMerger.touchedSizes || {})[h] ?? 2, group: [] as Position[] }));
      }
      // Re-verify/force the size for each specific losing group by re-flooding the full component on the current board.
      losingGroups.forEach(g => {
        if (g.group && g.group.length > 0) {
          const start = g.group[0];
          const full = getConnectedGroupForHotel(board, start, g.hotel);
          g.size = full.length;
          g.group = full;
        } else if ((pendingMerger.touchedSizes || {})[g.hotel]) {
          g.size = (pendingMerger.touchedSizes || {})[g.hotel] || g.size || 2;
        }
      });

      // To make sure ALL clients see the entire new big chain (the full connected survivor group after absorption)
      // as the survivor color, compute the full post-merger survivor chain and send the complete list of positions.
      // This forces the visual update on remotes even if they had stale colors for parts of the absorbed chains.
      const fullSurvivorGroup = getConnectedGroupForHotel(newBoard, pos, survivor);
      const positionsToSend = fullSurvivorGroup.map(p => ({ col: p.col, row: p.row }));

      // Compute accurate per-group absorbed sizes to include in mergerResolved.
      // This ensures server uses the real size (e.g. 5) instead of defaulting to 2 when
      // auto-starting resolution from the mergerResolved relay (common in equal-largest choice path).
      let tempLosingGroups = (pendingMerger.touchedGroups || []).filter(g => g.hotel !== survivor);
      if (tempLosingGroups.length === 0 && pendingMerger.involvedHotels) {
        tempLosingGroups = pendingMerger.involvedHotels
          .filter(h => h !== survivor)
          .map(h => ({ hotel: h, size: (pendingMerger.touchedSizes || {})[h] ?? 2, group: [] as Position[] }));
      }
      tempLosingGroups.forEach(g => {
        if (g.group && g.group.length > 0) {
          const start = g.group[0];
          const full = getConnectedGroupForHotel(board, start, g.hotel);
          g.size = full.length;
          g.group = full;
        } else if ((pendingMerger.touchedSizes || {})[g.hotel]) {
          g.size = (pendingMerger.touchedSizes || {})[g.hotel] || g.size || 2;
        }
      });
      const absorbedForMerger = tempLosingGroups.map(g => ({ hotel: g.hotel, size: g.size }));

      // Whether the player will still need to choose the order the equal-sized absorbed
      // chains come off. If so, we must NOT let the server auto-start resolution yet.
      const willNeedAbsOrder = losingGroups.length > 1 && losingGroups.every(g => g.size === losingGroups[0].size);

      // Broadcast the survivor recoloring so all clients see the merged chain as one color.
      // IMPORTANT: when an absorbed-order choice is still pending, omit the absorbed info so
      // the server treats this purely as a board-sync and does NOT auto-start stock resolution
      // in an arbitrary order. The real resolveMerger (with the chosen order) is sent afterward
      // from resolveAbsorbedOrderChoice.
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'mergerResolved',
          survivor,
          positions: positionsToSend,
          ...(willNeedAbsOrder ? {} : {
            absorbedHotels: losingHotels,
            absorbed: absorbedForMerger
          })
        }));
      }

      // After survivor chosen in a tie (multiple largest same size), check if the absorbed (losing) groups are equal size.
      // If so, prompt the active player for resolve order (instead of auto), then use sequential stock res windows.
      // We use the stored touchedGroups (per distinct chain) to know the exact sizes/groups of what is being absorbed.
      // (losingGroups computation was moved earlier)
      const needAbsOrder = willNeedAbsOrder;
      if (needAbsOrder) {
        // Defer starting stock resolution until player picks the order of the equal absorbed chains.
        // Board recolor already sent above so everyone sees the merger immediately.
        // Do NOT send resolveMerger yet — it will be sent from resolveAbsorbedOrderChoice with the ordered list.
        setPendingMerger({
          pos: pendingMerger.pos || pos,
          survivor,
          touchedSizes: pendingMerger.touchedSizes || {},
          touchedGroups: pendingMerger.touchedGroups || [],
          chooseAbsorbedOrder: losingGroups,
          placementDone: true,
        });
        setMessage(`Equal-sized absorbed chains — choose which comes off first (affects stock resolution/trading order for this hotel).`);
        playSfx('chain-merge.mp3');

        // Recount active (board already updated)
        const groupsAfter = getAllChainGroups(newBoard);
        const newActiveChains: ActiveChains = {};
        groupsAfter.forEach(g => {
          newActiveChains[g.hotel] = (newActiveChains[g.hotel] ?? 0) + 1;
        });
        setActiveChains(newActiveChains);
        return;  // wait for order choice before starting res
      }

      // When one tile causes multiple mergers (absorbed chains of different sizes), the small chain comes off first, then next largest.
      if (losingGroups.length > 1) {
        losingGroups.sort((a, b) => a.size - b.size);
      }

      // Normal path (no absorbed order choice needed after this survivor pick)
      // Tell the server we chose a survivor so it can start authoritative stock resolution across all players
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({
          type: 'resolveMerger',
          survivor,
          involvedHotels: pendingMerger.involvedHotels,
          touchedSizes: pendingMerger.touchedSizes || {},
          absorbed: losingGroups.map(g => ({ hotel: g.hotel, size: g.size })),
          pos: pendingMerger.pos
        }));
      }

      playSfx('chain-merge.mp3')

      // Recount active chains from the new board
      const groupsAfter = getAllChainGroups(newBoard);
      const newActiveChains: ActiveChains = {};
      groupsAfter.forEach(g => {
        newActiveChains[g.hotel] = (newActiveChains[g.hotel] ?? 0) + 1;
      });
      setActiveChains(newActiveChains);

      // Build absorbed list + award bonuses (single player rule)
      const sizesFromPending = pendingMerger.touchedSizes || {};
      let totalBonusThisMerger = 0;

      const absorbed: Array<{
        hotel: Hotel
        size: number
        price: number
        bonus: number
        allPlayerShares: Array<{ playerName: string; count: number }>
        bonusRecipients: Array<{ playerName: string; amount: number; label: string; playerId?: string }>
      }> = [];

      losingHotels.forEach(losingHotel => {
        const size = sizesFromPending[losingHotel] ?? 2;
        const price = getPriceForSize(losingHotel, size);
        const firstPlaceAmount = getFirstPlaceBonus(losingHotel, size);

        const publicShares = getPublicSharesForHotel(losingHotel);
        const recipients = calculateBonusRecipients(publicShares, firstPlaceAmount);

        const humanBonus = recipients
          .filter(r => r.playerName === "You")
          .reduce((sum, r) => sum + r.amount, 0);

        if (humanBonus > 0) {
          totalBonusThisMerger += humanBonus;
        }

        absorbed.push({
          hotel: losingHotel,
          size,
          price,
          bonus: humanBonus,
          allPlayerShares: publicShares,
          bonusRecipients: recipients,
        });
      });

      if (mpView === 'single' && totalBonusThisMerger > 0) {
        setCash(prev => prev + totalBonusThisMerger);
        addLog(`Merger bonuses received: +$${totalBonusThisMerger}`);
      }

      // Check if player actually owns any shares in the absorbed hotels
      const playerOwnsAnyAbsorbed = absorbed.some(a => (playerShares[a.hotel] ?? 0) > 0);

      if (absorbed.length > 0 && playerOwnsAnyAbsorbed) {
        // In multiplayer the server will send `startMergerResolution` with authoritative data (real shares + bonuses).
        // We still clear the choice UI here.
        setPendingMerger(null);

        if (mpView === 'single') {
          // Single player: enter local resolution immediately
          setPendingStockResolution({
            survivor,
            absorbed,
            currentIndex: 0
          });
          setMessage(`Merger complete — ${survivor} absorbed ${losingHotels.join(', ')}. Now resolve your shares in the eaten hotels.`);
        } else {
          // mp: build a local fallback absorbed list immediately using what we know (losing hotels + sizes + our own shares).
          // This makes the panel show the eaten hotel(s), "You have: N", and buttons right away.
          // Server data will overwrite with full accurate info when it arrives.
          // Build local fallback with everyone's known shares (see comment in auto path).
          const seatedForLocal2 = (gamePlayersRef.current && gamePlayersRef.current.length ? gamePlayersRef.current : gamePlayers) || [];
          const localAbsorbed = losingHotels.map(hotel => {
            const size = sizesFromPending[hotel] ?? 2;
            const price = getPriceForSize(hotel, size);
            const all = seatedForLocal2.map((p: any) => {
              const pid = p.playerId || p.id;
              const pidStr = String(pid);
              const myIdStr = String(myPlayerIdRef.current || myPlayerId);
              const fullForP = (fullPlayerShares as any)[pidStr] || (fullPlayerShares as any)[pid] || {};
              let count = fullForP[hotel] != null ? fullForP[hotel] : 0;
              if (count === 0 && pidStr === myIdStr) {
                count = (playerShares as any)[hotel] ?? 0;
              }
              return {
                playerId: pid,
                playerName: p.name || (pidStr === myIdStr ? (playerName || 'You') : 'Player'),
                count: Number(count) || 0
              };
            });
            const firstPlaceAmount = getFirstPlaceBonus(hotel, Math.max(2, size));
            const bonusRecipients = calculateBonusRecipients(all, firstPlaceAmount);
            return {
              hotel,
              size,
              price,
              bonus: 0,
              allPlayerShares: all,
              bonusRecipients
            };
          });
          mergerBonusesAwardedRef.current = false;
          // MP: do not set local panel. Server will push the authoritative one via startMergerResolution
          // after we send the resolveMerger (with the chosen survivor + ordered absorbed).
          setMessage(`Merger — stock resolution starting on server...`);
          if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: 'resolveMerger',
              survivor,
              involvedHotels: pendingMerger.involvedHotels,
              touchedSizes: pendingMerger.touchedSizes || {},
              absorbed: (losingGroups && losingGroups.length ? losingGroups : losingHotels.map(h => ({ hotel: h, size: (pendingMerger.touchedSizes || {})[h] ?? 2 }))).map((g: any) => ({ hotel: g.hotel || g, size: (g.size ?? (pendingMerger.touchedSizes || {})[g.hotel || g] ?? 2) })),
              pos: pendingMerger.pos
            }));
          }
        }

        if (mpView === 'single') addLog(`Played ${lastPlayedTile} - Merger: ${pendingMerger.involvedHotels.join(' + ')} → ${survivor}`);
      } else {
        // No shares to resolve
        setPendingMerger(null);
        setMessage(`Merger resolved! ${survivor} is the survivor.`);
        if (mpView === 'single') addLog(`Played ${lastPlayedTile} - Merger: ${pendingMerger.involvedHotels.join(' + ')} → ${survivor}`);
      }
    } catch (err) {
      console.error("Crash in resolveMerger:", err)
      setFatalError(err as Error)
    }
  }

  // === Granular stock resolution after merger ===
  // Sell 1 share at a time, Trade 2-for-1 at a time, explicit "Done" when finished with the current eaten hotel.

  const sellOneShareOfAbsorbed = () => {
    if (!pendingStockResolution) return;
    const { absorbed, currentIndex } = pendingStockResolution;
    const current = absorbed[currentIndex];
    if (!current) return;

    if (mpView !== 'single') {
      const currentResolver = pendingStockResolution.currentResolvingPlayerId;
      const isMyResolutionTurn = currentResolver != null && String(currentResolver) === String(myPlayerId);
      if (!isMyResolutionTurn) {
        setMessage("It's not your turn to resolve this absorbed hotel yet.");
        return;
      }
    }

    const myShares = playerShares[current.hotel] ?? 0;
    if (myShares <= 0) return;

    if (ws && ws.readyState === 1 && mpView !== 'single') {
      // Multiplayer: let the server handle the authoritative share change.
      // Optimistically give the cash to this player and return share to bank (server confirms).
      const proceeds = current.price;
      setCash(cash + proceeds);
      const newPS = { ...playerShares };
      newPS[current.hotel] = (newPS[current.hotel] ?? 0) - 1;
      if (newPS[current.hotel] <= 0) delete newPS[current.hotel];
      setPlayerShares(newPS);
      const myId = myPlayerIdRef.current || myPlayerId;
      if (myId) {
        setFullPlayerShares(prev => ({
          ...prev,
          [myId]: newPS
        }));
      }
      const newBank = { ...bankShares };
      newBank[current.hotel] = (newBank[current.hotel] || 0) + 1;
      setBankShares(newBank);

      ws.send(JSON.stringify({
        type: 'mergerStockAction',
        action: 'sell',
        hotel: current.hotel,
        price: current.price
      }));

      // Local append for the actor's immediate visibility in the panel log.
      // If server resolution is running, the next mergerResolutionAdvanced will replace actionLog with authoritative version (real names).
      const logEntry = { playerName: playerName || 'You', hotel: current.hotel, action: `Sold 1 for $${current.price}` };
      let newLog = pendingStockResolution.actionLog || [];
      newLog = [...newLog, logEntry];
      setPendingStockResolution({ ...pendingStockResolution, actionLog: newLog });
    } else {
      // Single player
      const newPlayerShares = { ...playerShares };
      newPlayerShares[current.hotel] = myShares - 1;

      const proceeds = current.price;
      setCash(cash + proceeds);
      setPlayerShares(newPlayerShares);

      addLog(`Sold 1 ${current.hotel} for $${proceeds}`);
    }
  };

  const tradeTwoForOne = () => {
    if (!pendingStockResolution) return;
    const { survivor, absorbed, currentIndex } = pendingStockResolution;
    const current = absorbed[currentIndex];
    if (!current) return;

    if (mpView !== 'single') {
      const currentResolver = pendingStockResolution.currentResolvingPlayerId;
      const isMyResolutionTurn = currentResolver != null && String(currentResolver) === String(myPlayerId);
      if (!isMyResolutionTurn) {
        setMessage("It's not your turn to resolve this absorbed hotel yet.");
        return;
      }
    }

    const myShares = playerShares[current.hotel] ?? 0;
    if (myShares < 2) return;

    if (ws && ws.readyState === 1 && mpView !== 'single') {
      const survivorBankLocal = bankShares[survivor] ?? 0;
      if (survivorBankLocal <= 0) {
        setMessage(`No more ${survivor} shares left in the bank to receive from trades.`);
        return;
      }

      // Optimistic update for immediate feedback: -2 from old, +1 to survivor, bank adjust (server confirms)
      const newPlayerShares = { ...playerShares };
      newPlayerShares[survivor] = (newPlayerShares[survivor] ?? 0) + 1;
      const oldCount = newPlayerShares[current.hotel] ?? 0;
      newPlayerShares[current.hotel] = oldCount - 2;
      if (newPlayerShares[current.hotel] <= 0) delete newPlayerShares[current.hotel];
      setPlayerShares(newPlayerShares);
      const myId = myPlayerIdRef.current || myPlayerId;
      if (myId) {
        setFullPlayerShares(prev => ({
          ...prev,
          [myId]: newPlayerShares
        }));
      }

      const newBank = { ...bankShares };
      newBank[current.hotel] = (newBank[current.hotel] || 0) + 2;
      newBank[survivor] = (newBank[survivor] || 0) - 1;
      setBankShares(newBank);

      ws.send(JSON.stringify({
        type: 'mergerStockAction',
        action: 'trade',
        hotel: current.hotel,
        survivor
      }));

      // Local append for the actor's immediate visibility in the panel log (server advanced will sync authoritative version).
      const logEntry = { playerName: playerName || 'You', hotel: current.hotel, action: `Traded 2 for 1 ${survivor}` };
      let newLog = pendingStockResolution.actionLog || [];
      newLog = [...newLog, logEntry];
      setPendingStockResolution({ ...pendingStockResolution, actionLog: newLog });
    } else {
      // Single player
      const survivorBank = bankShares[survivor] ?? 0;
      if (survivorBank <= 0) {
        setMessage(`No more ${survivor} shares left in the bank to receive from trades.`);
        return;
      }

      const newPlayerShares = { ...playerShares };
      const newBank = { ...bankShares };

      newPlayerShares[current.hotel] = myShares - 2;
      newPlayerShares[survivor] = (newPlayerShares[survivor] ?? 0) + 1;
      newBank[survivor] = survivorBank - 1;

      setPlayerShares(newPlayerShares);
      setBankShares(newBank);

      addLog(`Traded 2 ${current.hotel} → 1 ${survivor}`);
    }
  };

  const finishCurrentAbsorbedHotel = () => {
    if (!pendingStockResolution) return;

    if (mpView !== 'single') {
      const currentResolver = pendingStockResolution.currentResolvingPlayerId;
      const isMyResolutionTurn = currentResolver != null && String(currentResolver) === String(myPlayerId);
      if (!isMyResolutionTurn) {
        setMessage("It's not your turn to resolve this absorbed hotel yet.");
        return;
      }
    }

    if (ws && ws.readyState === 1 && mpView !== 'single') {
      // In multiplayer, "Done" tells the server we're finished with this absorbed hotel.
      // Do NOT advance index locally — server will broadcast mergerResolutionAdvanced (with same or next index + new currentResolvingPlayerId)
      // so the stepper, "Waiting for..." text, and button gating update correctly for everyone (including turn order within a hotel).
      const currentAbs = pendingStockResolution.absorbed[pendingStockResolution.currentIndex];
      ws.send(JSON.stringify({
        type: 'mergerStockAction',
        action: 'done',
        hotel: currentAbs?.hotel
      }));

      // No local append; server drives the actionLog + advancement + completion broadcast.
    } else {
      // Single player
      const { absorbed, currentIndex } = pendingStockResolution;
      const current = absorbed[currentIndex];
      const remaining = playerShares[current.hotel] ?? 0;

      if (remaining > 0) {
        addLog(`Kept ${remaining} ${current.hotel}`);
      }

      const nextIndex = currentIndex + 1;

      if (nextIndex >= absorbed.length) {
        setPendingStockResolution(null);
        setMessage("Stock resolution complete. You may buy up to 3 shares of active hotels or end your turn.");
      } else {
        setPendingStockResolution({
          ...pendingStockResolution,
          currentIndex: nextIndex
        });
      }
    }
  };

  const cancelMerger = () => {
    if (pendingMerger) {
      const key = positionToKey(pendingMerger.pos)
      const newBoard = new Map(board)
      newBoard.delete(key)
      setBoard(newBoard)
    }

    setPendingMerger(null)
    setConfirmSurvivor(null)
    setMessage("Merger cancelled. The connecting tile has been removed.")
  }

  const resolveAbsorbedOrderChoice = (firstIdx: number) => {
    if (!pendingMerger || !pendingMerger.chooseAbsorbedOrder) return;
    try {
      const remaining = [...pendingMerger.chooseAbsorbedOrder];
      const chosen = remaining.splice(firstIdx, 1)[0];
      const pickedSoFar = [...(pendingMerger.absorbedOrderPicked || []), chosen];

      // If more than one chain still needs ordering, record this pick and re-prompt for the
      // next one. Only when a single chain is left do we finalize — that last one takes last
      // place automatically. This makes 4+ equal chains fully orderable, not just the first.
      if (remaining.length > 1) {
        setPendingMerger({
          ...pendingMerger,
          chooseAbsorbedOrder: remaining,
          absorbedOrderPicked: pickedSoFar,
        });
        setMessage(`Choose which comes off next (${pickedSoFar.length} chosen, ${remaining.length} left).`);
        return;
      }

      // Exactly one remains — append it last. finalLosing is the complete player-chosen order.
      const finalLosing = [...pickedSoFar, ...remaining];

      const { pos: ppos, survivor } = pendingMerger;
      const key = positionToKey(ppos);

      const newBoard = new Map(board);
      const fullUn = getConnectedUnconnectedGroup(board, ppos);

      // Support two flows:
      // 1. Original: equal-abs after auto survivor (board not yet updated, tile still unconnected, hand not spliced)
      // 2. New: absorbed order choice *after* survivor was picked in a tie (board already fully recolored in resolveMerger,
      //    hand spliced, selected cleared, hasPlayed set, mergerResolved already sent). In this case we skip re-color/splice.
      const isPostSurvivorChoice = !!(pendingMerger.placementDone || selectedTileIndex == null || board.get(key) !== 'unconnected');

      if (!isPostSurvivorChoice) {
        fullUn.forEach(pp => newBoard.set(positionToKey(pp), survivor));
        newBoard.set(key, survivor);

        finalLosing.forEach(lg => {
          lg.group.forEach(pp => newBoard.set(positionToKey(pp), survivor));
        });

        const newHand = [...hand];
        newHand.splice(selectedTileIndex!, 1);

        setBoard(new Map(newBoard));
        setHand(sortHand(newHand));
        setSelectedTileIndex(null);
        setHasPlayedThisTurn(true);
        const label = `${ppos.col}${String.fromCharCode(65 + (ppos.row % 9))}`;
        setLastPlayedTile(label);
      } else {
        // Board already updated when survivor was chosen; just ensure the eaten groups are survivor color
        finalLosing.forEach(lg => {
          lg.group.forEach(pp => newBoard.set(positionToKey(pp), survivor));
        });
        setBoard(new Map(newBoard));
      }

      const groupsAfter = getAllChainGroups(newBoard);
      const newActiveChains: ActiveChains = {};
      groupsAfter.forEach(g => {
        newActiveChains[g.hotel] = (newActiveChains[g.hotel] ?? 0) + 1;
      });
      setActiveChains(newActiveChains);

      setPendingMerger(null);
      setConfirmSurvivor(null);

      if (ws && ws.readyState === 1 && mpView !== 'single') {
        const fullSurv = getConnectedGroupForHotel(newBoard, ppos, survivor);
        const posSend = fullSurv.map(pp => ({ col: pp.col, row: pp.row }));
        const absList = finalLosing.map(g => ({ hotel: g.hotel, size: (g.group && g.group.length) ? g.group.length : g.size }));
        if (!isPostSurvivorChoice) {
          // Only send board recolor here if this choice was the one that performed the initial placement (original equal-abs flow).
          // In post-survivor flow, resolveMerger already sent the mergerResolved when survivor was picked.
          ws.send(JSON.stringify({
            type: 'mergerResolved',
            survivor,
            positions: posSend,
            absorbedHotels: finalLosing.map(g => g.hotel),
            absorbed: absList
          }));
        }
        // Always send resolveMerger here (with the player-chosen ordered absorbed list) so server starts the res phase.
        ws.send(JSON.stringify({
          type: 'resolveMerger',
          survivor,
          involvedHotels: finalLosing.map(g => g.hotel),
          touchedSizes: pendingMerger.touchedSizes || {},
          absorbed: absList,
          pos: ppos
        }));
      }

      // build local absorbed for UI like auto
      let totalB = 0;
      const absorbedForUI = finalLosing.map(lg => {
        const size = (lg.group && lg.group.length) ? lg.group.length : lg.size;
        const price = getPriceForSize(lg.hotel, size);
        const firstA = getFirstPlaceBonus(lg.hotel, size);
        const pubS = getPublicSharesForHotel(lg.hotel);
        const rec = calculateBonusRecipients(pubS, firstA);
        const hB = rec.filter(r => r.playerName === "You").reduce((s, r) => s + r.amount, 0);
        if (hB > 0) totalB += hB;
        return {
          hotel: lg.hotel,
          size,
          price,
          bonus: hB,
          allPlayerShares: pubS,
          bonusRecipients: rec,
        };
      });

      if (mpView === 'single' && totalB > 0) {
        setCash(c => c + totalB);
        addLog(`Merger bonuses received: +$${totalB}`);
      }

      const ownsAny = absorbedForUI.some(a => (playerShares[a.hotel] ?? 0) > 0);
      if (ownsAny) {
        if (mpView === 'single') {
          setPendingStockResolution({ survivor, absorbed: absorbedForUI, currentIndex: 0 });
        } else {
          const seatedForOrder = (gamePlayersRef.current && gamePlayersRef.current.length ? gamePlayersRef.current : gamePlayers) || [];
          const myId = myPlayerIdRef.current || myPlayerId;
          const locAbs = finalLosing.map(lg => {
            const sz = (lg.group && lg.group.length) ? lg.group.length : lg.size;
            const pr = getPriceForSize(lg.hotel, sz);
            const all = seatedForOrder.map((p: any) => {
              const pid = p.playerId || p.id;
              const pidStr = String(pid);
              const myIdStr = String(myId);
              const fullForP = (fullPlayerShares as any)[pidStr] || (fullPlayerShares as any)[pid] || {};
              let count = fullForP[lg.hotel] != null ? fullForP[lg.hotel] : 0;
              if (count === 0 && pidStr === myIdStr) {
                count = (playerShares as any)[lg.hotel] ?? 0;
              }
              return { playerId: pid, playerName: p.name || (pidStr === myIdStr ? (playerName || 'You') : 'Player'), count: Number(count) || 0 };
            });
            const firstPlaceAmount = getFirstPlaceBonus(lg.hotel, Math.max(2, sz));
            const bonusRecipients = calculateBonusRecipients(all, firstPlaceAmount);
            return {
              hotel: lg.hotel,
              size: sz,
              price: pr,
              bonus: 0,
              allPlayerShares: all,
              bonusRecipients,
            };
          });
          mergerBonusesAwardedRef.current = false;
          setPendingStockResolution({
            survivor,
            absorbed: locAbs,
            currentIndex: 0,
            currentResolvingPlayerId: myId,   // Optimistic for causer
            actionLog: [],
          });
          if (myId) {
            setFullPlayerShares(prev => ({ ...prev, [myId]: { ...playerShares } }));
          }
          setMessage(`Merger! ${survivor} (largest) absorbed ${finalLosing.map(g => g.hotel).join(', ')} (order chosen by you). Waiting for stock resolution to begin...`);
        }
      } else {
        setMessage(`Merger resolved! ${survivor} (largest) absorbed the others (order chosen).`);
      }

      if (mpView === 'single') addLog(`Played ${lastPlayedTile} - Merger: equal absorbed order chosen by you`);
      playSfx('chain-merge.mp3');
    } catch (err) {
      console.error("Crash in resolveAbsorbedOrderChoice:", err);
      setFatalError(err as Error);
    }
  };

  // Simple stock buying for the prototype
  const buyShare = (hotel: Hotel) => {
    if (gameLocked) return
    if (isResolvingMergerStock) {
      setMessage("Finish resolving merger stock first before buying.")
      return
    }

    // Cannot buy while you still have to choose a hotel (founding) or resolve a merger
    if (pendingFounding) {
      setMessage("Choose which hotel to found before buying stock.")
      return
    }
    if (pendingMerger) {
      setMessage("Resolve the merger (choose survivor) before buying stock.")
      return
    }

    // Rule: You can only buy shares of hotels that currently have at least one active chain
    const hasActiveChain = (activeChains[hotel] ?? 0) > 0;
    if (!hasActiveChain) {
      setMessage(`You cannot buy ${hotel} — it has no active chains on the board.`);
      return;
    }

    if (sharesBoughtThisTurn >= 3) {
      setMessage("You can only buy 3 shares per turn.");
      return;
    }

    const price = buyPrices[hotel] ?? 200;
    if (cash < price) {
      setMessage("Not enough cash.");
      return;
    }

    // In multiplayer: trust the central bankShares from the server (synced via sharesUpdate)
    const mpMode = ws && ws.readyState === 1 && mpView !== 'single';
    const currentBankLeft = mpMode 
      ? (bankShares[hotel] ?? 50) 
      : (50 - (players.reduce((sum, p) => sum + (p.shares[hotel] ?? 0), 0) + (playerShares[hotel] ?? 0)));

    if (currentBankLeft <= 0) {
      setMessage(`No more ${hotel} shares left in the bank.`);
      return;
    }

    const newCash = cash - price;
    const newSharesBought = sharesBoughtThisTurn + 1;

    if (mpMode) {
      // Send to server — it is the authority. Apply optimistic cash + bought counter only.
      ws.send(JSON.stringify({ type: 'buyShares', hotel, count: 1 }));

      setCash(newCash);
      setSharesBoughtThisTurn(newSharesBought);
      setBuysThisTurn([...buysThisTurn, hotel]);

      setMessage(`Bought 1 share of ${hotel} for $${price}. (${newSharesBought}/3 this turn)`);
      if (mpView === 'single') addLog(`Bought 1 ${hotel} share for $${price}`);
    } else {
      // Local / single-player mode — full local mutation
      const newBank = { ...bankShares };
      newBank[hotel] = (newBank[hotel] ?? 50) - 1;

      const newPlayerShares = { ...playerShares };
      newPlayerShares[hotel] = (newPlayerShares[hotel] ?? 0) + 1;

      setCash(newCash);
      setSharesBoughtThisTurn(newSharesBought);
      setBankShares(newBank);
      setPlayerShares(newPlayerShares);
      setBuysThisTurn([...buysThisTurn, hotel]);

      setMessage(`Bought 1 share of ${hotel} for $${price}. (${newSharesBought}/3 this turn)`);
      if (mpView === 'single') addLog(`Bought 1 ${hotel} share for $${price}`);
    }

    // Auto-dismiss confirmation if this purchase exhausted buying power
    if (showEndTurnConfirmation) {
      const stillCanBuy = hasPlayedThisTurn &&
        newSharesBought < 3 &&
        newCash >= 200 &&
        HOTEL_CHOICE_ORDER.some(h => {
          const hasActive = (activeChains[h] ?? 0) > 0;
          if (!hasActive) return false;
          const p = buyPrices[h] ?? 200;
          if (newCash < p) return false;
          const totalHeld = players.reduce((sum, pl) => sum + (pl.shares[h] ?? 0), 0) + (newPlayerSharesForCheck[h] ?? 0);
          return (50 - totalHeld) > 0;
        });

      if (!stillCanBuy) {
        setShowEndTurnConfirmation(false);
      }
    }
  };

  const undoBuy = (hotel: Hotel) => {
    if (!buysThisTurn.includes(hotel)) return;

    const price = buyPrices[hotel] ?? 200;

    // Optimistic update for both single and multiplayer (server will confirm via sharesUpdate in MP)
    const newBuys = [...buysThisTurn];
    const index = newBuys.lastIndexOf(hotel);
    newBuys.splice(index, 1);

    const newPlayerShares = { ...playerShares };
    newPlayerShares[hotel] = (newPlayerShares[hotel] ?? 0) - 1;
    if (newPlayerShares[hotel] <= 0) delete newPlayerShares[hotel];

    const newBank = { ...bankShares };
    newBank[hotel] = (newBank[hotel] ?? 50) + 1;

    setPlayerShares(newPlayerShares);
    setBankShares(newBank);
    setSharesBoughtThisTurn(sharesBoughtThisTurn - 1);
    setBuysThisTurn(newBuys);
    setCash(cash + price);

    if (ws && ws.readyState === 1 && mpView !== 'single') {
      ws.send(JSON.stringify({ type: 'undoBuyShares', hotel }));
    }

    addLog(`Undid purchase of ${hotel} (+$${price})`);
  };

  // One-time sell back (can only be used once per game)
  const performOneTimeSellBack = (sales: Partial<Record<Hotel, number>>) => {
    const mpMode = ws && ws.readyState === 1 && mpView !== 'single';
    if (mpMode && currentPlayerId && currentPlayerId !== myPlayerId) {
      setMessage("One-time sell back can only be used on your turn.");
      setShowSellBack(false);
      return;
    }

    let totalCash = 0;
    const newPlayerShares = { ...playerShares };
    const newBank = { ...bankShares };
    const soldParts: string[] = [];

    Object.entries(sales).forEach(([hotel, amount]) => {
      const h = hotel as Hotel;
      const qty = amount || 0;
      if (qty <= 0) return;

      // One-time sell back only pays HALF the normal share value — computed per-share so the
      // amount here always matches exactly what was shown in the sell-back window.
      const halfPrice = Math.floor((sellPrices[h] ?? 0) / 2);
      totalCash += qty * halfPrice;
      soldParts.push(`${qty} share${qty === 1 ? '' : 's'} of ${h}`);

      newPlayerShares[h] = (newPlayerShares[h] ?? 0) - qty;
      if (newPlayerShares[h] <= 0) delete newPlayerShares[h];

      newBank[h] = (newBank[h] ?? 50) + qty;
    });

    // Payout always rounds UP to the nearest $100 (e.g. 3 Tower shares at $150 each = $450 raw -> $500).
    if (totalCash > 0) {
      totalCash = Math.ceil(totalCash / 100) * 100;
    }

    if (totalCash > 0) {
      setCash(cash + totalCash);
      setPlayerShares(newPlayerShares);
      setBankShares(newBank);
      setHasUsedSellBack(true);
      setShowSellBack(false);

      if (mpMode) {
        // Server is authoritative in multiplayer and will broadcast its own log entry —
        // adding one here too would duplicate it (and double up the name prefix).
        ws.send(JSON.stringify({ type: 'sellBackShares', sales }));
      } else {
        addLog(`sold ${soldParts.join(', ')}, at half price for a total of $${totalCash}.`);
      }
    }
  };

  // Full game reset with proper deck and 8-tile hand (MP determine-first)
  const resetGame = () => {
    stopBoardClearAnimation()
    setGameLocked(false)
    setLastGameWinner(null)
    setLastGameRanked([])
    setShowRecordsPanel(false)
    const fullDeck = createFullDeck()
    const shuffledDeck = shuffleDeck(fullDeck)

    const { drawn: initialHand, remaining: remainingDeck } = drawTiles(shuffledDeck, 7)

    setBoard(new Map())
    setHand(sortHand(initialHand))
    setDeck(remainingDeck)
    setCentralDeckRemaining(remainingDeck.length)
    setSelectedTileIndex(null)
    setLastDrawnTile(null)
    setHoveredTileIndex(null)
    setActiveChains({})
    setPendingFounding(null)
    setPendingMerger(null)
    setPendingStockResolution(null)
    setHasPlayedThisTurn(false)
    setLastPlayedTile(null)
    setSharesBoughtThisTurn(0)
    setBuysThisTurn([])
    setHasUsedSellBack(false)
    setShowSellBack(false)
    setShowEndTurnConfirmation(false)
    setPreviewMessage(null)
    setCash(12000)
    setFullPlayerCash({})
    setGameLog([])   // clear the log on reset as requested
    setChatMessages([])
    setChatInput('')

    const freshBank: Partial<Record<Hotel, number>> = {}
    HOTELS.forEach(h => { freshBank[h] = 50 })
    setBankShares(freshBank)
    setPlayerShares({})
    setFullPlayerShares({})
    setMergerBonusesAwarded(false)
    setGlowingSafeKeys(new Set())
    prevChainSizesRef.current = {}
    if (safeGlowTimeoutRef.current) {
      window.clearTimeout(safeGlowTimeoutRef.current);
      safeGlowTimeoutRef.current = null;
    }

    // Clear multiplayer game state on reset
    setGamePlayers([])
    gamePlayersRef.current = []
    setCurrentPlayerId(null)
    setFirstPieceTile(null)
    setHasPlacedFirstPiece(false)
    setFirstPieceSelected(false)

    // If connected to a server, ask it to reset authoritative game state for everyone
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'resetGame' }))
      // Stay in lobby view after reset so players can start a fresh game easily
      setMpView('lobby')
      setMessage("Game reset on server. All players returned to lobby. Ready up and Start again for a new game.")
    } else {
      setMpView('single')
      setMessage(`Game reset. You have ${initialHand.length} tiles. ${remainingDeck.length} tiles left in the deck.`)
    }
  }

  // Start the end-of-game liquidation stepper (currently always allowed for testing)
  const startEndGame = () => {
    const groups = getAllChainGroups(board)
    if (groups.length === 0) {
      setMessage("No chains on the board to liquidate.")
      return
    }

    // Group by hotel
    const byHotel = new Map<Hotel, number[]>()
    groups.forEach(g => {
      if (!byHotel.has(g.hotel)) byHotel.set(g.hotel, [])
      byHotel.get(g.hotel)!.push(g.size)
    })

    // Build steps — IMPORTANT: for hotels with two chains we price EACH chain separately
    // then add the prices together. We do NOT look up price on the summed size.
    const stepsRaw: EndGameStep[] = []
    byHotel.forEach((sizes, hotel) => {
      const sortedSizes = [...sizes].sort((a, b) => b - a)

      // Price each chain on its own actual size, then sum the prices
      const individualPrices = sortedSizes.map(s => getPriceForSize(hotel, s))
      const perShareValue = individualPrices.reduce((sum, p) => sum + p, 0)

      // Bonuses are scaled from the total per-share value (classic 10× / 5× rule)
      const firstPlaceBonus = perShareValue * 10

      stepsRaw.push({
        hotel,
        sizes: sortedSizes,
        perShareValue,
        firstPlaceBonus,
      })
    })

    // Sort by *sum of chain sizes* for the hotel (per rules: add up pieces of multi-chain hotels to decide order).
    stepsRaw.sort((a, b) => {
      const sumA = a.sizes.reduce((x, y) => x + y, 0);
      const sumB = b.sizes.reduce((x, y) => x + y, 0);
      if (sumA !== sumB) return sumA - sumB;
      return a.hotel.localeCompare(b.hotel);
    })

    // Snapshot live cash & shares for everyone (human + dummies)
    const snapCash: Record<string, number> = {}
    const snapShares: Record<string, Partial<Record<Hotel, number>>> = {}

    players.forEach(p => {
      snapCash[p.name] = p.isHuman ? cash : p.cash
      snapShares[p.name] = p.isHuman ? { ...playerShares } : { ...p.shares }
    })

    setEndGameProcess({
      active: true,
      steps: stepsRaw,
      currentIndex: 0,
      cash: snapCash,
      shares: snapShares,
      completed: false,
    })

    setMessage("Game ending — liquidating chains from smallest to largest...")
  }

  // Advance one step: pay out shares + bonuses for the current hotel/chain(s), zero the shares, update live totals
  const advanceEndGame = () => {
    if (!endGameProcess || endGameProcess.completed) return

    const { steps, currentIndex, cash, shares } = endGameProcess
    const step = steps[currentIndex]
    const hotel = step.hotel
    const perShareValue = step.perShareValue
    const firstPlaceAmount = step.firstPlaceBonus
    // second place is computed inside calculateBonusRecipients (half of first)

    // Build current shareholders from the *live* shares snapshot
    const currentShareholders = players.map(p => ({
      playerName: p.name,
      count: shares[p.name][hotel] ?? 0,
    }))

    const bonusRecipients = calculateBonusRecipients(currentShareholders, firstPlaceAmount)

    // New working copies (immutable update style)
    const newCash = { ...cash }
    const newShares = Object.fromEntries(
      Object.entries(shares).map(([name, s]) => [name, { ...s }])
    ) as Record<string, Partial<Record<Hotel, number>>>

    // 1. Payout share value to every player who holds this hotel
    players.forEach(p => {
      const owned = shares[p.name][hotel] ?? 0
      if (owned > 0) {
        const payout = owned * perShareValue
        newCash[p.name] = (newCash[p.name] || 0) + payout
        newShares[p.name][hotel] = 0
      }
    })

    // 2. Award bonuses
    bonusRecipients.forEach(r => {
      newCash[r.playerName] = (newCash[r.playerName] || 0) + r.amount
    })

    const isLast = currentIndex >= steps.length - 1

    const nextState = {
      ...endGameProcess,
      cash: newCash,
      shares: newShares,
      currentIndex: isLast ? currentIndex : currentIndex + 1,
      completed: isLast,
    }

    setEndGameProcess(nextState)

    if (isLast) {
      setMessage("All chains liquidated. Final rankings shown.")
    } else {
      const nextHotel = steps[currentIndex + 1].hotel
      setMessage(`Liquidated ${hotel}. Continuing to ${nextHotel}...`)
    }
  }

  // Once a finished game's final window is closed, wait a beat, then randomly pick pieces
  // off the board every 150ms until it's empty (or the person starts a new game).
  const stopBoardClearAnimation = () => {
    if (boardClearDelayTimeoutRef.current) {
      window.clearTimeout(boardClearDelayTimeoutRef.current)
      boardClearDelayTimeoutRef.current = null
    }
    if (boardClearIntervalRef.current) {
      window.clearInterval(boardClearIntervalRef.current)
      boardClearIntervalRef.current = null
    }
  }
  const startBoardClearAnimation = () => {
    stopBoardClearAnimation()
    // Give people a few seconds to look at the final board before it starts disappearing.
    boardClearDelayTimeoutRef.current = window.setTimeout(() => {
      boardClearDelayTimeoutRef.current = null
      boardClearIntervalRef.current = window.setInterval(() => {
        setBoard(prev => {
          if (prev.size === 0) {
            window.setTimeout(stopBoardClearAnimation, 0)
            return prev
          }
          const keys = Array.from(prev.keys())
          const randKey = keys[Math.floor(Math.random() * keys.length)]
          const next = new Map(prev)
          next.delete(randKey)
          return next
        })
      }, 150)
    }, 5000)
  }

  const closeEndGame = () => {
    const wasFinished = !!endGameData
    if (wasFinished) {
      // Capture the winner for the banner before we clear endGameData below.
      const ranked = [...(endGameData.players || [])]
        .map((p: any) => ({ ...p, cash: endGameData.finalCash?.[p.playerId] ?? endGameData.playerCash?.[p.playerId] ?? 0 }))
        .sort((a: any, b: any) => b.cash - a.cash)
      if (ranked[0]) {
        setLastGameWinner({ name: ranked[0].name, cash: ranked[0].cash })
      }
      setLastGameRanked(ranked.map((r: any) => ({ name: r.name, cash: r.cash })))
      // Records panel appears right alongside the winner banner — no need to wait for the
      // board to finish clearing.
      setShowRecordsPanel(true)
    }
    setEndGameProcess(null)
    setEndGameData(null)
    setCashReviewData(null)
    setEndGameViewIndex(0)
    // The board stays visible but frozen until "Play a New Game" is clicked.
    if (wasFinished) {
      setGameLocked(true)
      startBoardClearAnimation()
    }
    // For mp, don't auto reset (user can hit Reset Game); for single do full
    if (!wasFinished && !isMultiplayerActive) {
      resetGame()
    }
  }

  // "Play a New Game" — restarts with the same seated players and a fully reset game
  // (fresh shuffled deck, empty board, cash back to starting amount).
  const handlePlayNewGame = () => {
    stopBoardClearAnimation()
    setGameLocked(false)
    setLastGameWinner(null)
    setLastGameRanked([])
    setShowRecordsPanel(false)
    setEndGameData(null)
    setCashReviewData(null)
    setEndGameProcess(null)
    if (isMultiplayerActive && ws && ws.readyState === WebSocket.OPEN) {
      sendLobbyAction({ type: 'startGame' })
      setMessage('Starting a new game with the same players...')
    } else {
      resetGame()
    }
  }

  // =====================================================
  // MULTIPLAYER LOBBY FUNCTIONS
  // =====================================================
  const connectToServer = (opts?: { silent?: boolean; resumePlayerId?: string | null }) => {
    const silent = !!opts?.silent;
    const resumePlayerId = opts?.resumePlayerId || null;
    let url;
    if (serverIp.includes(':')) {
      // user provided full host:port or wss://...
      url = serverIp.startsWith('ws') ? serverIp : `ws://${serverIp}`;
    } else if (serverIp.includes('.') && !/^\d+\.\d+\.\d+\.\d+$/.test(serverIp)) {
      // looks like domain (cloud host like onrender.com), use wss no port
      url = `wss://${serverIp}`;
    } else {
      // assume local IP
      url = `ws://${serverIp}:8080`;
    }
    setConnectionStatus(silent ? `Reconnecting to ${url}...` : `Connecting to ${url}...`)
    if (!silent) {
      setMpView('connecting')
    }

    try {
      const socket = new WebSocket(url)

      socket.onopen = () => {
        setConnectionStatus(silent ? 'Reconnected!' : 'Connected!')
        setWs(socket)
        wsRef.current = socket
        if (!silent) {
          setMpView('lobby')
        }
        // Send initial name
        socket.send(JSON.stringify({ type: 'setName', name: myName }))
        // If we're recovering a dead connection mid-game, ask the server to reattach us
        // to our previous player identity (seat, shares, cash) instead of starting fresh.
        if (resumePlayerId) {
          socket.send(JSON.stringify({ type: 'rejoin', playerId: resumePlayerId, name: myName }))
        }
      }

      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data)

          if (data.type === 'welcome') {
            // During a silent resume, keep our old id locally until the server confirms
            // the 'rejoined' reattachment below — don't let the fresh id leak into the UI.
            if (!resumePlayerId) {
              setMyPlayerId(data.playerId)
              myPlayerIdRef.current = data.playerId
            }
            setConnectionStatus('Joined lobby')
          }

          if (data.type === 'rejoined') {
            console.log('[Client] Rejoined as previous player id:', data.playerId);
            setMyPlayerId(data.playerId);
            myPlayerIdRef.current = data.playerId;
            setConnectionStatus('Reconnected');
            setResyncStatusText('Reconnected — resyncing...');
            // A real disconnect resets the view to 'single' — switch back to the actual
            // board now that we've confirmed we're reattached to our game.
            setMpView('playing');
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'requestResync' }));
            }
          }

          if (data.type === 'debugUnlockResult') {
            if (data.ok) {
              setDebugUnlocked(true);
            } else {
              window.alert('Wrong host password.');
            }
          }

          if (data.type === 'recordsData') {
            if (data.records) setGameRecords(data.records);
          }

          if (data.type === 'lobbyState') {
            setLobbySeats(data.seats || [])
          }

          if (data.type === 'resetTableDenied') {
            setMessage('Wrong reset password — the table was not cleared.');
            window.alert('Wrong reset password — the table was not cleared.');
          }

          if (data.type === 'seatDenied') {
            setIsStartingGame(false);
            const msg = data.reason === 'gameInProgress'
              ? 'A game is already in progress — you can\'t take a seat until it finishes.'
              : 'Could not take that seat.';
            setMessage(msg);
            window.alert(msg);
          }

          if (data.type === 'startDenied') {
            setIsStartingGame(false);
            const msg = 'A game is already in progress — it can\'t be restarted. Finish the game, or use Clear Table (host password) to reset.';
            setMessage(msg);
            window.alert(msg);
          }

          if (data.type === 'tableReset') {
            // Server cleared the table (escape hatch for stuck/ghost seats). Drop all local
            // game state and return to a clean lobby view.
            console.log('[Client] Table was reset by a player.');
            setEndGameData(null);
            setCashReviewData(null);
            setPendingStockResolution(null);
            setPendingFounding(null);
            setPendingMerger(null);
            setIsStartingGame(false);
            setGameLocked(false);
            setMpView('lobby');
            setMessage('The table was cleared. Everyone has been unseated — pick a seat to start fresh.');
          }

          if (data.type === 'gameStart') {
            console.log('[Client] Received gameStart message from server');
            setIsStartingGame(false);
            setGameLocked(false);
            setLastGameWinner(null);
            setLastGameRanked([]);
            setShowRecordsPanel(false);
            stopBoardClearAnimation();

            // Always fully wipe local per-game state — this covers both "fresh start from
            // lobby" AND "Play a New Game" from mid-game/after a finished game, where mpView
            // is still 'playing'/'firstPiece' rather than 'lobby'.
            setBoard(new Map());
            setActiveChains({});
            setGameLog([]);
            setPendingFounding(null);
            setPendingMerger(null);
            setPendingStockResolution(null);
            setHasPlayedThisTurn(false);
            setLastPlayedTile(null);
            setSharesBoughtThisTurn(0);
            setBuysThisTurn([]);
            setShowSellBack(false);
            setShowEndTurnConfirmation(false);
            setPreviewMessage(null);
            setSelectedTileIndex(null);
            setLastDrawnTile(null);
            setHoveredTileIndex(null);
            setMergerBonusesAwarded(false);
            setGlowingSafeKeys(new Set());
            prevChainSizesRef.current = {};
            if (safeGlowTimeoutRef.current) {
              window.clearTimeout(safeGlowTimeoutRef.current);
              safeGlowTimeoutRef.current = null;
            }

            {
              // Use the player list if provided
              if (data.playersInGame && data.playersInGame.length > 0) {
                setGamePlayers(data.playersInGame);
                gamePlayersRef.current = data.playersInGame;
                // Do not set a fake currentPlayerId during firstPiece/determine phase.
                // Server will set the real winner via setCurrentPlayer after determiner placements.
                if (data.phase !== 'firstPiece') {
                  setCurrentPlayerId(data.playersInGame[0]?.playerId || null);
                }
              } else {
                const active = lobbySeats.filter(s => s.playerId);
                setGamePlayers(active);
                gamePlayersRef.current = active;
                if (active.length > 0 && data.phase !== 'firstPiece') {
                  setCurrentPlayerId(active[0].playerId);
                }
              }

              // Receive initial central stock state from server (bank + per-player)
              if (data.bankShares) {
                setBankShares(data.bankShares);
              }
              if (data.playerShares) {
                setFullPlayerShares(data.playerShares);
                const latestMyId = myPlayerIdRef.current || myPlayerId;
                if (latestMyId) {
                  const myStartingShares = data.playerShares[latestMyId] || {};
                  setPlayerShares(myStartingShares);
                }
              } else {
                setFullPlayerShares({});
                setPlayerShares({});
              }
              if (data.playerCash) {
                setFullPlayerCash(data.playerCash);
                const latestMyId = myPlayerIdRef.current || myPlayerId;
                if (latestMyId && data.playerCash[latestMyId] != null) {
                  setCash(data.playerCash[latestMyId]);
                }
              }
              if (data.usedSellBack) {
                const latestMyId = myPlayerIdRef.current || myPlayerId;
                if (latestMyId) {
                  setHasUsedSellBack(!!data.usedSellBack[String(latestMyId)]);
                }
              } else {
                setHasUsedSellBack(false);
              }
              if (data.remaining != null) {
                setCentralDeckRemaining(data.remaining);
              }

              if (myName && myName !== "Player") {
                setPlayerName(myName);
              }

              // Force into first piece phase
              setMpView('firstPiece');
              setShowBoardRoom(false); // remove board room bg now that game board is active
              // Stop intro music when the actual game board starts (per board room flow)
              if (audioRef.current) {
                audioRef.current.pause();
              }
            }
            setEndGameData(null);
            setCashReviewData(null);
            setEndGameViewIndex(0);
          }

          if (data.type === 'gameReset') {
            console.log('[Client] Received gameReset from server — clearing local mp game state');
            // Full local reset (will also set mpView based on whether ws still open)
            // We call the core clears directly to avoid double-sending reset
            setBoard(new Map());
            setHand([]);
            setDeck([]);
            setCentralDeckRemaining(0);
            setGamePlayers([]);
            gamePlayersRef.current = [];
            setCurrentPlayerId(null);
            setFirstPieceTile(null);
            setHasPlacedFirstPiece(false);
            setHasPlayedThisTurn(false);
            setHasUsedSellBack(false);
            setShowSellBack(false);
            setSharesBoughtThisTurn(0);
            setBuysThisTurn([]);
            setGlowingSafeKeys(new Set());
            prevChainSizesRef.current = {};
            if (safeGlowTimeoutRef.current) {
              window.clearTimeout(safeGlowTimeoutRef.current);
              safeGlowTimeoutRef.current = null;
            }
            setGameLog([]);
            setChatMessages([]);
            setChatInput('');
            setEndGameData(null);
            setCashReviewData(null);
            setEndGameProcess(null);
            setMessage("Game was reset by another player. Returning to lobby...");
            if (ws && ws.readyState === 1) {
              setMpView('lobby');
            } else {
              setMpView('single');
            }
          }

          if (data.type === 'firstPlayerDetermined') {
            console.log('[Client] First player determined by server from First Pieces:', data.winnerName, data.winnerId);
            setMessage(`${data.winnerName} goes first (determined by First Piece rules).`);
          }

          if (data.type === 'appendLog') {
            // Server-driven game log so everyone sees everyone's actions (resolution actionLog is separate)
            if (data.message) {
              setGameLog(prev => {
                const next = [...prev, data.message];
                return next.length > 40 ? next.slice(-40) : next;
              });
            }
          }

          if (data.type === 'chat') {
            if (data.message) {
              setChatMessages(prev => [...prev, {
                playerName: data.playerName || 'Player',
                message: data.message
              }].slice(-50));
            }
          }

          if (data.type === 'sharesUpdate') {
            // Server is source of truth for bank and all players' shares + cash (for end game + bonus/sell sync)
            if (data.bankShares) {
              setBankShares(data.bankShares);
            }
            if (data.playerShares) {
              setFullPlayerShares(data.playerShares);
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId) {
                const myUpdated = data.playerShares[latestMyId] || {};
                setPlayerShares(myUpdated);
              }
            }
            if (data.playerCash) {
              setFullPlayerCash(data.playerCash);
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId && data.playerCash[latestMyId] != null) {
                setCash(data.playerCash[latestMyId]);
              }
            }
            if (data.usedSellBack) {
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId) {
                setHasUsedSellBack(!!data.usedSellBack[String(latestMyId)]);
              }
            }
          }

          if (data.type === 'firstPieceDealt') {
            // Classic determiner / first piece flow restored:
            // - data.tile is the special First Piece (has exactly two legal spots: top and bottom half).
            // - data.initialHand is 7 normal tiles.
            setFirstPieceTile(data.tile || null)
            setHasPlacedFirstPiece(false)
            setCurrentPlayerId(null)
            setMpView('firstPiece')
            setShowBoardRoom(false);
            setMessage(data.tile ? "Click your First Piece tile (left), then click one of its two highlighted spots on the board." : "Waiting for first piece...")

            if (data.initialHand && data.initialHand.length > 0) {
              setHand(sortHand(data.initialHand))
            }

            if (data.playersInGame && data.playersInGame.length > 0) {
              setGamePlayers(data.playersInGame);
              gamePlayersRef.current = data.playersInGame;
            }

            // Remove the special first piece + the 7 hand tiles from local deck copy.
            setDeck(prevDeck => {
              let newDeck = [...prevDeck];
              if (data.tile) {
                const fpIdx = newDeck.findIndex(t => t.col === data.tile.col && t.letter === data.tile.letter);
                if (fpIdx !== -1) newDeck.splice(fpIdx, 1);
              }
              if (data.initialHand) {
                data.initialHand.forEach((ht: any) => {
                  const idx = newDeck.findIndex(t => t.col === ht.col && t.letter === ht.letter);
                  if (idx !== -1) newDeck.splice(idx, 1);
                });
              }
              return newDeck;
            });

            if (data.remaining != null) {
              setCentralDeckRemaining(data.remaining);
            }
          }

          // Force show other players' determiner pieces immediately (unconnected)
          if (data.type === 'firstPiecePlaced' && data.pos) {
            setBoard(prev => {
              const k = positionToKey(data.pos);
              const nb = new Map(prev);
              nb.set(k, 'unconnected');
              return nb;
            });
          }

          // Force show other players' normal tile placements immediately
          if (data.type === 'debugClearCell' && data.pos) {
            setBoard(prev => {
              const k = positionToKey(data.pos);
              const nb = new Map(prev);
              nb.delete(k);
              return nb;
            });
          }

          if (data.type === 'placeTile' && data.pos) {
            setBoard(prev => {
              const k = positionToKey(data.pos);
              const nb = new Map(prev);
              nb.set(k, data.hotel || 'unconnected');
              return nb;
            });
          }

          if (data.type === 'firstPiecePlaced' || data.type === 'placeTile' || data.type === 'chainUpdate' || data.type === 'mergerResolved') {
            // Sync tile placement / chain creation from other players.
            // Use the actual hotel if provided (for founded or joined chains), otherwise unconnected.
            setBoard(prevBoard => {
              const newBoard = new Map(prevBoard)
              if (data.positions && Array.isArray(data.positions)) {
                // Multi-position update (e.g. founding a whole group)
                data.positions.forEach((p: any) => {
                  const k = positionToKey(p)
                  newBoard.set(k, data.hotel || 'unconnected')
                })
              } else if (data.pos) {
                const key = positionToKey(data.pos)
                let incomingHotel = data.hotel || 'unconnected'
                if (data.type === 'firstPiecePlaced') {
                  incomingHotel = 'unconnected'
                }
                const current = newBoard.get(key)
                // For determiner pieces, always apply (they are unconnected markers)
                // For others, protect hotel tiles from late bare messages
                if (data.type === 'placeTile' || data.type === 'firstPiecePlaced' || incomingHotel !== 'unconnected' || !current || current === 'unconnected') {
                  newBoard.set(key, incomingHotel)
                }
              }

              // Catch-up flood for multi-tile attachments and lagged sync:
              // After applying the explicit seeds the actor sent, also pull in any
              // 'unconnected' tiles on *this* client's current board view that are
              // connected to those seeds. This makes "adding multiple pieces at once"
              // and mergers look correct even when the explicit list was partial.
              const hotelToApply = data.hotel || 'unconnected'
              if (hotelToApply !== 'unconnected') {
                const seeds = data.positions ? [...data.positions] : (data.pos ? [data.pos] : [])
                const visited = new Set<string>(seeds.map(p => positionToKey(p)))
                const stack = [...seeds]

                while (stack.length > 0) {
                  const cur = stack.pop()!
                  for (const n of getAdjacentPositions(cur)) {
                    const nk = positionToKey(n)
                    if (visited.has(nk)) continue
                    if (newBoard.get(nk) === 'unconnected') {
                      visited.add(nk)
                      newBoard.set(nk, hotelToApply)
                      stack.push(n)
                    }
                  }
                }
              }

              return newBoard
            })

            // If this was a chain founding from another player, keep our activeChains in sync
            if (data.type === 'chainUpdate' && data.hotel && data.isNewChain) {
              const latestMyId = myPlayerIdRef.current;
              if (data.by !== latestMyId) {
                setActiveChains(prev => {
                  const next = { ...prev }
                  next[data.hotel] = (next[data.hotel] ?? 0) + 1
                  return next
                })
              }
            }

            if (data.type === 'mergerResolved' && data.survivor) {
              // Apply the survivor color to the positions sent by the acting player + catch-up flood
              setBoard(prevBoard => {
                const newBoard = new Map(prevBoard)
                const survivor = data.survivor

                if (data.positions && Array.isArray(data.positions)) {
                  data.positions.forEach((p: any) => {
                    newBoard.set(positionToKey(p), survivor)
                  })
                } else if (data.pos) {
                  newBoard.set(positionToKey(data.pos), survivor)
                }

                // Same catch-up flood as regular placements: pull in connected unconnected tiles on this client's view
                // For mergers, also convert any tiles that are still one of the absorbed (old) hotel colors.
                const seeds = data.positions ? [...data.positions] : (data.pos ? [data.pos] : [])
                const visited = new Set<string>(seeds.map(p => positionToKey(p)))
                const stack = [...seeds]
                const absorbedSet = data.absorbedHotels ? new Set(data.absorbedHotels) : null

                while (stack.length > 0) {
                  const cur = stack.pop()!
                  for (const n of getAdjacentPositions(cur)) {
                    const nk = positionToKey(n)
                    if (visited.has(nk)) continue
                    const val = newBoard.get(nk)
                    const shouldConvert = val === 'unconnected' || (absorbedSet && absorbedSet.has(val))
                    if (shouldConvert) {
                      visited.add(nk)
                      newBoard.set(nk, survivor)
                      stack.push(n)
                    }
                  }
                }

                return newBoard
              })

              // Sync activeChains on remotes after merger (absorbed hotel count drops so it re-appears in Available Chains / founding choices for everyone)
              if (data.absorbedHotels && Array.isArray(data.absorbedHotels)) {
                setActiveChains(prev => {
                  const next = { ...prev };
                  data.absorbedHotels.forEach((h) => {
                    if (h) next[h] = Math.max(0, (next[h] ?? 1) - 1);
                  });
                  return next;
                });
              }

              // Bootstrap (or upgrade) the stock resolution UI on ALL clients (especially non-actor/observer) as soon as they receive a relayed 'mergerResolved'.
              // This makes the "Merger Stock Resolution" panel pop immediately on every computer when the board changes,
              // using any rich absorbed data (sizes/prices) if the relay forwarded it, or falling back to hotel name list.
              // Empty shares/bonuses here are expected; the subsequent 'startMergerResolution' (or first 'mergerResolutionAdvanced')
              // will overwrite with the full server snapshot (all seated players incl. those with 0 shares, real bonuses, correct resolver queue).
              const hasAbsorbedList = !!(data.absorbed && Array.isArray(data.absorbed) && data.absorbed.length > 0);
              const hasAbsorbedHotels = !!(data.absorbedHotels && Array.isArray(data.absorbedHotels) && data.absorbedHotels.length > 0);
              if ((hasAbsorbedList || hasAbsorbedHotels) && data.survivor) {
                const current = pendingStockResolutionRef.current;
                const currentHasRealShares = !!(current && current.absorbed && current.absorbed.some((a: any) => (a.allPlayerShares || []).length > 0));
                // Set/upgrade the skeleton if we have no pending yet, or the current one is still just a bare bootstrap without share data.
                if (!currentHasRealShares) {
                  let basicAbs: any[];
                  const seatedNow = (gamePlayersRef.current && gamePlayersRef.current.length ? gamePlayersRef.current : gamePlayers) || [];
                  const myIdNow = myPlayerIdRef.current || myPlayerId;
                  if (hasAbsorbedList) {
                    basicAbs = (data.absorbed || []).map((a: any) => {
                      const h = a.hotel;
                      const all = seatedNow.map((p: any) => {
                        const pid = p.playerId || p.id;
                        const pidStr = String(pid);
                        const myIdStr = String(myIdNow);
                        // Prefer fullPlayerShares (the authoritative map by playerId from sharesUpdate) so other players' counts are correct for bonus calc and "Everyone's shares" snapshot.
                        const fullForP = (fullPlayerShares as any)[pidStr] || (fullPlayerShares as any)[pid] || {};
                        let count = fullForP[h] != null ? fullForP[h] : 0;
                        if (count === 0 && pidStr === myIdStr) {
                          count = (playerShares as any)[h] ?? 0;
                        }
                        return { playerId: pid, playerName: p.name || (pidStr === myIdStr ? (playerName || 'You') : 'Player'), count: Number(count) || 0 };
                      });
                      const firstPlaceAmount = getFirstPlaceBonus(h, Math.max(2, a.size || 0));
                      const bonusRecipients = calculateBonusRecipients(all, firstPlaceAmount);
                      return {
                        hotel: h,
                        size: a.size || 0,
                        price: a.price || 0,
                        allPlayerShares: all,
                        bonusRecipients
                      };
                    });
                  } else {
                    basicAbs = (data.absorbedHotels || []).map((h: string) => {
                      const all = seatedNow.map((p: any) => {
                        const pid = p.playerId || p.id;
                        const pidStr = String(pid);
                        const myIdStr = String(myIdNow);
                        // Prefer fullPlayerShares (the authoritative map by playerId from sharesUpdate) so other players' counts are correct for bonus calc and "Everyone's shares" snapshot.
                        const fullForP = (fullPlayerShares as any)[pidStr] || (fullPlayerShares as any)[pid] || {};
                        let count = fullForP[h] != null ? fullForP[h] : 0;
                        if (count === 0 && pidStr === myIdStr) {
                          count = (playerShares as any)[h] ?? 0;
                        }
                        return { playerId: pid, playerName: p.name || (pidStr === myIdStr ? (playerName || 'You') : 'Player'), count: Number(count) || 0 };
                      });
                      const firstPlaceAmount = getFirstPlaceBonus(h, 2);
                      const bonusRecipients = calculateBonusRecipients(all, firstPlaceAmount);
                      return {
                        hotel: h,
                        size: 0,
                        price: 0,
                        allPlayerShares: all,
                        bonusRecipients
                      };
                    });
                  }
                  // bootstrap to pending disabled — rely on server 'startMergerResolution' broadcast for identical rich panel on all clients
                  // (prevents wrong bonuses, missing turns, and local-only logs)
                }
              }
            }

          }

          if (data.type === 'startMergerResolution' || data.type === 'mergerResolutionAdvanced') {
            // A fresh authoritative merger update means the flow is moving again — any
            // previously-armed stuck escape hatch is no longer needed.
            setStuckMergerEscape(false);
          }
          if (data.type === 'startMergerResolution') {
            // Server is driving the stock resolution now
            console.log('[Client] Starting server-driven merger stock resolution');
            playSfx('chain-merge.mp3');

            const absorbed = (data.absorbed || []).map((a: any) => ({
              hotel: a.hotel,
              size: a.size,
              price: a.price,
              allPlayerShares: a.allPlayerShares || [],
              bonusRecipients: a.bonusRecipients || []   // may be empty from server for now
            }));

            const nextRes = {
              survivor: data.survivor,
              absorbed,
              currentIndex: data.currentAbsorbedIndex || 0,
              currentResolvingPlayerId: data.currentResolvingPlayerId || null,
              actionLog: data.actionLog || [],
              causingTile: data.causingTile || null,
              causingPos: data.causingPos || null
            };
            setPendingStockResolution(nextRes);
            pendingStockResolutionRef.current = nextRes;

            // Seed fullPlayerShares from the server snapshot so that "Everyone's shares" list
            // can use live counts (updated by subsequent sharesUpdate) for real-time remaining shares.
            if (mpView !== 'single') {
              setFullPlayerShares(prev => {
                const updated = { ...prev };
                absorbed.forEach((a: any) => {
                  (a.allPlayerShares || []).forEach((s: any) => {
                    if (s.playerId) {
                      if (!updated[s.playerId]) updated[s.playerId] = {};
                      updated[s.playerId][a.hotel] = s.count;
                    }
                  });
                });
                return updated;
              });
            }

            setPendingMerger(null);
            setMessage(`Merger complete — resolve shares in the eaten hotels.`);

            // Bonuses are now awarded on server (cash synced via sharesUpdate). Client no longer adds locally in mp
            // to avoid double-crediting. The flag is still used to guard re-entry on complete.
            if (mpView !== 'single' && nextRes.absorbed) {
              mergerBonusesAwardedRef.current = true;
            }
          }

          if (data.type === 'mergerResolutionAdvanced') {
            // Use ref (not closed-over state) to avoid stale pendingStockResolution from when onmessage was attached at connect
            const latest = pendingStockResolutionRef.current;
            const newIndex = data.currentIndex;
            const isDone = !!(data.isComplete || (latest && newIndex != null && newIndex >= (latest.absorbed || []).length));
            if (isDone) {
              // Push ONE readable summary line per player into the main game log instead of
              // a separate entry for every individual sell/trade click.
              if (data.actionLog && Array.isArray(data.actionLog) && data.actionLog.length > 0) {
                const survivorName = data.survivor || (latest && latest.survivor) || 'the surviving chain';
                const absorbedList = data.absorbed || (latest && latest.absorbed) || [];
                const summary = summarizeMergerResolution(data.actionLog, absorbedList, survivorName);
                if (summary) {
                  try { addRawLog(summary); } catch (e) {}
                }
              }
              setPendingStockResolution(null);
              pendingStockResolutionRef.current = null;
              mergerBonusesAwardedRef.current = false;
              setMessage("Stock resolution complete. You may buy up to 3 shares of active hotels or end your turn.");
            } else {
              setPendingStockResolution(prev => {
                // Prefer incoming data; fall back to latest from ref or prev state for the absorbed list etc.
                const base = prev || latest || (data.absorbed ? {
                  survivor: data.survivor || 'Unknown',
                  absorbed: data.absorbed,
                  currentIndex: 0,
                  currentResolvingPlayerId: null,
                  actionLog: []
                } : null);
                if (!base) return null;
                return {
                  ...base,
                  currentIndex: newIndex ?? base.currentIndex,
                  currentResolvingPlayerId: data.currentResolvingPlayerId || base.currentResolvingPlayerId,
                  actionLog: data.actionLog || base.actionLog || []
                };
              });
            }
          }

          if (data.type === 'setCurrentPlayer') {
            console.log('[Client] Received setCurrentPlayer:', data.playerId);
            setCurrentPlayerId(data.playerId)

            // Transition out of firstPiece phase into normal play once the real first player is known.
            // Reads mpViewRef (not the closed-over mpView) since this onmessage handler is created
            // once at connect time and its own local reference to mpView never updates afterward —
            // only the ref reliably reflects the current value.
            if ((mpViewRef.current === 'firstPiece' || mpViewRef.current === 'lobby') && data.playerId) {
              setMpView('playing');
              mpViewRef.current = 'playing';
              setHasPlacedFirstPiece(false); // clear determine flag so normal play can proceed
            }

            // Clear any stale "waiting for tile" message when turn state updates
            setMessage(prev => (prev.includes('Waiting for next tile') || prev.includes('Turn ended') ? "Turn updated." : prev));

            const latestMyId = myPlayerIdRef.current;
            const latestGamePlayers = gamePlayersRef.current.length > 0 ? gamePlayersRef.current : gamePlayers;

            // If the turn has come back to us, we can play again (use ref to avoid stale closure)
            if (data.playerId === latestMyId) {
              setHasPlayedThisTurn(false)
              setMessage("It's your turn — play a tile from your hand (or buy up to 3 shares).")
              playSfx('turn-bell.mp3')
            } else if (data.playerId) {
              // Find display name if we have the gamePlayers list (use ref)
              const who = latestGamePlayers.find((p: any) => p.playerId === data.playerId)?.name || 'Next player';
              setMessage(`${who}'s turn.`);
            }
          }

          if (data.type === 'tileDrawn') {
            // Server drew a tile for us from the central deck
            console.log('[Client] Received tileDrawn from server');
            setDeck(prev => [...prev, data.tile]);
            setHand(prev => sortHand([...prev, data.tile]));
            setLastDrawnTile(data.tile);
            if (data.remaining != null) {
              setCentralDeckRemaining(data.remaining);
            } else {
              setCentralDeckRemaining(prev => Math.max(0, prev - 1));
            }
            setMessage("You drew a tile from the central deck. (End Turn to pass to the next player.)");
          }

          if (data.type === 'resyncState') {
            console.log('[Client] Received resyncState from server — reconciling local state');
            if (resyncTimeoutRef.current) {
              window.clearTimeout(resyncTimeoutRef.current);
              resyncTimeoutRef.current = null;
            }
            if (data.board) {
              setBoard(new Map(Object.entries(data.board)));
            }
            if (data.activeChains) {
              setActiveChains(data.activeChains);
            }
            if (data.currentPlayerId !== undefined) {
              setCurrentPlayerId(data.currentPlayerId);
            }
            if (data.bankShares) {
              setBankShares(data.bankShares);
            }
            if (data.playerShares) {
              setFullPlayerShares(data.playerShares);
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId && data.playerShares[latestMyId]) {
                setPlayerShares(data.playerShares[latestMyId]);
              }
            }
            if (data.playerCash) {
              setFullPlayerCash(data.playerCash);
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId && data.playerCash[latestMyId] != null) {
                setCash(data.playerCash[latestMyId]);
              }
            }
            if (data.usedSellBack) {
              const latestMyId = myPlayerIdRef.current || myPlayerId;
              if (latestMyId) {
                setHasUsedSellBack(!!data.usedSellBack[String(latestMyId)]);
              }
            }
            if (data.deckRemaining != null) {
              setCentralDeckRemaining(data.deckRemaining);
            }
            if (data.playersInGame && data.playersInGame.length > 0) {
              setGamePlayers(data.playersInGame);
              gamePlayersRef.current = data.playersInGame;
            }

            // Rebuild (or clear) the merger stock resolution window from the authoritative
            // snapshot. This is what fixes a mid-merger reconnect: without it the client kept
            // showing a frozen, stale resolution panel it could never close.
            setStuckMergerEscape(false);
            if (data.mergerResolution) {
              const mr = data.mergerResolution;
              const absorbed = mr.absorbed || [];
              setPendingStockResolution({
                survivor: mr.survivor,
                absorbed,
                currentIndex: mr.currentAbsorbedIndex || 0,
                currentResolvingPlayerId: mr.currentResolvingPlayerId || null,
                actionLog: mr.actionLog || [],
                causingTile: mr.causingTile || null,
                causingPos: mr.causingPos || null
              });
              // Detect a genuinely broken/stuck state: the server says someone is resolving,
              // but we can't identify who (name resolves to a fallback the server couldn't map,
              // or the id isn't among the seated players). Only then do we offer the escape hatch.
              const knownIds = new Set((data.playersInGame || []).map((p: any) => String(p.playerId)));
              const resolverId = mr.currentResolvingPlayerId != null ? String(mr.currentResolvingPlayerId) : null;
              const resolverUnknown = !resolverId || !knownIds.has(resolverId);
              if (resolverUnknown) {
                setStuckMergerEscape(true);
              }
            } else {
              // No merger active on the server — make sure we're not showing a stale one.
              setPendingStockResolution(null);
            }

            setResyncStatusText('Resynced with the server!');
            window.setTimeout(() => setShowResyncModal(false), 1200);
          }

          if (data.type === 'endGameCashReview') {
            console.log('[Client] Received endGameCashReview from server');
            setCashReviewData(data);
          }

          if (data.type === 'endGameStarted') {
            console.log('[Client] Received endGameStarted from server');
            setCashReviewData(null);
            setEndGameData(data);
            setEndGameProcess(null);
            setMessage("End game liquidation in progress — confirm each stock when ready (all players must OK to advance).");
          } else if (data.type === 'endGameStepAdvanced' || data.type === 'endGameConfirmUpdate') {
            // Merge to preserve .steps (advanced/confirm do not re-include full steps list)
            setEndGameData(prev => {
              if (!prev) return data;
              return {
                ...prev,
                currentStepIndex: data.currentStepIndex ?? prev.currentStepIndex,
                confirmedPlayerIds: data.confirmedPlayerIds ?? prev.confirmedPlayerIds,
                completed: data.completed ?? prev.completed,
                playerCash: data.playerCash ?? prev.playerCash,
                playerShares: data.playerShares ?? prev.playerShares,
                steps: data.steps ?? prev.steps,  // ensure steps preserved even on confirm updates (advanced includes full steps)
                players: data.players ?? prev.players,
              };
            });
            if (data.bankShares) setBankShares(data.bankShares);
            if (data.playerShares) {
              // Defensive: never let liquidated hotels' counts go to 0 in the main Stock Portfolio.
              // User wants the cards to keep showing the original totals throughout (and after) liquidation.
              setPlayerShares(prev => {
                const next = { ...data.playerShares };
                Object.keys(prev || {}).forEach(h => {
                  const pre = prev[h] ?? 0;
                  const now = next[h] ?? 0;
                  if (pre > 0 && now === 0) {
                    next[h] = pre; // keep the pre-liquidation total visible
                  }
                });
                return next;
              });
            }
            if (data.playerCash) {
              const myId = myPlayerIdRef.current;
              if (myId && data.playerCash[myId] != null) setCash(data.playerCash[myId]);
              setFullPlayerCash(data.playerCash);
            }
            if (data.type === 'endGameStepAdvanced') {
              setMessage("Stock step advanced after all players confirmed OK.");
              if (data.records) setGameRecords(data.records);
            }
          }
          if (data.type === 'endGameComplete') {
            console.log('[Client] Received endGameComplete from server');
            setEndGameData(data);
            setEndGameProcess(null);
            setMessage("Game ended — all stocks liquidated. View final rankings.");
            if (data.records) setGameRecords(data.records);
          }
        } catch (e) {
          console.error('Bad lobby message', e)
        }
      }

      socket.onclose = () => {
        setConnectionStatus('Disconnected from server')
        setWs(null)
        setMpView('single')
        setLobbySeats([])
      }

      socket.onerror = () => {
        setConnectionStatus('Connection failed. Check IP and that server is running.')
        setMpView('single')
      }
    } catch (e) {
      setConnectionStatus('Failed to connect')
      setMpView('single')
    }
  }

  const sendLobbyAction = (action: any) => {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(action))
    }
  }

  const setName = (newName: string) => {
    setMyName(newName)
    sendLobbyAction({ type: 'setName', name: newName })
  }

  const chooseSeat = (seat: number) => {
    sendLobbyAction({ type: 'chooseSeat', seat })
  }

  const standUp = () => {
    sendLobbyAction({ type: 'standUp' })
  }

  const toggleReady = () => {
    // Optimistic update: flip our own ready state immediately so the Start button reacts instantly
    setLobbySeats(prevSeats =>
      prevSeats.map(seat =>
        seat.playerId === myPlayerId
          ? { ...seat, ready: !seat.ready }
          : seat
      )
    )

    sendLobbyAction({ type: 'toggleReady' })
  }

  const endTurn = () => {
    if (isResolvingMergerStock) {
      setMessage("You must finish the merger stock resolution (click Done) before ending your turn.")
      return
    }

    if (pendingFounding) {
      setShowSkipFoundingConfirm(true)
      return
    }

    // Must play a tile every (normal) turn. Allow end after FP phase without normal tile.
    if (mpView === 'playing' && !hasPlayedThisTurn) {
      setMessage("You must play a tile before ending your turn.");
      return;
    }
    if (mpView === 'firstPiece' && !hasPlacedFirstPiece) {
      setMessage("You must place your determiner tile before ending your pre-turn.");
      return;
    }

    // If the player can still buy more stock, ask for confirmation first
    if (canStillBuyMoreStock()) {
      setShowEndTurnConfirmation(true);
      return;
    }

    // Normal end turn flow
    actuallyEndTurn();
  };

  const actuallyEndTurn = () => {
    if (mpView === 'playing' && !hasPlayedThisTurn) {
      setMessage("You must play a tile before ending your turn.");
      setShowEndTurnConfirmation(false);
      return;
    }
    if (mpView === 'firstPiece' && !hasPlacedFirstPiece) {
      setMessage("Place your determiner tile first.");
      setShowEndTurnConfirmation(false);
      return;
    }

    // Clear any pending actions first
    setSelectedTileIndex(null)
    setCarriedTile(null)
    setLastDrawnTile(null);
    setPendingFounding(null)
    setPendingMerger(null)
    setSharesBoughtThisTurn(0)
    setBuysThisTurn([])
    setLastPlayedTile(null)
    setShowEndTurnConfirmation(false);
    setShowSkipFoundingConfirm(false);

    // In multiplayer, ask the server for the next tile from the central deck.
    // Do NOT reset hasPlayedThisTurn locally yet — wait for server confirmation that turn has passed.
    if (ws && ws.readyState === 1 && (mpView === 'playing' || mpView === 'firstPiece')) {
      ws.send(JSON.stringify({ type: 'endTurn' }))
      setMessage("Turn ended — waiting for server to advance to next player and send your draw...")
      return
    }

    // Single-player / local draw — safe to reset here
    setHasPlayedThisTurn(false);

    if (deck.length > 0 && hand.length < 7) {
      const result = drawFromDeck(deck)
      if (result) {
        setDeck(result.remaining)
        const drawn = result.drawn;
        setHand(sortHand([...hand, drawn]))
        setLastDrawnTile(drawn);

        setMessage(
          `Turn ended. Drew a tile. ${result.remaining.length} tiles left in the deck.`
        )
      } else {
        setMessage("Turn ended. (Deck was empty, no card drawn)")
      }
    } else if (deck.length === 0) {
      setMessage("Turn ended. (No cards left in the deck)")
    } else {
      setMessage("Turn ended. (Hand full, no draw needed)")
    }
  }

  const confirmEndTurnAnyway = () => {
    if (mpView === 'playing' && !hasPlayedThisTurn) {
      setMessage("You must play a tile before ending your turn.");
      setShowEndTurnConfirmation(false);
      return;
    }
    actuallyEndTurn();
  };

  const cancelEndTurnConfirmation = () => {
    setShowEndTurnConfirmation(false);
  };

  // Skip founding: place the pending tile+group as unconnected. `endTurnAfter` controls
  // whether we immediately end the turn (true, for the deliberate "skip founding" button) or
  // just place and let normal play continue including buying stock (false, for the "No Chains
  // are available" OK — you didn't choose to skip, there simply was no chain to found).
  const confirmSkipFounding = (endTurnAfter: boolean = true) => {
    if (!pendingFounding) {
      setShowSkipFoundingConfirm(false);
      return;
    }
    try {
      const { pos, affectedUnconnected } = pendingFounding;
      const allToPlace = [pos, ... (affectedUnconnected || [])];

      const newBoard = new Map(board);
      allToPlace.forEach(p => newBoard.set(positionToKey(p), 'unconnected'));

      const newHand = [...hand];
      if (selectedTileIndex != null) {
        newHand.splice(selectedTileIndex, 1);
      }

      setBoard(new Map(newBoard));
      setHand(sortHand(newHand));
      setSelectedTileIndex(null);
      setPendingFounding(null);
      setHasPlayedThisTurn(true);
      setLastPlayedTile(`${pos.col}${String.fromCharCode(65 + (pos.row % 9))}`);
      setShowSkipFoundingConfirm(false);

      if (mpView === 'single') {
        addLog(`Placed ${lastPlayedTile || ''} as unconnected (skipped founding).`);
      }

      // Only immediately end the turn when this was a deliberate "skip founding" choice.
      // For the "no chains available" case we place the tile and let the normal turn continue
      // so the player can still buy stock.
      if (endTurnAfter) {
        actuallyEndTurn();
      }
    } catch (e) {
      console.error('Skip founding error', e);
      setShowSkipFoundingConfirm(false);
      setPendingFounding(null); // force clear to unstick
    }
  };

  const cancelSkipFounding = () => {
    setShowSkipFoundingConfirm(false);
  };

  // Discard an unplayable tile (1-for-1 draw, never exceeds 7 in hand)
  const discardUnplayable = (index: number) => {
    if (selectedTileIndex !== index) return;
    setCarriedTile(null);

    const tile = hand[index];
    const label = `${tile.col}${letterToDisplay(tile.letter)}`;

    const mpMode = ws && ws.readyState === 1 && mpView !== 'single';

    if (mpMode) {
      // Send to server so replacement is drawn from *central* remaining deck (prevents phantom extra copies of labels).
      // The discarded tile is "destroyed" (not returned; already out of deck since drawn earlier).
      ws.send(JSON.stringify({ type: 'discardUnplayable', tile }));
      const newHand = [...hand];
      newHand.splice(index, 1);
      setHand(sortHand(newHand));
      setSelectedTileIndex(null);
      if (mpView === 'single') addLog(`Discarded unplayable ${label}.`);
      setMessage(`Discarded unplayable ${label}. Waiting for replacement from central deck...`);
      return;
    }

    // Single player / local
    const newHand = [...hand];
    newHand.splice(index, 1);

    let newDeck = deck;
    let drewReplacement = false;

    if (deck.length > 0) {
      const result = drawFromDeck(deck);
      if (result) {
        newHand.push(result.drawn);
        newDeck = result.remaining;
        drewReplacement = true;
      }
    }

    setHand(sortHand(newHand));
    setDeck(newDeck);
    setSelectedTileIndex(null);

    const logEntry = drewReplacement
      ? `Discarded ${label} (unplayable) - drew replacement`
      : `Discarded ${label} (unplayable)`;
    addLog(logEntry);

    setMessage(drewReplacement
      ? `Discarded unplayable ${label}. Drew a replacement tile.`
      : `Discarded unplayable ${label}. (deck was empty)`);
  };

  const renderBoard = () => {
    const cells = []

    for (let r = 0; r < 18; r++) {
      for (let c = 1; c <= 12; c++) {
        const pos: Position = { col: c as any, row: r as any }
        const key = positionToKey(pos)
        const cellValue = board.get(key)
        const isTopBoard = r < 9
        const isUnconnected = cellValue === 'unconnected'
        const hotel = (cellValue && cellValue !== 'unconnected') ? cellValue : null

        // Check if this cell is the pending founding location (show as black)
        const isPendingFoundingTile = pendingFounding?.pos && 
          positionToKey(pendingFounding.pos) === key;

        // Keep the tile that caused a merger black until the entire resolution (including stock) is finished.
        // This makes it visually clear which placement triggered the merger.
        const isPendingMergerTile = !!(pendingMerger || pendingStockResolution) &&
          pendingMerger?.pos &&
          positionToKey(pendingMerger.pos) === key;

        // During stock resolution, glow the tile that caused the merger so everyone can see it
        // at a glance. Matches on the exact position (not the label) because the top and bottom
        // board halves reuse the same col/letter — matching the label alone would light up both.
        const cp = pendingStockResolution?.causingPos;
        const isMergerCauseTile = !!pendingStockResolution && !!cp &&
          cp.col === pos.col && cp.row === pos.row;

        let bgColor: string | undefined
        if (isPendingMergerTile) {
          bgColor = '#222'; // Keep black until full resolution (including stock) is done
        } else if (hotel) {
          bgColor = HOTEL_COLORS[hotel];
        } else if (isUnconnected || isPendingFoundingTile) {
          bgColor = '#222';
        }

        // During end-game liquidation, leave the board at full brightness, give the chain
        // currently being paid out a shiny pulsing glow, and dim finished chains to 50% so
        // it's obvious what's already been paid out vs what's still left.
        let isLiquidatingCurrent = false
        let isLiquidatedDone = false
        if (endGameData && !endGameData.completed && (endGameData.steps || []).length > 0 && hotel) {
          const steps = endGameData.steps;
          const idx = Math.max(0, Math.min(endGameData.currentStepIndex || 0, steps.length - 1));
          const currentHotel = steps[idx]?.hotel;
          const completedHotels = steps.slice(0, idx).map((s: any) => s.hotel);
          if (hotel === currentHotel) {
            isLiquidatingCurrent = true
          } else if (completedHotels.includes(hotel)) {
            isLiquidatedDone = true
          }
        }

        const isLegalForActiveTile = legalMoves.has(key);

        const chainSize = hotel ? chainSizeMap.get(key) : undefined;
        const isSafeChain = chainSize !== undefined && chainSize >= 15;

        const handleMouseEnter = () => {
          if (isResolvingMergerStock) return;

          // If no tile selected, show general info about the spot
          if (!selectedTileLabel) {
            setPreviewMessage('Select a tile from your hand to see where it can be played.');
            return;
          }

          const effects = getPlacementEffects(board, pos);
          const touched: string[] = [];

          if (effects.adjacentHotels.length > 0) {
            effects.adjacentHotels.forEach(h => touched.push(h));
          }
          if (effects.adjacentUnconnected.length > 0) {
            touched.push(`${effects.adjacentUnconnected.length} unconnected`);
          }

          // Check the safe chain rule for better feedback
          const totalChains = Object.values(activeChains).reduce((sum, n) => sum + (n ?? 0), 0);
          const legality = isPlacementLegal(board, pos, totalChains);

          if (!legality.legal && legality.reason) {
            setPreviewMessage(legality.reason);
          } else if (touched.length > 0) {
            setPreviewMessage(`Would touch: ${touched.join(' + ')}`);
          } else {
            setPreviewMessage('Isolated placement (unconnected)');
          }
        };

        const handleMouseLeave = () => {
          if (isResolvingMergerStock) return;
          setPreviewMessage(null);
        };

        const showAsUnconnected = isUnconnected || isPendingFoundingTile || isPendingMergerTile;

        cells.push(
          <div
            key={key}
            className={`board-cell ${isTopBoard ? 'top-board' : 'bottom-board'} ${cellValue || isPendingFoundingTile || isPendingMergerTile ? 'occupied' : ''} ${showAsUnconnected ? 'unconnected' : ''} ${(isLegalForActiveTile || fpLegalKeys.has(key)) ? 'legal' : ''} ${isSafeChain ? 'safe-chain' : ''} ${glowingSafeKeys.has(key) ? 'safe-glow' : ''} ${isResolvingMergerStock ? 'locked' : ''} ${isPendingMergerTile ? 'pending-merger-tile' : ''} ${isLiquidatingCurrent ? 'liquidating-glow' : ''} ${isMergerCauseTile ? 'merger-cause-glow' : ''}`}
            style={{ backgroundColor: bgColor, cursor: isResolvingMergerStock ? 'not-allowed' : undefined, ...(isLiquidatedDone ? { filter: 'brightness(0.5)', transition: 'filter 0.4s ease' } : {}) }}
            onClick={() => {
              if (debugPaintMode && debugUnlocked) {
                if (ws && ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ type: 'debugPaintTile', password: debugPassword, pos, occupied: !cellValue }));
                }
                return;
              }
              placeTile(pos);
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
          >
            <span className="cell-label" style={showAsUnconnected ? { color: 'white' } : undefined}>
              {c}{String.fromCharCode(65 + (r % 9))}
            </span>

            {/* Show chain size on colored tiles (not on the pending founding tile) */}
            {chainSize !== undefined && !isPendingFoundingTile && (
              <span className="chain-size">{chainSize}</span>
            )}
          </div>
        )
      }
    }
    return cells
  }

  if (fatalError) {
    return (
      <div style={{ padding: 20, background: '#fee2e2', color: '#991b1b', fontFamily: 'monospace' }}>
        <h2>Hard crash detected</h2>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{fatalError.stack}</pre>
        <button onClick={() => { setFatalError(null); window.location.reload(); }}>
          Reload
        </button>
      </div>
    );
  }

  // Removed the initial name prompt screen so we go straight to the board.
  // Name is now handled in the multiplayer lobby flow (myName).

  const RANK_CARD_STYLES = [
    { bg: 'linear-gradient(135deg, #f9e27a, #c9971e)', border: '#8b6914', text: '#3a2a00', glow: '0 4px 16px rgba(201,151,30,0.55)' }, // gold
    { bg: 'linear-gradient(135deg, #eef2f6, #a8b3bf)', border: '#6b7684', text: '#1e293b', glow: '0 3px 10px rgba(107,118,132,0.4)' },  // silver
    { bg: 'linear-gradient(135deg, #e3a869, #9a5a26)', border: '#6b3d1a', text: '#2e1a08', glow: '0 3px 10px rgba(154,90,38,0.4)' },    // bronze
  ];

  const renderFinalRankings = (ranked: any[]) => {
    const champion = ranked[0];
    return (
      <>
        <div style={{ textAlign: 'center', marginBottom: 18 }}>
          <div style={{ fontSize: 44, lineHeight: 1 }}>🏆</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: '#166534', marginTop: 6 }}>
            {champion?.name} wins with ${champion?.cash.toLocaleString()}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
          {ranked.map((r, i) => {
            const style = RANK_CARD_STYLES[i];
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
            return (
              <div key={i} style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: i === 0 ? '16px 18px' : '12px 16px',
                borderRadius: 10,
                background: style ? style.bg : '#2a2a2a',
                color: style ? style.text : '#f3f4f6',
                border: `2px solid ${style ? style.border : '#444'}`,
                boxShadow: style ? style.glow : '0 2px 6px rgba(0,0,0,0.25)',
                fontWeight: 700,
                fontSize: i === 0 ? 24 : 18
              }}>
                <span>{medal}&nbsp;&nbsp;{r.name}</span>
                <span style={{ fontWeight: 900 }}>${r.cash.toLocaleString()}</span>
              </div>
            );
          })}
        </div>

        <button onClick={closeEndGame} style={{
          width: '100%',
          padding: '16px 24px',
          fontSize: 18,
          fontWeight: 800,
          background: 'linear-gradient(135deg, #22c55e, #15803d)',
          color: 'white',
          border: 'none',
          borderRadius: 10,
          cursor: 'pointer',
          boxShadow: '0 4px 12px rgba(21,128,61,0.45)'
        }}>CLOSE</button>
      </>
    );
  };

  return (
    <div className="app" style={{ maxWidth: '100%', margin: 0, width: '100%', ...(carriedTile !== null ? { cursor: 'none' } : {}) }}>
      {isSplash && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: `url('/acquire-splash.jpg') center/cover no-repeat`,
          zIndex: 9999,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          paddingBottom: '18vh'
        }}>
          <button
            onClick={() => {
              // Go to pretty "The Board Room" intro (new bg + music), then from there to existing lobby
              setIsSplash(false);
              setShowBoardRoom(true);
              const a = audioRef.current;
              if (a) {
                a.currentTime = 0;
                a.volume = 0.5;
                a.play().catch(() => { /* ignore if still blocked */ });
              }
            }}
            style={{
              padding: '18px 48px',
              fontSize: 18,
              background: '#222',
              color: 'white',
              border: 'none',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: 600,
              boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
            }}
          >
            Enter the Board Room
          </button>
        </div>
      )}
      {/* Audio element always mounted (outside splash) so it survives unmount and can be started on user gesture (autoplay often blocked by browsers at load) */}
      <audio ref={audioRef} src="/boardroom-eclipse.mp3" style={{ display: 'none' }} />
      {/* The Board Room intro screen (new bg + music on entry from splash).
          Big centered button reuses the existing multiplayer lobby (no new UI created). */}
      {showBoardRoom && (
        <div style={{
          position: 'fixed',
          inset: 0,
          zIndex: 2500,
          background: `url('/board-room.jpg') center/cover no-repeat`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}>
          {!(mpView === 'connecting' || mpView === 'lobby') && (
            <button
              onClick={() => {
                // Bring up the existing lobby/menu (connecting form -> seats table) while keeping board-room.jpg as background.
                // Music continues until game start. Bg will be removed when actual game board starts.
                setMpView('connecting');
              }}
              style={{
                padding: '28px 56px',
                fontSize: 26,
                fontWeight: 700,
                background: 'rgba(0,0,0,0.65)',
                color: 'white',
                border: '4px solid #f8f4e8',
                borderRadius: 12,
                cursor: 'pointer',
                boxShadow: '0 12px 40px rgba(0,0,0,0.6)',
                letterSpacing: '1px'
              }}
            >
              Take a seat at the table
            </button>
          )}
        </div>
      )}
      <header style={showBoardRoom && (mpView === 'connecting' || mpView === 'lobby') ? { display: 'none' } : {}}>
        {/* Title moved to main-area for centering over board */}

      </header>

      {/* =====================================================
          MULTIPLAYER LOBBY UI
      ===================================================== */}
      {(mpView === 'connecting' || mpView === 'lobby') && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: showBoardRoom ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.75)',
          zIndex: 3000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 20
        }}>
          <div style={{
            background: showBoardRoom 
              ? 'linear-gradient(145deg, #f8f4e8 0%, #e8d9b8 100%)' 
              : '#f8f4e8',
            border: (mpView === 'connecting' || mpView === 'lobby') ? '5px solid #5c4a30' : '4px solid #222',
            borderRadius: (mpView === 'connecting' || mpView === 'lobby') ? 16 : 12,
            padding: mpView === 'connecting' ? 32 : (mpView === 'lobby' ? 28 : 24),
            width: '100%',
            maxWidth: mpView === 'connecting' ? 380 : (mpView === 'lobby' ? 460 : 720),
            boxShadow: (mpView === 'connecting' || mpView === 'lobby') ? '0 15px 40px rgba(0,0,0,0.55)' : (showBoardRoom ? '0 15px 40px rgba(0,0,0,0.5), inset 0 0 20px rgba(255,255,255,0.3)' : 'none'),
            fontFamily: showBoardRoom ? 'Georgia, serif' : 'inherit'
          }}>
            {mpView === 'connecting' && (
              <div style={{ textAlign: 'center' }}>
                <h2 style={{ fontFamily: 'Georgia, serif', fontSize: '30px', letterSpacing: '1px', margin: '0 0 22px', color: '#2b2218' }}>Double Acquire</h2>

                <div style={{ marginBottom: 18 }}>
                  <input 
                    type="text" 
                    value={serverIp} 
                    onChange={e => setServerIp(e.target.value)}
                    style={{ fontSize: 15, padding: '8px 10px', width: 230, borderRadius: 6, border: '2px solid #8d7b60', textAlign: 'center' }}
                  />
                </div>

                <div style={{ marginBottom: 20 }}>
                  <label style={{ fontSize: 15, color: '#5c4a30', fontWeight: 600 }}>Who is entering the board room?</label><br />
                  <input 
                    type="text" 
                    value={myName} 
                    onChange={e => setMyName(e.target.value)}
                    placeholder="Your name"
                    style={{ fontSize: 15, padding: '8px 10px', width: 230, marginTop: 8, borderRadius: 6, border: '2px solid #8d7b60', textAlign: 'center' }}
                  />
                </div>

                <button 
                  onClick={connectToServer} 
                  style={{ padding: '10px 28px', fontSize: 16, fontWeight: 700, background: '#166534', color: 'white', border: 'none', borderRadius: 6, cursor: 'pointer', boxShadow: '0 3px 8px rgba(0,0,0,0.3)' }}
                >
                  Come to the table
                </button>

                <div style={{ marginTop: 12, color: '#b45309', minHeight: 18 }}>{connectionStatus}</div>

                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginTop: 16 }}>
                  <button 
                    onClick={() => setShowConnectInfo(true)} 
                    style={{ padding: '8.5px 18px', borderRadius: 6, border: '2px solid #8d7b60', background: '#efe6d3', cursor: 'pointer', fontWeight: 600 }}
                  >
                    Info
                  </button>
                  <button 
                    onClick={() => setMpView('single')} 
                    style={{ padding: '6px 18px', borderRadius: 6, border: '2px solid #8d7b60', background: '#efe6d3', cursor: 'pointer', fontWeight: 600 }}
                  >
                    Cancel
                  </button>
                </div>

                {showConnectInfo && (
                  <div
                    style={{
                      position: 'fixed',
                      inset: 0,
                      background: 'rgba(0,0,0,0.6)',
                      zIndex: 3500,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 20
                    }}
                    onClick={() => setShowConnectInfo(false)}
                  >
                    <div
                      style={{
                        background: '#f8f4e8',
                        border: '4px solid #5c4a30',
                        borderRadius: 12,
                        padding: 22,
                        maxWidth: 380,
                        width: '100%',
                        textAlign: 'left',
                        boxShadow: '0 15px 40px rgba(0,0,0,0.5)'
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8, color: '#2b2218' }}>
                        Server IP (use the host computer's IP, not localhost):
                      </div>
                      <div style={{ fontSize: 13, color: '#5c4a30', lineHeight: 1.5 }}>
                        Example: 10.0.0.72 or 192.168.1.105 (the machine running the server)<br /><br />
                        For a cloud-hosted server (recommended — no port forwarding needed): use the public URL from Render/Railway (e.g. yourapp.onrender.com) — no :8080 needed if using env PORT.
                      </div>
                      <button
                        onClick={() => setShowConnectInfo(false)}
                        style={{ marginTop: 16, width: '100%', padding: '8px 12px', background: '#166534', color: 'white', border: 'none', borderRadius: 6, fontWeight: 700, cursor: 'pointer' }}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {mpView === 'lobby' && (
              <div>
                <h2 style={{ textAlign: 'center', marginBottom: 12, fontFamily: 'Georgia, serif', fontSize: '26px', letterSpacing: '1px' }}>Double Acquire</h2>
                
                <div style={{ display: 'flex', gap: 12, marginBottom: 16, alignItems: 'center' }}>
                  <div style={{ flex: 1, padding: '8px 12px', fontSize: 16, background: '#e5e0d3', borderRadius: 4 }}>
                    Your name: <strong>{myName}</strong>
                  </div>
                </div>

                {/* Interactive 6-seat round table */}
                <div className="players-table">
                  <div className="players-table-header">CHOOSE YOUR SEAT</div>
                  <div className="players-table-visual">
                    {lobbySeats.map((seatData, idx) => {
                      const isOccupied = !!seatData.playerId
                      const isMine = seatData.playerId === myPlayerId
                      const displayName = seatData.name || 'Empty'

                      // Better positioning for 6 seats around round table (scaled 50% bigger)
                      const positions: any = {
                        0: { top: '9px', left: '50%', transform: 'translateX(-50%)' },
                        1: { top: '55px', right: '6px' },
                        2: { bottom: '55px', right: '6px' },
                        3: { bottom: '9px', left: '50%', transform: 'translateX(-50%)' },
                        4: { bottom: '55px', left: '6px' },
                        5: { top: '55px', left: '6px' }
                      }

                      return (
                        <div
                          key={idx}
                          className={`player-seat lobby-seat ${isOccupied ? 'occupied' : ''} ${isMine ? 'my-seat' : ''}`}
                          style={positions[idx]}
                          onClick={() => !isOccupied && chooseSeat(idx)}
                        >
                          {displayName}
                          {seatData.ready && <span style={{ marginLeft: 4, color: '#16a34a' }}>✓</span>}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {(() => {
                  const mySeatData = lobbySeats.find(s => s.playerId === myPlayerId)
                  const amIReady = !!(mySeatData && mySeatData.ready)
                  return (
                    <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
                      <button onClick={standUp} style={{ flex: 1, padding: '10px 12px' }}>Stand Up</button>
                      <button
                        onClick={toggleReady}
                        style={{
                          flex: 1,
                          padding: '10px 12px',
                          background: amIReady ? '#16a34a' : undefined,
                          color: amIReady ? 'white' : undefined,
                          fontWeight: amIReady ? 700 : 400,
                          border: amIReady ? 'none' : undefined
                        }}
                      >
                        Toggle Ready
                      </button>
                      <button 
                        onClick={() => {
                          if (ws) ws.close()
                          setMpView('single')
                        }} 
                        style={{ flex: 1, padding: '10px 12px' }}
                      >
                        Leave Lobby
                      </button>
                    </div>
                  )
                })()}

                {(() => {
                  const seated = lobbySeats.filter(s => s.playerId)
                  const canStart = seated.length >= 1 && seated.every(s => s.ready) && !isStartingGame
                  return (
                    <button 
                      onClick={() => {
                        if (!canStart) return
                        console.log('[Lobby] Start Game clicked, sending to server...')
                        setIsStartingGame(true)
                        if (audioRef.current) {
                          audioRef.current.pause();
                        }
                        sendLobbyAction({ type: 'startGame' })
                        setMessage('Starting game...')
                      }}
                      className="start-game-btn"
                      disabled={!canStart}
                      style={{ 
                        marginTop: 12, 
                        width: '100%', 
                        padding: '12px', 
                        fontSize: 18, 
                        fontWeight: 700,
                        background: canStart ? '#166534' : '#9ca3af',
                        color: 'white',
                        border: 'none',
                        borderRadius: 8,
                        cursor: canStart ? 'pointer' : 'not-allowed',
                        opacity: isStartingGame ? 0.7 : 1
                      }}
                    >
                      {isStartingGame ? 'Starting...' : 'Start Game'}
                    </button>
                  )
                })()}

                <button
                  onClick={() => {
                    const pw = window.prompt('Enter the reset password to clear the table (this boots EVERYONE and resets any game in progress):');
                    if (pw != null && pw !== '') {
                      sendLobbyAction({ type: 'resetTable', password: pw })
                    }
                  }}
                  style={{
                    marginTop: 8,
                    width: '100%',
                    padding: '9px',
                    fontSize: 13,
                    fontWeight: 700,
                    background: 'linear-gradient(#f8f4e8, #e8dfc8)',
                    color: '#7f1d1d',
                    border: '2px solid #7f1d1d',
                    borderRadius: 8,
                    cursor: 'pointer'
                  }}
                >
                  Clear Table (boot everyone / fix stuck seat)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <ErrorBoundary>
      <div className="game-layout" style={showBoardRoom && (mpView === 'connecting' || mpView === 'lobby') ? { display: 'none' } : {}}>
        {/* Left Sidebar: Stock Buying (vertical, correct hotel order) */}
        <div className="left-sidebar">
          {/* Cash in its own window bubble (same width as One-Time Sell Back button).
              Swapped to top position; Stock Portfolio title+grid now below it. */}
          <div style={{
            background: 'linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,0)), #f8f4e8',
            border: '2px solid #5c4a30',
            borderRadius: '8px',
            padding: '10px 14px',
            marginBottom: '8px',
            fontSize: '22px',
            fontWeight: 700,
            color: '#1a1008',
            textAlign: 'center',
            boxShadow:
              'inset 0 2px 0 rgba(255,255,255,.85), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 12px rgba(0,0,0,.32)'
          }}>
            Cash: <strong>${cash}</strong>
          </div>

          {!hasUsedSellBack ? (
            <button
              onClick={() => {
                if (mpView !== 'single' && currentPlayerId && currentPlayerId !== myPlayerId) {
                  setMessage("One-time sell back can only be used on your turn.");
                  return;
                }
                setShowSellBack(true);
              }}
              disabled={mpView !== 'single' && currentPlayerId && currentPlayerId !== myPlayerId}
              style={{
                width: '100%',
                background: 'linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,0)), #f8f4e8',
                border: '2px solid #5c4a30',
                borderRadius: '8px',
                padding: '10px 14px',
                marginBottom: '8px',
                fontSize: '22px',
                fontWeight: 700,
                color: (mpView !== 'single' && currentPlayerId && currentPlayerId !== myPlayerId) ? '#999' : '#1a1008',
                textAlign: 'center',
                fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                letterSpacing: '0.5px',
                cursor: (mpView !== 'single' && currentPlayerId && currentPlayerId !== myPlayerId) ? 'not-allowed' : 'pointer',
                opacity: (mpView !== 'single' && currentPlayerId && currentPlayerId !== myPlayerId) ? 0.6 : 1,
                boxShadow:
                  'inset 0 2px 0 rgba(255,255,255,.85), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 12px rgba(0,0,0,.32)'
              }}
            >
              One Time Sell
            </button>
          ) : (
            <div style={{
              width: '100%',
              background: 'linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,0)), #f3e8d8',
              border: '2px solid #5c4a30',
              borderRadius: '8px',
              padding: '10px 14px',
              marginBottom: '8px',
              fontSize: '14px',
              fontWeight: 700,
              color: '#7a6a4a',
              textAlign: 'center',
              fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
              boxShadow:
                'inset 0 2px 0 rgba(255,255,255,.85), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 12px rgba(0,0,0,.32)'
            }}>
              One Time Sell — already used
            </div>
          )}

          <div style={{
            background: 'linear-gradient(rgba(255,255,255,.45),rgba(255,255,255,0)), #f8f4e8',
            border: '2px solid #5c4a30',
            borderRadius: '8px',
            padding: '10px 14px',
            marginBottom: '8px',
            fontSize: '22px',
            fontWeight: 700,
            color: '#1a1008',
            textAlign: 'center',
            fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
            letterSpacing: '0.5px',
            boxShadow:
              'inset 0 2px 0 rgba(255,255,255,.85), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 12px rgba(0,0,0,.32)'
          }}>Stock Portfolio</div>

          {/* Buying is locked during founding choice or merger resolution */}
          {(pendingFounding || pendingMerger || isResolvingMergerStock) && (
            <div style={{ fontSize: '11px', color: '#b45309', marginBottom: '6px', fontWeight: 600 }}>
              {pendingFounding
                ? "Choose hotel to found before buying stock"
                : pendingMerger
                ? "Resolve the merger before buying stock"
                : "Buying locked during merger stock resolution"}
            </div>
          )}

          <div style={{ 
            display: 'grid', 
            gridTemplateColumns: '1fr 1fr', 
            gap: '6px' 
          }}>
            {HOTEL_CHOICE_ORDER.map(hotel => {
              const myShares = playerShares[hotel] ?? 0;
              const totalHeld = players.reduce((sum, p) => sum + (p.shares[hotel] ?? 0), 0) + myShares;
              const computedBankLeft = 50 - totalHeld;
              const bankLeft = mpView !== 'single' && bankShares[hotel] !== undefined ? bankShares[hotel] : computedBankLeft;
              const price = buyPrices[hotel] ?? 200;
              const hasActiveChain = (activeChains[hotel] ?? 0) > 0;

              const buyingLockedByAction = !!(pendingFounding || pendingMerger || isResolvingMergerStock);
              const canBuy = hasPlayedThisTurn && isMyTurn && sharesBoughtThisTurn < 3 && cash >= price && bankLeft > 0 && hasActiveChain && !buyingLockedByAction;

              return (
                <div 
                  key={hotel} 
                  style={{ 
                    background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0)), #f7f1e3',  // paper texture, matches the other windows
                    border: '2px solid #5c4a30',
                    borderRadius: '8px',
                    overflow: 'hidden',              // keeps the header color clean
                    display: 'flex',
                    flexDirection: 'column',
                    minHeight: '98px',
                    boxShadow:
                      'inset 0 2px 0 rgba(255,255,255,.8), inset 0 -2px 4px rgba(0,0,0,.1), 0 6px 12px rgba(0,0,0,.35)'  // lift the card off the felt
                  }}
                >
                  {/* Vibrant gradient header with hotel color */}
                  <div style={{ 
                    background: HOTEL_GRADIENTS[hotel],
                    color: 'white',
                    padding: '4px 6px',
                    fontSize: '16px',
                    fontWeight: 700,
                    textAlign: 'center',
                    textShadow: '0 1px 2px rgba(0,0,0,.45)',
                    borderBottom: '2px solid rgba(0,0,0,.25)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,.45)'   // glossy top highlight
                  }}>
                    {hotel}
                  </div>

                  {/* Paper-textured body */}
                  <div style={{ 
                    background: 'linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0)), #f9f6ea',
                    padding: '4px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    flex: 1
                  }}>
                    <div style={{ 
                      fontSize: '35px', 
                      fontWeight: 800, 
                      lineHeight: 1,
                      margin: '2px 0',
                      fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                      color: '#2b2218',
                      textShadow: '0 1px 0 rgba(255,255,255,.6)'
                    }}>
                      {myShares}
                    </div>

                    <div style={{ fontSize: '14px', color: '#5b4636', marginBottom: '3px', fontWeight: 600 }}>
                      BANK: {mpView !== 'single' && bankShares[hotel] !== undefined ? bankShares[hotel] : bankLeft}
                    </div>

                    <button
                      onClick={() => buyShare(hotel)}
                      disabled={!canBuy}
                      style={{
                        fontSize: '13px',
                        padding: '4px 14px',
                        background: canBuy
                          ? 'linear-gradient(#fff3d0,#e8d8a8 50%,#c9ad6e)'
                          : 'linear-gradient(#e5e0d0,#cfc8b0)',
                        color: canBuy ? '#3a2e1a' : '#888',
                        border: canBuy ? '2px solid #8d6e3a' : '2px solid #999',
                        borderRadius: '5px',
                        cursor: canBuy ? 'pointer' : 'not-allowed',
                        marginTop: 'auto',
                        fontWeight: 700,
                        boxShadow: canBuy
                          ? 'inset 0 1px 0 rgba(255,255,255,.6), 0 2px 4px rgba(0,0,0,.3)'
                          : 'inset 0 1px 0 rgba(255,255,255,.4)'
                      }}
                    >
                      ${price} Buy
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Bought this turn — sized/styled like a stock card, filling the empty grid slot */}
            <div style={{
              background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0)), #f7f1e3',
              border: '2px solid #5c4a30',
              borderRadius: '8px',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              minHeight: '98px',
              boxShadow: 'inset 0 2px 0 rgba(255,255,255,.8), inset 0 -2px 4px rgba(0,0,0,.1), 0 6px 12px rgba(0,0,0,.35)'
            }}>
              <div style={{
                background: 'linear-gradient(135deg, #fb923c, #c2410c)',
                color: 'white',
                padding: '4px 6px',
                fontSize: '16px',
                fontWeight: 700,
                textAlign: 'center',
                fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                textShadow: '0 1px 2px rgba(0,0,0,.45)',
                borderBottom: '2px solid rgba(0,0,0,.25)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,.45)'
              }}>
                Bought : {sharesBoughtThisTurn}/3
              </div>
              <div style={{
                background: 'linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0)), #f9f6ea',
                padding: '5px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                flex: 1,
                justifyContent: 'center'
              }}>
                {buysThisTurn.length === 0 ? (
                  <div style={{ fontSize: '11px', color: '#888', textAlign: 'center', fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif' }}>None</div>
                ) : (
                  buysThisTurn.map((h, i) => (
                    <div
                      key={i}
                      onClick={() => undoBuy(h)}
                      style={{
                        background: HOTEL_GRADIENTS[h],
                        color: 'white',
                        fontSize: '12.5px',
                        padding: '0.5px 4px',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                        textAlign: 'center',
                        border: '1px solid rgba(0,0,0,.4)',
                        textShadow: '0 1px 2px rgba(0,0,0,.5)',
                        boxShadow: 'inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.15), 0 1px 3px rgba(0,0,0,.3)'
                      }}
                      title={`Undo ${h} purchase (sell back 1 share this turn)`}
                    >
                      {h}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* One-time sell back panel */}
          {showSellBack && !hasUsedSellBack && (
            <div style={{
              marginTop: '8px',
              background: '#f3f4f6',
              border: '1px solid #9ca3af',
              borderRadius: '6px',
              padding: '10px'
            }}>
              <div style={{ fontWeight: 600, marginBottom: '8px', color: '#374151' }}>
                One-Time Sell Back
              </div>
              <OneTimeSellBackPanel
                playerShares={playerShares}
                sellPrices={sellPrices}
                onConfirm={performOneTimeSellBack}
                onCancel={() => setShowSellBack(false)}
              />
            </div>
          )}

          {/* End Turn — swapped below the One-Time Sell Back button */}
          {(() => {
            const endTurnDisabled = gameLocked || isResolvingMergerStock || showEndTurnConfirmation || !isMyTurn || (mpView === 'playing' && !hasPlayedThisTurn) || (mpView === 'firstPiece' && !hasPlacedFirstPiece);
            return (
              <button
                onClick={endTurn}
                disabled={endTurnDisabled}
                title={isResolvingMergerStock ? "Finish merger stock resolution first" : (!isMyTurn ? "Not your turn" : (pendingFounding ? "Click to end without founding (will confirm)" : ((mpView === 'playing' && !hasPlayedThisTurn) || (mpView === 'firstPiece' && !hasPlacedFirstPiece) ? "Must play your determiner tile first" : "")))}
                style={{
                  width: '100%',
                  marginTop: '12px',
                  padding: '10px 8px',
                  minHeight: '46px',
                  background: endTurnDisabled
                    ? 'linear-gradient(#e5e0d0,#cfc8b0)'
                    : 'linear-gradient(135deg, #22c55e, #15803d)',
                  border: endTurnDisabled ? '3px solid #999' : '3px solid #8b6914',
                  borderRadius: '8px',
                  fontSize: '18px',
                  fontWeight: 700,
                  letterSpacing: '1px',
                  fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                  color: endTurnDisabled ? '#888' : 'white',
                  textShadow: endTurnDisabled ? 'none' : '0 1px 2px rgba(0,0,0,.4)',
                  cursor: endTurnDisabled ? 'not-allowed' : 'pointer',
                  boxShadow: endTurnDisabled
                    ? 'inset 0 1px 0 rgba(255,255,255,.4)'
                    : 'inset 0 1px 0 rgba(255,255,255,.35), inset 0 -2px 4px rgba(0,0,0,.15), 0 6px 14px rgba(21,128,61,.45)'
                }}
              >
                End Turn
              </button>
            );
          })()}

          {/* Play a New Game — appears once a finished game's final window has been closed */}
          {gameLocked && (
            <div style={{
              marginTop: '12px',
              background: 'linear-gradient(rgba(255,255,255,.4),rgba(255,255,255,0)), #f8f4e8',
              border: '2px solid #5c4a30',
              borderRadius: '8px',
              padding: '8px 10px',
              boxShadow: 'inset 0 2px 0 rgba(255,255,255,.8), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 12px rgba(0,0,0,.3)'
            }}>
              <button
                onClick={handlePlayNewGame}
                style={{
                  width: '100%',
                  padding: '10px',
                  background: 'linear-gradient(135deg, #22c55e, #15803d)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '5px',
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: 'pointer',
                  boxShadow: '0 3px 8px rgba(21,128,61,0.4)'
                }}
              >
                Play a New Game
              </button>
            </div>
          )}

          {/* End Turn Confirmation - moved to left sidebar below one-time sellback as requested */}
          {showEndTurnConfirmation && (
            <div style={{
              background: 'linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0)), #fbf3e0',
              border: '2px solid #5c4a30',
              borderRadius: '10px',
              padding: '14px',
              marginTop: '8px',
              textAlign: 'center',
              width: '100%',
              boxSizing: 'border-box',
              boxShadow: 'inset 0 2px 0 rgba(255,255,255,.7), 0 6px 14px rgba(0,0,0,.28)'
            }}>
              <div style={{ fontWeight: 800, marginBottom: '12px', color: '#2b2218', fontSize: '16px', fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif' }}>
                You still have buying power
              </div>
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
                <button
                  onClick={confirmEndTurnAnyway}
                  style={{
                    flex: 1,
                    padding: '10px 12px',
                    background: 'linear-gradient(135deg, #ef4444, #991b1b)',
                    color: 'white',
                    border: '2px solid #7f1d1d',
                    borderRadius: '7px',
                    cursor: 'pointer',
                    fontWeight: 700,
                    textShadow: '0 1px 2px rgba(0,0,0,.45)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,.3), 0 3px 8px rgba(153,27,27,.4)'
                  }}
                >
                  End Turn Anyway
                </button>
                <button
                  onClick={cancelEndTurnConfirmation}
                  style={{
                    flex: 1,
                    padding: '10px 12px',
                    background: 'linear-gradient(#f8f4e8, #e8dfc8)',
                    color: '#2b2218',
                    border: '2px solid #5c4a30',
                    borderRadius: '7px',
                    cursor: 'pointer',
                    fontWeight: 700,
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,.7), 0 3px 8px rgba(0,0,0,.2)'
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Skip Founding Confirm (bypass when creators exhausted or choose not to found) */}
          {showSkipFoundingConfirm && (
            <div style={{
              background: '#fefce8',
              border: '2px solid #ca8a04',
              borderRadius: '6px',
              padding: '12px',
              marginTop: '8px',
              textAlign: 'center',
              width: '100%',
              boxSizing: 'border-box'
            }}>
              <div style={{ fontWeight: 600, marginBottom: '8px', color: '#854d0e' }}>
                No chain founding available (or you chose to skip).
              </div>
              <div style={{ fontSize: '13px', marginBottom: '12px' }}>
                Are you sure you want to end your turn without choosing a chain? The tile will be placed as unconnected.
              </div>
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
                <button
                  onClick={() => confirmSkipFounding(true)}
                  style={{
                    padding: '6px 14px',
                    background: '#fee2e2',
                    border: '1px solid #b91c1c',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontWeight: 600
                  }}
                >
                  Yes, place unconnected and end turn
                </button>
                <button
                  onClick={cancelSkipFounding}
                  style={{
                    padding: '6px 14px',
                    background: '#e5e7eb',
                    border: '1px solid #4b5563',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontWeight: 600
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Classic First Piece (Determiner) selector - only the special tile can be placed, and only on its two correct spots */}
          {mpView === 'firstPiece' && firstPieceTile && !hasPlacedFirstPiece && (
            <div style={{
              marginTop: '8px',
              background: '#fef3c7',
              border: '2px solid #b45309',
              borderRadius: '6px',
              padding: '10px'
            }}>
              <div style={{ fontWeight: 600, marginBottom: '6px', color: '#854d0e' }}>
                First Piece (Determiner)
              </div>
              <div
                onClick={() => {
                  if (!hasPlacedFirstPiece) {
                    setFirstPieceSelected(true);
                    setMessage("Click one of the two green highlighted spots on the board for this tile.");
                  }
                }}
                style={{
                  width: 42,
                  height: 42,
                  background: '#f8f4e8',
                  border: firstPieceSelected ? '3px solid #b45309' : '2px solid #222',
                  borderRadius: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: hasPlacedFirstPiece ? 'default' : 'pointer',
                  opacity: hasPlacedFirstPiece ? 0.7 : 1,
                  margin: '0 auto 8px',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.3)'
                }}
              >
                <div style={{
                  background: '#222',
                  color: 'white',
                  width: '88%',
                  height: '88%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '13px',
                  fontWeight: 'bold',
                  borderRadius: '2px'
                }}>
                  {firstPieceTile.col}{letterToDisplay(firstPieceTile.letter)}
                </div>
              </div>
              <div style={{ fontSize: 11, textAlign: 'center', color: '#854d0e' }}>
                {hasPlacedFirstPiece
                  ? "Waiting for other players..."
                  : "Click the tile above, then one of its two spots on the board."}
              </div>
            </div>
          )}

          {/* Hint removed for cleaner look */}
        </div>

        {/* Main Area: Board + Hand + Basic Controls */}
        <div className="main-area">
          {/* Centered title over the board */}
          <div style={{ textAlign: 'center', marginBottom: '4px', marginTop: '-20px' }}>
            <img 
              src="/acquire.png" 
              alt="ACQUIRE" 
              style={{ width: `${BOARD_FRAME_WIDTH}px`, height: 'auto', display: 'block', margin: '0 auto' }} 
            />
          </div>

          {/* Board */}
          <div className="board-wrapper" style={{ marginTop: '-20px', ...(gameLocked ? { pointerEvents: 'none', opacity: 0.75 } : {}) }}>
            <div className="board">
              {renderBoard()}
            </div>
          </div>

          {gameLocked && lastGameWinner && (
            <div style={{ display: 'flex', justifyContent: 'center', margin: '10px 0' }}>
              <div style={{
                background: 'linear-gradient(135deg, #f9e27a, #c9971e)',
                border: '6px solid #8b6914',
                borderRadius: 20,
                padding: '20px 44px',
                textAlign: 'center',
                boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
                color: '#3a2a00'
              }}>
                <div style={{ fontSize: 30, fontWeight: 900, letterSpacing: 0.5 }}>
                  🏆 {lastGameWinner.name} won with ${lastGameWinner.cash.toLocaleString()}
                </div>
              </div>
            </div>
          )}

          {gameLocked && showRecordsPanel && lastGameRanked.length > 0 && Object.keys(gameRecords).length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', margin: '10px 0' }}>
              <div style={{
                background: '#1a1a1a',
                border: '3px solid #444',
                borderRadius: 12,
                padding: '14px 22px',
                minWidth: 320,
                boxShadow: '0 6px 16px rgba(0,0,0,0.4)'
              }}>
                <div style={{ color: '#999', fontSize: 12, fontWeight: 800, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 1.5, textAlign: 'center' }}>All-Time Record</div>
                {lastGameRanked
                  .map(r => ({ name: r.name, rec: gameRecords[r.name] }))
                  .filter(x => !!x.rec)
                  .map((x, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 24, color: '#eee', fontSize: 15, padding: '6px 0', borderBottom: '1px solid #2f2f2f' }}>
                      <span style={{ fontWeight: 600 }}>{x.name}</span>
                      <span>🥇&nbsp;{x.rec.wins}&nbsp;&nbsp;🥈&nbsp;{x.rec.second}&nbsp;&nbsp;🥉&nbsp;{x.rec.third}</span>
                    </div>
                  ))}
              </div>
            </div>
          )}



          {/* Hand */}
          <div className="hand-section" style={{ position: 'relative', ...(gameLocked ? { pointerEvents: 'none', opacity: 0.75 } : {}) }}>
            <div className="hand">
              {hand.length === 0 && <div className="empty-hand">No tiles left in hand (demo)</div>}
              {hand.map((tile, index) => {
                return (
                  <div
                    key={index}
                    className={`hand-tile ${selectedTileIndex === index ? 'selected' : ''} ${selectedTileIndex === index && legalMoves.size === 0 ? 'unplayable' : ''} ${isResolvingMergerStock || !isMyTurn ? 'disabled' : ''}`}
                    onClick={(e) => { setCarryStartPos({ x: e.clientX, y: e.clientY }); selectTile(index) }}
                    onMouseEnter={() => setHoveredTileIndex(index)}
                    onMouseLeave={() => setHoveredTileIndex(null)}
                    style={{
                      ...( (isResolvingMergerStock || !isMyTurn) ? { opacity: 0.4, cursor: 'not-allowed' } : {}),
                      ...(lastDrawnTile && tile.col === lastDrawnTile.col && tile.letter === lastDrawnTile.letter ? { border: '3px solid #fde047', borderRadius: '4px' } : {})
                    }}
                  >
                    <div style={{
                      background: '#222',
                      color: 'white',
                      width: '88%',
                      height: '88%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '13px',
                      fontWeight: 'bold',
                      borderRadius: '2px',
                      boxShadow: 'inset 0 0 0 1px #111'
                    }}>
                      {tile.col}{letterToDisplay(tile.letter)}
                    </div>
                  </div>
                );
              })}
            </div>
            {/* Discard unplayable tile - only shown when selected tile has zero legal moves */}
            {selectedTileIndex !== null && legalMoves.size === 0 && (
              <button
                onClick={() => discardUnplayable(selectedTileIndex)}
                style={{
                  marginTop: 10,
                  padding: '8px 14px',
                  fontSize: '13px',
                  background: '#fee2e2',
                  color: '#991b1b',
                  border: '2px solid #b91c1c',
                  borderRadius: 5,
                  cursor: 'pointer',
                  fontWeight: 600
                }}
              >
                Discard this tile (unplayable) — draw replacement
              </button>
            )}
          </div>

          {/* Turn Controls - Rules + Stock Card + Credits always clickable, End the Game below */}
          <div className="controls" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                onClick={() => setShowRules(true)}
                style={{ flex: 1, padding: '10px 8px' }}
              >
                Rules
              </button>

              <button
                onClick={() => setShowStockCard(true)}
                style={{ flex: 1, padding: '10px 8px' }}
              >
                Stock Card
              </button>

              <button
                onClick={() => setShowCredits(true)}
                style={{ flex: 1, padding: '10px 8px' }}
              >
                Credits
              </button>

              <button
                onClick={() => {
                  if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'requestRecords' }));
                  }
                  setShowRecords(true);
                }}
                style={{ flex: 1, padding: '10px 8px' }}
              >
                Records
              </button>
            </div>

            <button
              onClick={() => { if (!gameLocked && isMyTurn) setShowEndGameConfirm(true) }}
              disabled={gameLocked || isResolvingMergerStock || showEndTurnConfirmation || !isMyTurn}
              style={{
                width: '100%',
                padding: '10px 8px',
                ...(allChainsSafeOrHaveSafeSibling && isMyTurn && !gameLocked && !isResolvingMergerStock && !showEndTurnConfirmation
                  ? { background: 'linear-gradient(135deg, #ef4444, #b91c1c)', color: 'white', fontWeight: 700, border: '2px solid #7f1d1d' }
                  : {})
              }}
              title={!isMyTurn ? "You can only end the game on your turn" : "End the game and liquidate all remaining chains (server-driven in multiplayer with synchronized OK per stock)"}
            >
              End the Game
            </button>
          </div>

        </div>

        {/* Right Sidebar - Hotel Selection when founding + Chain Sizes */}
        <div className="sidebar">
          {pendingStockResolution ? (
            // Granular post-merger stock resolution — Sell 1 or Trade 2→1 repeatedly, then "Done"
            <div className="founding-panel merger-panel" style={{ background: 'linear-gradient(rgba(255,255,255,.4),rgba(255,255,255,0)), #fbf3e0', borderColor: '#5c4a30' }}>
              <h3 style={{ fontSize: '18px', fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif', color: '#2b2218', textAlign: 'center' }}>Merger Stock Resolution</h3>
              {pendingStockResolution && pendingStockResolution.absorbed && pendingStockResolution.absorbed.length > 0 && (() => {
                const currIdx = pendingStockResolution.currentIndex || 0;
                const curr = pendingStockResolution.absorbed[currIdx] || pendingStockResolution.absorbed[0];
                const chainGradient = curr ? HOTEL_GRADIENTS[curr.hotel] : 'linear-gradient(#f87171,#7f1d1d)';
                return (
                  <div style={{ fontSize: '22px', fontWeight: 800, color: 'white', textAlign: 'center', margin: '6px 0 10px', padding: '10px', background: chainGradient, borderRadius: 8, border: '2px solid rgba(0,0,0,.35)', textShadow: '0 1px 3px rgba(0,0,0,.55)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.4), 0 4px 10px rgba(0,0,0,.25)' }}>
                    {curr ? `${curr.hotel} comes off` : 'Chains come off'}
                  </div>
                );
              })()}
              <p style={{ fontSize: '13px', margin: '2px 0 8px', color: '#5c4a30', textAlign: 'center' }}>
                Sell, Trade, or Keep Stock
              </p>

              {stuckMergerEscape && (
                <div style={{
                  margin: '4px 0 10px',
                  padding: '8px 10px',
                  background: '#fef2f2',
                  border: '2px solid #b91c1c',
                  borderRadius: '8px',
                  textAlign: 'center'
                }}>
                  <div style={{ fontSize: '12px', color: '#7f1d1d', marginBottom: '6px', fontWeight: 600 }}>
                    This resolution looks stuck after reconnecting (the current player couldn't be identified).
                  </div>
                  <button
                    onClick={() => {
                      setPendingStockResolution(null);
                      setStuckMergerEscape(false);
                      setMessage("Closed a stuck resolution window after reconnect. If the game still seems off, ask the current player to press 'r' too.");
                    }}
                    style={{
                      background: 'linear-gradient(135deg, #ef4444, #991b1b)',
                      color: 'white',
                      border: '2px solid #7f1d1d',
                      padding: '8px 14px',
                      borderRadius: '7px',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: '13px',
                      textShadow: '0 1px 2px rgba(0,0,0,.45)'
                    }}
                  >
                    Dismiss stuck window
                  </button>
                </div>
              )}

              {(!pendingStockResolution.absorbed || pendingStockResolution.absorbed.length === 0) && (
                <div style={{ fontSize: '12px', color: '#666', marginBottom: '8px', fontStyle: 'italic' }}>
                  Loading authoritative share counts and bonuses from server...
                </div>
              )}

              {/* Only show the current chain being resolved (one screen at a time).
                  When the current hotel's resolution completes (all in queue Done), server advances the index and the UI will show the next.
                  This ensures only one chain resolution "window"/card is up at a time. */}
              {(() => {
                const currIdx = pendingStockResolution.currentIndex || 0;
                const abs = pendingStockResolution.absorbed[currIdx];
                if (!abs) {
                  return (
                    <div style={{ fontSize: '12px', color: '#666', marginBottom: '8px', fontStyle: 'italic' }}>
                      Loading authoritative share counts and bonuses from server...
                    </div>
                  );
                }
                const currentShares = playerShares[abs.hotel] ?? 0;
                const survivorBank = bankShares[pendingStockResolution.survivor] ?? 0;
                const chainGradient = HOTEL_GRADIENTS[abs.hotel];
                // Always the current one being resolved
                const isCurrent = true;
                return (
                  <div style={{
                    marginBottom: '10px',
                    background: 'linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0)), #fbf8ef',
                    border: '2px solid #5c4a30',
                    borderRadius: '10px',
                    overflow: 'hidden',
                    boxShadow: 'inset 0 2px 0 rgba(255,255,255,.7), 0 6px 14px rgba(0,0,0,.28)'
                  }}>
                    {/* Header strip in the chain's own gradient (light high -> dark low) */}
                    <div style={{
                      background: chainGradient,
                      color: 'white',
                      padding: '8px 12px',
                      textShadow: '0 1px 3px rgba(0,0,0,.55)',
                      boxShadow: 'inset 0 1px 0 rgba(255,255,255,.4)'
                    }}>
                      <div style={{ fontWeight: 800, fontSize: '17px', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                        <span>{abs.hotel}</span>
                        <span style={{ fontWeight: 400, fontSize: '13px' }}>
                          was size {abs.size}
                          {pendingStockResolution.causingTile && (
                            <span style={{ fontWeight: 800, fontSize: '15px', marginLeft: '6px' }}>{pendingStockResolution.causingTile}</span>
                          )}
                        </span>
                      </div>
                      <div style={{ fontSize: '13px', opacity: 0.95 }}>
                        Price when eaten: <strong>${abs.price}</strong> each
                      </div>
                    </div>

                    <div style={{ padding: '10px 12px' }}>
                    {/* Public share disclosure — everyone can see this during merger resolution */}
                    <div style={{
                      padding: '6px 8px',
                      background: 'rgba(255,255,255,.6)',
                      border: '1px solid #d9c9a3',
                      borderRadius: '6px',
                      fontSize: '13px'
                    }}>
                      <div style={{ fontWeight: 700, marginBottom: '3px', color: '#5c4a30' }}>
                        Everyone's shares in {abs.hotel}:
                      </div>
                      {(abs.allPlayerShares || []).map((snap, i) => {
                        let count = snap.count;
                        if (snap.playerId && fullPlayerShares[snap.playerId]) {
                          count = fullPlayerShares[snap.playerId][abs.hotel] ?? snap.count;
                        }
                        return (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>{snap.playerName}:</span>
                            <strong>{count}</strong>
                          </div>
                        );
                      })}
                    </div>

                    {/* Bonuses first */}
                    {abs.bonusRecipients.length > 0 && (
                      <div style={{
                        marginTop: '6px',
                        padding: '6px 8px',
                        background: 'linear-gradient(rgba(255,255,255,.4),rgba(255,255,255,0)), #ecfdf5',
                        border: '1px solid #10b981',
                        borderRadius: '6px',
                        fontSize: '13px'
                      }}>
                        <div style={{ fontWeight: 700, color: '#064e3b', marginBottom: '2px' }}>
                          Bonuses awarded:
                        </div>
                        {abs.bonusRecipients.map((r, i) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>{r.playerName}</span>
                            <strong>${r.amount}</strong>
                            <span style={{ fontSize: '10px', color: '#047857' }}>({r.label})</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {isCurrent && (() => {
                      const currentResolver = pendingStockResolution.currentResolvingPlayerId;
                      const isMyResolutionTurn = currentResolver != null && String(currentResolver) === String(myPlayerId);
                      if (!isMyResolutionTurn) {
                        return (
                          <div style={{ marginTop: '8px', fontSize: '13px', color: '#5c4a30', fontStyle: 'italic', textAlign: 'center' }}>
                            Waiting for the current player to resolve their shares in this hotel…
                          </div>
                        );
                      }
                      const canSell = currentShares > 0;
                      const canTrade = currentShares >= 2 && survivorBank > 0;
                      return (
                        <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {/* Sell */}
                          <button
                            onClick={sellOneShareOfAbsorbed}
                            disabled={!canSell}
                            style={{
                              background: canSell ? 'linear-gradient(135deg, #4ade80, #15803d)' : 'linear-gradient(#e5e5e5,#d4d4d4)',
                              color: canSell ? 'white' : '#999',
                              border: canSell ? '2px solid #14532d' : '2px solid #bbb',
                              padding: '9px 12px',
                              borderRadius: '7px',
                              cursor: canSell ? 'pointer' : 'not-allowed',
                              fontWeight: 700,
                              textShadow: canSell ? '0 1px 2px rgba(0,0,0,.4)' : 'none',
                              boxShadow: canSell ? 'inset 0 1px 0 rgba(255,255,255,.35), 0 3px 8px rgba(0,0,0,.25)' : 'none'
                            }}
                          >
                            Sell 1 share (+${abs.price})
                          </button>

                          {/* Trade — split visual: left half is the hotel coming off, right half is what you trade into */}
                          {(() => {
                            const fromGrad = HOTEL_GRADIENTS[abs.hotel];
                            const toGrad = HOTEL_GRADIENTS[pendingStockResolution.survivor];
                            return (
                              <button
                                onClick={tradeTwoForOne}
                                disabled={!canTrade}
                                style={{
                                  position: 'relative',
                                  background: canTrade ? undefined : 'linear-gradient(#e5e5e5,#d4d4d4)',
                                  color: 'white',
                                  border: canTrade ? '2px solid #2b2218' : '2px solid #bbb',
                                  padding: '9px 12px',
                                  borderRadius: '7px',
                                  cursor: canTrade ? 'pointer' : 'not-allowed',
                                  fontWeight: 700,
                                  textShadow: '0 1px 3px rgba(0,0,0,.7)',
                                  boxShadow: canTrade ? 'inset 0 1px 0 rgba(255,255,255,.35), 0 3px 8px rgba(0,0,0,.25)' : 'none',
                                  overflow: 'hidden'
                                }}
                              >
                                {canTrade && (
                                  <>
                                    <span style={{ position: 'absolute', top: 0, left: 0, bottom: 0, width: '50%', background: fromGrad }} />
                                    <span style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: '50%', background: toGrad }} />
                                    {/* soft center seam so the two halves blend rather than hard-edge */}
                                    <span style={{ position: 'absolute', top: 0, bottom: 0, left: '50%', width: '28px', transform: 'translateX(-50%)', background: 'linear-gradient(90deg, rgba(0,0,0,.18), rgba(0,0,0,0) 40%, rgba(0,0,0,0) 60%, rgba(0,0,0,.18))' }} />
                                  </>
                                )}
                                <span style={{ position: 'relative', color: canTrade ? 'white' : '#999', textShadow: canTrade ? '0 1px 3px rgba(0,0,0,.7)' : 'none' }}>
                                  Trade 2 {abs.hotel} → 1 {pendingStockResolution.survivor}
                                  <div style={{ fontSize: '10px', opacity: 0.95, fontWeight: 400 }}>({survivorBank} available in bank)</div>
                                </span>
                              </button>
                            );
                          })()}

                          {/* You have # shares */}
                          <div style={{ textAlign: 'center', fontSize: '15px', color: '#2b2218', fontWeight: 600, padding: '2px 0' }}>
                            You have <strong style={{ fontSize: '18px' }}>{currentShares}</strong> {abs.hotel} share{currentShares === 1 ? '' : 's'}
                          </div>

                          {/* Done */}
                          <button
                            onClick={finishCurrentAbsorbedHotel}
                            style={{
                              background: 'linear-gradient(135deg, #ef4444, #991b1b)',
                              color: 'white',
                              border: '2px solid #7f1d1d',
                              padding: '11px 12px',
                              borderRadius: '7px',
                              cursor: 'pointer',
                              fontWeight: 800,
                              fontSize: '15px',
                              letterSpacing: '0.5px',
                              textShadow: '0 1px 2px rgba(0,0,0,.45)',
                              boxShadow: 'inset 0 1px 0 rgba(255,255,255,.3), 0 4px 10px rgba(153,27,27,.4)'
                            }}
                          >
                            Done with Stock
                          </button>
                        </div>
                      );
                    })()}
                    </div>
                  </div>
                );
              })()}

              {pendingStockResolution.actionLog && pendingStockResolution.actionLog.length > 0 && (
                <div style={{ marginTop: '8px', fontSize: '14px', background: '#fefce8', padding: '4px 6px', borderRadius: '3px', maxHeight: '180px', overflowY: 'auto', border: '1px solid #fde047' }}>
                  <div style={{ fontWeight: 600, marginBottom: '2px', color: '#3f2a0e' }}>Actions this resolution:</div>
                  {pendingStockResolution.actionLog.map((entry, i) => (
                    <div key={i} style={{ color: '#1f2937' }}>
                      {entry.playerName}: {entry.action} {entry.hotel ? `(${entry.hotel})` : ''}
                    </div>
                  ))}
                </div>
              )}

              {/* Show current/next resolver */}
              {(() => {
                const currId = pendingStockResolution.currentResolvingPlayerId;
                let currName = '';
                if (currId) {
                  const gp = (gamePlayersRef.current || gamePlayers || []).find((p: any) => String(p.playerId || p.id) === String(currId));
                  currName = gp ? (gp.name || (String(currId) === String(myPlayerId) ? (playerName || 'You') : 'Player')) : (String(currId) === String(myPlayerId) ? (playerName || 'You') : 'Player');
                }
                return currName ? (
                  <div style={{ fontSize: '13px', color: '#1f2937', marginTop: '4px', fontWeight: 600 }}>
                    Now deciding: <strong>{currName}</strong>
                  </div>
                ) : null;
              })()}
              <div style={{ fontSize: '12px', color: '#374151', marginTop: '6px' }}>
                Survivor: <strong>{pendingStockResolution.survivor}</strong> &nbsp;•&nbsp; 
                Resolving {pendingStockResolution.currentIndex + 1} of {pendingStockResolution.absorbed.length}
              </div>
            </div>
          ) : pendingMerger ? (
            pendingMerger.chooseAbsorbedOrder ? (
              <div className="founding-panel merger-panel">
                <h3>Equal-sized absorbed chains — choose order</h3>
                <p style={{ fontSize: '13px', margin: '4px 0 8px' }}>
                  {(pendingMerger.absorbedOrderPicked && pendingMerger.absorbedOrderPicked.length > 0)
                    ? `Order so far: ${pendingMerger.absorbedOrderPicked.map(g => g.hotel).join(' → ')} → ? — pick which comes off next:`
                    : 'Choose which comes off first (affects stock resolution/trading order for this hotel):'}
                </p>
                <div className="hotel-choices vertical">
                  {pendingMerger.chooseAbsorbedOrder.map((g, idx) => (
                    <button
                      key={idx}
                      className="hotel-choice"
                      data-chain={g.hotel}
                      style={{ backgroundColor: HOTEL_COLORS[g.hotel] }}
                      onClick={() => resolveAbsorbedOrderChoice(idx)}
                    >
                      {g.hotel} ({g.size} tiles)
                    </button>
                  ))}
                </div>
                <button onClick={cancelMerger} className="cancel" style={{ marginTop: '8px' }}>Cancel Merger</button>
              </div>
            ) : (
              <div className="founding-panel merger-panel">
                <h3>Merger!</h3>
                <p style={{ fontSize: '13px', margin: '4px 0 8px' }}>
                  Choose which hotel survives (must be one of the largest):
                </p>
                <div className="hotel-choices vertical">
                  {(() => {
                    const touchedSizes = pendingMerger.touchedSizes || {};
                    const maxSize = Math.max(0, ...Object.values(touchedSizes));
                    const options = Object.keys(touchedSizes)
                      .filter(h => touchedSizes[h] === maxSize)
                      .sort((a, b) => HOTEL_CHOICE_ORDER.indexOf(a) - HOTEL_CHOICE_ORDER.indexOf(b));
                    return options.map(hotel => (
                      <button
                        key={hotel}
                        className="hotel-choice"
                        data-chain={hotel}
                        style={{ backgroundColor: HOTEL_COLORS[hotel] }}
                        onClick={() => setConfirmSurvivor(hotel)}
                      >
                        {hotel} ({touchedSizes[hotel]} tiles)
                      </button>
                    ));
                  })()}
                </div>

              {/* Verification window for choosing survivor (grow to twice size) */}
              {confirmSurvivor && (
                <div style={{
                  marginTop: '12px',
                  marginBottom: '8px',
                  background: '#fefce8',
                  border: '2px solid #854d0e',
                  borderRadius: '6px',
                  padding: '10px',
                  textAlign: 'center'
                }}>
                  <div style={{ fontWeight: 700, marginBottom: '6px', fontSize: '14px', color: '#713f12' }}>
                    Are you sure you want to keep {confirmSurvivor} Hotel and make it grow to twice its size?
                  </div>
                  <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
                    <button
                      onClick={() => {
                        const h = confirmSurvivor;
                        setConfirmSurvivor(null);
                        resolveMerger(h);
                      }}
                      style={{ background: '#166534', color: 'white', padding: '6px 14px', borderRadius: '4px', fontWeight: 600, border: 'none', cursor: 'pointer' }}
                    >
                      Yes, keep {confirmSurvivor}
                    </button>
                    <button
                      onClick={() => setConfirmSurvivor(null)}
                      style={{ background: '#e5e7eb', padding: '6px 14px', borderRadius: '4px', fontWeight: 600, border: '1px solid #9ca3af', cursor: 'pointer' }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Show player's stock position in the hotels involved in this merger (first step toward proper Sell/Trade handling) */}
              <div style={{ marginTop: '12px', fontSize: '12px', background: '#fffbeb', padding: '8px', borderRadius: '4px', border: '1px solid #f0d68a' }}>
                <div style={{ fontWeight: 600, marginBottom: '4px' }}>Your shares in this merger:</div>
                {pendingMerger.involvedHotels.map(h => {
                  const shares = playerShares[h] ?? 0;
                  return (
                    <div key={h} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{h}:</span>
                      <span><strong>{shares}</strong> shares</span>
                    </div>
                  );
                })}
                <div style={{ fontSize: '11px', color: '#666', marginTop: '4px' }}>
                  (Real Sell / Trade / Keep decisions coming in the next step)
                </div>
              </div>

              <button onClick={cancelMerger} className="cancel" style={{ marginTop: '8px' }}>Cancel Merger</button>
            </div>
          )
        ) : pendingFounding ? (
              <div className="founding-panel">
                {getAvailableHotelsToFound(activeChains).length === 0 ? (
                  <>
                    <h3>No Chains are available</h3>
                    <p style={{ fontSize: '13px', color: '#555', margin: '4px 0 12px' }}>
                      Every hotel already has two chains going — this tile will be placed as unconnected.
                    </p>
                    <button
                      onClick={() => confirmSkipFounding(false)}
                      style={{
                        padding: '8px 20px',
                        background: '#166534',
                        color: 'white',
                        border: 'none',
                        borderRadius: '5px',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      OK
                    </button>
                  </>
                ) : (
                  <>
                    <h3>Choose Hotel to Found</h3>
                    <div className="hotel-choices vertical">
                      {getAvailableHotelsToFound(activeChains).map(hotel => (
                        <button
                          key={hotel}
                          className="hotel-choice"
                          data-chain={hotel}
                          style={{ backgroundColor: HOTEL_COLORS[hotel] }}
                          onClick={() => foundChain(hotel)}
                        >
                          {hotel}
                        </button>
                      ))}
                    </div>
                    <button onClick={cancelFounding} className="cancel">Cancel</button>
                    <button
                      onClick={() => setShowSkipFoundingConfirm(true)}
                      style={{ marginTop: '8px', padding: '6px 10px', background: '#e5e7eb', border: '1px solid #6b7280', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                    >
                      Place as unconnected (skip founding)
                    </button>
                  </>
                )}
              </div>
          ) : (
            <>
              {/* Available Chains title now rendered inside the sidebar-section window itself */}
              <div className="sidebar-section">
                <h4 style={{ margin: '0 0 8px', textAlign: 'center', fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif', fontSize: '15px', fontWeight: 700, letterSpacing: '0.4px', color: '#2b2218', textShadow: '0 1px 0 rgba(255,255,255,.5)' }}>Available Chains</h4>
                {Object.values(activeChains).reduce((s, n) => s + (n ?? 0), 0) === 0 ? (
                  <div style={{ 
                    display: 'flex', 
                    flexWrap: 'wrap', 
                    gap: '4px', 
                    marginTop: '4px',
                    minHeight: '64px',
                    alignContent: 'flex-start'
                  }}>
                    {HOTEL_CHOICE_ORDER.flatMap(hotel => {
                      const available = 2;
                      return Array.from({ length: available }).map((_, i) => (
                        <div 
                          key={`${hotel}-${i}`} 
                          style={{ 
                            width: 28, 
                            height: 28, 
                            background: HOTEL_GRADIENTS[hotel],
                            color: 'white', 
                            display: 'flex', 
                            alignItems: 'center', 
                            justifyContent: 'center', 
                            fontSize: 14, 
                            fontWeight: 'bold',
                            fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                            border: '2px solid rgba(0,0,0,.4)', 
                            borderRadius: 4,
                            textShadow: '0 1px 2px rgba(0,0,0,.5)',
                            boxShadow: 'inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.15), 0 2px 4px rgba(0,0,0,.35)',
                            position: 'relative',
                            overflow: 'hidden'
                          }}
                        >
                          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '50%', background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0))', pointerEvents: 'none' }} />
                          {hotel[0]}
                        </div>
                      ));
                    })}
                  </div>
                ) : (
                  <div style={{ 
                    display: 'flex', 
                    flexWrap: 'wrap', 
                    gap: '4px', 
                    marginTop: '4px',
                    minHeight: '64px',
                    alignContent: 'flex-start'
                  }}>
                    {HOTEL_CHOICE_ORDER.flatMap(hotel => {
                      const used = activeChains[hotel] ?? 0;
                      const available = 2 - used;
                      return Array.from({ length: available }).map((_, i) => (
                        <div 
                          key={`${hotel}-${i}`} 
                          style={{ 
                            width: 28, 
                            height: 28, 
                            background: HOTEL_GRADIENTS[hotel],
                            color: 'white', 
                            display: 'flex', 
                            alignItems: 'center', 
                            justifyContent: 'center', 
                            fontSize: 14, 
                            fontWeight: 'bold',
                            fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                            border: '2px solid rgba(0,0,0,.4)', 
                            borderRadius: 4,
                            textShadow: '0 1px 2px rgba(0,0,0,.5)',
                            boxShadow: 'inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.15), 0 2px 4px rgba(0,0,0,.35)',
                            position: 'relative',
                            overflow: 'hidden'
                          }}
                        >
                          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '50%', background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0))', pointerEvents: 'none' }} />
                          {hotel[0]}
                        </div>
                      ));
                    })}
                  </div>
                )}
              </div>

              {/* Consistent 12px gap between all sidebar windows */}
              <div style={{ height: '12px' }} />

              {/* Game Log title now rendered inside the game-log-card window itself */}
              <div className="game-log-card" style={{ height: '310px', overflowY: 'hidden', display: 'flex', flexDirection: 'column' }}>
                <h4 style={{ margin: '0 0 6px', textAlign: 'center', flexShrink: 0, fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif', fontSize: '15px', fontWeight: 700, letterSpacing: '0.4px', color: '#2b2218', textShadow: '0 1px 0 rgba(255,255,255,.5)' }}>Game Log</h4>
                <div className="game-log" ref={gameLogRef} style={{ flex: 1, height: 'auto', overflowY: 'auto' }}>
                  {gameLog.length === 0 ? (
                    <div style={{ color: '#888' }}>No actions yet</div>
                  ) : (
                    gameLog.map((entry, idx) => {
                      const isDebug = entry.startsWith('[DEBUG]');
                      const display = isDebug ? entry.slice(7).trimStart() : entry;
                      const isSellBack = display.includes('at half price');
                      const isRed = isDebug || isSellBack;
                      // Render **bold** segments as bold, and split on \n into separate lines.
                      const renderLine = (text: string, lineKey: number) => {
                        const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
                        return (
                          <div key={lineKey} style={{ marginBottom: '2px' }}>
                            {parts.map((part, i) =>
                              part.startsWith('**') && part.endsWith('**')
                                ? <strong key={i}>{part.slice(2, -2)}</strong>
                                : <span key={i}>{part}</span>
                            )}
                          </div>
                        );
                      };
                      const lines = display.split('\n');
                      return (
                        <div
                          key={idx}
                          style={{
                            marginBottom: '4px',
                            color: isRed ? '#b91c1c' : 'inherit'
                          }}
                        >
                          {lines.map((ln, i) => renderLine(ln, i))}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Players at the Table — only shows actual players from the current multiplayer game */}
              <div className="players-table" style={{
                background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0)), #f7f1e3',
                border: '2px solid #8d7b60',
                borderRadius: '8px',
                boxShadow: 'inset 0 2px 0 rgba(255,255,255,.8), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 14px rgba(0,0,0,.28)',
                marginTop: '12px'
              }}>
                <div className="players-table-header" style={{
                  fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif',
                  fontSize: '15px',
                  fontWeight: 700,
                  letterSpacing: '0.4px',
                  color: '#2b2218',
                  textShadow: '0 1px 0 rgba(255,255,255,.5)',
                  textTransform: 'none'
                }}>Players at the Table</div>

                <div className="players-table-visual">
                  {(() => {
                    const displayPlayers = (gamePlayers && gamePlayers.length > 0) ? gamePlayers : (lobbySeats || []).filter((s: any) => s && s.playerId);
                    if (displayPlayers.length > 0) {
                      return displayPlayers.map((seatData: any, idx: number) => {
                        const isMine = seatData.playerId === myPlayerId;
                        const displayName = seatData.name || 'Player';

                        const pid = seatData.playerId;
                        const cur = currentPlayerId;
                        const isCurrent = !!(cur && pid && (pid === cur || String(pid) === String(cur)));
                        const seatIdx = seatData.seat !== undefined ? seatData.seat : idx;

                        const positions: any = {
                          0: { top: '9px', left: '50%', transform: 'translateX(-50%)' },
                          1: { top: '45px', right: '6px' },
                          2: { bottom: '45px', right: '6px' },
                          3: { bottom: '9px', left: '50%', transform: 'translateX(-50%)' },
                          4: { bottom: '45px', left: '6px' },
                          5: { top: '45px', left: '6px' }
                        };
                        const pos = positions[seatIdx] || positions[0];

                        return (
                          <div
                            key={idx}
                            className={`player-seat lobby-seat ${isCurrent ? 'current-turn' : ''}`}
                            style={pos}
                          >
                            {displayName}
                          </div>
                        );
                      });
                    }
                    return null;
                  })()}
                </div>

                <div style={{ fontSize: 10, textAlign: 'center', marginTop: 4, color: '#4b5563' }}>
                  {(() => {
                    const displayPlayers = (gamePlayers && gamePlayers.length > 0) ? gamePlayers : (lobbySeats || []).filter((s: any) => s && s.playerId);
                    return displayPlayers.length > 0 
                      ? `${displayPlayers.length} players in game` 
                      : 'Demo mode';
                  })()}
                </div>
              </div>

              {/* Chat window under Players at the Table — title now rendered inside the bordered window itself */}
              <div style={{
                marginTop: '12px',
                background: 'linear-gradient(rgba(255,255,255,.35),rgba(255,255,255,0)), #f7f1e3',
                border: '2px solid #8d7b60',
                borderRadius: '8px',
                padding: '10px',
                boxShadow: 'inset 0 2px 0 rgba(255,255,255,.8), inset 0 -2px 4px rgba(0,0,0,.08), 0 6px 14px rgba(0,0,0,.28)'
              }}>
                <div style={{ fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif', fontSize: '15px', fontWeight: 700, letterSpacing: '0.4px', color: '#2b2218', textShadow: '0 1px 0 rgba(255,255,255,.5)', textAlign: 'center', marginBottom: '6px' }}>
                  Chat
                </div>
                <div 
                  ref={chatLogRef}
                  style={{ 
                    height: '128px',  /* ~8 lines at ~16px */
                    overflowY: 'auto',
                    background: '#fff',
                    border: '1px solid #c9c4b5',
                    borderRadius: '4px',
                    padding: '4px 6px',
                    fontSize: '12px',
                    lineHeight: '1.35',
                    marginBottom: '4px',
                    boxSizing: 'border-box',
                    color: '#111'
                  }}
                >
                  {chatMessages.length === 0 ? (
                    <div style={{ color: '#888', fontStyle: 'italic' }}>No messages yet</div>
                  ) : (
                    chatMessages.map((c, idx) => (
                      <div key={idx} style={{ marginBottom: '2px', wordBreak: 'break-word' }}>
                        <span style={{ fontWeight: 600 }}>{c.playerName}:</span> {c.message}
                      </div>
                    ))
                  )}
                </div>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => { 
                      if (e.key === 'Enter') { 
                        e.preventDefault(); 
                        sendChat(); 
                      } 
                    }}
                    placeholder="Type message..."
                    style={{ 
                      flex: 1, 
                      fontSize: '12px', 
                      padding: '3px 6px', 
                      border: '1px solid #9ca3af', 
                      borderRadius: '3px',
                      background: '#fff'
                    }}
                  />
                  <button 
                    onClick={sendChat}
                    style={{ 
                      fontSize: '11px', 
                      padding: '3px 8px', 
                      border: '1px solid #4b5563', 
                      borderRadius: '3px',
                      background: '#e5e7eb',
                      cursor: 'pointer'
                    }}
                  >
                    Send
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      </ErrorBoundary>

      {/* Stock Card modal - opened from bottom button. Sized to approx game board width. */}
      {showStockCard && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowStockCard(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '4px solid #222',
              borderRadius: 8,
              padding: 12,
              width: '100%',
              maxWidth: '720px',
              boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src="/card-game.jpg"
              alt="Stock Card"
              style={{ width: '100%', height: 'auto', display: 'block', border: '2px solid #222', borderRadius: 4 }}
            />
            <button
              onClick={() => setShowStockCard(false)}
              style={{
                marginTop: 10,
                width: '100%',
                padding: '10px 12px',
                background: '#166534',
                color: 'white',
                border: 'none',
                borderRadius: 4,
                fontWeight: 700,
                fontSize: 15
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Rules modal - opened from the Rules button. Same pattern as the Stock Card modal. */}
      {showRules && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowRules(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '4px solid #222',
              borderRadius: 8,
              padding: 12,
              width: '100%',
              maxWidth: '1440px',
              maxHeight: '94vh',
              overflow: 'auto',
              boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src="/rules.jpg"
              alt="Rules"
              style={{ width: '100%', height: 'auto', display: 'block', border: '2px solid #222', borderRadius: 4 }}
            />
            <button
              onClick={() => setShowRules(false)}
              style={{
                marginTop: 10,
                width: '100%',
                padding: '10px 12px',
                background: '#166534',
                color: 'white',
                border: 'none',
                borderRadius: 4,
                fontWeight: 700,
                fontSize: 15
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Credits modal - opened from the Credits button. Same pattern as the Rules modal. */}
      {showCredits && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowCredits(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '4px solid #222',
              borderRadius: 8,
              padding: 12,
              width: '100%',
              maxWidth: '900px',
              maxHeight: '94vh',
              overflow: 'auto',
              boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src="/credits.png"
              alt="Credits"
              style={{ width: '100%', height: 'auto', display: 'block', border: '2px solid #222', borderRadius: 4 }}
            />
            <button
              onClick={() => setShowCredits(false)}
              style={{
                marginTop: 10,
                width: '100%',
                padding: '10px 12px',
                background: '#166534',
                color: 'white',
                border: 'none',
                borderRadius: 4,
                fontWeight: 700,
                fontSize: 15
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Debug menu (Ctrl+D) — host tool, password-gated. Blind cash/share editing + board paint. */}
      {showDebugMenu && (
        <div style={{
          position: 'fixed', top: 12, right: 12, zIndex: 5000,
          width: 300, maxHeight: '90vh', overflow: 'auto',
          background: '#1f2937', color: '#e5e7eb',
          border: '2px solid #4b5563', borderRadius: 10, padding: 14,
          boxShadow: '0 10px 30px rgba(0,0,0,0.6)', fontSize: 13,
          fontFamily: 'system-ui, sans-serif'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: 15 }}>Debug Menu</strong>
            <button onClick={() => setShowDebugMenu(false)} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer', fontSize: 18 }}>×</button>
          </div>

          {!debugUnlocked ? (
            <div>
              <div style={{ marginBottom: 6, color: '#9ca3af' }}>Enter host password to unlock:</div>
              <input
                type="password"
                value={debugPassword}
                onChange={e => setDebugPassword(e.target.value)}
                placeholder="password"
                style={{ width: '100%', padding: 6, borderRadius: 4, border: '1px solid #4b5563', background: '#111827', color: 'white', boxSizing: 'border-box' }}
              />
              <button
                onClick={() => {
                  if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'debugUnlock', password: debugPassword }));
                  }
                }}
                style={{ marginTop: 8, width: '100%', padding: 8, background: '#2563eb', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
              >
                Unlock
              </button>
            </div>
          ) : (
            <div>
              {/* Board paint toggle */}
              <div style={{ marginBottom: 12, padding: 8, background: '#111827', borderRadius: 6 }}>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>Board Paint {debugPaintMode ? '(ON)' : ''}</div>
                <button
                  onClick={() => setDebugPaintMode(v => !v)}
                  style={{ width: '100%', padding: 7, background: debugPaintMode ? '#dc2626' : '#374151', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
                >
                  {debugPaintMode ? 'Turn Paint OFF' : 'Turn Paint ON'}
                </button>
                {debugPaintMode && (
                  <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
                    Click empty squares to drop a wildcard tile; click a painted tile to erase it. No game logic runs — for staging test scenarios.
                  </div>
                )}
              </div>

              {/* Per-player blind editors */}
              <div style={{ fontWeight: 700, marginBottom: 6 }}>Adjust Players (blind)</div>
              {(gamePlayers || []).map((p: any) => (
                <div key={p.playerId} style={{ marginBottom: 10, padding: 8, background: '#111827', borderRadius: 6 }}>
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>{p.name}</div>

                  {/* Cash +/- $100 (blind) */}
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ width: 40, color: '#9ca3af' }}>Cash</span>
                    <button
                      onClick={() => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'debugAdjustCash', password: debugPassword, targetId: p.playerId, delta: -100 }))}
                      style={{ flex: 1, padding: 6, background: '#7f1d1d', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
                    >−$100</button>
                    <button
                      onClick={() => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'debugAdjustCash', password: debugPassword, targetId: p.playerId, delta: 100 }))}
                      style={{ flex: 1, padding: 6, background: '#166534', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
                    >+$100</button>
                  </div>

                  {/* Shares +/-1 per hotel (blind) */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 4, alignItems: 'center' }}>
                    {HOTEL_CHOICE_ORDER.map(hotel => (
                      <Fragment key={hotel}>
                        <span style={{ fontSize: 11, color: HOTEL_COLORS[hotel], fontWeight: 700 }}>{hotel}</span>
                        <button
                          onClick={() => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'debugAdjustShares', password: debugPassword, targetId: p.playerId, hotel, delta: -1 }))}
                          style={{ padding: '2px 8px', background: '#7f1d1d', color: 'white', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 700 }}
                        >−1</button>
                        <button
                          onClick={() => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'debugAdjustShares', password: debugPassword, targetId: p.playerId, hotel, delta: 1 }))}
                          style={{ padding: '2px 8px', background: '#166534', color: 'white', border: 'none', borderRadius: 3, cursor: 'pointer', fontWeight: 700 }}
                        >+1</button>
                      </Fragment>
                    ))}
                  </div>
                </div>
              ))}
              <div style={{ fontSize: 10, color: '#6b7280', marginTop: 4 }}>
                Cash & shares are blind — no amounts shown. Bank stays consistent automatically.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Records leaderboard modal */}
      {showRecords && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowRecords(false)}
        >
          <div
            style={{
              background: 'linear-gradient(rgba(255,255,255,.5),rgba(255,255,255,0)), #fbf3e0',
              border: '5px solid #5c4a30',
              borderRadius: 14,
              padding: 22,
              width: '100%',
              maxWidth: 520,
              maxHeight: '90vh',
              overflow: 'auto',
              boxShadow: '0 15px 40px rgba(0,0,0,0.55)',
              fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 26, fontWeight: 900, textAlign: 'center', color: '#2b2218', marginBottom: 16 }}>
              Records
            </div>
            {(() => {
              const rows = Object.entries(gameRecords)
                .map(([name, rec]: [string, any]) => {
                  const wins = rec.wins || 0, second = rec.second || 0, third = rec.third || 0;
                  const points = wins * 5 + second * 3 + third * 1;
                  const gamesPlayed = rec.gamesPlayed || 0;
                  return { name, points, wins, second, third, gamesPlayed };
                })
                .sort((a, b) => b.points - a.points || b.wins - a.wins || b.second - a.second);

              if (rows.length === 0) {
                return <div style={{ textAlign: 'center', color: '#666', padding: '20px 0' }}>No games recorded yet.</div>;
              }

              const cell: React.CSSProperties = { padding: '8px 10px', textAlign: 'center' };
              const headCell: React.CSSProperties = { ...cell, fontWeight: 800, color: '#5c4a30', borderBottom: '2px solid #5c4a30' };
              return (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 15 }}>
                  <thead>
                    <tr>
                      <th style={{ ...headCell, textAlign: 'left' }}>Name</th>
                      <th style={headCell}>Points</th>
                      <th style={headCell}>1st</th>
                      <th style={headCell}>2nd</th>
                      <th style={headCell}>3rd</th>
                      <th style={headCell}>Games</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={r.name} style={{ background: i % 2 === 0 ? 'rgba(255,255,255,.45)' : 'transparent' }}>
                        <td style={{ ...cell, textAlign: 'left', fontWeight: 700, color: '#2b2218' }}>
                          {i === 0 ? '👑 ' : `${i + 1}. `}{r.name}
                        </td>
                        <td style={{ ...cell, fontWeight: 800, color: '#7a5a1a' }}>{r.points}</td>
                        <td style={cell}>{r.wins}</td>
                        <td style={cell}>{r.second}</td>
                        <td style={cell}>{r.third}</td>
                        <td style={{ ...cell, color: '#6b6151' }}>{r.gamesPlayed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            })()}
            <div style={{ fontSize: 11, color: '#8a7a5a', textAlign: 'center', marginTop: 12 }}>
              Points: 5 for 1st, 3 for 2nd, 1 for 3rd.
            </div>
            <button
              onClick={() => setShowRecords(false)}
              style={{
                marginTop: 14,
                width: '100%',
                padding: '10px 12px',
                background: '#166534',
                color: 'white',
                border: 'none',
                borderRadius: 6,
                fontWeight: 700,
                fontSize: 15,
                cursor: 'pointer'
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* F5 Refresh Warning Modal */}
      {showRefreshWarning && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.8)',
            zIndex: 4000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
          onClick={() => setShowRefreshWarning(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '6px solid #b91c1c',
              borderRadius: 12,
              padding: 24,
              maxWidth: '420px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
              fontFamily: 'system-ui, -apple-system, sans-serif'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 28, fontWeight: 900, color: '#b91c1c', marginBottom: 12, letterSpacing: 1 }}>
              THIS WILL END THE GAME!
            </div>
            <div style={{ fontSize: 15, color: '#333', marginBottom: 20, lineHeight: 1.4 }}>
              Refreshing the page will disconnect you from the game and may disrupt the current session for all players.
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={() => window.location.reload()}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#b91c1c',
                  color: 'white',
                  border: 'none',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Continue (refresh)
              </button>
              <button
                onClick={() => setShowRefreshWarning(false)}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#e5e7eb',
                  color: '#333',
                  border: '2px solid #222',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showBackWarning && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.8)',
            zIndex: 4000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
          onClick={() => setShowBackWarning(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '6px solid #b91c1c',
              borderRadius: 12,
              padding: 24,
              maxWidth: '420px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
              fontFamily: 'system-ui, -apple-system, sans-serif'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 28, fontWeight: 900, color: '#b91c1c', marginBottom: 12, letterSpacing: 1 }}>
              LEAVE THE GAME?
            </div>
            <div style={{ fontSize: 15, color: '#333', marginBottom: 20, lineHeight: 1.4 }}>
              Going back will take you away from the game and may disrupt the current session for all players.
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={() => {
                  allowLeaveRef.current = true;
                  setShowBackWarning(false);
                  window.history.back();
                }}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#b91c1c',
                  color: 'white',
                  border: 'none',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Leave anyway
              </button>
              <button
                onClick={() => setShowBackWarning(false)}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#e5e7eb',
                  color: '#333',
                  border: '2px solid #222',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Stay
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Out-of-sync? Reconnect modal (triggered by the 'r' hotkey) */}
      {showResyncModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 4000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
          onClick={() => setShowResyncModal(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '6px solid #222',
              borderRadius: 12,
              padding: 24,
              maxWidth: '380px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
              fontFamily: 'system-ui, -apple-system, sans-serif'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 22, fontWeight: 900, color: '#222', marginBottom: 12, letterSpacing: 0.5 }}>
              Out of sync?
            </div>
            <div style={{ fontSize: 14, color: resyncStatusText ? '#166534' : '#555', marginBottom: 20, lineHeight: 1.4, fontWeight: resyncStatusText ? 700 : 400, minHeight: 20 }}>
              {resyncStatusText || "If your turn indicator seems stuck, hit reconnect. This won't change anything about the game."}
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={handleReconnectClick}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#166534',
                  color: 'white',
                  border: 'none',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Reconnect
              </button>
              <button
                onClick={() => setShowResyncModal(false)}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  background: '#e5e7eb',
                  color: '#333',
                  border: '2px solid #222',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pretty "End the Game" Confirmation Modal */}
      {showEndGameConfirm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            zIndex: 3500,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20
          }}
          onClick={() => setShowEndGameConfirm(false)}
        >
          <div
            style={{
              background: '#f8f4e8',
              border: '5px solid #222',
              borderRadius: 12,
              padding: 28,
              maxWidth: '480px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 15px 50px rgba(0,0,0,0.5)',
              fontFamily: 'system-ui, -apple-system, sans-serif'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 32, fontWeight: 900, color: '#b91c1c', marginBottom: 16, letterSpacing: 1 }}>
              End the Game?
            </div>
            <div style={{ fontSize: 16, color: '#333', marginBottom: 10, lineHeight: 1.35 }}>
              This will liquidate all Hotels to determine the winner.
            </div>
            {!allChainsSafeOrHaveSafeSibling && (
              <div style={{
                fontSize: 14,
                color: '#7c2d12',
                background: '#fff7ed',
                border: '2px solid #ea580c',
                borderRadius: 8,
                padding: '10px 12px',
                marginBottom: 14,
                lineHeight: 1.4,
                textAlign: 'left'
              }}>
                <strong>The criteria to end the game has not been met.</strong> All chains must be
                safe, or have a safe big brother. Click Proceed to end the game anyway.
              </div>
            )}
            <div style={{ fontSize: 15, color: '#991b1b', fontWeight: 600, marginBottom: 24 }}>
              This action cannot be undone.
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={() => {
                  setShowEndGameConfirm(false);
                  if (isMultiplayerActive && ws && ws.readyState === 1) {
                    ws.send(JSON.stringify({ type: 'endGame' }));
                    setMessage("Ending game — server computing order by smallest total-size hotel first...");
                  } else {
                    startEndGame();
                  }
                }}
                style={{
                  flex: 1,
                  padding: '14px 18px',
                  background: '#b91c1c',
                  color: 'white',
                  border: 'none',
                  borderRadius: 8,
                  fontWeight: 800,
                  fontSize: 16,
                  cursor: 'pointer'
                }}
              >
                Proceed
              </button>
              <button
                onClick={() => setShowEndGameConfirm(false)}
                style={{
                  flex: 1,
                  padding: '14px 18px',
                  background: '#e5e7eb',
                  color: '#222',
                  border: '2px solid #222',
                  borderRadius: 8,
                  fontWeight: 700,
                  fontSize: 16,
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          LARGE END-OF-GAME LIQUIDATION OVERLAY
          (shown when endGameProcess.active)
          ============================================================ */}
      {endGameProcess?.active && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            zIndex: 2000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 920,
              background: '#f8f4e8',
              border: '4px solid #222',
              borderRadius: 12,
              boxShadow: '0 20px 60px rgba(0,0,0,0.5)',
              padding: 28,
              fontFamily: 'system-ui, -apple-system, sans-serif',
            }}
          >
            {!endGameProcess.completed ? (
              // === STEPPER VIEW (one chain/hotel group at a time) ===
              (() => {
                const proc = endGameProcess
                const step = proc.steps[proc.currentIndex]
                const hotel = step.hotel
                const isLastStep = proc.currentIndex >= proc.steps.length - 1

                // Live shareholders for bonus calc (from the working copy)
                const liveShareholders = players.map(p => ({
                  playerName: p.name,
                  count: proc.shares[p.name][hotel] ?? 0,
                }))
                // Use the pre-computed firstPlaceBonus (handles double-chain price summing correctly)
                const bonusRecips = calculateBonusRecipients(liveShareholders, step.firstPlaceBonus)

                return (
                  <>
                    <div style={{ textAlign: 'center', marginBottom: 16 }}>
                      <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 1 }}>GAME END — LIQUIDATION</div>
                      <div style={{ fontSize: 15, color: '#555', marginTop: 4 }}>
                        Chain {proc.currentIndex + 1} of {proc.steps.length} &nbsp;•&nbsp; Starting with smallest
                      </div>
                    </div>

                    {/* Live cash totals (updates after every Continue) */}
                    <div style={{ 
                      background: '#222', 
                      color: '#fff', 
                      padding: '10px 16px', 
                      borderRadius: 8, 
                      marginBottom: 18,
                      display: 'flex',
                      gap: 24,
                      justifyContent: 'center',
                      flexWrap: 'wrap'
                    }}>
                      {players.map(p => (
                        <div key={p.name} style={{ fontSize: 17, fontWeight: 700 }}>
                          {p.name}: <span style={{ color: '#4ade80' }}>${proc.cash[p.name] ?? 0}</span>
                        </div>
                      ))}
                    </div>

                    {/* Current Chain / Hotel header (big & colorful) */}
                    <div style={{
                      background: HOTEL_COLORS[hotel],
                      color: 'white',
                      padding: '14px 20px',
                      borderRadius: 8,
                      textAlign: 'center',
                      marginBottom: 18,
                      border: '3px solid #111',
                    }}>
                      <div style={{ fontSize: 32, fontWeight: 900, letterSpacing: 1 }}>{hotel}</div>
                      <div style={{ fontSize: 18, marginTop: 4, opacity: 0.95 }}>
                        {step.sizes.length === 1 
                          ? `Chain size: ${step.sizes[0]} tiles`
                          : `Chain sizes: ${step.sizes.join(' + ')} tiles`
                        }
                      </div>
                      <div style={{ fontSize: 17, marginTop: 6, opacity: 0.95 }}>
                        {step.sizes.length > 1 && (
                          <>
                            {step.sizes.map((sz) => 
                              `${sz} tiles: $${getPriceForSize(hotel, sz)}/share`
                            ).join(' + ')} = 
                          </>
                        )}
                        <strong>${step.perShareValue} per share total</strong>
                      </div>
                      <div style={{ fontSize: 20, marginTop: 4, fontWeight: 700 }}>
                        Each share pays ${step.perShareValue}
                      </div>
                    </div>

                    {/* Share holdings + payouts for this chain */}
                    <div style={{ marginBottom: 18 }}>
                      <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Share Value Payout</div>
                      {players.map(p => {
                        const owned = proc.shares[p.name][hotel] ?? 0
                        const value = owned * step.perShareValue
                        return (
                          <div key={p.name} style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            padding: '6px 12px',
                            background: owned > 0 ? '#f0e9d8' : '#e5e0d3',
                            borderRadius: 4,
                            marginBottom: 4,
                            fontSize: 16
                          }}>
                            <span><strong>{p.name}</strong> — {owned} shares</span>
                            <span style={{ fontWeight: 700 }}>${value.toLocaleString()}</span>
                          </div>
                        )
                      })}
                    </div>

                    {/* Bonuses for this hotel */}
                    <div style={{ marginBottom: 20 }}>
                      <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Bonuses</div>
                      {bonusRecips.length === 0 && (
                        <div style={{ color: '#666', fontStyle: 'italic' }}>No shares held — no bonuses awarded</div>
                      )}
                      {bonusRecips.map((r, idx) => (
                        <div key={idx} style={{
                          padding: '6px 12px',
                          background: idx === 0 ? '#fef3c7' : '#e0e7ff',
                          border: '1px solid #b45309',
                          borderRadius: 4,
                          marginBottom: 4,
                          fontSize: 16,
                          display: 'flex',
                          justifyContent: 'space-between'
                        }}>
                          <span>
                            <strong>{r.label}</strong> — {r.playerName}
                          </span>
                          <strong>+${r.amount.toLocaleString()}</strong>
                        </div>
                      ))}
                    </div>

                    {/* Big action button */}
                    <button
                      onClick={advanceEndGame}
                      style={{
                        width: '100%',
                        padding: '16px 24px',
                        fontSize: 20,
                        fontWeight: 800,
                        background: '#111',
                        color: 'white',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        marginTop: 8,
                      }}
                    >
                      {isLastStep ? 'FINISH & VIEW FINAL RANKINGS' : `Continue to next: ${proc.steps[proc.currentIndex + 1].hotel}`}
                    </button>

                    <div style={{ textAlign: 'center', marginTop: 12, fontSize: 13, color: '#666' }}>
                      Selling all shares of {hotel} • awarding bonuses • moving to next chain
                    </div>
                  </>
                )
              })()
            ) : (
              // === FINAL RANKINGS VIEW ===
              (() => {
                const proc = endGameProcess
                // Build sorted list from the live cash
                const ranked = [...players]
                  .map(p => ({ name: p.name, cash: proc.cash[p.name] ?? 0 }))
                  .sort((a, b) => b.cash - a.cash)

                return (
                  <>
                    <div style={{ textAlign: 'center', marginBottom: 20 }}>
                      <div style={{ fontSize: 28, fontWeight: 900, letterSpacing: 2 }}>FINAL RANKINGS</div>
                      <div style={{ fontSize: 15, color: '#555', marginTop: 4 }}>Game Complete — All chains liquidated</div>
                    </div>

                    <div style={{ 
                      background: '#222', 
                      color: '#fff', 
                      borderRadius: 10, 
                      padding: 8,
                      marginBottom: 20 
                    }}>
                      {ranked.map((r, idx) => {
                        const place = idx + 1
                        const medal = place === 1 ? '🥇' : place === 2 ? '🥈' : place === 3 ? '🥉' : `${place}.`
                        return (
                          <div key={r.name} style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '12px 18px',
                            fontSize: 20,
                            fontWeight: 700,
                            borderBottom: idx < ranked.length - 1 ? '1px solid #444' : 'none',
                          }}>
                            <span>{medal} {r.name}</span>
                            <span style={{ color: '#4ade80' }}>${r.cash.toLocaleString()}</span>
                          </div>
                        )
                      })}
                    </div>

                    <button
                      onClick={closeEndGame}
                      style={{
                        width: '100%',
                        padding: '18px 24px',
                        fontSize: 22,
                        fontWeight: 800,
                        background: '#166534',
                        color: 'white',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                      }}
                    >
                      PLAY AGAIN (NEW GAME)
                    </button>
                  </>
                )
              })()
            )}
          </div>
        </div>
      )}

      {/* ============================================================
          SERVER-DRIVEN END-OF-GAME OVERLAY (chain-by-chain smallest first,
          shows real players + cash + stock + 1st/2nd bonuses + stock value payouts)
          ============================================================ */}
      {cashReviewData && !endGameData && (() => {
        const players = cashReviewData.players || [];
        const cash = cashReviewData.playerCash || {};
        const confirmed = new Set(cashReviewData.confirmedPlayerIds || []);
        const ranked = [...players]
          .map((p: any) => ({ ...p, cash: cash[p.playerId] ?? 0 }))
          .sort((a: any, b: any) => b.cash - a.cash);
        const iConfirmed = confirmed.has(myPlayerId);
        return (
          <div style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 3200,
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20
          }}>
            <div style={{
              background: '#f8f4e8', border: '6px solid #222', borderRadius: 14, padding: 26,
              width: '100%', maxWidth: 460, maxHeight: '92vh', overflow: 'auto',
              boxShadow: '0 20px 60px rgba(0,0,0,0.6)', fontFamily: 'Cambria, Georgia, "Palatino Linotype", serif'
            }}>
              <div style={{ fontSize: 26, fontWeight: 900, textAlign: 'center', color: '#2b2218', marginBottom: 4 }}>
                Final Cash
              </div>
              <div style={{ fontSize: 13, textAlign: 'center', color: '#666', marginBottom: 18 }}>
                Cash on hand before stock liquidation. All players must OK to continue.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
                {ranked.map((p: any, i: number) => (
                  <div key={i} style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '10px 16px', borderRadius: 8,
                    background: confirmed.has(p.playerId) ? '#dcfce7' : '#ffffff',
                    border: `2px solid ${confirmed.has(p.playerId) ? '#16a34a' : '#c9c4b5'}`,
                    fontSize: 18, fontWeight: 700, color: '#2b2218'
                  }}>
                    <span>{confirmed.has(p.playerId) ? '✓ ' : ''}{p.name}</span>
                    <span>${p.cash.toLocaleString()}</span>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 12, textAlign: 'center', color: '#666', marginBottom: 12 }}>
                {confirmed.size} / {players.length} ready
              </div>
              <button
                onClick={() => {
                  if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'confirmCashReview' }));
                  }
                }}
                disabled={iConfirmed}
                style={{
                  width: '100%', padding: '13px', fontSize: 17, fontWeight: 800,
                  background: iConfirmed ? '#9ca3af' : 'linear-gradient(135deg, #22c55e, #15803d)',
                  color: 'white', border: 'none', borderRadius: 8,
                  cursor: iConfirmed ? 'default' : 'pointer',
                  boxShadow: iConfirmed ? 'none' : '0 4px 12px rgba(21,128,61,0.45)'
                }}
              >
                {iConfirmed ? 'Waiting for other players…' : 'OK — Continue to Liquidation'}
              </button>
            </div>
          </div>
        );
      })()}

      {endGameData && (() => {
        const isFinal = endGameData.completed || (endGameData.steps || []).length === 0;
        return (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: isFinal ? 'rgba(0,0,0,0.55)' : 'transparent',
            zIndex: 2100,
            display: 'flex',
            alignItems: isFinal ? 'center' : 'flex-start',
            justifyContent: isFinal ? 'center' : 'flex-start',
            padding: 16
          }}
        >
          <div style={isFinal ? {
            background: '#f8f4e8',
            border: '6px solid #222',
            borderRadius: 12,
            width: '100%',
            maxWidth: 720,
            maxHeight: '94vh',
            overflow: 'auto',
            padding: 24,
            boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
            marginTop: 20
          } : {
            background: '#f8f4e8',
            border: '6px solid #222',
            borderRadius: 12,
            position: 'fixed',
            right: 50,
            top: 30,
            width: '100%',
            maxWidth: 630,
            maxHeight: '94vh',
            overflow: 'auto',
            padding: 20,
            boxShadow: '0 20px 60px rgba(0,0,0,0.6)'
          }}>
            <div style={{ textAlign: 'center', marginBottom: 8 }}>
              <div style={{ fontSize: 24, fontWeight: 900, letterSpacing: 1 }}>{(endGameData.completed || (endGameData.steps||[]).length === 0) ? 'LIQUIDATION COMPLETE' : 'STOCK LIQUIDATION (smallest to largest — all players must OK to advance)'}</div>
              <div style={{ fontSize: 13, color: '#555' }}>{(endGameData.completed || (endGameData.steps||[]).length === 0) ? 'All hotels processed. Grand totals and medals below.' : 'Server waits for every seated player to confirm each hotel before moving to next.'}</div>
            </div>

            {(() => {
              const steps = endGameData.steps || [];
              if (steps.length === 0) {
                // Graceful: if triggered with no chains (or after all), show final immediately
                const ranked = [...(endGameData.players || [])]
                  .map(p => ({ ...p, cash: endGameData.finalCash?.[p.playerId] || endGameData.playerCash?.[p.playerId] || 0 }))
                  .sort((a, b) => b.cash - a.cash);
                return (
                  <>
                    <div style={{ textAlign: 'center', marginBottom: 10, fontSize: 14, color: '#777' }}>No (more) chains to liquidate.</div>
                    {renderFinalRankings(ranked)}
                  </>
                );
              }
              const idx = Math.max(0, Math.min(endGameData.currentStepIndex || 0, steps.length - 1));
              const step = steps[idx] || steps[0];
              const isCompleted = !!endGameData.completed || idx >= steps.length;
              const procs = endGameData.players || [];
              const confirmed = endGameData.confirmedPlayerIds || [];
              const allSeated = (endGameData.players || []).length;
              const waiting = allSeated - confirmed.length;

              if (isCompleted) {
                // Final rankings
                const ranked = [...(endGameData.players || [])]
                  .map(p => ({ ...p, cash: endGameData.finalCash?.[p.playerId] || endGameData.playerCash?.[p.playerId] || 0 }))
                  .sort((a, b) => b.cash - a.cash);
                return renderFinalRankings(ranked);
              }

              // Active step for current hotel (summed if multi-chain)
              const totalP = step.totalPerShareValue || step.price || 0;
              const bonusPool = step.firstPlaceBonus || (totalP * 10);

              // Pre cash per player (from broadcast at start of this step)
              const preCash = {};
              procs.forEach(p => {
                const pid = p.playerId;
                preCash[pid] = (endGameData.playerCash || {})[pid] || 0;
              });

              // Compute post for red bar (pre + this step's bonus + sell)
              const postCash = {};
              procs.forEach(p => {
                const pid = p.playerId;
                const snap = (step.allPlayerShares || []).find(s => (s.playerId || s.id) === pid) || {};
                const stock = snap.count || 0;
                const sell = stock * totalP;
                let bon = 0;
                (step.bonusRecipients || []).forEach(r => {
                  if ((r.playerId || r.id) === pid) bon += (r.amount || 0);
                });
                postCash[pid] = preCash[pid] + bon + sell;
              });

              return (
                <div style={{
                  background: 'rgba(248, 244, 232, 0.92)',
                  border: '5px solid #222',
                  borderRadius: 16,
                  overflow: 'hidden',
                  boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
                }}>
                  {/* Green header with stock color */}
                  <div style={{
                    background: HOTEL_COLORS[step.hotel] || '#16a34a',
                    color: 'white',
                    fontWeight: 900,
                    fontSize: 18,
                    padding: '8px 12px',
                    textAlign: 'center',
                    letterSpacing: 1
                  }}>
                    {step.hotel}
                  </div>

                  {/* Tiles and Value per sketch */}
                  <div style={{ padding: '8px 14px', background: '#fff', fontSize: 16, textAlign: 'center', borderBottom: '1px solid #ccc' }}>
                    TILES IN CHAIN : {step.sizes && step.sizes.length > 1 ? step.sizes.join(' & ') : (step.sizes ? step.sizes[0] : (step.size || '?'))}
                    <span style={{ marginLeft: 16, fontWeight: 700 }}>VALUE : ${totalP}</span>
                  </div>

                  {/* 3-col table per sketch (scaled ~1.5x for larger window) */}
                  <div style={{ padding: '8px 12px', fontSize: 14, borderTop: '1px solid #ccc', borderBottom: '1px solid #ccc' }}>
                    <div style={{ display: 'flex', fontWeight: 700, marginBottom: 4, fontSize: 13, borderBottom: '1px solid #ddd', paddingBottom: 2 }}>
                      <div style={{ flex: 2 }}>STOCK TOTALS</div>
                      <div style={{ flex: 1, textAlign: 'center' }}>BONUS</div>
                      <div style={{ flex: 2, textAlign: 'right' }}>TOTAL FROM SHARES</div>
                    </div>
                    {procs.map((p, i) => {
                      const pid = p.playerId;
                      const snap = (step.allPlayerShares || []).find(s => (s.playerId || s.id) === pid) || {};
                      const stock = snap.count || 0;
                      const fromShares = stock * totalP;
                      let bon = 0;
                      let bonusNote = '';
                      (step.bonusRecipients || []).forEach(r => {
                        if ((r.playerId || r.id) === pid) {
                          bon += (r.amount || 0);
                          if (r.label && r.label.includes('1st+2nd')) bonusNote = ' (1st+2nd)';
                        }
                      });
                      const displayName = p.name || p.playerName || `Player ${i+1}`;
                      return (
                        <div key={i} style={{ display: 'flex', marginBottom: 3, fontSize: 15 }}>
                          <div style={{ flex: 2 }}>{displayName} : {stock}</div>
                          <div style={{ flex: 1, textAlign: 'center' }}>${bon}${bonusNote}</div>
                          <div style={{ flex: 2, textAlign: 'right' }}>${fromShares.toLocaleString()}</div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Grey area with total cash for each player after this liquidation (shares sold + bonus added to cash) */}
                  <div style={{
                    background: '#6b7280',
                    color: 'white',
                    fontWeight: 700,
                    padding: '8px 12px',
                    fontSize: 15,
                    display: 'flex',
                    justifyContent: 'space-around',
                    flexWrap: 'wrap',
                    gap: 4
                  }}>
                    {procs.map((p, i) => {
                      const pid = p.playerId;
                      const displayName = p.name || p.playerName || `Player ${i+1}`;
                      return <span key={i}>{displayName} : ${postCash[pid].toLocaleString()}</span>;
                    })}
                  </div>

                  <button
                    onClick={() => {
                      if (ws && ws.readyState === 1) {
                        ws.send(JSON.stringify({ type: 'confirmEndGameStep', stepIndex: idx }));
                      }
                    }}
                    style={{ width: '100%', padding: '12px 14px', fontSize: 16, fontWeight: 700, background: '#166534', color: 'white', border: 'none', marginTop: 6 }}
                  >
                    OK — Next Stock
                  </button>

                  <div style={{ padding: '6px 10px', fontSize: 12, textAlign: 'center', color: '#444' }}>
                    When all players have finished and hit OK we will go to the next stock.
                  </div>

                  <div style={{ fontSize: 11, color: '#666', padding: '4px 8px', textAlign: 'center' }}>
                    Confirmed: {confirmed.length} / {allSeated || '?'} {waiting > 0 ? `(waiting for ${waiting})` : ''}
                  </div>
                  <div style={{ fontSize: 10, color: '#888', paddingBottom: 6, textAlign: 'center' }}>
                    {confirmed.map((id, i) => {
                      const nm = (procs.find((p) => p.playerId === id) || {}).name || id;
                      return <span key={i} style={{ marginRight: 6 }}>✓ {nm}</span>;
                    })}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
        );
      })()}

      {/* The tile you're currently carrying — follows the cursor until placed or put back */}
      {carriedTile !== null && (
        <div
          ref={carriedTileRef}
          style={{
            position: 'fixed',
            left: carryStartPos.x,
            top: carryStartPos.y,
            transform: 'translate(-50%, -50%) rotate(-6deg)',
            pointerEvents: 'none',
            zIndex: 9999,
            width: 42,
            height: 42,
            background: '#f8f4e8',
            border: '2px solid #222',
            borderRadius: 4,
            boxShadow: '0 8px 20px rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <div style={{
            background: '#222',
            color: 'white',
            width: '88%',
            height: '88%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 13,
            fontWeight: 'bold',
            borderRadius: 2,
            boxShadow: 'inset 0 0 0 1px #111'
          }}>
            {carriedTile.col}{letterToDisplay(carriedTile.letter)}
          </div>
        </div>
      )}
    </div>
  )
}

// Simple one-time sell back panel component
function OneTimeSellBackPanel({ 
  playerShares, 
  sellPrices, 
  onConfirm, 
  onCancel 
}: {
  playerShares: Partial<Record<Hotel, number>>;
  sellPrices: Partial<Record<Hotel, number>>;
  onConfirm: (sales: Partial<Record<Hotel, number>>) => void;
  onCancel: () => void;
}) {
  const [sales, setSales] = useState<Partial<Record<Hotel, number>>>({});

  const ownedHotels = HOTEL_CHOICE_ORDER.filter(h => (playerShares[h] ?? 0) > 0);

  const rawTotalCash = ownedHotels.reduce((sum, h) => {
    const qty = sales[h] ?? 0;
    const halfPrice = Math.floor((sellPrices[h] ?? 0) / 2);
    return sum + qty * halfPrice;
  }, 0);
  // Payout always rounds UP to the nearest $100 (e.g. 3 Tower shares at $150 each = $450 raw -> $500).
  const totalCash = rawTotalCash > 0 ? Math.ceil(rawTotalCash / 100) * 100 : 0;

  const handleChange = (hotel: Hotel, value: number) => {
    const max = playerShares[hotel] ?? 0;
    const qty = Math.max(0, Math.min(value, max));
    setSales(prev => ({ ...prev, [hotel]: qty }));
  };

  const handleConfirm = () => {
    const finalSales: Partial<Record<Hotel, number>> = {};
    Object.entries(sales).forEach(([h, qty]) => {
      if ((qty ?? 0) > 0) finalSales[h as Hotel] = qty;
    });
    if (Object.keys(finalSales).length > 0) {
      onConfirm(finalSales);
    } else {
      onCancel();
    }
  };

  return (
    <div>
      {ownedHotels.length === 0 && (
        <div style={{ color: '#666', marginBottom: '8px' }}>
          You don't own any shares to sell back.
        </div>
      )}

      {ownedHotels.map(hotel => {
        const owned = playerShares[hotel] ?? 0;
        const fullPrice = sellPrices[hotel] ?? 0;
        const halfPrice = Math.floor(fullPrice / 2);
        const current = sales[hotel] ?? 0;

        return (
          <div key={hotel} style={{ 
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center',
            marginBottom: '6px',
            fontSize: '13px'
          }}>
            <div>
              <strong>{hotel}</strong> — ${fullPrice} / 2 = ${halfPrice} each (largest chain)
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <input
                type="number"
                min={0}
                max={owned}
                value={current}
                onChange={(e) => handleChange(hotel, parseInt(e.target.value) || 0)}
                style={{ width: '60px', padding: '2px 4px' }}
              />
              <span style={{ fontSize: '11px', color: '#666' }}>/ {owned}</span>
            </div>
          </div>
        );
      })}

      {ownedHotels.length > 0 && (
        <div style={{ marginTop: '10px', borderTop: '1px solid #d1d5db', paddingTop: '8px' }}>
          <div style={{ fontWeight: 600, marginBottom: '8px' }}>
            Total cash from sell back (half price): <strong>${totalCash}</strong>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button 
              onClick={handleConfirm}
              style={{ 
                flex: 1, 
                padding: '6px', 
                background: '#854d0e', 
                color: 'white', 
                border: 'none', 
                borderRadius: '4px',
                fontWeight: 600
              }}
            >
              Confirm Sell Back
            </button>
            <button 
              onClick={onCancel}
              style={{ 
                flex: 1, 
                padding: '6px', 
                background: '#e5e7eb', 
                border: '1px solid #4b5563', 
                borderRadius: '4px'
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default App
// Build trigger comment - added to allow git pull / git push for fresh build/deploy (user request). Current source BUILD=44. New: 1. Stocks in portfolio never zero during/after liq (defensive client + server no-mutate; cards keep pre totals). 2. Liq windows ~1.5x (mp endGameData panel 630, larger fonts/pads). 3. Same-size absorbed after survivor-tie now prompts active player for resolve order (uses existing choose UI + sequential res windows; works for 3+ same size groups). If old build: git pull/reset in folder, start-dev.bat for 44, Render client clear+deploy, incog hard refresh. 


