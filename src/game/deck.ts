import type { TileLabel, Column } from './types';

/**
 * Generates the complete deck.
 * There are 12 columns × 9 letters = 108 unique labels.
 * On the double board each label has two physical spots (top + bottom),
 * so the deck contains 216 tiles (two copies of each label).
 */
export function createFullDeck(): TileLabel[] {
  const deck: TileLabel[] = [];

  for (let letter = 0; letter <= 8; letter++) {
    for (let c = 1; c <= 12; c++) {
      const label: TileLabel = {
        col: c as Column,
        letter: letter as TileLabel['letter'],
      };
      // Two copies of each label (one for each board section)
      deck.push(label);
      deck.push(label);
    }
  }

  return deck;
}

/**
 * Simple Fisher-Yates shuffle.
 */
export function shuffleDeck<T>(deck: T[]): T[] {
  const shuffled = [...deck];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/**
 * Draws one tile from the deck (removes it and returns it).
 * Returns undefined if the deck is empty.
 */
export function drawTile(deck: TileLabel[]): { drawn: TileLabel; remaining: TileLabel[] } | undefined {
  if (deck.length === 0) return undefined;

  const remaining = [...deck];
  const drawn = remaining.shift()!; // take from the top

  return { drawn, remaining };
}

/**
 * Draws multiple tiles (useful for initial deal).
 */
export function drawTiles(deck: TileLabel[], count: number): { drawn: TileLabel[]; remaining: TileLabel[] } {
  const remaining = [...deck];
  const drawn: TileLabel[] = [];

  for (let i = 0; i < count && remaining.length > 0; i++) {
    const tile = remaining.shift()!;
    drawn.push(tile);
  }

  return { drawn, remaining };
}