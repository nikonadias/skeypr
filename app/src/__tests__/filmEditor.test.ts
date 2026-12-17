/**
 * The desktop film editor keeps every capability.
 *
 * The on-device editors were removed (see noEditorsInApp.test.ts), which makes
 * `npm run haptics` the only place the film's score can be authored. Its
 * capabilities are therefore not a convenience any more; losing one silently
 * is losing the ability to do that thing at all. The equivalent test used to
 * guard the on-device editor and is kept here, pointed at the desktop one.
 *
 * Source text rather than a render, for the same reason as before: the editor
 * is a single HTML page driven by a canvas, and what regresses is a handler
 * that stopped being wired, not markup that stopped appearing.
 */

declare const __dirname: string;

const { readFileSync } = jest.requireActual<{
  readFileSync: (p: string, enc: string) => string;
}>('fs');

const ROOT = `${__dirname}/../..`;
const read = (rel: string): string => readFileSync(`${ROOT}/${rel}`, 'utf8');

const editor = read('scripts/haptic-editor.html');

describe('drawing a shape', () => {
  it('turns a tap into a drawn effect and back again', () => {
    expect(editor).toMatch(/Draw a shape/);
    expect(editor).toMatch(/'Make plain'/);
    expect(editor).toMatch(/delete e\.shape;/);
  });

  it('lets a point be added AND removed', () => {
    // Adding was always there; removing was not, which made drawing a one-way
    // street where every mistake stayed in the curve.
    expect(editor).toMatch(/click empty space to add one/);
    expect(editor).toMatch(/sc\.oncontextmenu/);
    expect(editor).toMatch(/points\.filter\(\(_, j\) => j !== k\)/);
  });

  it('keeps two points as the floor, and says why', () => {
    expect(editor).toMatch(/points\.length <= 2/);
    expect(editor).toMatch(/a shape needs two points/);
  });

  it('draws with the same engine the app plays it with', () => {
    // Not a lookalike curve: the canvas renders the sampler's own output, so
    // what is drawn and what fires cannot drift apart.
    expect(editor).toMatch(/sampleShape\(e\.shape\)/);
    expect(editor).toMatch(/intensityAt\(e\.shape/);
  });

  it('samples a shape exactly as the runtime does', () => {
    const grab = (s: string) =>
      /SHAPE_SAMPLE[^=]*=\s*(\{[^}]*\})/.exec(s)?.[1].replace(/\s+/g, '');
    expect(grab(editor)).toBeTruthy();
    expect(grab(editor)).toBe(grab(read('src/services/introHaptics.ts')));
  });
});

describe('the intensity of a drawn effect', () => {
  it('is controllable, not frozen once the tap is shaped', () => {
    // Softer/Harder used to switch off the moment a tap became a shape, which
    // left a drawn effect with no intensity control at all — every point had
    // to be dragged by hand to make one burst heavier.
    const fn = editor.slice(
      editor.indexOf('function weight(dir)'),
      editor.indexOf('function nudge('),
    );
    expect(fn).toMatch(/if \(e\.shape\)/);
    expect(fn).toMatch(/points\.map\(p => \(\{ \.\.\.p, i:/);
    expect(editor).not.toMatch(/disabled = !e \|\| !!e\.shape/);
  });

  it('scales the whole curve, so the shape survives being made heavier', () => {
    const fn = editor.slice(
      editor.indexOf('function weight(dir)'),
      editor.indexOf('function nudge('),
    );
    // One factor for every point. Clipping at 1 per point would flatten a
    // swell into a slab one press at a time; capping the factor cannot.
    expect(fn).toMatch(/Math\.min\(1\.15, 1 \/ peak\)/);
    expect(fn).toMatch(/already at full intensity/);
  });

  it('shows what it is doing in numbers', () => {
    expect(editor).toMatch(/peak \$\{peak\.toFixed\(2\)\}/);
    expect(editor).toMatch(/\$\{Math\.round\(pt\.t \* 1000\)\} ms/);
  });
});

describe('reusing an effect', () => {
  it('copies one tap’s effect onto another', () => {
    expect(editor).toMatch(/Copy effect/);
    expect(editor).toMatch(/Paste effect/);
  });

  it('pastes a detached copy, so editing the original leaves it alone', () => {
    const copy = editor.slice(
      editor.indexOf("getElementById('copy')"),
      editor.indexOf("getElementById('paste')"),
    );
    expect(copy).toMatch(/JSON\.parse\(JSON\.stringify\(e\.shape\)\)/);
  });
});

describe('the sound behind the score', () => {
  it('draws the film’s own audio, decoded from the film', () => {
    expect(editor).toMatch(/decodeAudioData/);
    expect(editor).toMatch(/function drawWave/);
  });

  it('marks where the mix hits, and can snap a tap to one', () => {
    expect(editor).toMatch(/function findHits/);
    expect(editor).toMatch(/function snapToHit/);
  });

  it('finds those hits the way the generator does', () => {
    // Same rule AND the same constants as findPeaks() in gen-intro-haptics:
    // a mark the generator never saw would send a tap somewhere nothing chose.
    const hits = editor.slice(
      editor.indexOf('function findHits'),
      editor.indexOf('const audioStatus'),
    );
    expect(hits).toMatch(/const WIN = 25;/);
    expect(hits).toMatch(/const MIN_GAP = 0\.12;/);
    expect(hits).toMatch(/1\.7 \* \(sum \/ \(hi - lo\)\)/);
  });
});

describe('the score as a whole', () => {
  it('can be retimed in one move', () => {
    expect(editor).toMatch(/function shiftAll/);
  });

  it('writes straight back to the file the app reads', () => {
    expect(read('scripts/haptic-editor.mjs')).toMatch(/src\/lib\/introHapticTrack\.ts/);
  });
});
