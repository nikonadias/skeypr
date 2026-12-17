// Runs BEFORE jest-expo\x27s own setup (see "setupFiles" in package.json), so the
// react-native modules capture these wrappers instead of the real timers.
// Every timer a test file leaves running is cleared when the file ends: a
// delayed Animated.timing that outlives its file fires into the next file in
// the same jest worker, on a torn down module registry, and that file "fails
// to run" with Easing reading default of undefined. The beta and store lanes
// lost four runs to it on 2026-11-05, a different victim each time.
const pending = new Set();
const origSetTimeout = global.setTimeout;
const origSetInterval = global.setInterval;
const origClearTimeout = global.clearTimeout;
const origClearInterval = global.clearInterval;
global.setTimeout = (fn, ms, ...args) => {
  const h = origSetTimeout(fn, ms, ...args);
  pending.add(h);
  return h;
};
global.setInterval = (fn, ms, ...args) => {
  const h = origSetInterval(fn, ms, ...args);
  pending.add(h);
  return h;
};
global.clearTimeout = (h) => {
  pending.delete(h);
  return origClearTimeout(h);
};
global.clearInterval = (h) => {
  pending.delete(h);
  return origClearInterval(h);
};
global.__skeyprClearLeakedTimers = () => {
  for (const h of pending) {
    origClearTimeout(h);
    origClearInterval(h);
  }
  pending.clear();
};
