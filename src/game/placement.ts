import type { Hotel, Position, Column, Row, TileLabel } from './types';
import { positionToKey, getAdjacentPositions, getPositionsForTileLabel } from './board';
import { isPlacementLegal } from './rules';

export type PlacementResult = {
  success: boolean;
  message: string;
  newCellValue: 'unconnected' | null;
};

/**
 * What a new tile placement would touch.
 */
export type PlacementEffects = {
  adjacentUnconnected: Position[];
  adjacentHotels: Hotel[];   // actual hotels it is touching
};

/**
 * Core placement validator (still very basic).
 */
export function canPlaceTile(
  board: Map<string, Hotel | 'unconnected' | null>,
  pos: Position
): PlacementResult {
  const key = positionToKey(pos);

  if (board.has(key) && board.get(key) !== null) {
    return {
      success: false,
      message: 'Space is already occupied.',
      newCellValue: null,
    };
  }

  return {
    success: true,
    message: 'Legal placement.',
    newCellValue: 'unconnected',
  };
}

/**
 * Returns what the new tile would touch (unconnected tiles + existing hotel chains).
 */
export function getPlacementEffects(
  board: Map<string, Hotel | 'unconnected' | null>,
  pos: Position
): PlacementEffects {
  const adjacent = getAdjacentPositions(pos);

  const adjacentUnconnected: Position[] = [];
  const adjacentHotels: Hotel[] = [];

  for (const adj of adjacent) {
    const key = positionToKey(adj);
    const value = board.get(key);

    if (value === 'unconnected') {
      adjacentUnconnected.push(adj);
    } else if (value) {
      // value is a Hotel here
      if (!adjacentHotels.includes(value)) {
        adjacentHotels.push(value);
      }
    }
  }

  return {
    adjacentUnconnected,
    adjacentHotels,
  };
}

/**
 * Returns all currently legal positions to place a tile.
 * 
 * Current restrictions implemented:
 * - Cannot place on occupied space
 * - Cannot place a tile that would connect two different existing hotel chains
 * - Cannot place a tile that would connect two different safe (≥15) chains
 */
export function getLegalPlacements(
  board: Map<string, Hotel | 'unconnected' | null>,
  activeChainCount: number = 0
): Set<string> {
  const legal = new Set<string>();

  for (let r = 0; r < 18; r++) {
    for (let c = 1; c <= 12; c++) {
      const p: Position = { col: c as Column, row: r as Row };
      const key = positionToKey(p);
      const value = board.get(key);

      // Must be empty
      if (value !== undefined && value !== null) {
        continue;
      }

      // Use the central rule checker
      const legality = isPlacementLegal(board, p, activeChainCount);
      if (!legality.legal) {
        continue;
      }

      legal.add(key);
    }
  }

  return legal;
}

/**
 * Returns the legal positions a *specific* tile label can be played in.
 * A tile label can only ever be placed in its two matching physical spots
 * (top board + bottom board), and only if the spot is empty and the placement
 * satisfies all normal rules (no connecting two safe chains, etc.).
 */
export function getLegalPlacementsForTileLabel(
  board: Map<string, Hotel | 'unconnected' | null>,
  tileLabel: TileLabel,
  activeChainCount: number = 0
): Set<string> {
  const legal = new Set<string>();

  const possiblePositions = getPositionsForTileLabel(tileLabel);

  for (const p of possiblePositions) {
    const key = positionToKey(p);
    const value = board.get(key);

    // Must be empty
    if (value !== undefined && value !== null) {
      continue;
    }

    const legality = isPlacementLegal(board, p, activeChainCount);
    if (legality.legal) {
      legal.add(key);
    }
  }

  return legal;
}

/**
 * Flood-fill to find all connected 'unconnected' tiles reachable from the starting position.
 * Used when joining an existing hotel chain so the entire blob gets absorbed.
 */
export function getConnectedUnconnectedGroup(
  board: Map<string, Hotel | 'unconnected' | null>,
  start: Position
): Position[] {
  const visited = new Set<string>();
  const group: Position[] = [];
  const stack: Position[] = [start];
  visited.add(positionToKey(start));

  while (stack.length > 0) {
    const current = stack.pop()!;
    group.push(current);

    const neighbors = getAdjacentPositions(current);
    for (const neighbor of neighbors) {
      const nKey = positionToKey(neighbor);
      if (visited.has(nKey)) continue;

      const value = board.get(nKey);
      if (value === 'unconnected') {
        visited.add(nKey);
        stack.push(neighbor);
      }
    }
  }

  return group;
}

export { getPositionsForTileLabel } from './board';

/**
 * Flood-fill to find the full connected group of a specific hotel
 * starting from a given position.
 */
export function getConnectedGroupForHotel(
  board: Map<string, Hotel | 'unconnected' | null>,
  start: Position,
  hotel: Hotel
): Position[] {
  const visited = new Set<string>();
  const group: Position[] = [];
  const stack: Position[] = [start];
  visited.add(positionToKey(start));

  while (stack.length > 0) {
    const current = stack.pop()!;
    group.push(current);

    const neighbors = getAdjacentPositions(current);
    for (const neighbor of neighbors) {
      const nKey = positionToKey(neighbor);
      if (visited.has(nKey)) continue;

      const value = board.get(nKey);
      if (value === hotel) {
        visited.add(nKey);
        stack.push(neighbor);
      }
    }
  }

  return group;
}