import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { NamingGenerator } from '@hecaton/core';

/** Props for AgentIdentity construct. */
export interface AgentIdentityProps {
  /** The agent configuration name (must match ConfigNamePattern). */
  configName: string;
  /** The agent harness type — determines trust policy principal. */
  agentType: 'agentcore-managed' | 'openclaw' | 'agentcore-runtime';
  /** All inference profile ARNs for this agent, created by AgentConfigStack. */
  profileArns: string[];
  /** The ID of the guardrail, created by AgentConfigStack. */
  guardrailId: string;
  /** The ARN of the guardrail; the Guardrail_Condition compares against it (K4). */
  guardrailArn: string;
  /** Required when agentType === 'agentcore-runtime'. Name of the AgentCore Runtime (log group scope). */
  runtimeName?: string;
  /** Required when agentType === 'openclaw'. The IAM principal ARN trusted to assume this role. */
  externalPrincipalArn?: string;
  /** Deployment stage — needed by NamingGenerator for role naming. */
  stage: string;
}

/** Outputs from AgentIdentity construct. */
export interface AgentIdentityOutputs {
  role: iam.IRole;
  permissionBoundaryArn: string;
}

/**
 * Resolve the trust principal for the agent role based on agentType.
 *
 * - agentcore-managed / agentcore-runtime: trust bedrock-agentcore.amazonaws.com, with the
 *   aws:SourceAccount and aws:SourceArn Trust_Conditions
 * - openclaw: trust the provided externalPrincipalArn
 */
function buildTrustPolicy(
  agentType: AgentIdentityProps['agentType'],
  stack: cdk.Stack,
  externalPrincipalArn?: string,
): iam.IPrincipal {
  switch (agentType) {
    case 'agentcore-managed':
    case 'agentcore-runtime':
      // Trust_Conditions (K3): the service may assume the role only for this account's
      // AgentCore resources (confused-deputy protection).
      return new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com').withConditions({
        StringEquals: { 'aws:SourceAccount': stack.account },
        ArnLike: {
          'aws:SourceArn': `arn:aws:bedrock-agentcore:${stack.region}:${stack.account}:*`,
        },
      });
    case 'openclaw':
      return new iam.ArnPrincipal(externalPrincipalArn!);
  }
}

/**
 * AgentIdentity construct — encapsulates the three-layer IAM role model
 * for a single agent configuration.
 *
 * Creates:
 * 1. A per-agent permission boundary (absolute ceiling)
 * 2. An IAM role with trust policy varying by agentType
 * 3. A base inline policy (floor permissions)
 * 4. An operating inline policy (deny-by-default resting state)
 */
export class AgentIdentity extends Construct {
  readonly outputs: AgentIdentityOutputs;

