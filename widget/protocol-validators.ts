import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import type { Plugin } from 'vite';

export const schemaPath = fileURLToPath(
  new URL('../protocol/conversation.schema.json', import.meta.url),
);

const moduleId = 'virtual:protocol-validators';
const resolvedModuleId = `\0${moduleId}`;

/**
 * Compiles the protocol schema into validator functions at build time. Ajv's runtime compiler
 * uses `new Function`, which the widget's CSP forbids, so the browser only ever runs this
 * generated code.
 */
export function protocolValidators(): Plugin {
  return {
    name: 'protocol-validators',
    resolveId(source) {
      return source === moduleId ? resolvedModuleId : undefined;
    },
    load(id) {
      if (id !== resolvedModuleId) {
        return undefined;
      }
      this.addWatchFile(schemaPath);
      const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as { $id: string };
      const ajv = new Ajv2020({ code: { source: true, esm: true } });
      ajv.addSchema(schema);
      const code = standaloneCode(ajv, {
        validateClientMessage: `${schema.$id}#/$defs/clientMessage`,
        validateServerMessage: `${schema.$id}#/$defs/serverMessage`,
      });
      // Ajv's ESM output still loads its string-length helper with require().
      return `import ucs2length from 'ajv/dist/runtime/ucs2length.js';\n${code.replaceAll(
        'require("ajv/dist/runtime/ucs2length").default',
        'ucs2length',
      )}`;
    },
  };
}
