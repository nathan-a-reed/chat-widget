import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import type { Plugin } from 'vite';

export const schemaPath = fileURLToPath(
  new URL('../protocol/conversation.schema.json', import.meta.url),
);

// Loaded with require because the module is CommonJS with its function on `exports.default`.
const { default: ucs2length } = createRequire(import.meta.url)(
  'ajv/dist/runtime/ucs2length.js',
) as { default: (value: string) => number };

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
      return validatorModule();
    },
  };
}

/**
 * ES module source exporting `validateClientMessage` and `validateServerMessage`. It imports
 * nothing: Ajv's output loads a CommonJS string-length helper, whose default import resolves
 * differently in Vite's dev server than in the build, so the helper's source is inlined.
 */
export function validatorModule(): string {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as { $id: string };
  const ajv = new Ajv2020({ code: { source: true, esm: true } });
  ajv.addSchema(schema);
  const code = standaloneCode(ajv, {
    validateClientMessage: `${schema.$id}#/$defs/clientMessage`,
    validateServerMessage: `${schema.$id}#/$defs/serverMessage`,
  });
  return `${ucs2length.toString()}\n${code.replaceAll(
    'require("ajv/dist/runtime/ucs2length").default',
    ucs2length.name,
  )}`;
}
