import { describe, expect, it } from 'vitest';
import { validatorModule } from '../../protocol-validators.ts';

describe('generated validator module', () => {
  it('runs with nothing to resolve, as the dev server and the build both load it', async () => {
    // A data: URL module cannot resolve imports, so any import left in the code fails here.
    const validators = (await import(
      `data:text/javascript,${encodeURIComponent(validatorModule())}`
    )) as { validateServerMessage: (message: unknown) => boolean };

    expect(
      validators.validateServerMessage({
        type: 'transcript',
        role: 'assistant',
        text: 'Hello',
        final: true,
      }),
    ).toBe(true);
  });
});
