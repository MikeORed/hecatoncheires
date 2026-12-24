import { SHAPE_CATALOG } from '@hecaton/core';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Modal from '@cloudscape-design/components/modal';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useState } from 'react';

import {
  GRANT_EXPIRY_PRESETS,
  buildGrantShapeBody,
  type GrantExpiryPresetId,
} from '../lib/request-builders.js';
import { findGroupOf, type GrantGroup } from '../lib/grant-groups.js';
import { useApiClient } from '../state/api-context.js';
import { ApiErrorNotice, type ApiFailure } from './api-error-notice.js';

export const TRIPPED_REASON =
  'Grants are blocked while the breaker is tripped (D19). Re-arm the breaker by runbook first.';

export const ALREADY_GRANTED =
  'This shape was already granted with these parameters. Nothing changed: the API kept the stored grant and its expiry.';

const EXPIRY_OPTIONS: SelectProps.Option[] = GRANT_EXPIRY_PRESETS.map((p) => ({
  value: p.id,
  label: p.label,
}));

function shapeOptions(configName: string, groups: readonly GrantGroup[]): SelectProps.Option[] {
  return SHAPE_CATALOG.map((s) => {
    // A shape without parameters has one identity per config, so it is granted or it is not.
    const held =
      s.requiredParameters.length === 0 &&
      findGroupOf(groups, { configName, shapeName: s.shapeName, parameters: {} }) !== undefined;
    return {
      value: s.shapeName,
      label: s.shapeName,
      description: `${s.riskTier} risk`,
      ...(held ? { tags: ['already granted'] } : {}),
    };
  });
}

export function GrantForm({
  agentId,
  configName,
  breakerState,
  groups,
  onGranted,
}: {
  agentId: string;
  configName: string;
  breakerState: string;
  groups: readonly GrantGroup[];
  onGranted(): void;
}) {
  const client = useApiClient();
  const [shape, setShape] = useState<SelectProps.Option | null>(null);
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const [expiry, setExpiry] = useState<SelectProps.Option>(EXPIRY_OPTIONS[0]);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tripped = breakerState === 'tripped';
  const template = SHAPE_CATALOG.find((s) => s.shapeName === shape?.value);
  const required = template?.requiredParameters ?? [];
  const missing = required.filter((k) => (parameters[k] ?? '') === '');
  const complete = template !== undefined && missing.length === 0;
  const disabledReason = tripped
    ? TRIPPED_REASON
    : template === undefined
      ? 'Choose a shape first'
      : missing.length > 0
        ? `Fill in ${missing.join(', ')}`
        : undefined;

  async function submit(): Promise<void> {
    if (template === undefined || pending) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    const body = buildGrantShapeBody({
      agentId,
      shapeName: template.shapeName,
      parameters,
      expiry: (expiry.value ?? 'none') as GrantExpiryPresetId,
      now: new Date(),
    });
    // The API answers a grant of an identity it already holds with the stored row (201), so the
    // UI says so instead of reporting a new grant (D80).
    const heldBefore =
      findGroupOf(groups, {
        configName,
        shapeName: body.shapeName,
        parameters: body.parameters,
      }) !== undefined;
    const outcome = await client.grantShape(body);
    setPending(false);
    setConfirming(false);
    if (outcome.kind !== 'ok') {
      setFailure(outcome);
      return;
    }
    if (heldBefore) setNotice(ALREADY_GRANTED);
    setShape(null);
    setParameters({});
    setExpiry(EXPIRY_OPTIONS[0]);
    onGranted();
  }

  return (
    <Form
      header={<Header variant="h2">Grant a shape</Header>}
      actions={
        <Button
          variant="primary"
          disabled={tripped || !complete}
          disabledReason={disabledReason}
          onClick={() => setConfirming(true)}
        >
          Review grant
        </Button>
      }
    >
      <SpaceBetween size="m">
        {tripped && <Alert type="warning">{TRIPPED_REASON}</Alert>}
        {failure !== null && <ApiErrorNotice outcome={failure} />}
        {notice !== null && (
          <Alert type="info" dismissible onDismiss={() => setNotice(null)}>
            {notice}
          </Alert>
        )}
        <FormField label="Shape">
          <Select
            selectedOption={shape}
            options={shapeOptions(configName, groups)}
            placeholder="Choose a shape"
            disabled={tripped}
            onChange={({ detail }) => {
              setShape(detail.selectedOption);
              setParameters({});
              setNotice(null);
            }}
          />
        </FormField>
        {required.map((key) => (
          <FormField key={key} label={key}>
            <Input
              value={parameters[key] ?? ''}
              disabled={tripped}
              onChange={({ detail }) => setParameters((p) => ({ ...p, [key]: detail.value }))}
            />
          </FormField>
        ))}
        <FormField label="Expiry">
          <Select
            selectedOption={expiry}
            options={EXPIRY_OPTIONS}
            disabled={tripped}
            onChange={({ detail }) => setExpiry(detail.selectedOption)}
          />
        </FormField>
      </SpaceBetween>
      <Modal
        visible={confirming}
        onDismiss={() => setConfirming(false)}
        header="Confirm grant"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={pending}
                disabled={pending}
                onClick={() => void submit()}
              >
                Confirm grant
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="xs">
          <div>Shape: {shape?.value}</div>
          <div>Config: {configName}</div>
          {required.map((k) => (
            <div key={k}>
              {k}: {parameters[k]}
            </div>
          ))}
          <div>Expiry: {expiry.label}</div>
        </SpaceBetween>
      </Modal>
    </Form>
  );
}
