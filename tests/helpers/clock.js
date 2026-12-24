/*
 * A clock for the browser tests that can jump ahead, so nobody waits for pauses in typing, retries or
 * polling. Plain script, loaded before the page's own scripts. Time passes normally until a test calls
 *
 *   await clock.skip(ms)    let the app live through "ms" at once
 *
 * Every timer due in that time runs in order, at the time it was planned for, and the fake requests in
 * between are answered. So the app's own waits and their order are still tested; only real waiting is
 * left out. It covers setTimeout, setInterval and Date, not animations or CSS transitions.
 */
(() => {
  const RealDate = Date;
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  const timers = new Map(); // id -> { fn, args, at, every, handle }
  let ahead = 0; // how far the app's time is ahead of real time
  let lastId = 0;

  const now = () => {
    // Returns the app's current time.
    return RealDate.now() + ahead;
  };
  const fire = (id) => {
    // Runs a timer, if it wasn't cancelled, and plans the next round of an interval.
    const t = timers.get(id);
    if (!t) return;
    realClear(t.handle);
    if (t.every === null) timers.delete(id);
    else {
      t.at = now() + t.every;
      arm(id, t);
    }
    try { t.fn(...t.args); } catch (err) { reportError(err); }
  };
  const arm = (id, t) => {
    // Sets the real timer behind one of ours.
    realClear(t.handle);
    t.handle = realSet(() => fire(id), Math.max(0, t.at - now()));
  };
  const add = (fn, ms, every, args) => {
    // Plans a new timer and returns its id.
    const t = { fn, args, at: now() + Math.max(0, Number(ms) || 0), every };
    timers.set(++lastId, t);
    arm(lastId, t);
    return lastId;
  };
  const jump = (at) => {
    // Moves the app's time forward to "at", but never back.
    if (at <= now()) return;
    ahead += at - now();
    timers.forEach((t, id) => arm(id, t));
  };
  const settle = async () => {
    // Lets promises and events that are already on their way finish.
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = r;
        port2.postMessage(0);
      });
    }
  };

  window.setTimeout = (fn, ms, ...args) => add(fn, ms, null, args);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, Math.max(1, Number(ms) || 0), args);
  window.clearTimeout = window.clearInterval = (id) => {
    // Cancels a timer.
    if (timers.has(id)) realClear(timers.get(id).handle);
    timers.delete(id);
  };
  window.Date = class extends RealDate {
    constructor(...args) {
      // Without arguments this is the app's current time.
      super(...(args.length ? args : [now()]));
    }
    static now() {
      // Returns the app's current time.
      return now();
    }
  };
  window.clock = {
    async skip(ms) {
      // Lets the app live through "ms" at once. Resolves when everything due in that time has run.
      const end = now() + ms;
      for (;;) {
        await settle();
        const due = [...timers].filter(([, t]) => t.at <= end).sort(([i, a], [j, b]) => a.at - b.at || i - j)[0];
        if (!due) break;
        jump(due[1].at);
        fire(due[0]);
      }
      jump(end);
      await settle();
    },
  };
})();
