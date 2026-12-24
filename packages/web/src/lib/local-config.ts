import { NamingGenerator } from '@hecaton/core';

import { RuntimeConfigSchema, type RuntimeConfig } from './runtime-config.js';

/** Same pattern as `LIVE_STAGE_PATTERN` in test/support/live-guard.ts (the contract test checks). */
const LIVE_STAGE_PATTERN = /^itest[a-z0-9-]{0,20}$/;

/** Accepts `dev` and the isolated `itest*` stages. Throws, naming the stage, for any other. */
export function assertLocalStage(stage: string): void {
  if (stage !== 'dev' && !LIVE_STAGE_PATTERN.test(stage)) {
    throw new Error(
      `Refusing stage "${stage}": local config is only written for dev or ${LIVE_STAGE_PATTERN.source}.`,
    );
  }
}

export interface LocalFiles {
  config: RuntimeConfig;
  devTarget: { apiGatewayUrl: string };
}

const REQUIRED_OUTPUTS = ['UserPoolId', 'SpaClientId', 'AuthDomainUrl', 'ApiGatewayUrl'] as const;

/**
 * Maps SharedInfra outputs to the two local files. Reads only the four listed keys, so no other
 * output (such as MachineClientSecretName) can reach either file.
 */
export function toLocalFiles(
  outputs: Readonly<Record<string, string>>,
  stage: string,
  region: string,
): LocalFiles {
  assertLocalStage(stage);
  for (const key of REQUIRED_OUTPUTS) {
    if (typeof outputs[key] !== 'string' || outputs[key] === '') {
      throw new Error(`SharedInfra output ${key} is missing`);
    }
  }
  const apiGatewayUrl = outputs['ApiGatewayUrl'];
  if (!apiGatewayUrl.startsWith('https://') || !apiGatewayUrl.endsWith('/')) {
    throw new Error('SharedInfra output ApiGatewayUrl must start with https:// and end with /');
  }
  const config = RuntimeConfigSchema.parse({
    stage,
    region,
    userPoolId: outputs['UserPoolId'],
    clientId: outputs['SpaClientId'],
    authDomainUrl: outputs['AuthDomainUrl'],
    apiBasePath: '/api',
  });
  return { config, devTarget: { apiGatewayUrl } };
}

/** Name of the stack the Config_Writer reads. */
export function sharedInfraStackName(stage: string): string {
  return new NamingGenerator(stage).stackName('SharedInfra');
}
