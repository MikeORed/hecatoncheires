import { ValidationError } from '@hecaton/core';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import DateRangePicker, {
  type DateRangePickerProps,
} from '@cloudscape-design/components/date-range-picker';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { buildInvocationWindowQuery } from '../lib/request-builders.js';
import type { Invocation } from '../lib/response-parsers.js';
import { useApiClient } from '../state/api-context.js';
import { useApiQuery } from '../state/use-api-query.js';
import { ApiErrorNotice, type ApiFailure } from './api-error-notice.js';

const UNIT_MS = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
} as const;

const DEFAULT_RANGE: DateRangePickerProps.Value = {
  type: 'relative',
  amount: 1,
  unit: 'hour',
  key: 'last-1-hour',
};

const RELATIVE_OPTIONS: DateRangePickerProps.RelativeOption[] = [
  { key: 'last-1-hour', amount: 1, unit: 'hour', type: 'relative' },
  { key: 'last-6-hours', amount: 6, unit: 'hour', type: 'relative' },
  { key: 'last-1-day', amount: 1, unit: 'day', type: 'relative' },
  { key: 'last-7-days', amount: 7, unit: 'day', type: 'relative' },
];

/** The window a picker value stands for, at `now`. */
export function rangeToWindow(
  value: DateRangePickerProps.Value,
  now: Date,
): { from: Date; to: Date } {
  if (value.type === 'absolute') {
    return { from: new Date(value.startDate), to: new Date(value.endDate) };
  }
  const unit = value.unit in UNIT_MS ? UNIT_MS[value.unit as keyof typeof UNIT_MS] : UNIT_MS.hour;
  return { from: new Date(now.getTime() - value.amount * unit), to: now };
}

function WindowTab({ initialRange }: { initialRange: DateRangePickerProps.Value }) {
  const client = useApiClient();
  const [params] = useSearchParams();
  const fleet = useApiQuery(() => client.listFleet(), [client]);
  const [config, setConfig] = useState<string | null>(params.get('configName'));
  const [range, setRange] = useState<DateRangePickerProps.Value | null>(initialRange);
  const [rows, setRows] = useState<Invocation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const configOptions: SelectProps.Option[] =
    fleet.state === 'ok' ? fleet.data.map((a) => ({ value: a.configName })) : [];

  async function run(nextCursor: string | null): Promise<void> {
    if (config === null || range === null) return;
    setInvalid(null);
    setFailure(null);
    let query;
    try {
      const { from, to } = rangeToWindow(range, new Date());
      query = buildInvocationWindowQuery({
        configName: config,
        from,
        to,
        ...(nextCursor !== null ? { cursor: nextCursor } : {}),
      });
    } catch (e) {
      if (e instanceof ValidationError) {
        setInvalid(e.message);
        return;
      }
      throw e;
    }
    setLoading(true);
    const outcome = await client.queryInvocations(query);
    if (!alive.current) return;
    setLoading(false);
    setSearched(true);
    if (outcome.kind !== 'ok') {
      setFailure(outcome);
      return;
    }
    setRows((prev) =>
      nextCursor === null ? outcome.data.records : [...prev, ...outcome.data.records],
    );
    setCursor(outcome.data.nextCursor);
  }

  return (
    <SpaceBetween size="m">
      <SpaceBetween size="s" direction="horizontal">
        <FormField label="Config">
          <Select
            selectedOption={config === null ? null : { value: config }}
            options={configOptions}
            placeholder="Choose a config"
            statusType={fleet.state === 'loading' ? 'loading' : 'finished'}
            onChange={({ detail }) => setConfig(detail.selectedOption.value ?? null)}
          />
        </FormField>
        <FormField label="Window">
          <DateRangePicker
            value={range}
            relativeOptions={RELATIVE_OPTIONS}
            isValidRange={() => ({ valid: true })}
            onChange={({ detail }) => setRange(detail.value)}
            placeholder="Choose a window"
          />
        </FormField>
        <Box margin={{ top: 'l' }}>
          <Button
            variant="primary"
            disabled={config === null}
            loading={loading}
            onClick={() => void run(null)}
          >
            Search
          </Button>
        </Box>
      </SpaceBetween>
      {invalid !== null && <Alert type="error">{invalid}</Alert>}
      {failure !== null && <ApiErrorNotice outcome={failure} />}
      <Table<Invocation>
        items={rows}
        trackBy="invocationId"
        loading={loading && rows.length === 0}
        empty={
          <Box textAlign="center">
            {searched ? 'No invocations in this window' : 'Search to list invocations'}
          </Box>
        }
        columnDefinitions={[
          { id: 'time', header: 'Time', cell: (r) => r.occurredAt },
          { id: 'requestId', header: 'Request ID', cell: (r) => r.requestId },
          { id: 'model', header: 'Model', cell: (r) => r.foundationModelId },
          { id: 'operation', header: 'Operation', cell: (r) => r.operation ?? '' },
          { id: 'in', header: 'Input tokens', cell: (r) => r.inputTokens },
          { id: 'out', header: 'Output tokens', cell: (r) => r.outputTokens },
          { id: 'latency', header: 'Latency (ms)', cell: (r) => r.latencyMs ?? '' },
          { id: 'stop', header: 'Stop reason', cell: (r) => r.stopReason ?? '' },
          { id: 'guardrail', header: 'Guardrail', cell: (r) => r.guardrail.outcome },
          { id: 'tools', header: 'Tools', cell: (r) => r.toolNames.join(', ') },
        ]}
      />
      {cursor !== null && (
        <Button loading={loading} onClick={() => void run(cursor)}>
          Load more
        </Button>
      )}
    </SpaceBetween>
  );
}

