import type { Position, Column, Row, TileLabel } from './types';

// Board dimensions
export const COLUMNS = 12;
export const ROWS = 18; // 0-8 top board, 9-17 bottom board

export function positionToKey(pos: Position): string {
  return `${pos.col}-${pos.row}`;
}

export function keyToPosition(key: string): Position {
  const [col, row] = key.split('-').map(Number);
  return { col: col as Column, row: row as Row };
}

export function isValidPosition(pos: Position): boolean {
  return (
    pos.col >= 1 && pos.col <= 12 &&
    pos.row >= 0 && pos.row <= 17
  );
}

// Convert internal row to human readable (e.g. "A", "B" on top or bottom)
export function getBoardLabel(row: Row): string {
  const letter = String.fromCharCode(65 + (row % 9)); // A-I
  const section = row < 9 ? 'Top' : 'Bottom';
  return `${letter} (${section})`;
}

export function getAdjacentPositions(pos: Position): Position[] {
  const deltas = [
    { col: 0, row: -1 }, // up
    { col: 0, row: 1 },  // down
    { col: -1, row: 0 }, // left
    { col: 1, row: 0 },  // right
  ];

  return deltas
    .map(d => ({ col: (pos.col + d.col) as Column, row: (pos.row + d.row) as Row }))
    .filter(isValidPosition);
}

/**
 * Converts a TileLabel (e.g. col=7, letter=6 for "7G") into the two possible
 * physical board positions (top board and bottom board).
 */
export function getPositionsForTileLabel(label: TileLabel): Position[] {
  const topRow = label.letter as Row;           // 0-8
  const bottomRow = (label.letter + 9) as Row;  // 9-17

  return [
    { col: label.col, row: topRow },
    { col: label.col, row: bottomRow },
  ];
}

/**
 * Given a physical board position, returns the TileLabel it corresponds to.
 */
export function getTileLabelFromPosition(pos: Position): TileLabel {
  const letter = (pos.row % 9) as TileLabel['letter'];
  return {
    col: pos.col,
    letter,
  };
}

/**
 * Converts a letter index (0=A ... 8=I) to the display letter.
 */
export function letterToDisplay(letter: TileLabel['letter']): string {
  return String.fromCharCode(65 + letter);
}