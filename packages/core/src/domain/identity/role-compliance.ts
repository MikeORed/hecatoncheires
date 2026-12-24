import { NamingGenerator } from '../../constants/naming.js';
import type { AgentType } from '../../types/index.js';

export type RoleComplianceResult = 'COMPLIANT' | 'NON_COMPLIANT' | 'NOT_APPLICABLE';

export type RoleComplianceFinding =
  | { code: 'missing-tag'; tagKey: string }
  | { code: 'wrong-tag-value'; tagKey: string }
  | { code: 'missing-boundary' }
  | { code: 'wrong-boundary' };

export interface RoleComplianceInput {
  readonly stage: string;
  readonly roleName: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly permissionsBoundaryArn: string | undefined;
}

export interface RoleComplianceVerdict {
  readonly result: RoleComplianceResult;
  readonly configName?: string;
  readonly findings: readonly RoleComplianceFinding[];
}

/** Every AgentType value; the compiler rejects a record missing one. */
const AGENT_TYPE_RECORD: Record<AgentType, true> = {
  'agentcore-managed': true,
  openclaw: true,
  'agentcore-runtime': true,
};
const AGENT_TYPES = Object.keys(AGENT_TYPE_RECORD);

/** Text after the first :policy/, or undefined when absent (which never matches). */
function boundaryPolicyName(arn: string): string | undefined {
  const marker = ':policy/';
  const i = arn.indexOf(marker);
  return i === -1 ? undefined : arn.slice(i + marker.length);
}

/**
 * Evaluates whether an agent role carries the tags and permissions boundary the platform
 * writes. Roles whose name is not `hecaton-{stage}-{configName}-agent-role` for the given
 * stage are NOT_APPLICABLE. Findings are ordered: tag keys in vocabulary order, then boundary.
 */
export function evaluateRoleCompliance(input: RoleComplianceInput): RoleComplianceVerdict {
  const naming = new NamingGenerator(input.stage);
  const parsed = naming.parseAgentRoleName(input.roleName);
  if (parsed === undefined) {
    return { result: 'NOT_APPLICABLE', findings: [] };
  }
  const { configName } = parsed;

  // Vocabulary order and keys come from NamingGenerator; agent-type is checked separately.
  const expected = naming.agentTags(configName, { agentType: 'agentcore-managed' });
  const agentTypeKey = `${naming.projectFullName}:agent-type`;

  const findings: RoleComplianceFinding[] = [];
  for (const [tagKey, expectedValue] of Object.entries(expected)) {
    const actual = Object.prototype.hasOwnProperty.call(input.tags, tagKey)
      ? input.tags[tagKey]
      : undefined;
    if (actual === undefined) {
      findings.push({ code: 'missing-tag', tagKey });
    } else if (tagKey === agentTypeKey ? !AGENT_TYPES.includes(actual) : actual !== expectedValue) {
      findings.push({ code: 'wrong-tag-value', tagKey });
    }
  }
  if (input.permissionsBoundaryArn === undefined || input.permissionsBoundaryArn === '') {
    findings.push({ code: 'missing-boundary' });
  } else if (
    boundaryPolicyName(input.permissionsBoundaryArn) !== naming.agentBoundaryPolicyName(configName)
  ) {
    findings.push({ code: 'wrong-boundary' });
  }

  return {
    result: findings.length === 0 ? 'COMPLIANT' : 'NON_COMPLIANT',
    configName,
    findings,
  };
}
