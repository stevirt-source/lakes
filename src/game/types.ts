// Core type definitions for Double Acquire

export type Hotel =
  | 'Tower'
  | 'Festival'
  | 'Worldwide'
  | 'Continental'
  | 'Luxor'
  | 'American'
  | 'Imperial';

export const HOTELS: Hotel[] = [
  'Tower',
  'Festival',
  'Worldwide',
  'Continental',
  'Luxor',
  'American',
  'Imperial',
];

/**
 * Preferred display order when presenting hotel choices to the player
 * (for founding and merger survivor selection).
 */
export const HOTEL_CHOICE_ORDER: Hotel[] = [
  'Tower',
  'Luxor',
  'American',
  'Festival',
  'Worldwide',
  'Imperial',
  'Continental',
];

export const HOTEL_COLORS: Record<Hotel, string> = {
  Tower: '#f4d03f',       // Yellow
  Festival: '#27ae60',    // Green
  Worldwide: '#8b5a2b',   // Brown
  Continental: '#14b8a6', // Teal
  Luxor: '#e74c3c',       // Red
  American: '#3498db',    // Blue
  Imperial: '#ff69b4',    // Pink
};

export const FOUNDING_PRICES: Record<Hotel, number> = {
  Tower: 200,
  Festival: 300,
  Worldwide: 300,
  Continental: 400,
  Luxor: 200,
  American: 300,
  Imperial: 400,
};

// Board is 12 columns (1-12) by 18 rows (0-17 internally)
// Rows 0-8  = Top board A-I
// Rows 9-17 = Bottom board A-I
export type Column = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
export type Row = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17;

export interface Position {
  col: Column;
  row: Row;
}

/**
 * A tile is identified by its label (column + letter A-I).
 * Each label corresponds to exactly two physical positions on the double board:
 * - One on the top board (rows 0-8)
 * - One on the bottom board (rows 9-17)
 */
export interface TileLabel {
  col: Column;
  letter: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; // 0=A, 8=I
}

export type TileId = string; // e.g. "7G-top" or we can just use Position for now

export interface Chain {
  hotel: Hotel;
  positions: Position[];
}

export interface Player {
  id: string;
  name: string;
  cash: number;
  shares: Partial<Record<Hotel, number>>;
  hand: TileLabel[]; // Tiles currently held (identified by label)
}

export interface GameState {
  // Key format: "col-row" (e.g. "5-3")
  // Value:
  // - null = empty
  // - 'unconnected' = tile placed but not yet part of any chain (shown as black with white text)
  // - Hotel = part of a hotel chain
  board: Map<string, Hotel | 'unconnected' | null>;

  chains: Chain[];
  players: Player[];
  currentPlayerIndex: number;
  deck: TileLabel[];
  discard: TileLabel[];
  phase: 'placing' | 'merger-resolution' | 'buying' | 'ended';
  // More state will be added (merger state machine, etc.)
}

export const MAX_CHAINS = 14;
export const SHARES_PER_HOTEL = 50;
export const NORMAL_HAND_SIZE = 7;
export const MAX_BUY_PER_TURN = 3;