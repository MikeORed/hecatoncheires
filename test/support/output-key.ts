/**
 * The key `cdk deploy --outputs-file` and a synthesized template use for a `CfnOutput` whose
 * construct id has one component. CDK builds the logical ID of such a construct by removing
 * every non-alphanumeric character from the id, with no hash suffix.
 */
export function cfnOutputKey(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, '');
}
