import { z } from 'zod';

import {
  AgentConfigurationSchema,
  ModelBindingSchema,
  ModelBindingThresholdsSchema,
  RuntimeTunablesSchema,
  ShapeTemplateSchema,
  GrantRecordSchema,
  IamPolicyDocumentSchema,
  IamStatementSchema,
  MetricDatumSchema,
  EnrichedInvocationSchemaV1,
  GuardrailOutcomeSchema,
  OpsEventSchema,
  GrantChangedDetailSchema,
  CapabilityChangedDetailSchema,
  BreakerTrippedDetailSchema,
  BreakerRearmedDetailSchema,
  DriftDetectedDetailSchema,
  DriftStateDetectedDetailSchema,
  InvocationEnrichedDetailSchema,
} from '../schemas/index.js';

export type AgentConfiguration = z.infer<typeof AgentConfigurationSchema>;
export type AgentType = AgentConfiguration['agentType'];
export type ModelBinding = z.infer<typeof ModelBindingSchema>;
export type ModelBindingThresholds = z.infer<typeof ModelBindingThresholdsSchema>;
export type RuntimeTunables = z.infer<typeof RuntimeTunablesSchema>;
export type ShapeTemplate = z.infer<typeof ShapeTemplateSchema>;
export type GrantRecord = z.infer<typeof GrantRecordSchema>;
export type IamPolicyDocument = z.infer<typeof IamPolicyDocumentSchema>;
export type IamStatement = z.infer<typeof IamStatementSchema>;
export type MetricDatum = z.output<typeof MetricDatumSchema>;
export type MetricDatumInput = z.input<typeof MetricDatumSchema>;
export type EnrichedInvocation = z.infer<typeof EnrichedInvocationSchemaV1>;
export type GuardrailOutcome = z.infer<typeof GuardrailOutcomeSchema>;

export type OpsEvent = z.infer<typeof OpsEventSchema>;
/** The Ops_Event member of one detail type, for example `OpsEventOf<'GrantChanged'>`. */
export type OpsEventOf<T extends OpsEvent['detailType']> = Extract<OpsEvent, { detailType: T }>;
export type GrantChangedDetail = z.infer<typeof GrantChangedDetailSchema>;
export type CapabilityChangedDetail = z.infer<typeof CapabilityChangedDetailSchema>;
export type BreakerTrippedDetail = z.infer<typeof BreakerTrippedDetailSchema>;
export type BreakerRearmedDetail = z.infer<typeof BreakerRearmedDetailSchema>;
export type DriftDetectedDetail = z.infer<typeof DriftDetectedDetailSchema>;
export type DriftStateDetectedDetail = z.infer<typeof DriftStateDetectedDetailSchema>;
export type InvocationEnrichedDetail = z.infer<typeof InvocationEnrichedDetailSchema>;

/** Input of an Ops_Event factory: the detail without the envelope fields, which the factory sets. */
type OpsEventFactoryInput<S extends z.ZodTypeAny> = Omit<
  z.input<S>,
  'envelopeVersion' | 'correlationId'
>;
export type GrantChangedInput = OpsEventFactoryInput<typeof GrantChangedDetailSchema>;
export type CapabilityChangedInput = OpsEventFactoryInput<typeof CapabilityChangedDetailSchema>;
export type BreakerTrippedInput = OpsEventFactoryInput<typeof BreakerTrippedDetailSchema>;
export type BreakerRearmedInput = OpsEventFactoryInput<typeof BreakerRearmedDetailSchema>;
export type DriftDetectedInput = OpsEventFactoryInput<typeof DriftDetectedDetailSchema>;
export type DriftStateDetectedInput = OpsEventFactoryInput<typeof DriftStateDetectedDetailSchema>;
