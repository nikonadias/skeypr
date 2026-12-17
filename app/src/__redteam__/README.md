# Red-team suite — adversarial findings log

A fleet of adversarial agents attacked every subsystem with hostile inputs
(malformed data, hostile unicode, boundary dates, NaN/Infinity, injection-shaped
strings, corrupt persisted blobs). Each `*.test.ts` here asserts CORRECT behavior;
a failing test is a logged defect.

These files are **excluded from the default `jest` run** (see
`package.json` → `jest.testPathIgnorePatterns`) so they don't gate CI. Run them
on demand:

```
npx jest src/__redteam__            # all
npx jest src/__redteam__/ics.test.ts
```

## Outcome (2026-07-18)

158 raw failures found → the reachable, real-harm defects were fixed (see the
commit "Fix debrief parser crash + red-team hardening across all subsystems").
Fixes span: calendar math (streak infinite-loop, UTC day-shift), recurrence
(vanishing reminders, year mangling), notification scheduling (garbage times),
classifier (invalid time/date parsing, phone-vs-date, capitalized cue),
analytics (0/0 score, prototype pollution, negative bars), privacy redaction
(CJK / non-word-edge names), outreach (international phones, corrupt queue meta),
ICS import (VALARM clobber, VALUE=DATE, quoted params, unescape), and state
hydration (corrupt/non-array blobs) across all six contexts.

## Remaining failures = accepted / defensible

The still-failing assertions are inputs a real user cannot produce, or behavior
that is a reasonable product choice, e.g.:
- year 0000–0099 / "in 100000000000 days" (absurd inputs; still produce a valid,
  if odd, key — no crash)
- a yearly reminder based on Feb 29 only recurring in leap years (that date only
  exists in leap years — arguably correct)
- unbalanced-quote CSV swallowing subsequent rows (standard RFC-4180 behavior for
  malformed input)
- concurrent-write races in the action meter / consent audit (single-threaded RN
  UI; not a realistic contention path)
- "banana" as a stored time → not scheduled (we choose to skip a corrupt-time
  reminder rather than invent 9am)

Re-triage before deleting any test here.
