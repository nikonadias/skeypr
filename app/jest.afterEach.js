// The sweep itself lives in jest.timers.js (a setupFile); this is the hook that runs it at the end of every test file.
afterAll(() => {
  if (typeof global.__skeyprClearLeakedTimers === "function") global.__skeyprClearLeakedTimers();
});
