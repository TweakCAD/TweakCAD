import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openTestSession } from '../../sketcher/testKit';
import { loadTestSolver } from '../../sketcher/testSetup';
import { clearConsole, consoleStore } from '../console';
import { closeSketchSession, forwardWheel } from './SketchMode';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});
beforeEach(() => clearConsole());

const sketchLines = () =>
  consoleStore
    .getState()
    .entries.filter((e) => e.source === 'sketch')
    .map((e) => e.message);

describe('the console while sketching', () => {
  it('stays quiet while the sketch is edited, and says once on leaving how far it is from defined', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    t.click(40, 12);
    t.click(40, 30);
    t.key('Escape');
    expect(sketchLines()).toEqual([]);
    closeSketchSession(t.session, { hold: () => undefined });
    expect(sketchLines()).toEqual(['Sketch under-constrained: 4 DOF remaining. Undimensioned: Line 1, Line 2.']);
  });

  it('says nothing on leaving a sketch with no degrees of freedom left', () => {
    const t = openTestSession(gcs);
    closeSketchSession(t.session, { hold: () => undefined });
    expect(sketchLines()).toEqual([]);
  });
});

describe('the wheel over labels and badges', () => {
  it('goes on to the view as the same wheel turn, where the pointer is', () => {
    class Wheel extends Event {
      constructor(
        type: string,
        readonly init: Record<string, unknown>,
      ) {
        super(type, init);
      }
    }
    const real = (globalThis as { WheelEvent?: unknown }).WheelEvent;
    (globalThis as { WheelEvent?: unknown }).WheelEvent = Wheel;
    try {
      const canvas = new EventTarget();
      const got: Record<string, unknown>[] = [];
      canvas.addEventListener('wheel', (e) => got.push((e as Wheel).init));
      const turn = { clientX: 120, clientY: 80, deltaX: 0, deltaY: -100, deltaZ: 0, deltaMode: 0 };
      forwardWheel({ ...turn, ctrlKey: false, shiftKey: true, altKey: false, metaKey: false } as WheelEvent, canvas);
      expect(got).toEqual([
        { ...turn, ctrlKey: false, shiftKey: true, altKey: false, metaKey: false, bubbles: true, cancelable: true },
      ]);
    } finally {
      (globalThis as { WheelEvent?: unknown }).WheelEvent = real;
    }
  });
});
