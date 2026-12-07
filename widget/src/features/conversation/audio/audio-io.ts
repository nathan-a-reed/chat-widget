/** The microphone and speaker of one conversation, so the session can run without a browser. */
export interface AudioIO {
  /**
   * Asks for the microphone and starts capture. `onCapture` receives 16-bit PCM, mono, 16 kHz.
   * Rejects with MicrophoneError when the microphone is refused or missing.
   */
  open(onCapture: (pcm: Int16Array) => void): Promise<void>;
  /** Queues agent speech: 16-bit PCM, mono, 24 kHz. */
  play(pcm: Int16Array): void;
  /** Drops queued agent speech that has not played yet. */
  flush(): void;
  /** Stops capture and playback and releases the microphone. */
  close(): void;
}

/**
 * Creates the audio for a new conversation. It is called synchronously in the click that starts
 * the conversation, because iOS only starts audio created during a user gesture.
 */
export type CreateAudio = () => AudioIO;

export class MicrophoneError extends Error {
  override name = 'MicrophoneError';
  readonly reason: 'denied' | 'unavailable';

  constructor(reason: 'denied' | 'unavailable', options?: ErrorOptions) {
    super(`Microphone ${reason}`, options);
    this.reason = reason;
  }
}
