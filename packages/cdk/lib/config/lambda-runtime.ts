import * as lambda from 'aws-cdk-lib/aws-lambda';

/** Lambda runtime used by every NodejsFunction in the CDK app. */
export const LAMBDA_RUNTIME = lambda.Runtime.NODEJS_26_X;

/** esbuild target matching LAMBDA_RUNTIME. */
export const ESBUILD_TARGET = 'node26';
