/**
 * Voice command matcher for session tracking — "start tracking my psych essay",
 * "stop the timer", "track my commute".
 *
 * This module deliberately does NOT touch src/ai/classify.ts. It exports a pure
 * matcher the voice-capture integration can call BEFORE (or alongside) the
 * classifier: if `matchSessionVoiceCommand(transcript)` returns a command, the
 * integrator starts/stops a session via SessionsContext instead of creating an
 * event/reminder. Pure + unit-tested.
 */

import type { SessionKind } from '@/types/sessions';

export type SessionVoiceCommand =
  | { action: 'start'; kind: SessionKind; label: string; courseOrTag?: string }
  | { action: 'stop' };

const START_VERBS = /^(?:start|begin|track|time)\b/;
const STOP_RE =
  /^(?:stop|end|finish|pause)\b.*\b(?:track(?:ing)?|tim(?:er|ing)|session|clock)\b|^(?:stop|end|finish) (?:the )?(?:session|timer)$|^i'?m done (?:with|working)\b/;

/** Words that identify a session kind inside the spoken label. */
const KIND_HINTS: { kind: SessionKind; re: RegExp }[] = [
  { kind: 'commute', re: /\b(commut\w*|drive|driving|bus|train|ride|riding)\b/ },
  { kind: 'workout', re: /\b(work\s?out|gym|run(?:ning)?|lift(?:ing)?|exercise)\b/ },
  { kind: 'shift', re: /\bshifts?\b/ },
  {
    kind: 'assignment',
    re: /\b(assignments?|essays?|papers?|homework|problem sets?|labs? report|lab reports?|projects?)\b/,
  },
  { kind: 'study', re: /\b(study(?:ing)?|reading|review(?:ing)?|revis(?:e|ing)|class|lecture)\b/ },
];

function inferKind(text: string): SessionKind {
  for (const { kind, re } of KIND_HINTS) if (re.test(text)) return kind;
  return 'other';
}

/** "for PSY 101" / "for psych" tail → courseOrTag. */
const FOR_TAG_RE = /\bfor (?:my |the )?([\w][\w &-]{0,40})$/;

function cleanLabel(raw: string): string {
  return raw
    .replace(/\b(please|now|a|an|my|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Match "start/stop tracking X" style phrases from a voice transcript.
 * Returns null when the transcript is not a session command (so the normal
 * capture pipeline can proceed).
 */
export function matchSessionVoiceCommand(transcript: string): SessionVoiceCommand | null {
  const text = transcript
    .toLowerCase()
    // iOS autocorrect / Whisper emit a curly apostrophe (U+2019); fold to a
    // straight one so "I'm done working" still matches the stop pattern.
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[.,!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  if (STOP_RE.test(text)) return { action: 'stop' };

  if (!START_VERBS.test(text)) return null;

  // Require a tracking-ish verb phrase so plain "start dinner at 6" isn't stolen
  // from the event classifier: "start tracking…", "start timing…", "track my…",
  // "start a study session…", "time my commute…". "time" additionally requires
  // an article/possessive so noun phrases like "time to submit the essay" fall
  // through to the classifier instead of starting a phantom session.
  const m = text.match(
    /^(?:start|begin) (?:tracking|timing|a timer (?:for|on)|(?:a |the )?(?:study|work|workout|commute)? ?session (?:for|on)?)\s*(.*)$|^(?:track (?:my |the |a )?|time (?:my |the |a ))(.*)$/,
  );
  if (!m) return null;

  const rest = (m[1] ?? m[2] ?? '').trim();
  if (!rest && !/session/.test(text)) return null;

  const kind = inferKind(rest || text);

  let courseOrTag: string | undefined;
  let labelSource = rest;
  const tagMatch = rest.match(FOR_TAG_RE);
  if (tagMatch) {
    courseOrTag = tagMatch[1].trim();
    labelSource = rest.slice(0, tagMatch.index).trim();
  }

  const label = cleanLabel(labelSource) || kind;
  return { action: 'start', kind, label, ...(courseOrTag ? { courseOrTag } : {}) };
}
