import { parseTranslations, translatable } from '@/services/userText';

jest.mock('@/ai/agent', () => ({ agentTurn: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

describe('user text', () => {
  it('skips numbers and symbols', () => {
    expect(translatable('Dentist')).toBe(true);
    expect(translatable('2026')).toBe(false);
    expect(translatable('x')).toBe(false);
    expect(translatable('a'.repeat(200))).toBe(false);
  });
  it('pairs each text with its copy', () => {
    expect(parseTranslations('["Trabajo","Dentista"]', ['Work', 'Dentist'])).toEqual({ Work: 'Trabajo', Dentist: 'Dentista' });
  });
  it('finds the array inside stray prose', () => {
    expect(parseTranslations('Here: ["Trabajo"] done', ['Work'])).toEqual({ Work: 'Trabajo' });
  });
  it('drops a reply of the wrong length or shape', () => {
    expect(parseTranslations('["Trabajo"]', ['Work', 'Dentist'])).toEqual({});
    expect(parseTranslations('nope', ['Work'])).toEqual({});
  });
});
