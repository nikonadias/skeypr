import { AudioContext, AudioManager, AudioRecorder, decodePCMInBase64, type AudioBufferQueueSourceNode } from 'react-native-audio-api';

import { chunkLevel, LIVE_IN_RATE, LIVE_OUT_RATE } from './liveVoice';

/**
 * The microphone and the speaker for Skeypr Voice. The recorder runs through
 * Apple's voice processing (echo cancellation, noise suppression), which is
 * what lets the person talk over Skeypr without Skeypr hearing itself.
 * Replies play through a buffer queue so chunks land back to back, and a
 * flush drops whatever is queued the moment the person interrupts.
 */
export class LiveAudio {
  private recorder: AudioRecorder | null = null;
  private context: AudioContext | null = null;
  private queue: AudioBufferQueueSourceNode | null = null;
  private outLevel = 0;

  /** Ask for the microphone. False means the person said no in Settings. */
  static async permitted(): Promise<boolean> {
    return (await AudioManager.requestRecordingPermissions()) === 'Granted';
  }

  async start(onChunk: (samples: Float32Array, level: number) => void): Promise<void> {
    AudioManager.setSystemOptions({
      ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['defaultToSpeaker', 'allowBluetoothHFP'] },
      android: { mode: 'inCommunication' },
    });
    await AudioManager.setAudioSessionActivity(true);
    this.context = new AudioContext({ sampleRate: LIVE_OUT_RATE });
    this.startQueue();
    this.recorder = new AudioRecorder({ iosVoiceProcessing: true, androidInputPreset: 'voiceCommunication' });
    this.recorder.onAudioReady({ sampleRate: LIVE_IN_RATE, bufferLength: LIVE_IN_RATE / 10, channelCount: 1 }, (e) => {
      const samples = e.buffer.getChannelData(0);
      onChunk(samples, chunkLevel(samples));
    });
    const started = await this.recorder.start();
    if (started.status === 'error') throw new Error(started.message);
  }

  private startQueue() {
    if (!this.context) return;
    this.queue = this.context.createBufferQueueSource();
    this.queue.connect(this.context.destination);
    this.queue.start();
  }

  /** One chunk of Skeypr's voice. */
  async play(b64: string, rate: number = LIVE_OUT_RATE): Promise<void> {
    if (!this.queue) return;
    const buffer = await decodePCMInBase64(b64, rate, 1, true);
    this.outLevel = chunkLevel(buffer.getChannelData(0));
    this.queue?.enqueueBuffer(buffer);
  }

  /** Loudness of the last chunk Skeypr spoke, for the orb. */
  get speakingLevel(): number {
    return this.outLevel;
  }

  /** The person talked over Skeypr: drop what is queued. */
  flush(): void {
    this.outLevel = 0;
    this.queue?.clearBuffers();
  }

  async stop(): Promise<void> {
    this.recorder?.clearOnAudioReady();
    await this.recorder?.stop().catch(() => undefined);
    this.recorder = null;
    try {
      this.queue?.stop();
    } catch {
      // never started
    }
    this.queue = null;
    await this.context?.close().catch(() => undefined);
    this.context = null;
    await AudioManager.setAudioSessionActivity(false).catch(() => undefined);
  }
}
