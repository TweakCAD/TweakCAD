import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, HoldGesture } from './holdGesture';

describe('press and hold (Select Other)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens where the press is held still for half a second, and the release is then no click', () => {
    const opened: [number, number][] = [];
    const hold = new HoldGesture((x, y) => opened.push([x, y]));
    hold.down(100, 50);
    hold.move(102, 51);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(opened).toEqual([]);
    expect(hold.opened).toBe(false);
    vi.advanceTimersByTime(1);
    expect(opened).toEqual([[100, 50]]);
    expect(hold.opened).toBe(true);
    expect(hold.up()).toBe(true);
    expect(hold.opened).toBe(false);
  });

  it('does not open for a press that moves more than 3 pixels (a drag) or is released first (a click)', () => {
    const opened: [number, number][] = [];
    const hold = new HoldGesture((x, y) => opened.push([x, y]));
    hold.down(100, 50);
    hold.move(104, 50);
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(hold.up()).toBe(false);
    hold.down(100, 50);
    vi.advanceTimersByTime(HOLD_MS / 2);
    expect(hold.up()).toBe(false);
    vi.advanceTimersByTime(HOLD_MS);
    expect(opened).toEqual([]);
  });

  it('is stopped by the wheel or the pointer leaving the view', () => {
    const opened: [number, number][] = [];
    const hold = new HoldGesture((x, y) => opened.push([x, y]));
    hold.down(10, 10);
    hold.cancel();
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(opened).toEqual([]);
  });
});
