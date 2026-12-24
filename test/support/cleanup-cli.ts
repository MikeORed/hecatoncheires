/**
 * AWS CLI backing for the Cognito and Secrets Manager ports of `cleanup.ts`. The root package has
 * no SDK client for either service, so the live teardown calls the CLI, as `smoke-check.mjs` does.
 * Arguments go to `aws` without a shell. Only `global-setup.ts` uses this file.
 */
import { execFileSync } from 'node:child_process';
import type { SecretsPort, UserPoolPort } from './cleanup.js';
import type { StackPort } from './cleanup-steps.js';

function runAws(args: readonly string[], region: string): string {
  return execFileSync('aws', [...args, '--region', region, '--output', 'json'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });
}

function stderrOf(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  return typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString() : '';
}

export function cliUserPools(region: string): UserPoolPort {
  return {
    findIdsByName(name) {
      const out = runAws(
        [
          'cognito-idp',
          'list-user-pools',
          '--max-results',
          '60',
          '--query',
          `UserPools[?Name==\`${name}\`].Id`,
        ],
        region,
      );
      return Promise.resolve(JSON.parse(out) as string[]);
    },
    disableDeletionProtection(id) {
      runAws(
        [
          'cognito-idp',
          'update-user-pool',
          '--user-pool-id',
          id,
          '--deletion-protection',
          'INACTIVE',
        ],
        region,
      );
      return Promise.resolve();
    },
    delete(id) {
      try {
        runAws(['cognito-idp', 'delete-user-pool', '--user-pool-id', id], region);
      } catch (err) {
        if (!stderrOf(err).includes('ResourceNotFoundException')) throw err;
      }
      return Promise.resolve();
    },
  };
}

export function cliStacks(region: string): StackPort {
  return {
    describeStatus(stackName) {
      try {
        const out = runAws(
          [
            'cloudformation',
            'describe-stacks',
            '--stack-name',
            stackName,
            '--query',
            'Stacks[0].StackStatus',
          ],
          region,
        );
        return Promise.resolve(JSON.parse(out) as string);
      } catch (err) {
        if (stderrOf(err).includes('does not exist')) return Promise.resolve(undefined);
        throw err;
      }
    },
    deleteStack(stackName) {
      runAws(['cloudformation', 'delete-stack', '--stack-name', stackName], region);
      return Promise.resolve();
    },
    waitDeleted(stackName) {
      try {
        runAws(
          ['cloudformation', 'wait', 'stack-delete-complete', '--stack-name', stackName],
          region,
        );
        return Promise.resolve();
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error(String(err)));
      }
    },
  };
}

export function cliSecrets(region: string): SecretsPort {
  return {
    exists(name) {
      try {
        runAws(['secretsmanager', 'describe-secret', '--secret-id', name], region);
        return Promise.resolve(true);
      } catch (err) {
        if (stderrOf(err).includes('ResourceNotFoundException')) return Promise.resolve(false);
        throw err;
      }
    },
    forceDelete(name) {
      runAws(
        ['secretsmanager', 'delete-secret', '--secret-id', name, '--force-delete-without-recovery'],
        region,
      );
      return Promise.resolve();
    },
  };
}
