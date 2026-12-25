import { Agent, BedrockModel, MaxTokensError } from '@strands-agents/sdk';
import type { Message } from '@strands-agents/sdk';

import type { ModelCall } from './model-call.js';

export interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface TurnResult {
  readonly output: string;
  /** A Strands `StopReason` value, such as `endTurn` or `maxTokens`. */
  readonly stopReason: string;
  readonly usage: TurnUsage;
}

export type RunTurn = (
  call: ModelCall,
  prompt: string,
  systemPrompt: string,
) => Promise<TurnResult>;

function textOf(message: Message): string {
  return message.content.map((block) => (block.type === 'textBlock' ? block.text : '')).join('');
}

/** Maps a turn that hit the output cap to a normal result (K11). Pure: no model call. */
export function fromMaxTokensError(err: MaxTokensError, usage: TurnUsage): TurnResult {
  return { output: textOf(err.partialMessage), stopReason: 'maxTokens', usage };
}

/** One agent turn with no tools. A new Agent per call (K9). */
export const runTurn: RunTurn = async (call, prompt, systemPrompt) => {
  const region = process.env['AWS_REGION'] ?? process.env['AWS_DEFAULT_REGION'];
  const model = new BedrockModel({
    modelId: call.modelId,
    maxTokens: call.maxTokens,
    ...(region !== undefined ? { region } : {}),
    guardrailConfig: {
      guardrailIdentifier: call.guardrailIdentifier,
      guardrailVersion: call.guardrailVersion,
    },
  });
  const agent = new Agent({ model, systemPrompt, tools: [], printer: false });
  const usageOf = (): TurnUsage => {
    const usage = agent.metrics.accumulatedUsage;
    return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
  };
  try {
    const result = await agent.invoke(prompt);
    return {
      output: textOf(result.lastMessage),
      stopReason: result.stopReason,
      usage: usageOf(),
    };
  } catch (err) {
    if (err instanceof MaxTokensError) return fromMaxTokensError(err, usageOf());
    throw err;
  }
};
