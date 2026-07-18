import type { Hotel, Position } from './types';
import { getAllChainGroups, type ChainGroup } from './chains';
import { getAdjacentPositions, positionToKey } from './board';

/**
 * Returns true if placing at `pos` would directly connect two or more
 * safe groups (each individually size >= 15) that belong to **different hotels**.
 *
 * - A small group (<15) of a hotel can still be eaten, even if that hotel
 *   has a safe group (15+) somewhere else on the board.
 * - Connecting multiple groups of the *same* hotel is allowed (self-merger).
 */
export function wouldConnectTwoSafeChainsOfDifferentHotels(
  board: Map<string, Hotel | 'unconnected' | null>,
  pos: Position
): boolean {
  const adjacent = getAdjacentPositions(pos);
  const allGroups: ChainGroup[] = getAllChainGroups(board);

  // Find which specific groups the new tile would touch
  const touchedGroups: ChainGroup[] = [];

  for (const adj of adjacent) {
    const adjKey = positionToKey(adj);
    const hotelAtAdj = board.get(adjKey);

    if (!hotelAtAdj || hotelAtAdj === 'unconnected') continue;

    // Find the exact group this adjacent tile belongs to
    const group = allGroups.find(g =>
      g.hotel === hotelAtAdj &&
      g.positions.some(p => positionToKey(p) === adjKey)
    );

    if (group && !touchedGroups.some(g => g === group)) {
      touchedGroups.push(group);
    }
  }

  // Filter to only safe groups (≥15)
  const touchedSafeGroups = touchedGroups.filter(g => g.size >= 15);

  if (touchedSafeGroups.length < 2) {
    return false; // Not connecting two safe groups
  }

  // Check if they belong to different hotels
  const hotels = new Set(touchedSafeGroups.map(g => g.hotel));
  return hotels.size >= 2;
}

/**
 * Central legality check.
 */
export function isPlacementLegal(
  board: Map<string, Hotel | 'unconnected' | null>,
  pos: Position,
  // activeChainCount reserved for future rules
  _activeChainCount: number
): { legal: boolean; reason?: string } {
  const key = positionToKey(pos);
  const value = board.get(key);

  if (value !== undefined && value !== null) {
    return { legal: false, reason: 'Space is occupied.' };
  }

  if (wouldConnectTwoSafeChainsOfDifferentHotels(board, pos)) {
    return {
      legal: false,
      reason: 'Illegal: Cannot place a tile that connects two different safe chains (15+). A small group of a hotel can still be eaten even if that hotel has a safe group elsewhere.',
    };
  }

  return { legal: true };
}