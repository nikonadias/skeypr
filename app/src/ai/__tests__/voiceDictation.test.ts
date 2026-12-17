import { appendTranscript } from '@/ai/dictationText';

describe('dictating into a field that already has words in it', () => {
  it('takes the transcript whole when the field is empty', () => {
    expect(appendTranscript('', 'call the plumber')).toBe('call the plumber');
  });

  it('appends rather than replacing, so dictation extends a started note', () => {
    expect(appendTranscript('Met Dana at the expo.', 'She runs ops.')).toBe(
      'Met Dana at the expo. She runs ops.',
    );
  });

  it('does not double the space when the field ends in one', () => {
    // The field commonly ends in a space — the user tapped the mic mid-sentence.
    expect(appendTranscript('Met Dana. ', 'She runs ops.')).toBe('Met Dana. She runs ops.');
  });

  it('treats a whitespace-only field as empty', () => {
    expect(appendTranscript('   ', 'she runs ops')).toBe('she runs ops');
  });

  it('keeps a trailing newline from collapsing into the transcript', () => {
    expect(appendTranscript('line one\n', 'line two')).toBe('line one line two');
  });
});
