import { describe, it, expect } from 'vitest';
import { canPlaceTile, getPlacementEffects } from './placement';
import type { Position } from './types';

describe('Placement (early prototype)', () => {
  it('allows placing on an empty space', () => {
    const board = new Map<string, 'unconnected' | null>();
    const pos: Position = { col: 5, row: 5 };

    const result = canPlaceTile(board, pos);

    expect(result.success).toBe(true);
    expect(result.newCellValue).toBe('unconnected');
  });

  it('rejects placing on an occupied space', () => {
    const board = new Map<string, 'unconnected' | null>();
    const pos: Position = { col: 5, row: 5 };
    board.set('5-5', 'unconnected');

    const result = canPlaceTile(board, pos);

    expect(result.success).toBe(false);
  });

  it('detects adjacent unconnected tiles', () => {
    const board = new Map<string, 'unconnected' | null>();
    const center: Position = { col: 5, row: 5 };
    const right: Position = { col: 6, row: 5 };

    board.set('6-5', 'unconnected');

    const effects = getPlacementEffects(board, center);

    expect(effects.adjacentUnconnected.length).toBe(1);
    expect(effects.adjacentUnconnected[0]).toEqual(right);
  });
});