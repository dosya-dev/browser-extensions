/** Leaves `gapMs` between two calls. Firefox may show none of several notices that are put up in
 *  quick succession, while each of them reports success. */
export function paced<A extends unknown[]>(call: (...a: A) => Promise<void>, gapMs: number): (...a: A) => Promise<void> {
  let free = 0;
  let last: Promise<void> = Promise.resolve();
  return (...a) => {
    const turn = async () => {
      const wait = Math.min(free - Date.now(), gapMs); // a clock that was set back must not stop them for long
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      free = Date.now() + gapMs;
      await call(...a);
    };
    return (last = last.then(turn, turn));
  };
}