function LookupTab() {
  const client = useApiClient();
  const [requestId, setRequestId] = useState('');
  const [loading, setLoading] = useState(false);
  const [record, setRecord] = useState<Invocation | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  async function lookup(): Promise<void> {
    setLoading(true);
    setRecord(null);
    setNotFound(false);
    setFailure(null);
    const outcome = await client.getInvocation(requestId.trim());
    setLoading(false);
    if (outcome.kind === 'ok') setRecord(outcome.data);
    else if (outcome.kind === 'api-error' && outcome.code === 'INVOCATION_NOT_FOUND')
      setNotFound(true);
    else setFailure(outcome);
  }

  return (
    <SpaceBetween size="m">
      <FormField label="Request ID">
        <Input value={requestId} onChange={({ detail }) => setRequestId(detail.value)} />
      </FormField>
      <Button
        variant="primary"
        disabled={requestId.trim() === ''}
        loading={loading}
        onClick={() => void lookup()}
      >
        Look up
      </Button>
      {notFound && <Alert type="info">No invocation with this request ID</Alert>}
      {failure !== null && <ApiErrorNotice outcome={failure} />}
      {record !== null && (
        <KeyValuePairs
          columns={3}
          items={[
            { label: 'Time', value: record.occurredAt },
            { label: 'Request ID', value: record.requestId },
            { label: 'Model', value: record.foundationModelId },
            { label: 'Operation', value: record.operation ?? '' },
            { label: 'Input tokens', value: record.inputTokens },
            { label: 'Output tokens', value: record.outputTokens },
            { label: 'Latency (ms)', value: record.latencyMs ?? '' },
            { label: 'Stop reason', value: record.stopReason ?? '' },
            { label: 'Guardrail', value: record.guardrail.outcome },
            { label: 'Tools', value: record.toolNames.join(', ') },
          ]}
        />
      )}
    </SpaceBetween>
  );
}

export function InvocationView({
  initialRange = DEFAULT_RANGE,
}: {
  /** Test seam. The default is the last hour. */
  initialRange?: DateRangePickerProps.Value;
}) {
  return (
    <SpaceBetween size="m">
      <Header variant="h1">Invocations</Header>
      <Tabs
        tabs={[
          { id: 'window', label: 'Window', content: <WindowTab initialRange={initialRange} /> },
          { id: 'lookup', label: 'Lookup', content: <LookupTab /> },
        ]}
      />
    </SpaceBetween>
  );
}
