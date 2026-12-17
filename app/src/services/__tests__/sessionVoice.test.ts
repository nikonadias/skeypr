import { matchSessionVoiceCommand } from '../sessionVoice';

describe('matchSessionVoiceCommand — start phrases', () => {
  it('"start tracking my psych essay" → assignment', () => {
    const cmd = matchSessionVoiceCommand('Start tracking my psych essay');
    expect(cmd).toEqual({ action: 'start', kind: 'assignment', label: 'psych essay' });
  });

  it('"track my commute" → commute', () => {
    const cmd = matchSessionVoiceCommand('track my commute');
    expect(cmd).toMatchObject({ action: 'start', kind: 'commute' });
  });

  it('"start timing studying for PSY 101" extracts the course tag', () => {
    const cmd = matchSessionVoiceCommand('start timing studying for PSY 101');
    expect(cmd).toMatchObject({ action: 'start', kind: 'study', courseOrTag: 'psy 101' });
  });

  it('"begin tracking gym workout" → workout', () => {
    const cmd = matchSessionVoiceCommand('begin tracking gym workout');
    expect(cmd).toMatchObject({ action: 'start', kind: 'workout' });
  });

  it('"time my shift" → shift', () => {
    const cmd = matchSessionVoiceCommand('time my shift');
    expect(cmd).toMatchObject({ action: 'start', kind: 'shift' });
  });

  it('punctuation and casing are tolerated', () => {
    const cmd = matchSessionVoiceCommand('Start tracking my Bio homework!');
    expect(cmd).toMatchObject({ action: 'start', kind: 'assignment' });
  });
});

describe('matchSessionVoiceCommand — stop phrases', () => {
  it.each([
    'stop tracking',
    'stop the timer',
    'end the session',
    'finish tracking my essay',
    "I'm done working on this",
  ])('"%s" → stop', (phrase) => {
    expect(matchSessionVoiceCommand(phrase)).toEqual({ action: 'stop' });
  });
});

describe('matchSessionVoiceCommand — leaves normal capture alone', () => {
  it.each([
    'start dinner at 6 with Sam',
    'remind me to email the professor',
    'add lunch with Maria tomorrow at noon',
    'stop by the store after class',
    'time to submit the essay tomorrow',
    'time for lunch with Maria',
    '',
  ])('"%s" → null', (phrase) => {
    expect(matchSessionVoiceCommand(phrase)).toBeNull();
  });
});
