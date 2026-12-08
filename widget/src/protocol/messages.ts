/** Types for `protocol/conversation.schema.json`, which is the contract. Keep the two in step. */

export const protocolVersion = 1;

export type Role = 'user' | 'assistant';

export type Limit =
  | 'conversation'
  | 'visitor_window'
  | 'visitor_month'
  | 'network_window'
  | 'site_month'
  | 'global_day'
  | 'global_month';

export type ErrorCode =
  'bad_request' | 'session_unavailable' | 'model_unavailable' | 'content_blocked' | 'internal';

export type EndReason =
  'visitor_ended' | 'idle' | 'max_duration' | 'limit_reached' | 'service_paused';

export type ClientMessage =
  | { type: 'start'; protocolVersion: typeof protocolVersion }
  | { type: 'audio'; data: string }
  | { type: 'end' };

export type ServerMessage =
  | { type: 'ready'; maxDurationSeconds: number }
  | { type: 'audio'; data: string }
  | { type: 'transcript'; role: Role; text: string; final: boolean }
  | { type: 'interrupted' }
  | { type: 'limit_reached'; limit: Limit; resetsAt: string | null }
  | { type: 'error'; code: ErrorCode; message: string }
  | { type: 'end'; reason: EndReason };
