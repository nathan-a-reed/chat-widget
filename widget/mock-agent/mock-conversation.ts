import { decodePcm, encodePcm } from '../src/protocol/pcm.ts';
import type { ErrorCode, ServerMessage } from '../src/protocol/messages.ts';
import { inputSampleRate, isVoiced, outputSampleRate } from './audio.ts';
import { isClientMessage } from './client-validation.ts';

export const scenarios = [
  'reply',
  'limit_reached',
  'model_unavailable',
  'session_unavailable',
] as const;
export type Scenario = (typeof scenarios)[number];

export interface MockConversationOptions {
  readonly send: (message: ServerMessage) => void;
  readonly close: (code: number) => void;
  readonly scenario: Scenario;
  /** Agent speech, 16-bit PCM, mono, 24 kHz. */
  readonly replyAudio: Int16Array;
  readonly maxDurationSeconds: number;
  /** Silence after speech that ends the visitor's turn. */
  readonly pauseSeconds?: number;
  /** Silence that ends the conversation. */
  readonly idleSeconds?: number;
  /** Clock for `resetsAt` in the limit scenario. */
  readonly now?: () => Date;
}

const closeCodes: Record<ErrorCode, number> = {
  bad_request: 1008,
  session_unavailable: 1008,
  model_unavailable: 1011,
  content_blocked: 1008,
  internal: 1011,
};

const maxReplyChunkSamples = outputSampleRate;
const visitorWindowMilliseconds = 5 * 60 * 60 * 1000;

/**
 * One conversation with the mock agent. It follows the protocol's message order without any
 * model: after the visitor speaks and pauses, it answers with a fixed transcript and audio.
 *
 * Time is measured in microphone audio received, which arrives in real time from the widget,
 * so behavior is deterministic in tests that send audio faster than real time.
 */
export class MockConversation {
  private state: 'awaiting_start' | 'listening' | 'ended' = 'awaiting_start';
  private heardVoice = false;
  private voicedSamples = 0;
  private silentSamples = 0;
  /** Samples of microphone audio left before the reply would finish playing. */
  private replySamplesRemaining = 0;
  private turns = 0;
  private readonly pauseSamples: number;
  private readonly idleSamples: number;

  private readonly options: MockConversationOptions;

  constructor(options: MockConversationOptions) {
    this.options = options;
    this.pauseSamples = (options.pauseSeconds ?? 0.6) * inputSampleRate;
    this.idleSamples = (options.idleSeconds ?? 60) * inputSampleRate;
  }

  receive(raw: string): void {
    if (this.state === 'ended') {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.fail('bad_request', 'The widget sent a message that is not JSON.');
      return;
    }
    if (!isClientMessage(message)) {
      this.fail('bad_request', 'The widget sent a message the protocol does not allow.');
      return;
    }
    if (this.state === 'awaiting_start') {
      if (message.type === 'start') {
        this.start();
      } else {
        this.fail('bad_request', 'The first message must be start.');
      }
      return;
    }
    if (message.type === 'audio') {
      this.hear(decodePcm(message.data));
    } else if (message.type === 'end') {
      this.end('visitor_ended');
    } else {
      this.fail('bad_request', 'The conversation has already started.');
    }
  }

  /** Called by the server when the conversation reaches its maximum duration. */
  expire(): void {
    if (this.state === 'listening') {
      this.end('max_duration');
    }
  }

  get ended(): boolean {
    return this.state === 'ended';
  }

  private start(): void {
    if (this.options.scenario === 'session_unavailable') {
      this.fail('session_unavailable', 'This conversation link has expired. Start again.');
      return;
    }
    if (this.options.scenario === 'model_unavailable') {
      this.fail(
        'model_unavailable',
        'The voice service is unavailable. Try again in a few minutes.',
      );
      return;
    }
    this.state = 'listening';
    this.options.send({ type: 'ready', maxDurationSeconds: this.options.maxDurationSeconds });
  }

  private hear(samples: Int16Array): void {
    const voiced = isVoiced(samples);
    if (this.replySamplesRemaining > 0) {
      if (voiced) {
        this.replySamplesRemaining = 0;
        this.options.send({ type: 'interrupted' });
      } else {
        this.replySamplesRemaining = Math.max(0, this.replySamplesRemaining - samples.length);
      }
    }

    if (voiced) {
      this.heardVoice = true;
      this.voicedSamples += samples.length;
      this.silentSamples = 0;
      return;
    }
    this.silentSamples += samples.length;
    if (this.heardVoice && this.silentSamples >= this.pauseSamples) {
      this.reply();
    } else if (
      !this.heardVoice &&
      this.replySamplesRemaining === 0 &&
      this.silentSamples >= this.idleSamples
    ) {
      this.end('idle');
    }
  }

  private reply(): void {
    const spokenSeconds = (this.voicedSamples / inputSampleRate).toFixed(1);
    this.heardVoice = false;
    this.voicedSamples = 0;
    this.silentSamples = 0;
    this.turns += 1;

    const { send, replyAudio } = this.options;
    const text = `This is the mock agent, answering turn ${String(this.turns)}.`;
    send({ type: 'transcript', role: 'user', text: `(${spokenSeconds} s of speech)`, final: true });
    send({ type: 'transcript', role: 'assistant', text, final: false });
    for (let offset = 0; offset < replyAudio.length; offset += maxReplyChunkSamples) {
      send({
        type: 'audio',
        data: encodePcm(replyAudio.subarray(offset, offset + maxReplyChunkSamples)),
      });
    }
    send({ type: 'transcript', role: 'assistant', text, final: true });
    this.replySamplesRemaining = Math.ceil(
      (replyAudio.length / outputSampleRate) * inputSampleRate,
    );

    if (this.options.scenario === 'limit_reached') {
      const now = this.options.now?.() ?? new Date();
      const resetsAt = new Date(now.getTime() + visitorWindowMilliseconds);
      send({
        type: 'limit_reached',
        limit: 'visitor_window',
        resetsAt: `${resetsAt.toISOString().slice(0, 19)}Z`,
      });
      this.end('limit_reached');
    }
  }

  private end(reason: 'visitor_ended' | 'idle' | 'max_duration' | 'limit_reached'): void {
    this.state = 'ended';
    this.options.send({ type: 'end', reason });
    this.options.close(1000);
  }

  private fail(code: ErrorCode, message: string): void {
    this.state = 'ended';
    this.options.send({ type: 'error', code, message });
    this.options.close(closeCodes[code]);
  }
}
