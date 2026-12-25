/**
 * Vitest global setup: replaces NodejsFunction with a standard Lambda Function
 * using inline code. This eliminates esbuild invocations during test synthesis,
 * making CDK assertion tests near-instant.
 *
 * All CloudFormation resource properties (runtime, architecture, environment,
 * memorySize, timeout, functionName) are preserved — only the bundling step
 * is skipped.
 */
import { vi } from 'vitest';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';
import { LAMBDA_RUNTIME } from '../lib/config/lambda-runtime.js';

// The real buildAgentBundle runs esbuild over the Strands graph. Tests get an Asset of a small
// fixture directory instead; agent-bundle.test.ts uses the real module through importActual.
vi.mock('../lib/constructs/agent-bundle.js', async () => {
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const s3assets = await import('aws-cdk-lib/aws-s3-assets');
  const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-bundle');
  return {
    AGENT_BUNDLE_BANNER: '',
    bundleAgent: () => undefined,
    buildAgentBundle: (scope: Construct, id: string, _entry: string) => {
      const asset = new s3assets.Asset(scope, id, { path: fixtureDir });
      return { bucketName: asset.s3BucketName, objectKey: asset.s3ObjectKey };
    },
  };
});

vi.mock('aws-cdk-lib/aws-lambda-nodejs', () => {
  return {
    NodejsFunction: class NodejsFunction extends lambda.Function {
      constructor(scope: Construct, id: string, props: Record<string, unknown>) {
        // Strip NodejsFunction-specific props and use inline code
        const {
          entry: _entry,
          handler,
          bundling: _bundling,
          depsLockFilePath: _depsLockFilePath,
          projectRoot: _projectRoot,
          ...rest
        } = props;

        super(scope, id, {
          ...rest,
          runtime: (props.runtime as lambda.Runtime) ?? LAMBDA_RUNTIME,
          handler: (handler as string) ?? 'index.handler',
          code: lambda.Code.fromInline('exports.handler = async () => ({})'),
        } as lambda.FunctionProps);
      }
    },
  };
});
