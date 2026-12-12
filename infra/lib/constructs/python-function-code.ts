import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AssetHashType, FileSystem } from 'aws-cdk-lib';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';

/** A uv project outside the function's project that it depends on by path. */
export interface LocalPackage {
  /** The project directory, which holds `pyproject.toml` and `src/<packageName>`. */
  readonly directory: string;
  readonly packageName: string;
}

const exclude = ['.venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', '**/__pycache__', 'tests'];

/**
 * Code for a Python Lambda function on `arm64` from a uv project: the locked runtime
 * dependencies, one package from `src/`, and the packages of the local projects it depends on
 * by path. uv installs `aarch64` wheels on any machine, so bundling needs no Docker; it does
 * need uv on the PATH.
 */
export function pythonFunctionCode(
  projectDirectory: string,
  packageName: string,
  localPackages: readonly LocalPackage[] = [],
): Code {
  // The asset is the project directory, so its hash must also cover the local packages, or a
  // change to one alone would not be deployed.
  const hash = createHash('sha256');
  for (const directory of [projectDirectory, ...localPackages.map((local) => local.directory)]) {
    hash.update(FileSystem.fingerprint(directory, { exclude }));
  }

  return Code.fromAsset(projectDirectory, {
    assetHash: hash.digest('hex'),
    assetHashType: AssetHashType.CUSTOM,
    bundling: {
      // Required by the API; local bundling below always succeeds or throws, so Docker never runs.
      image: Runtime.PYTHON_3_13.bundlingImage,
      local: {
        tryBundle(outputDirectory: string): boolean {
          const work = mkdtempSync(join(tmpdir(), 'python-function-'));
          const exported = join(work, 'exported.txt');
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
              exported,
            ]);
            writeFileSync(
              requirements,
              withoutLocalPackages(readFileSync(exported, 'utf8'), projectDirectory, localPackages),
            );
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
          for (const source of [{ directory: projectDirectory, packageName }, ...localPackages]) {
            cpSync(
              join(source.directory, 'src', source.packageName),
              join(outputDirectory, source.packageName),
              { recursive: true, filter: (path) => !path.includes('__pycache__') },
            );
          }
          return true;
        },
      },
    },
  });
}

/**
 * The exported requirements without the local projects, which are copied in from source
 * because `--only-binary` cannot install them. A local project that was not passed in would be
 * missing from the bundle, so it fails the build instead.
 */
export function withoutLocalPackages(
  exported: string,
  projectDirectory: string,
  localPackages: readonly LocalPackage[],
): string {
  const bundled = new Set(localPackages.map((local) => resolve(local.directory)));
  return exported
    .split('\n')
    .filter((line) => {
      const path = /^-e\s+(\S+)/.exec(line.trim())?.[1];
      if (path === undefined) {
        return true;
      }
      const directory = resolve(projectDirectory, path);
      if (!bundled.has(directory)) {
        throw new Error(`${directory} is a local dependency that is not bundled.`);
      }
      return false;
    })
    .join('\n');
}
