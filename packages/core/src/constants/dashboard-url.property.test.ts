import fc from 'fast-check';
import { describe, it } from 'vitest';

import { dashboardConsoleUrl } from './dashboard-url.js';

// The dashboard URL keeps its existing format
describe('dashboard URL format', () => {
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
