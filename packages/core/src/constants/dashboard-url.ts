/**
 * CloudWatch console URL of a dashboard. Plain concatenation, so CDK tokens pass through.
 * No encoding or validation: in CDK the region is a token, and dashboard names from the
 * Naming_Generator only use [A-Za-z0-9_-].
 */
export function dashboardConsoleUrl(region: string, dashboardName: string): string {
  return (
    `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}` +
    `#dashboards/dashboard/${dashboardName}`
  );
}
