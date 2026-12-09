import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';

/**
 * Code for a Python Lambda function on `arm64` from the `functions/` uv project: the locked
 * runtime dependencies and one package from `src/`. uv installs `aarch64` wheels on any
 * machine, so bundling needs no Docker; it does need uv on the PATH.
 */
export function pythonFunctionCode(projectDirectory: string, packageName: string): Code {
  return Code.fromAsset(projectDirectory, {
    exclude: ['.venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', '**/__pycache__', 'tests'],
    bundling: {
      // Required by the API; local bundling below always succeeds or throws, so Docker never runs.
      image: Runtime.PYTHON_3_13.bundlingImage,
      local: {
        tryBundle(outputDirectory: string): boolean {
          const work = mkdtempSync(join(tmpdir(), 'python-function-'));
          const requirements = join(work, 'requirements.txt');
          try {
            const uv = (args: string[]) => {
              execFileSync('uv', args, { cwd: projectDirectory, stdio: 'inherit' });
            };
            uv([
              'export',
              '--frozen',
              '--no-dev',
              '--no-emit-project',
              '--no-hashes',
              '--quiet',
              '--output-file',
              requirements,
            ]);
            uv([
              'pip',
              'install',
              '--quiet',
              '--target',
              outputDirectory,
              '--requirements',
              requirements,
              '--python-platform',
              'aarch64-manylinux2014',
              '--python-version',
              '3.13',
              '--only-binary',
              ':all:',
            ]);
          } catch (error) {
            throw new Error(`Bundling ${packageName} with uv failed; is uv on the PATH?`, {
              cause: error,
            });
          } finally {
            rmSync(work, { recursive: true, force: true });
          }
          cpSync(join(projectDirectory, 'src', packageName), join(outputDirectory, packageName), {
            recursive: true,
            filter: (source) => !source.includes('__pycache__'),
          });
          return true;
        },
      },
    },
  });
}
