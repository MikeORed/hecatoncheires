/** CDK context key of the Bedrock logging switch: `-c manageBedrockLogging=false`. */
export const MANAGE_BEDROCK_LOGGING_CONTEXT_KEY = 'manageBedrockLogging';

/**
 * CDK context key of the Log_Tap: `-c bedrockLogTapGroup=<log group name>`. The stage subscribes
 * its Enrichment_Lambda to that log group as well as its own, to receive real invocation records
 * while another stage owns the account logging configuration (GAP-P3-63).
 */
export const BEDROCK_LOG_TAP_CONTEXT_KEY = 'bedrockLogTapGroup';

/** CloudWatch Logs log group names: 1 to 512 characters from this set. */
const LOG_GROUP_NAME = /^[A-Za-z0-9_\-/.#]{1,512}$/;

/** False only for boolean false or the string 'false', as CLI context arrives as a string. */
export function resolveManageBedrockLogging(raw: unknown): boolean {
  return raw !== false && raw !== 'false';
}

/**
 * Throws when an `itest*` stage would own the account Bedrock logging configuration. The
 * configuration is one per account and Region, and an itest teardown deletes the role it names,
 * so dev then gets no invocation records (GAP-P3-63).
 */
export function assertLoggingOwner(stage: string, manageBedrockLogging: boolean): void {
  if (manageBedrockLogging && stage.startsWith('itest')) {
    throw new Error(
      `Stage ${stage} must not own the account Bedrock logging configuration. ` +
        `Pass -c ${MANAGE_BEDROCK_LOGGING_CONTEXT_KEY}=false.`,
    );
  }
}

/**
 * The Log_Tap log group name, or undefined when the context value is absent or empty. Throws when
 * the name is not a log group name, when the stage also owns logging (it would read its own
 * records twice), or when the name is the stage's own Invocation_Log_Group.
 */
export function resolveLogTap(
  raw: unknown,
  stage: string,
  manageBedrockLogging: boolean,
  ownLogGroupName: string,
): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !LOG_GROUP_NAME.test(raw)) {
    throw new Error(`${BEDROCK_LOG_TAP_CONTEXT_KEY} must be a CloudWatch Logs log group name.`);
  }
  if (manageBedrockLogging) {
    throw new Error(
      `${BEDROCK_LOG_TAP_CONTEXT_KEY} needs -c ${MANAGE_BEDROCK_LOGGING_CONTEXT_KEY}=false: ` +
        `stage ${stage} cannot own logging and tap another log group.`,
    );
  }
  if (raw === ownLogGroupName) {
    throw new Error(
      `${BEDROCK_LOG_TAP_CONTEXT_KEY} names the own log group of stage ${stage}: ${raw}.`,
    );
  }
  return raw;
}
