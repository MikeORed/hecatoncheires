import { describe, expect, it } from 'vitest';

import { dashboardConsoleUrl } from './dashboard-url.js';
import { NamingGenerator } from './naming.js';

describe('dashboardConsoleUrl', () => {
  it('builds the console URL for us-east-1', () => {
    expect(dashboardConsoleUrl('us-east-1', 'my-dash')).toBe(
      'https://us-east-1.console.aws.amazon.com/cloudwatch/home?region=us-east-1#dashboards/dashboard/my-dash',
    );
  });

  it('builds the console URL for another region with a config dashboard name', () => {
    const name = new NamingGenerator('dev').configDashboardName('alpha');
    expect(dashboardConsoleUrl('eu-west-2', name)).toBe(
      `https://eu-west-2.console.aws.amazon.com/cloudwatch/home?region=eu-west-2#dashboards/dashboard/${name}`,
    );
  });
});
