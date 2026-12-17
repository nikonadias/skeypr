/**
 * Entries typed the way people text. Each of these was confidently wrong
 * before 2026-10-12: "tmrw" was not tomorrow, a bare "at 3" was three in the
 * morning, "cancel my 3pm" booked a new event called "cancel my".
 */
import { heuristicClassifyMulti, type Detected } from '../classify';
import { cleanTitle, heuristicCapture, parseDaypartHour, parseHour, parseRelativeMoment, parseTimeRange } from '../captureText';
import { detectSingleContact } from '../nameList';
import { expandShorthand, isEditRequest } from '../shorthand';

// Monday 12 October 2026, 10:00 local.
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 9, 12, 10, 0, 0));
});
afterEach(() => jest.useRealTimers());

const one = (text: string): Detected => {
  const items = heuristicClassifyMulti(text);
  expect(items).toHaveLength(1);
  return items[0]!;
};

describe('expandShorthand', () => {
  it('writes out texting shorthand', () => {
    expect(expandShorthand('lunch w sarah tmrw')).toBe('lunch with sarah tomorrow');
    expect(expandShorthand('dentist appt nxt tues 2pm')).toBe('dentist appt next tuesday 2pm');
    expect(expandShorthand('mtg w/ investors thurs')).toBe('meeting with investors thursday');
  });

  it('repairs a slip into a scheduling word, and only into one', () => {
    expect(expandShorthand('meetign with carlos')).toBe('meeting with carlos');
    expect(expandShorthand('remidn me')).toBe('remind me');
    expect(expandShorthand('apointment tomorow')).toBe('appointment tomorrow');
    expect(expandShorthand('Marai Lopez, a diner on 5th')).toBe('Marai Lopez, a diner on 5th');
  });

  it('reads sat and sun as days only where a day fits', () => {
    expect(expandShorthand('brunch sat at 11')).toBe('brunch saturday at 11');
    expect(expandShorthand('every sun')).toBe('every sunday');
    expect(expandShorthand('I sat down in the sun')).toBe('I sat down in the sun');
  });

  it('keeps line breaks and is idempotent', () => {
    const list = 'John Smith\nMaria Lopez\nadd them tmrw';
    expect(expandShorthand(list).split('\n')).toHaveLength(3);
    expect(expandShorthand(expandShorthand(list))).toBe(expandShorthand(list));
  });
});

describe('clock times with no am or pm', () => {
  it('reads one to six as the afternoon, unless the phrase says morning', () => {
    expect(parseHour('meeting at 3')).toBe(15);
    expect(parseHour('pick up the kids at 3:30')).toBe(15.5);
    expect(parseHour('wake me up at 6')).toBe(6);
    expect(parseHour('run at 6 in the morning')).toBe(6);
    expect(parseHour('standup at 9')).toBe(9);
    expect(parseHour('dinner at 8')).toBe(20);
    expect(parseHour('flight at 03:30')).toBe(3.5);
  });

  it('reads a bare span when the phrase is about a day', () => {
    expect(parseTimeRange('study saturday 2 to 4')).toEqual({ start: 14, duration: 2 });
    expect(parseTimeRange('investors thursday 10-11:30')).toEqual({ start: 10, duration: 1.5 });
    expect(parseTimeRange('call 305 555-0101')).toBeNull();
    expect(parseTimeRange('read chapters 2 to 4')).toBeNull();
  });

  it('lets a part of the day stand in for a time', () => {
    expect(parseDaypartHour('tomorrow afternoon')).toBe(14);
    expect(parseDaypartHour('this evening')).toBe(18);
    expect(parseDaypartHour('buy milk')).toBeNull();
  });
});

