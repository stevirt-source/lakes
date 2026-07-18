import { describe, it, expect } from 'vitest';
import { getAdjacentPositions, isValidPosition } from './board';
import type { Position } from './types';

describe('Board utilities', () => {
  it('should correctly identify adjacent positions', () => {
    const pos: Position = { col: 5, row: 5 };
    const adj = getAdjacentPositions(pos);

    expect(adj.length).toBe(4);
    expect(adj).toContainEqual({ col: 5, row: 4 });
    expect(adj).toContainEqual({ col: 5, row: 6 });
    expect(adj).toContainEqual({ col: 4, row: 5 });
    expect(adj).toContainEqual({ col: 6, row: 5 });
  });

  it('should handle edge positions correctly', () => {
    const topLeft: Position = { col: 1, row: 0 as any };
    const adj = getAdjacentPositions(topLeft);
    // Only right and down should be valid
    expect(adj.length).toBe(2);
  });

  it('validates positions correctly', () => {
    expect(isValidPosition({ col: 1, row: 0 as any })).toBe(true);
    expect(isValidPosition({ col: 12, row: 17 as any })).toBe(true);
    expect(isValidPosition({ col: 0 as any, row: 5 as any })).toBe(false);
    expect(isValidPosition({ col: 5 as any, row: 18 as any })).toBe(false);
  });
});