import { parseArgs } from 'node:util';
import { outputSampleRate, readReplyWav, tone } from './audio.ts';
import { scenarios } from './mock-conversation.ts';
import { startMockAgent } from './server.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8081' },
    'reply-audio': { type: 'string' },
    'max-duration': { type: 'string', default: '600' },
  },
});

const replyAudioPath = values['reply-audio'];
const agent = await startMockAgent({
  port: Number(values.port),
  maxDurationSeconds: Number(values['max-duration']),
  replyAudio: replyAudioPath ? readReplyWav(replyAudioPath) : tone(1, 440, outputSampleRate),
});

console.log(`Mock agent listening on ${agent.url}`);
console.log(`Scenarios (?scenario=<name>): ${scenarios.join(', ')}`);

process.once('SIGINT', () => {
  void agent.close().then(() => process.exit(0));
});
