import { IOSOutputFormat, RecordingPresets } from 'expo-audio';

/**
 * whisper.cpp wants 16 kHz mono PCM. Record WAV so transcription is accurate.
 * Shared by the Ramble mic and the quick-record deep-link target.
 * NOTE: the exact audio-format → whisper handoff is the finicky bit; verify on device.
 */
export const WHISPER_RECORDING = {
  ...RecordingPresets.HIGH_QUALITY,
  extension: '.wav',
  sampleRate: 16000,
  numberOfChannels: 1,
  ios: {
    ...RecordingPresets.HIGH_QUALITY.ios,
    extension: '.wav',
    outputFormat: IOSOutputFormat.LINEARPCM,
    sampleRate: 16000,
    numberOfChannels: 1,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
};
