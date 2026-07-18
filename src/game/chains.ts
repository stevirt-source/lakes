import type { Hotel, Position } from './types';
import { positionToKey, getAdjacentPositions } from './board';

/**
 * Represents one connected group of a hotel.
 */
export interface ChainGroup {
  hotel: Hotel;
  size: number;
  positions: Position[];
}

/**
 * Calculates all connected chain groups currently on the board.
 * Only considers cells that are actual hotels (ignores 'unconnected' and null).
 */
export function getAllChainGroups(
  board: Map<string, Hotel | 'unconnected' | null>
): ChainGroup[] {
  const visited = new Set<string>();
  const groups: ChainGroup[] = [];

  for (const [key, value] of board.entries()) {
    if (!value || value === 'unconnected' || visited.has(key)) {
      continue;
    }

    const hotel = value as Hotel;
    const startPos = keyToPosition(key);

    // Flood fill to find the full connected group
    const groupPositions: Position[] = [];
    const stack: Position[] = [startPos];
    visited.add(key);

    while (stack.length > 0) {
      const current = stack.pop()!;
      groupPositions.push(current);

      const neighbors = getAdjacentPositions(current);
      for (const neighbor of neighbors) {
        const nKey = positionToKey(neighbor);
        const nValue = board.get(nKey);

        if (
          nValue === hotel &&
          !visited.has(nKey)
        ) {
          visited.add(nKey);
          stack.push(neighbor);
        }
      }
    }

    groups.push({
      hotel,
      size: groupPositions.length,
      positions: groupPositions,
    });
  }

  return groups;
}

/**
 * Returns a Map where each board key maps to the size of the chain it belongs to.
 * Useful for quick lookup when rendering the board.
 */
export function getChainSizeMap(
  board: Map<string, Hotel | 'unconnected' | null>
): Map<string, number> {
  const sizeMap = new Map<string, number>();
  const groups = getAllChainGroups(board);

  for (const group of groups) {
    for (const pos of group.positions) {
      const key = positionToKey(pos);
      sizeMap.set(key, group.size);
    }
  }

  return sizeMap;
}

// Helper to convert key back to Position (simple parser)
function keyToPosition(key: string): Position {
  const [colStr, rowStr] = key.split('-');
  return {
    col: parseInt(colStr, 10) as any,
    row: parseInt(rowStr, 10) as any,
  };
}