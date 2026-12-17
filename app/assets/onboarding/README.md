# Onboarding assets

`intro.mp4` is the launch video played by `src/app/intro.tsx` — on every cold
launch, not just the first (see `src/lib/onboardingFlags.ts`).

The clip currently committed here is the real intro: portrait H.264 + AAC,
~70s, `+faststart`, 4.1 MB. Skip is on screen from the first frame, so the
length never traps anyone.

**It is 536×954** — below the 1080×1920 that modern iPhones want, so it will
look slightly soft full-screen. If a higher-resolution master exists, drop it
in over this one.

To replace it: keep the same filename, then restart Metro / rebuild so the new
asset is bundled (the `require` in `intro.tsx` is static, so Metro only picks
up a change on a fresh bundle).

## If you replace it, regenerate the haptic score

The film is scored for the Taptic Engine as well as the speakers, and that
score is cut to *this* clip's edits, loudness and story beats. A new clip makes
`src/lib/introHapticTrack.ts` wrong — taps land on the wrong shots — so it is
not optional:

```sh
node scripts/gen-intro-haptics.mjs          # re-cut the track from the new clip
npm run haptics                             # then hand-tune it
```

## Tuning the score

`npm run haptics` opens a desktop editor: the film, a scrub slider, and every
tap on a draggable timeline. **Save writes `src/lib/introHapticTrack.ts`
directly** — no copy-paste — then rebuild the app to feel it.

Two things to know. Re-running `gen-intro-haptics.mjs` **discards** hand-tuning
and goes back to the automatic cut, so only re-run it when the clip itself
changes. And a browser cannot drive the Taptic Engine: the editor previews each
tap as a click, pitched by weight. That is enough to judge *rhythm*, which is
most of the work, but the weight of a tap only tells the truth on the phone.

`node scripts/preview-intro-haptics.mjs` renders a shareable MP4 of the film
with the score burned in as clicks and coloured bars, for review away from the
tool.

The generator prints the cuts it found and the events per section. The hand-
authored story beats live in its `SECTIONS` table (the swell as the arms rise,
the clock landing, the seven taps on the heptagon) and are keyed to timestamps
in the current cut — **read that table and re-time it against the new film**,
because scene detection and loudness alone cannot find those moments.

Recommended: portrait H.264 MP4 (1080×1920), AAC audio, `+faststart`.
Remux without re-encoding when the source is already H.264:

```sh
ffmpeg -i source.mov -c copy -movflags +faststart intro.mp4
```
