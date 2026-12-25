import { MaxTokensError, Message, TextBlock } from '@strands-agents/sdk';
import { describe, expect, it } from 'vitest';

import { fromMaxTokensError } from './turn.js';

describe('fromMaxTokensError', () => {
  it('returns the partial text with stop reason maxTokens and no model call', () => {
    const partial = new Message({
      role: 'assistant',
      content: [new TextBlock('Rivers carry '), new TextBlock('water')],
    });
    const err = new MaxTokensError('Model reached the token limit', partial);
    const usage = { inputTokens: 10, outputTokens: 64 };

    expect(fromMaxTokensError(err, usage)).toEqual({
      output: 'Rivers carry water',
      stopReason: 'maxTokens',
      usage,
    });
  });
});
