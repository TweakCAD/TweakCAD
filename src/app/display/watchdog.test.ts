import { describe, expect, it } from 'vitest';
import { watchdogTimer, type WatchdogPort } from './watchdog';

/** A watchdog worker the test answers for: what it was asked, and a reply as the worker gives it. */
function fakePort() {
  const asked: { id: number; ms?: number; cancel?: true }[] = [];
  const port: WatchdogPort = {
    postMessage: (m) => asked.push(m),
    onmessage: null,
  };
  const reply = (id: number) => port.onmessage?.({ data: id } as MessageEvent<number>);
  return { port, asked, reply };
}

describe('watchdogTimer', () => {
  it("calls each deadline's function when its worker says it is due, once, and starts the worker once", () => {
    const { port, asked, reply } = fakePort();
    let spawned = 0;
    const after = watchdogTimer(() => {
      spawned++;
      return port;
    });
    const fired: string[] = [];
    after(1000, () => fired.push('a'));
    after(20, () => fired.push('b'));
    expect(asked).toEqual([
      { id: 1, ms: 1000 },
      { id: 2, ms: 20 },
    ]);
    reply(2);
    reply(1);
    reply(1);
    expect(fired).toEqual(['b', 'a']);
    expect(spawned).toBe(1);
  });

  it('tells the worker of a cancelled deadline and never calls it', () => {
    const { port, asked, reply } = fakePort();
    const after = watchdogTimer(() => port);
    const fired: string[] = [];
    const cancel = after(1000, () => fired.push('a'));
    cancel();
    cancel();
    reply(1);
    expect(fired).toEqual([]);
    expect(asked).toEqual([
      { id: 1, ms: 1000 },
      { id: 1, cancel: true },
    ]);
  });
});
