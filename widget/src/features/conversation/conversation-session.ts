import {
  audioMessage,
  endMessage,
  parseServerMessage,
  ProtocolError,
  startMessage,
} from '../../protocol/codec.ts';
import type { ClientMessage, ServerMessage } from '../../protocol/messages.ts';
import { decodePcm } from '../../protocol/pcm.ts';
import { MicrophoneError, type AudioIO, type CreateAudio } from './audio/audio-io.ts';
import {
  initialState,
  isActive,
  nextState,
  type ConversationEvent,
  type ConversationState,
} from './conversation-state.ts';
import { SessionRefused } from './session-refused.ts';

export interface ConversationSessionOptions {
  readonly createAudio: CreateAudio;
  /**
   * Resolves the single-use WebSocket URL for a new conversation. Rejects with
   * `SessionRefused` when the visitor should see why.
   */
  readonly requestSessionUrl: () => Promise<string>;
}

/** Resources of one conversation; replaced on every start, so late events of an old one are ignored. */
interface Attempt {
  readonly audio: AudioIO;
  socket?: WebSocket;
  opened: boolean;
}

/**
 * Runs conversations: microphone, connection to the agent, and the conversation states.
 * React reads it through `subscribe` and `getState`.
 */
export class ConversationSession {
  private state: ConversationState = initialState;
  private attempt: Attempt | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly options: ConversationSessionOptions;

  constructor(options: ConversationSessionOptions) {
    this.options = options;
  }

  readonly getState = (): ConversationState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Starts a conversation. Call it directly from the click handler; see CreateAudio. */
  start(): void {
    if (isActive(this.state)) {
      return;
    }
    const attempt: Attempt = { audio: this.options.createAudio(), opened: false };
    this.attempt = attempt;
    this.dispatch({ type: 'start' });
    void this.connect(attempt);
  }

  /** Ends the conversation: asks the agent to end it when live, otherwise stops at once. */
  end(): void {
    const socket = this.attempt?.socket;
    if (this.state.status === 'live' && socket?.readyState === WebSocket.OPEN) {
      send(socket, endMessage());
    } else {
      this.dispatch({ type: 'ended', reason: 'visitor_ended' });
    }
  }

  /** Releases the microphone and connection, for when the frame goes away. */
  dispose(): void {
    this.release();
  }

  private async connect(attempt: Attempt): Promise<void> {
    try {
      await attempt.audio.open((pcm) => {
        this.capture(attempt, pcm);
      });
    } catch (error) {
      if (error instanceof MicrophoneError) {
        this.handle(
          attempt,
          error.reason === 'denied'
            ? { type: 'microphone-denied' }
            : { type: 'failed', failure: 'microphone_unavailable' },
        );
      } else {
        this.handle(attempt, { type: 'failed', failure: 'audio_unavailable' });
      }
      return;
    }
    if (this.attempt !== attempt) {
      return;
    }
    this.dispatch({ type: 'microphone-ready' });

    let url: string;
    try {
      url = await this.options.requestSessionUrl();
    } catch (error) {
      this.handle(
        attempt,
        error instanceof SessionRefused
          ? error.event
          : { type: 'failed', failure: 'connection_failed' },
      );
      return;
    }
    if (this.attempt !== attempt) {
      return;
    }

    const socket = new WebSocket(url);
    attempt.socket = socket;
    socket.addEventListener('open', () => {
      attempt.opened = true;
      send(socket, startMessage());
    });
    socket.addEventListener('message', (event: MessageEvent<unknown>) => {
      this.receive(attempt, event.data);
    });
    socket.addEventListener('close', () => {
      // A conversation ends with an end or error message before the close; anything else is a drop.
      this.handle(attempt, {
        type: 'failed',
        failure: attempt.opened ? 'connection_lost' : 'connection_failed',
      });
    });
  }

  private receive(attempt: Attempt, data: unknown): void {
    let message: ServerMessage;
    try {
      if (typeof data !== 'string') {
        throw new ProtocolError('The protocol only uses text frames');
      }
      message = parseServerMessage(data);
    } catch (error) {
      if (error instanceof ProtocolError) {
        this.handle(attempt, { type: 'failed', failure: 'unexpected_message' });
        return;
      }
      throw error;
    }

    switch (message.type) {
      case 'ready':
        this.handle(attempt, { type: 'ready' });
        break;
      case 'audio':
        if (this.attempt === attempt && this.state.status === 'live') {
          attempt.audio.play(decodePcm(message.data));
        }
        break;
      case 'interrupted':
        attempt.audio.flush();
        break;
      case 'transcript':
        // Captions arrive with CHAT-15.
        break;
      case 'limit_reached':
        this.handle(attempt, {
          type: 'limit-reached',
          limit: message.limit,
          resetsAt: message.resetsAt,
        });
        break;
      case 'error':
        this.handle(attempt, { type: 'failed', failure: message.code });
        break;
      case 'end':
        this.handle(attempt, { type: 'ended', reason: message.reason });
        break;
    }
  }

  private capture(attempt: Attempt, pcm: Int16Array): void {
    if (this.attempt === attempt && this.state.status === 'live' && attempt.socket) {
      send(attempt.socket, audioMessage(pcm));
    }
  }

  /** Applies an event from one attempt, unless a newer attempt has replaced it. */
  private handle(attempt: Attempt, event: ConversationEvent): void {
    if (this.attempt === attempt) {
      this.dispatch(event);
    }
  }

  private dispatch(event: ConversationEvent): void {
    const state = nextState(this.state, event);
    if (state === this.state) {
      return;
    }
    this.state = state;
    if (!isActive(state)) {
      this.release();
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  private release(): void {
    const attempt = this.attempt;
    if (!attempt) {
      return;
    }
    this.attempt = undefined;
    attempt.audio.close();
    attempt.socket?.close();
  }
}

function send(socket: WebSocket, message: ClientMessage): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}
