/**
 * First-launch order: the film, then "choose your username".
 *
 * The app shipped with these the other way round, and the hand-off was a stack
 * transition — the film slid out of frame and signup slid in. It now plays
 * first, over signup, and dissolves off it.
 *
 * These read the source rather than the runtime for the same reason the haptic
 * coverage tests do: what broke was an order and a transition, neither of which
 * a render assertion sees. expo-video would also have to be faked to mount any
 * of it, and a fake player proves nothing about which screen comes first.
 */

declare const __dirname: string;

const { readFileSync } = jest.requireActual<{
  readFileSync: (p: string, enc: string) => string;
}>('fs');

const ROOT = `${__dirname}/../..`;
const read = (rel: string): string => readFileSync(`${ROOT}/${rel}`, 'utf8');

const index = read('src/app/index.tsx');
const film = read('src/components/IntroVideo.tsx');
const signup = read('src/screens/SignupUsername.tsx');

describe('the film comes before signup', () => {
  it('lays the film over the signup screen instead of routing to it', () => {
    // Both in the same branch: signup mounted underneath, film on top.
    const branch = index.slice(index.indexOf('if (!onboarded)'), index.indexOf('if (playIntro)'));
    expect(branch).toMatch(/<SignupUsername \/>/);
    expect(branch).toMatch(/<IntroVideo onDone=/);
    expect(branch).not.toMatch(/Redirect/);
  });

  it('never sends signup to the film — that was the old order', () => {
    expect(signup).not.toMatch(/'\/intro'/);
    // And signup no longer navigates at all; index owns the routing.
    expect(signup).not.toMatch(/useRouter/);
  });

  it('still gives later launches the film as its own screen', () => {
    expect(index).toMatch(/if \(playIntro\) return <Redirect href="\/intro" \/>/);
  });
});

describe('the film dissolves rather than being navigated away', () => {
  it('fades its own picture out', () => {
    expect(film).toMatch(/Animated\.timing\(fade, \{\s*toValue: 0/);
    expect(film).toMatch(/opacity: fade/);
  });

  it('takes the sound down with the picture', () => {
    expect(film).toMatch(/player\.volume = 1 - k/);
  });

  it('hands off only once the last frame has gone', () => {
    // onDone inside the animation's completion callback, not next to the
    // timing call — calling it early is exactly what cuts a dissolve short.
    const after = film.slice(film.indexOf('Animated.timing(fade'));
    expect(after).toMatch(/\}\)\.start\(\(\{ finished: ran \}\) => \{[\s\S]*?if \(ran\) onDone\(\);/);
  });

  it('does not navigate: whoever mounted it decides what happens next', () => {
    expect(film).not.toMatch(/expo-router/);
  });

  it('claims touches so a stray tap cannot reach the field underneath', () => {
    expect(film).toMatch(/onStartShouldSetResponder=\{\(\) => true\}/);
  });
});
