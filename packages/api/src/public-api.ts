// Port interfaces
export type { GrantLedgerPort, PutGrantResult } from './ports/grant-ledger.port.js';
export type { OperatingPolicyPort } from './ports/operating-policy.port.js';
export type { BusEmitterPort, BusEntryResult } from './ports/bus-emitter.port.js';
// The event type that BusEmitterPort accepts, re-exported from @hecaton/core
export type { OpsEvent } from '@hecaton/core';
export type { RuntimeTunablesPort } from './ports/runtime-tunables.port.js';
export type { MetricEmitterPort } from './ports/metric-emitter.port.js';
// Adapters
export { AppConfigRuntimeTunablesAdapter } from './adapters/appconfig/runtime-tunables.adapter.js';
export type { AppConfigRuntimeTunablesOptions } from './adapters/appconfig/runtime-tunables.adapter.js';
export { CloudWatchMetricEmitterAdapter } from './adapters/cloudwatch/metric-emitter.adapter.js';

// Response envelope utilities
export { successResponse, errorResponse } from './adapters/http/dto/responses/envelope.js';
export type { APIGatewayProxyResult } from './adapters/http/dto/responses/envelope.js';

// Error status map
export { errorStatusMap } from './adapters/http/error-status-map.js';

// Dependencies
export type { Dependencies } from './shared/dependencies.js';
export { getDependencies, resetDependencies } from './shared/dependencies.js';
export {
  getEnrichmentDependencies,
  getInvocationQueryDependencies,
} from './shared/dependencies.js';
export type { InvocationQueryDependencies } from './shared/dependencies.js';
export type { EnrichmentDependencies } from './use-cases/enrich-invocation-batch.js';
// Sizing script
export { summarizeLines } from './shared/summarize-invocation-lines.js';
export type { SizingSummary, SkipReason } from './shared/summarize-invocation-lines.js';
// Telemetry pipeline
export type { TelemetrySinkPort, SinkResult } from './ports/telemetry-sink.port.js';
export { encodeSubscriptionPayload } from './adapters/cloudwatch-logs/dto/subscription-payload.mapper.js';
export { OpsEventSinkAdapter } from './adapters/eventbridge/ops-event-sink.adapter.js';
export { CanonicalArchiveSinkAdapter } from './adapters/s3/canonical-archive-sink.adapter.js';
export { MetricProjectionSink } from './adapters/cloudwatch/metric-projection-sink.adapter.js';
export type { MetricProjectionSinkOptions } from './adapters/cloudwatch/metric-projection-sink.adapter.js';
// Invocation store
export type {
  InvocationRepositoryPort,
  PutBatchResult,
} from './ports/invocation-repository.port.js';
export { InvocationStoreAdapter } from './adapters/dynamo/invocation-store.adapter.js';
export type { InvocationStoreAdapterOptions } from './adapters/dynamo/invocation-store.adapter.js';
export { InvocationStoreSinkAdapter } from './adapters/dynamo/invocation-store.sink.js';
export {
  toItem,
  fromItem,
  estimateItemBytes,
} from './adapters/dynamo/dto/invocation-item.mapper.js';

// HTTP contract surface (read by the root contract test)
export { GrantShapeRequestSchema } from './adapters/http/dto/requests/grant-shape.request.js';
export { RevokeShapeRequestSchema } from './adapters/http/dto/requests/revoke-shape.request.js';
export { QueryInvocationsRequestSchema } from './adapters/http/dto/requests/query-invocations.request.js';
export { GetInvocationRequestSchema } from './adapters/http/dto/requests/get-invocation.request.js';
export { toResponse as toGrantShapeResponse } from './adapters/http/dto/mappers/grant-shape.mapper.js';
export { toResponse as toRevokeShapeResponse } from './adapters/http/dto/mappers/revoke-shape.mapper.js';
export {
  toInvocationResponse,
  toPageResponse,
} from './adapters/http/dto/mappers/invocation.mapper.js';
export type { FleetAgent } from './use-cases/query-fleet-state.js';
export type { BreakerStateResponse } from './adapters/http/dto/responses/breaker-state.response.js';
export type { RevokeShapeResponse } from './adapters/http/dto/mappers/revoke-shape.mapper.js';
export type {
  InvocationResponse,
  InvocationPageResponse,
} from './adapters/http/dto/responses/invocation.response.js';
