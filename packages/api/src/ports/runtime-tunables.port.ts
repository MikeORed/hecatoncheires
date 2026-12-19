import type { RuntimeTunables } from '@hecaton/core';

export interface RuntimeTunablesPort {
  /**
   * Returns the validated tunables currently hosted for the agent configuration.
   *
   * Failure behavior:
   * - Throws ValidationError (naming the configName) when the hosted content is empty,
   *   not valid JSON, or fails RuntimeTunablesSchema.
   * - Throws InternalError when the configuration source cannot be reached or rejects
   *   the request.
   *
   * Caching: may return a cached value for up to the source's poll interval. Safe to
   * call concurrently; concurrent callers share one in-flight refresh.
   */
  getTunables(configName: string): Promise<RuntimeTunables>;
}
