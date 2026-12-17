/**
 * The walkthrough's lines, recorded. One clip per step and language, named by
 * the step's translation key. A language with no clips here is read by the
 * phone's own voice instead (src/services/tourVoice.ts).
 *
 * Made 2026-11-19 with a stock voice ("Juno", ElevenLabs engine, through
 * Higgsfield). If a line's words change in translations.ts, its clip has to be
 * recorded again or it will say the old words.
 */
export const TOUR_CLIPS: Record<string, Record<string, number>> = {
  en: {
    'tour.g1': require('../../assets/tour/en/g1.mp3'),
    'tour.g2': require('../../assets/tour/en/g2.mp3'),
    'tour.g3': require('../../assets/tour/en/g3.mp3'),
    'tour.g4': require('../../assets/tour/en/g4.mp3'),
    'tour.g5': require('../../assets/tour/en/g5.mp3'),
    'tour.g6': require('../../assets/tour/en/g6.mp3'),
    'tour.g7': require('../../assets/tour/en/g7.mp3'),
    'tour.g8': require('../../assets/tour/en/g8.mp3'),
    'tour.g9': require('../../assets/tour/en/g9.mp3'),
    'tour.g10': require('../../assets/tour/en/g10.mp3'),
    'tour.g11': require('../../assets/tour/en/g11.mp3'),
    'tour.g12': require('../../assets/tour/en/g12.mp3'),
    'tour.g13': require('../../assets/tour/en/g13.mp3'),
    'tour.g14': require('../../assets/tour/en/g14.mp3'),
    'tour.g15': require('../../assets/tour/en/g15.mp3'),
    'tour.g16': require('../../assets/tour/en/g16.mp3'),
    'tour.g17': require('../../assets/tour/en/g17.mp3'),
    'tour.g18': require('../../assets/tour/en/g18.mp3'),
  },
  es: {
    'tour.g1': require('../../assets/tour/es/g1.mp3'),
    'tour.g2': require('../../assets/tour/es/g2.mp3'),
    'tour.g3': require('../../assets/tour/es/g3.mp3'),
    'tour.g4': require('../../assets/tour/es/g4.mp3'),
    'tour.g5': require('../../assets/tour/es/g5.mp3'),
    'tour.g6': require('../../assets/tour/es/g6.mp3'),
    'tour.g7': require('../../assets/tour/es/g7.mp3'),
    'tour.g8': require('../../assets/tour/es/g8.mp3'),
    'tour.g9': require('../../assets/tour/es/g9.mp3'),
    'tour.g10': require('../../assets/tour/es/g10.mp3'),
    'tour.g11': require('../../assets/tour/es/g11.mp3'),
    'tour.g12': require('../../assets/tour/es/g12.mp3'),
    'tour.g13': require('../../assets/tour/es/g13.mp3'),
    'tour.g14': require('../../assets/tour/es/g14.mp3'),
    'tour.g15': require('../../assets/tour/es/g15.mp3'),
    'tour.g16': require('../../assets/tour/es/g16.mp3'),
    'tour.g17': require('../../assets/tour/es/g17.mp3'),
    'tour.g18': require('../../assets/tour/es/g18.mp3'),
  },
};
