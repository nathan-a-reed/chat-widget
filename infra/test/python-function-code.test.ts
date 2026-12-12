import { describe, expect, it } from 'vitest';
import { withoutLocalPackages } from '../lib/constructs/python-function-code.ts';

const exported = ['aws-lambda-powertools==3.41.0', '-e ../ledger', 'pydantic==2.14.0'].join('\n');

describe('withoutLocalPackages', () => {
  it('leaves out the local projects that are bundled from source', () => {
    const requirements = withoutLocalPackages(exported, '/repo/functions', [
      { directory: '/repo/ledger/', packageName: 'usage_ledger' },
    ]);

    expect(requirements.split('\n')).toEqual(['aws-lambda-powertools==3.41.0', 'pydantic==2.14.0']);
  });

  it('fails when a local dependency would be missing from the bundle', () => {
    expect(() => withoutLocalPackages(exported, '/repo/functions', [])).toThrow(
      '/repo/ledger is a local dependency that is not bundled.',
    );
  });
});
