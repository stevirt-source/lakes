import type { Hotel, Position } from './types';
import { HOTELS, HOTEL_CHOICE_ORDER } from './types';

/**
 * Simple tracker for how many active chains exist per hotel.
 * In the real engine this will be derived from the chain list.
 */
export type ActiveChains = Partial<Record<Hotel, number>>;

/**
 * Returns which hotels are currently available to found, sorted in the preferred player-facing order.
 * Rules:
 * - Hotel must have fewer than 2 active chains
 * - Total chains on the board must be less than 14
 */
export function getAvailableHotelsToFound(activeChains: ActiveChains): Hotel[] {
  const totalChains = Object.values(activeChains).reduce((sum, count) => sum + (count ?? 0), 0);

  if (totalChains >= 14) {
    return []; // No new chains can be founded
  }

  const available = HOTELS.filter(hotel => {
    const count = activeChains[hotel] ?? 0;
    return count < 2;
  });

  // Sort according to the preferred display order
  return [...available].sort((a, b) => {
    return HOTEL_CHOICE_ORDER.indexOf(a) - HOTEL_CHOICE_ORDER.indexOf(b);
  });
}

/**
 * When founding, this is the result we return to the UI.
 */
export type FoundingResult = {
  hotel: Hotel;
  positionsToColor: Position[]; // all the unconnected tiles that should become this hotel
};