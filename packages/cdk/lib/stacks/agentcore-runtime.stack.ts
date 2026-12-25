import * as cdk from 'aws-cdk-lib';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import { Construct } from 'constructs';
import { NamingGenerator, isValidRuntimeName } from '@hecaton/core';

import { toAgentContractEnv } from '../config/agent-contract.js';
import { validateRuntimeConfig } from '../config/runtime-config.js';
import { buildAgentBundle } from '../constructs/agent-bundle.js';
import { AgentConfigStack, AgentConfigStackProps } from './agent-config.stack.js';

/** Props for AgentCoreRuntimeStack. */
export interface AgentCoreRuntimeStackProps extends AgentConfigStackProps {
  /** The Seed's `runtimeConfig`; validated in the constructor with `validateRuntimeConfig`. */
  readonly runtimeConfig: unknown;
}

function describeValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/**
 * Deploys one AgentCore Runtime from a zip that esbuild builds at synth time, bound to the
 * governed Agent_Role of its AgentConfigStack base (profiles, guardrail, identity, alarms,
 * registry seed and dashboard are inherited).
 */
export class AgentCoreRuntimeStack extends AgentConfigStack {
  /** The deterministic Runtime name. */
  readonly runtimeName: string;
  /** The Runtime ARN (a deploy-time token). */
  readonly runtimeArn: string;

  constructor(scope: Construct, id: string, props: AgentCoreRuntimeStackProps) {
    // --- Validation (ordered, first failure halts synthesis) ---
    if (props.agentType !== 'agentcore-runtime') {
      throw new Error(
        `AgentCoreRuntimeStack: a Runtime is only valid for agentType 'agentcore-runtime'`,
      );
    }

    const validated = validateRuntimeConfig(props.runtimeConfig);
    if (!validated.ok) {
      throw new Error(
        `AgentCoreRuntimeStack: runtimeConfig.${validated.field} is invalid: ${describeValue(validated.value)}`,
      );
    }
    const runtimeConfig = validated.value;

    const naming = new NamingGenerator(props.stage);
    const runtimeName = naming.runtimeName(props.configName);
    if (!isValidRuntimeName(runtimeName)) {
      throw new Error(
        `AgentCoreRuntimeStack: runtime name ${runtimeName} (configName: ${props.configName}) must start with a letter and hold at most 48 letters, digits or underscores`,
      );
    }

    // --- Inherited resources: profiles, guardrail, identity, modulator, dashboard ---
    super(scope, id, props);

    this.runtimeName = runtimeName;

    // --- The zip asset, built by esbuild at synth time ---
    const { bucketName, objectKey } = buildAgentBundle(this, 'AgentBundle', runtimeConfig.entry);

    // --- Agent_Contract: label to profile ARN is a deploy-time token, so the JSON is built
    // with Stack.toJsonString. The other six variables come from the shared serializer. ---
    const profiles: Record<string, string> = {};
    for (const profile of this.profileOutputs) profiles[profile.label] = profile.arn;
    const environmentVariables = {
      ...toAgentContractEnv({
        configName: props.configName,
        profiles,
        defaultProfile: props.modelBindings[0]!.label,
        guardrailIdentifier: this.guardrailArn,
        guardrailVersion: 'DRAFT',
        maxOutputTokens: runtimeConfig.maxOutputTokens,
        systemPrompt: runtimeConfig.systemPrompt,
      }),
      AGENT_MODEL_PROFILES: this.toJsonString(profiles),
    };

    const runtime = new bedrockagentcore.CfnRuntime(this, 'Runtime', {
      agentRuntimeName: runtimeName,
      roleArn: this.identity.role.roleArn,
      agentRuntimeArtifact: {
        codeConfiguration: {
          runtime: 'NODE_22',
          entryPoint: ['index.js'],
          code: { s3: { bucket: bucketName, prefix: objectKey } },
        },
      },
      networkConfiguration: { networkMode: 'PUBLIC' },
      protocolConfiguration: 'HTTP',
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: runtimeConfig.idleSessionTimeoutSeconds,
        maxLifetime: runtimeConfig.maxSessionLifetimeSeconds,
      },
      environmentVariables,
      // CfnRuntime takes a tag map, not the { key, value }[] of the other resources.
      tags: naming.agentTags(props.configName, { agentType: props.agentType }),
    });

    // The Runtime assumes the role at create time: the role and its Base_Policy must exist.
    const identityScope = this.node.findChild('AgentIdentity');
    runtime.addResourceDependency(this.identity.role.node.defaultChild as cdk.CfnResource);
    runtime.addResourceDependency(
      identityScope.node.findChild('BasePolicy').node.defaultChild as cdk.CfnResource,
    );

    this.runtimeArn = runtime.attrAgentRuntimeArn;

    new cdk.CfnOutput(this, 'RuntimeArn', { value: runtime.attrAgentRuntimeArn });
    new cdk.CfnOutput(this, 'RuntimeId', { value: runtime.attrAgentRuntimeId });
  }
}
