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
import { useApiClient } from '../state/api-context.js';
import { ApiErrorNotice, type ApiFailure } from './api-error-notice.js';

export const TRIPPED_REASON =
  'Grants are blocked while the breaker is tripped (D19). Re-arm the breaker by runbook first.';

const SHAPE_OPTIONS: SelectProps.Option[] = SHAPE_CATALOG.map((s) => ({
  value: s.shapeName,
  label: `${s.shapeName} (${s.riskTier} risk)`,
}));
const EXPIRY_OPTIONS: SelectProps.Option[] = GRANT_EXPIRY_PRESETS.map((p) => ({
  value: p.id,
  label: p.label,
}));

export function GrantForm({
  agentId,
  configName,
  breakerState,
  onGranted,
}: {
  agentId: string;
  configName: string;
  breakerState: string;
  onGranted(): void;
}) {
  const client = useApiClient();
  const [shape, setShape] = useState<SelectProps.Option | null>(null);
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const [expiry, setExpiry] = useState<SelectProps.Option>(EXPIRY_OPTIONS[0]);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  const tripped = breakerState === 'tripped';
  const template = SHAPE_CATALOG.find((s) => s.shapeName === shape?.value);
  const required = template?.requiredParameters ?? [];
  const complete = template !== undefined && required.every((k) => (parameters[k] ?? '') !== '');

  async function submit(): Promise<void> {
    if (template === undefined || pending) return;
    setPending(true);
    setFailure(null);
    const body = buildGrantShapeBody({
      agentId,
      shapeName: template.shapeName,
      parameters,
      expiry: (expiry.value ?? 'none') as GrantExpiryPresetId,
      now: new Date(),
    });
    const outcome = await client.grantShape(body);
    setPending(false);
    setConfirming(false);
    if (outcome.kind !== 'ok') {
      setFailure(outcome);
      return;
    }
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
          disabledReason={tripped ? TRIPPED_REASON : undefined}
          onClick={() => setConfirming(true)}
        >
          Review grant
        </Button>
      }
    >
      <SpaceBetween size="m">
        {tripped && <Alert type="warning">{TRIPPED_REASON}</Alert>}
        {failure !== null && <ApiErrorNotice outcome={failure} />}
        <FormField label="Shape">
          <Select
            selectedOption={shape}
            options={SHAPE_OPTIONS}
            placeholder="Choose a shape"
            disabled={tripped}
            onChange={({ detail }) => {
              setShape(detail.selectedOption);
              setParameters({});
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
