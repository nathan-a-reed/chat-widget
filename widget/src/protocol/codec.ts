import { validateClientMessage, validateServerMessage } from 'virtual:protocol-validators';
import { protocolVersion, type ClientMessage, type ServerMessage } from './messages.ts';
import { encodePcm } from './pcm.ts';

export class ProtocolError extends Error {
  override name = 'ProtocolError';
}

/** Parses one text frame from the agent, throwing ProtocolError if it breaks the schema. */
export function parseServerMessage(raw: string): ServerMessage {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch (error) {
    throw new ProtocolError('Message is not JSON', { cause: error });
  }
  if (!validateServerMessage(message)) {
    throw new ProtocolError('Message does not match the server message schema');
  }
  return message as ServerMessage;
}

export function isValidClientMessage(message: unknown): message is ClientMessage {
  return validateClientMessage(message);
}

export function startMessage(): ClientMessage {
  return { type: 'start', protocolVersion };
}

/** Microphone audio as 16-bit PCM, mono, 16 kHz. */
export function audioMessage(pcm: Int16Array): ClientMessage {
  return { type: 'audio', data: encodePcm(pcm) };
}

export function endMessage(): ClientMessage {
  return { type: 'end' };
}