describe('messy entries, typed', () => {
  it('lands a shorthand meeting tomorrow afternoon', () => {
    expect(one('meetign with carlos tmrw at 3')).toEqual({
      type: 'event', title: 'meeting with carlos', date: '2026-10-13', startTime: 15, duration: 1,
    });
  });

  it('reads abbreviated days and a short duration', () => {
    expect(one('call w prospect john from stripe wed 11am 30 min')).toMatchObject({
      type: 'event', title: 'call with prospect john from stripe', date: '2026-10-14', startTime: 11, duration: 0.5,
    });
    expect(one('meeting w investors thurs 10-11:30 at wework brickell')).toMatchObject({
      type: 'event', date: '2026-10-15', startTime: 10, duration: 1.5,
    });
  });

  it('makes an action at a time a reminder, and a span an event', () => {
    expect(one('pick up the kids at 3:30 today')).toMatchObject({ type: 'reminder', title: 'pick up the kids', date: '2026-10-12', time: '15:30' });
    expect(one('submit lab 3 sunday 11:59pm')).toMatchObject({ type: 'reminder', title: 'submit lab 3', date: '2026-10-18', time: '23:59' });
    expect(one('study for eel4730 quiz saturday 2 to 4')).toMatchObject({ type: 'event', date: '2026-10-17', startTime: 14, duration: 2 });
  });

  it('blocks time, using the part of the day', () => {
    expect(one('block 2 hours tomorrow afternoon for deep work')).toEqual({
      type: 'event', title: 'deep work', date: '2026-10-13', startTime: 14, duration: 2,
    });
  });

  it('keeps a look back as a journal line', () => {
    const items = heuristicClassifyMulti('today was rough, didnt sleep and missed the gym. need to reset tomorrow');
    expect(items.map((i) => i.type)).toEqual(['ramble', 'task']);
    expect(heuristicClassifyMulti('missed the gym')).toEqual([{ type: 'ramble', content: 'missed the gym' }]);
  });

  it('tidies titles', () => {
    expect(cleanTitle('gotta send the proposal to acme by thursday')).toBe('send the proposal to acme');
    expect(cleanTitle('coffee with ana tomorrow morning')).toBe('coffee with ana');
    expect(cleanTitle('morning run at 7am')).toBe('morning run');
  });

  it('saves one named person as a contact', () => {
    expect(one('add john smith 305 555 0101 john@acme.com to contacts')).toEqual({
      type: 'contact', name: 'John Smith', phone: '3055550101', email: 'john@acme.com',
    });
    expect(detectSingleContact('add Maria Lopez to my investors list')).toEqual({ name: 'Maria Lopez', list: 'investors' });
    expect(detectSingleContact('add milk to my list')).toBeNull();
    expect(detectSingleContact('add a task to my list')).toBeNull();
  });
});

describe('asking to change something that exists', () => {
  it('is recognised', () => {
    expect(isEditRequest('cancel my 3pm')).toBe(true);
    expect(isEditRequest('move lunch with sarah to 1')).toBe(true);
    expect(isEditRequest('reschedule the dentist to friday')).toBe(true);
    expect(isEditRequest('cancel netflix')).toBe(false);
    expect(isEditRequest('move the car at 5')).toBe(false);
    expect(isEditRequest('lunch with sarah at 1')).toBe(false);
  });

  it('never creates a new event from it', () => {
    expect(heuristicClassifyMulti('cancel my 3pm')).toEqual([{ type: 'ramble', content: 'cancel my 3pm' }]);
    expect(heuristicCapture('cancel my 3pm')).toEqual({ kind: 'note', content: 'cancel my 3pm' });
  });
});

describe('the second batch', () => {
  it('reads a number straight after the day as the hour', () => {
    expect(one('zoom w the team fri 4')).toMatchObject({ type: 'event', title: 'zoom with the team', date: '2026-10-16', startTime: 16 });
    expect(one('breakfast with investors tomorrow 8')).toMatchObject({ type: 'event', title: 'breakfast with investors', startTime: 8 });
    expect(parseHour('pay rent on the 15th')).toBeNull();
    expect(parseHour('trip friday 3 days')).toBeNull();
  });

  it('measures "in 2 hours" from now', () => {
    expect(parseRelativeMoment('in 2 hours')!.getHours()).toBe(12);
    expect(one('remind me in 2 hours to check the oven')).toEqual({ type: 'reminder', title: 'check the oven', date: '2026-10-12', time: '12:00' });
    expect(heuristicCapture('remind me in 20 min to call back')).toMatchObject({ kind: 'reminder', time: '10:20' });
  });

  it('places a short dated phrase with no cue', () => {
    expect(one('movie friday night')).toMatchObject({ type: 'event', title: 'movie', date: '2026-10-16', startTime: 20 });
    expect(one('take out trash tonight')).toEqual({ type: 'task', title: 'take out trash', date: '2026-10-12' });
    expect(one('soccer practice tuesdays and thursdays 5pm')).toMatchObject({ type: 'event', weekdays: [2, 4], startTime: 17 });
  });

  it('hears news of a change as a change, and a birthday wish as an errand', () => {
    expect(isEditRequest('meeting moved to 4')).toBe(true);
    expect(one('text ana happy birthday tomorrow')).toMatchObject({ type: 'reminder', title: 'text ana happy birthday' });
    expect(one('save maria lopez from stripe as a lead')).toEqual({ type: 'contact', name: 'Maria Lopez', company: 'Stripe' });
  });
});
