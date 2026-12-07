import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { MockConversation, scenarios, type Scenario } from './mock-conversation.ts';

export interface MockAgentOptions {
  readonly port: number;
  readonly host?: string;
  /** Agent speech, 16-bit PCM, mono, 24 kHz. */
  readonly replyAudio: Int16Array;
  readonly maxDurationSeconds: number;
}

export interface MockAgent {
  /** WebSocket URL to connect to; add `?scenario=<name>` to pick a scenario. */
  readonly url: string;
  close(): Promise<void>;
}

function scenarioFrom(requestUrl: string | undefined): Scenario | undefined {
  const requested = new URL(requestUrl ?? '/', 'ws://localhost').searchParams.get('scenario');
  if (requested === null) {
    return 'reply';
  }
  return scenarios.find((scenario) => scenario === requested);
}

/** Serves the conversation protocol on a local WebSocket, one MockConversation per connection. */
export async function startMockAgent(options: MockAgentOptions): Promise<MockAgent> {
  const server = new WebSocketServer({ host: options.host ?? '127.0.0.1', port: options.port });

  server.on('connection', (socket, request) => {
    const scenario = scenarioFrom(request.url);
    if (!scenario) {
      socket.close(1008, `Unknown scenario; use one of: ${scenarios.join(', ')}`);
      return;
    }
    const conversation = new MockConversation({
      scenario,
      replyAudio: options.replyAudio,
      maxDurationSeconds: options.maxDurationSeconds,
      send: (message) => {
        socket.send(JSON.stringify(message));
      },
      close: (code) => {
        socket.close(code);
      },
    });
    const deadline = setTimeout(() => {
      conversation.expire();
    }, options.maxDurationSeconds * 1000);

    socket.on('message', (data, isBinary) => {
      // The protocol only uses text frames; a binary frame fails validation like any bad message.
      conversation.receive(!isBinary && Buffer.isBuffer(data) ? data.toString('utf8') : '');
    });
    socket.on('close', () => {
      clearTimeout(deadline);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { address, port } = server.address() as AddressInfo;

  return {
    url: `ws://${address}:${String(port)}/ws`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of server.clients) {
          client.terminate();
        }
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      }),
  };
}