  constructor(scope: Construct, id: string, props: AgentIdentityProps) {
    super(scope, id);

    const {
      configName,
      agentType,
      profileArns,
      guardrailId,
      guardrailArn,
      runtimeName,
      externalPrincipalArn,
      stage,
    } = props;
    const stack = cdk.Stack.of(this);
    const isRuntime = agentType === 'agentcore-runtime';

    // --- Validation ---
    if (agentType === 'openclaw') {
      if (!externalPrincipalArn || externalPrincipalArn.trim().length === 0) {
        throw new Error(
          `AgentIdentity: externalPrincipalArn must be a non-empty string when agentType is 'openclaw' (configName: ${configName})`,
        );
      }
    }

    if (isRuntime && (!runtimeName || runtimeName.trim().length === 0)) {
      throw new Error(
        `AgentIdentity: runtimeName must be a non-empty string when agentType is 'agentcore-runtime' (configName: ${configName})`,
      );
    }

    const naming = new NamingGenerator(stage);

    // --- 1. Permission Boundary (per-agent managed policy) ---
    // The AgentCore managed harness makes multiple internal InvokeModel calls, some of
    // which do not carry a guardrail identifier. AWS documents that a role used by such
    // managed-invoke APIs must NOT carry a `bedrock:GuardrailIdentifier` IAM condition,
    // or those internal calls get AccessDenied even when the caller specifies a guardrail.
    // So the condition is only enforced at the IAM ceiling for agent types that make
    // single, caller-controlled InvokeModel calls: openclaw and the Runtime agent (its
    // Strands code sends the guardrail on every call; the Zip_Spike confirmed that a guarded
    // call passes and an unguarded call is denied). For the managed harness, enforcement
    // rides on the harness's request-level guardrailConfig instead.
    // The condition key holds the guardrail ARN, for both request forms (K4); an ARN with
    // no version suffix matches DRAFT.
    // See: https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-id.html
    const enforceGuardrailCondition = agentType === 'openclaw' || isRuntime;

    const guardrailCondition = enforceGuardrailCondition
      ? { StringEquals: { 'bedrock:GuardrailIdentifier': guardrailArn } }
      : {};

    // Runtime_Floor (K7, K13): what an AgentCore Runtime session needs and nothing more.
    // No memory, workload token, S3 or logs:PutResourcePolicy action. Scoped to this
    // stack's account and Region and to this runtime's log groups.
    const runtimeLogGroup = `arn:aws:logs:${stack.region}:${stack.account}:log-group:/aws/bedrock-agentcore/runtimes/${runtimeName}-*`;
    const runtimeFloor = (): iam.PolicyStatement[] => [
      new iam.PolicyStatement({
        sid: 'RuntimeLogGroup',
        effect: iam.Effect.ALLOW,
        actions: ['logs:CreateLogGroup', 'logs:DescribeLogStreams'],
        resources: [runtimeLogGroup],
      }),
      new iam.PolicyStatement({
        sid: 'RuntimeLogStream',
        effect: iam.Effect.ALLOW,
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${runtimeLogGroup}:log-stream:*`],
      }),
      new iam.PolicyStatement({
        sid: 'RuntimeLogGroupsDescribe',
        effect: iam.Effect.ALLOW,
        actions: ['logs:DescribeLogGroups'],
        resources: [`arn:aws:logs:${stack.region}:${stack.account}:log-group:*`],
      }),
      new iam.PolicyStatement({
        sid: 'RuntimeXRay',
        effect: iam.Effect.ALLOW,
        actions: [
          'xray:PutTraceSegments',
          'xray:PutTelemetryRecords',
          'xray:GetSamplingRules',
          'xray:GetSamplingTargets',
        ],
        resources: ['*'],
      }),
      new iam.PolicyStatement({
        sid: 'RuntimeMetrics',
        effect: iam.Effect.ALLOW,
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' } },
      }),
    ];
    const bedrockInvokeActions = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];

    const permissionBoundary = new iam.ManagedPolicy(this, 'PermissionBoundary', {
      managedPolicyName: naming.agentBoundaryPolicyName(configName),
      statements: [
        // Invoking THROUGH an (application/system) inference profile authorizes
        // against BOTH the profile resource AND each backing foundation-model
        // resource (in every region the profile spans). AWS requires two things
        // for the profile-only path:
        //   1. Allow invoke on the inference-profile ARN(s).
        //   2. Allow invoke on the foundation-model ARNs, gated by the
        //      `aws:InferenceProfileArn` condition key so the model can only be
        //      reached through the assigned profile.
        // A single wildcard-resource statement with `bedrock:InferenceProfileArn`
        // does NOT work — that was the cause of "no permissions boundary allows
        // InvokeModelWithResponseStream" on harness invokes.
        // See: https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html

        // 1. Invoke on the assigned inference profile resource(s).
        new iam.PolicyStatement({
          sid: 'BedrockInferenceProfile',
          effect: iam.Effect.ALLOW,
          // Converse/ConverseStream are not IAM actions — they authorize under
          // InvokeModel and InvokeModelWithResponseStream respectively.
          actions: bedrockInvokeActions,
          resources: profileArns,
          ...(enforceGuardrailCondition ? { conditions: guardrailCondition } : {}),
        }),

        // 2. Invoke on the backing foundation models, but only when the request
        // routes through the assigned inference profile (aws:InferenceProfileArn).
        new iam.PolicyStatement({
          sid: 'BedrockInferenceFoundationModel',
          effect: iam.Effect.ALLOW,
          actions: bedrockInvokeActions,
          resources: ['arn:aws:bedrock:*::foundation-model/*'],
          conditions: {
            // Request context key is `bedrock:InferenceProfileArn` (NOT the
            // `aws:` prefix some AWS prose shows) — the model can only be
            // reached through the assigned profile.
            'ForAnyValue:StringEquals': {
              'bedrock:InferenceProfileArn': profileArns,
            },
            ...guardrailCondition,
          },
        }),
        // Allow guardrail application. For the ApplyGuardrail action the
        // guardrail is the RESOURCE, not a request condition-key value — a
        // `bedrock:GuardrailIdentifier` StringEquals condition does not populate
        // for this action and would deny it (observed: "no permissions boundary
        // allows bedrock:ApplyGuardrail"). Scope by the guardrail ARN instead.
        new iam.PolicyStatement({
          sid: 'BedrockApplyGuardrail',
          effect: iam.Effect.ALLOW,
          actions: ['bedrock:ApplyGuardrail'],
          resources: [`arn:aws:bedrock:*:*:guardrail/${guardrailId}`],
        }),
        // Allow describing own inference profile (read-only)
        new iam.PolicyStatement({
          sid: 'BedrockGetInferenceProfile',
          effect: iam.Effect.ALLOW,
          actions: ['bedrock:GetInferenceProfile'],
          resources: ['*'],
          conditions: {
            StringEquals: {
              'aws:ResourceTag/hecatoncheires:managed': 'true',
            },
          },
        }),
        // The Runtime gets its Runtime_Floor in place of the log, S3 and memory statements
        // below; the other types keep those.
        ...(isRuntime
          ? runtimeFloor()
          : [
              // Allow CloudWatch Logs write
              new iam.PolicyStatement({
                sid: 'CloudWatchLogsWrite',
                effect: iam.Effect.ALLOW,
                actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
                resources: ['arn:aws:logs:*:*:log-group:/aws/bedrock/*'],
              }),
              // Allow CloudWatch Logs read
              new iam.PolicyStatement({
                sid: 'CloudWatchLogsRead',
                effect: iam.Effect.ALLOW,
                actions: [
                  'logs:GetLogEvents',
                  'logs:FilterLogEvents',
                  'logs:DescribeLogGroups',
                  'logs:DescribeLogStreams',
                ],
                resources: ['arn:aws:logs:*:*:log-group:/aws/bedrock/*'],
              }),
              // Allow S3 access scoped to hecatoncheires-managed buckets
              new iam.PolicyStatement({
                sid: 'S3Access',
                effect: iam.Effect.ALLOW,
                actions: ['s3:GetObject', 's3:PutObject', 's3:ListBucket'],
                resources: ['arn:aws:s3:::hecaton-*', 'arn:aws:s3:::hecaton-*/*'],
              }),
              // Allow AgentCore managed-memory operations for the harness's own
              // memory. A managed harness persists/loads conversation state in
              // AgentCore Memory every turn, so without this the harness cannot
              // complete an invocation (observed: AccessDenied on ListEvents).
              // When a guardrail blocks a request, the managed harness rewrites the
              // blocked message in memory and calls DeleteEvent (DEF-P2-02).
              // Scoped to this stage's memory resources by naming convention.
              new iam.PolicyStatement({
                sid: 'AgentCoreMemory',
                effect: iam.Effect.ALLOW,
                actions: [
                  'bedrock-agentcore:CreateEvent',
                  'bedrock-agentcore:ListEvents',
                  'bedrock-agentcore:GetEvent',
                  'bedrock-agentcore:ListSessions',
                  'bedrock-agentcore:RetrieveMemories',
                  'bedrock-agentcore:DeleteEvent',
                ],
                resources: [
                  `arn:aws:bedrock-agentcore:*:*:memory/${naming.projectPrefix}_${stage}_*`,
                ],
              }),
            ]),
      ],
    });

    // --- 2. IAM Role with trust policy ---
    const trustPrincipal = buildTrustPolicy(agentType, stack, externalPrincipalArn);

    const role = new iam.Role(this, 'AgentRole', {
      roleName: naming.roleName(configName),
      assumedBy: trustPrincipal,
      permissionsBoundary: permissionBoundary,
    });

    // --- 3. Base inline policy (floor permissions) ---
    role.attachInlinePolicy(
      new iam.Policy(this, 'BasePolicy', {
        statements: [
          // Write to CloudWatch Logs (the Runtime has its Runtime_Floor instead)
          ...(isRuntime
            ? []
            : [
                new iam.PolicyStatement({
                  sid: 'LogsWrite',
                  effect: iam.Effect.ALLOW,
                  actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
                  resources: ['arn:aws:logs:*:*:log-group:/aws/bedrock/*'],
                }),
              ]),
          // Describe own inference profile
          new iam.PolicyStatement({
            sid: 'ProfileDescribe',
            effect: iam.Effect.ALLOW,
            actions: ['bedrock:GetInferenceProfile'],
            resources: ['*'],
            conditions: {
              StringEquals: {
                'aws:ResourceTag/hecatoncheires:managed': 'true',
              },
            },
          }),
          // AgentCore managed-memory floor for the harness (see boundary note). The
          // Runtime has no memory statement.
          ...(isRuntime
            ? []
            : [
                new iam.PolicyStatement({
                  sid: 'AgentCoreMemory',
                  effect: iam.Effect.ALLOW,
                  actions: [
                    'bedrock-agentcore:CreateEvent',
                    'bedrock-agentcore:ListEvents',
                    'bedrock-agentcore:GetEvent',
                    'bedrock-agentcore:ListSessions',
                    'bedrock-agentcore:RetrieveMemories',
                    'bedrock-agentcore:DeleteEvent',
                  ],
                  resources: [
                    `arn:aws:bedrock-agentcore:*:*:memory/${naming.projectPrefix}_${stage}_*`,
                  ],
                }),
              ]),
          // Apply the agent's assigned guardrail. The managed harness carries
          // the guardrail on every Converse call (baked into its model config),
          // so bedrock:ApplyGuardrail is required on the guardrail resource for
          // the invocation to succeed. Scoped to this agent's guardrail.
          new iam.PolicyStatement({
            sid: 'BedrockApplyGuardrail',
            effect: iam.Effect.ALLOW,
            actions: ['bedrock:ApplyGuardrail'],
            resources: [`arn:aws:bedrock:*:*:guardrail/${guardrailId}`],
          }),
          // Runtime_Floor: the logs, X-Ray and metric actions of a Runtime session.
          ...(isRuntime ? runtimeFloor() : []),
        ],
      }),
    );

    // --- 4. Operating inline policy (deny-by-default) ---
    // Fixed, deterministic name so the modulator (grant/revoke) and the shared
    // breaker Lambda — which write the operating policy by name via
    // OperatingPolicyAdapter.getDefaultPolicyName() — target THIS inline policy
    // rather than creating a second one. Without a fixed name CDK auto-generates
    // a per-stack name, and the breaker's deny-all would land on the wrong
    // policy, leaving the granted Allow in place (agent not halted).
    role.attachInlinePolicy(
      new iam.Policy(this, 'OperatingPolicy', {
        policyName: naming.operatingPolicyName(),
        statements: [
          new iam.PolicyStatement({
            sid: 'DenyByDefault',
            effect: iam.Effect.DENY,
            actions: ['*'],
            resources: ['*'],
          }),
        ],
      }),
    );

    // --- Expose outputs ---
    this.outputs = {
      role,
      permissionBoundaryArn: permissionBoundary.managedPolicyArn,
    };
  }
}
