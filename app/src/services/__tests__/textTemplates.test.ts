import {
  firstName,
  renderTemplate,
  SEED_TEMPLATES,
  smsUrl,
  touchNoteForBody,
} from '../textTemplates';

describe('firstName', () => {
  it('takes the first word, trimming whitespace', () => {
    expect(firstName('Ada Lovelace')).toBe('Ada');
    expect(firstName('  Grace   Hopper ')).toBe('Grace');
    expect(firstName('Cher')).toBe('Cher');
    expect(firstName('')).toBe('');
  });
});

describe('renderTemplate', () => {
  const contact = { name: 'Ada Lovelace', company: 'Analytical Engines' };

  it('substitutes {name}, {fullName} and {company}', () => {
    expect(renderTemplate('Hi {name} of {company}, I mean {fullName}!', contact)).toBe(
      'Hi Ada of Analytical Engines, I mean Ada Lovelace!',
    );
  });

  it('repeated placeholders are all replaced', () => {
    expect(renderTemplate('{name} {name}', contact)).toBe('Ada Ada');
  });

  it('missing company collapses to empty string', () => {
    expect(renderTemplate('From {company}.', { name: 'Ada Lovelace' })).toBe('From .');
  });

  it('unknown placeholders stay verbatim (visible, not silently dropped)', () => {
    expect(renderTemplate('Hi {nmae}', contact)).toBe('Hi {nmae}');
  });
});

describe('smsUrl', () => {
  it('bare url without body', () => {
    expect(smsUrl('415-555-0100')).toBe('sms:415-555-0100');
  });

  it('iOS uses & before body, Android uses ?', () => {
    expect(smsUrl('4155550100', 'Hi there', 'ios')).toBe('sms:4155550100&body=Hi%20there');
    expect(smsUrl('4155550100', 'Hi there', 'android')).toBe('sms:4155550100?body=Hi%20there');
  });

  it('encodes phone and body', () => {
    expect(smsUrl('+1 415 555 0100', 'A&B?', 'ios')).toBe(
      'sms:%2B1%20415%20555%200100&body=A%26B%3F',
    );
  });
});

describe('touchNoteForBody', () => {
  it('flattens whitespace and passes short bodies through', () => {
    expect(touchNoteForBody('Hi\n  there')).toBe('Hi there');
  });

  it('truncates long bodies with an ellipsis at the cap', () => {
    const long = 'x'.repeat(200);
    const note = touchNoteForBody(long);
    expect(note.length).toBe(120);
    expect(note.endsWith('…')).toBe(true);
  });
});

describe('SEED_TEMPLATES', () => {
  it('every seed demonstrates the {name} placeholder', () => {
    expect(SEED_TEMPLATES.length).toBeGreaterThan(0);
    SEED_TEMPLATES.forEach((s) => {
      expect(s.body).toContain('{name}');
      expect(s.name.trim().length).toBeGreaterThan(0);
    });
  });
});
