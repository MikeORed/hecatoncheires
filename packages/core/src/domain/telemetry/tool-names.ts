import type { RawInvocationRecord } from '../../schemas/raw-invocation-record.schema.js';

/**
 * Tool names the model requested, taken from every output content block
 * (`output.outputBodyJson.output.message.content[].toolUse.name`) in order.
 * Duplicates are kept. `toolConfig` (the tools offered on input) is never read.
 */
export function extractToolNames(record: RawInvocationRecord): string[] {
  const content = record.output.outputBodyJson?.output?.message.content ?? [];
  const names: string[] = [];
  for (const block of content) {
    if (block.toolUse !== undefined) {
      names.push(block.toolUse.name);
    }
  }
  return names;
}
