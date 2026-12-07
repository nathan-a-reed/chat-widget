import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../protocol/conversation.schema.json' with { type: 'json' };
import type { ClientMessage } from '../src/protocol/messages.ts';

const ajv = new Ajv2020();
ajv.addSchema(schema);
const validate = (() => {
  const compiled = ajv.getSchema(`${schema.$id}#/$defs/clientMessage`);
  if (!compiled) {
    throw new Error('The protocol schema has no clientMessage definition');
  }
  return compiled;
})();

export function isClientMessage(message: unknown): message is ClientMessage {
  return validate(message) === true;
}
