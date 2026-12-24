import fc from 'fast-check';
import { describe, it } from 'vitest';

import { toLocalFiles } from './local-config.js';

const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('');
const arbOutputs = fc.record({
  UserPoolId: fc
    .stringOf(fc.constantFrom(...alnum), { minLength: 3, maxLength: 12 })
    .map((s) => `us-east-1_${s}`),
  SpaClientId: fc.stringOf(fc.constantFrom(...alnum), { minLength: 5, maxLength: 20 }),
  AuthDomainUrl: fc
    .stringMatching(/^[a-z]{4,10}$/)
    .map((h) => `https://${h}.auth.us-east-1.amazoncognito.com`),
  ApiGatewayUrl: fc
    .stringMatching(/^[a-z0-9]{6,10}$/)
    .map((h) => `https://${h}.execute-api.us-east-1.amazonaws.com/dev/`),
});
const arbExtras = fc.dictionary(
  fc.stringMatching(/^X[A-Za-z]{3,12}$/),
  fc.stringMatching(/^SECRET[A-Za-z0-9]{6,12}$/),
);

// Feature: operator-ui-local, Property 3: Local files carry only the listed outputs
describe('Property 3: local files carry only the listed outputs', () => {
  it('never copies an extra key or value', () => {
    fc.assert(
      fc.property(arbOutputs, arbExtras, (outs, extras) => {
        const files = toLocalFiles({ ...extras, ...outs }, 'dev', 'us-east-1');
        const text = JSON.stringify(files);
        return (
          files.config.clientId === outs.SpaClientId &&
          Object.entries(extras).every(([k, v]) => !text.includes(k) && !text.includes(v))
        );
      }),
      { numRuns: 100 },
    );
  });
});
