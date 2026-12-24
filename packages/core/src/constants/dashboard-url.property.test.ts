import fc from 'fast-check';
import { describe, it } from 'vitest';

import { dashboardConsoleUrl } from './dashboard-url.js';

// Feature: operator-ui-local, Property 8: The dashboard URL keeps its existing format
describe('Property 8: dashboard URL format', () => {
  it('inserts region and name unchanged into the template', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (region, name) => {
        return (
          dashboardConsoleUrl(region, name) ===
          `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#dashboards/dashboard/${name}`
        );
      }),
      { numRuns: 100 },
    );
  });
});
