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
import Link from '@cloudscape-design/components/link';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { formatInstant } from '../lib/format.js';
import { buildInvocationWindowQuery, invocationWindowProblem } from '../lib/request-builders.js';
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
type WindowUnit = keyof typeof UNIT_MS;

/** The units the picker offers. A month or a year is longer than the API maximum of 7 days. */
const WINDOW_UNITS: WindowUnit[] = ['minute', 'hour', 'day', 'week'];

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

function isWindowUnit(unit: string): unit is WindowUnit {
  return Object.prototype.hasOwnProperty.call(UNIT_MS, unit);
}

/**
 * The window a picker value stands for, at `now`. Throws ValidationError for a unit with no fixed
 * length (month, year), so "2 months" is never read as another unit.
 */
export function rangeToWindow(
  value: DateRangePickerProps.Value,
  now: Date,
): { from: Date; to: Date } {
  if (value.type === 'absolute') {
    return { from: new Date(value.startDate), to: new Date(value.endDate) };
  }
  if (!isWindowUnit(value.unit)) {
    throw new ValidationError(`A window in ${value.unit}s is not supported. Use days or weeks.`);
  }
  return { from: new Date(now.getTime() - value.amount * UNIT_MS[value.unit]), to: now };
}

/** The picker's own check, with the API's rules, so a bad range is refused in the picker. */
export function validateRange(
  value: DateRangePickerProps.Value | null,
  now: Date,
): DateRangePickerProps.ValidationResult {
  if (value === null) return { valid: false, errorMessage: 'Choose a window' };
  if (value.type === 'absolute' && (value.startDate === '' || value.endDate === '')) {
    return { valid: false, errorMessage: 'Choose a start and an end' };
  }
  try {
    const { from, to } = rangeToWindow(value, now);
    const problem = invocationWindowProblem(from, to);
    return problem === null ? { valid: true } : { valid: false, errorMessage: problem };
  } catch (e) {
    if (e instanceof ValidationError) return { valid: false, errorMessage: e.message };
    throw e;
  }
}

function WindowTab({
  initialRange,
  onOpen,
}: {
  initialRange: DateRangePickerProps.Value;
  onOpen(requestId: string): void;
}) {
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
            customRelativeRangeUnits={WINDOW_UNITS}
            isValidRange={(v) => validateRange(v, new Date())}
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
        header={
          <Header
            counter={searched ? `(${rows.length}${cursor !== null ? '+' : ''})` : undefined}
            description="Oldest first, as the API returns them. Times are UTC. Open a request ID for its record."
          >
            Results
          </Header>
        }
        items={rows}
        trackBy="invocationId"
        variant="container"
        resizableColumns
        wrapLines
        stickyHeader
        loading={loading && rows.length === 0}
        loadingText="Loading invocations"
        empty={
          <Box textAlign="center">
            {searched ? 'No invocations in this window' : 'Search to list invocations'}
          </Box>
        }
        columnDefinitions={[
          { id: 'time', header: 'Time', cell: (r) => formatInstant(r.occurredAt), width: 190 },
          {
            id: 'requestId',
            header: 'Request ID',
            cell: (r) => (
              <Link
                onFollow={(e) => {
                  e.preventDefault();
                  onOpen(r.requestId);
                }}
                href="#"
              >
                {r.requestId}
              </Link>
            ),
            width: 320,
          },
          { id: 'model', header: 'Model', cell: (r) => r.foundationModelId, minWidth: 160 },
          { id: 'operation', header: 'Operation', cell: (r) => r.operation ?? '', width: 140 },
          { id: 'in', header: 'Input tokens', cell: (r) => r.inputTokens, width: 120 },
          { id: 'out', header: 'Output tokens', cell: (r) => r.outputTokens, width: 130 },
          { id: 'latency', header: 'Latency (ms)', cell: (r) => r.latencyMs ?? '', width: 120 },
          { id: 'stop', header: 'Stop reason', cell: (r) => r.stopReason ?? '', width: 120 },
          { id: 'guardrail', header: 'Guardrail', cell: (r) => r.guardrail.outcome, width: 110 },
          { id: 'tools', header: 'Tools', cell: (r) => r.toolNames.join(', '), minWidth: 120 },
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

interface Lookup {
  requestId: string;
  setRequestId(value: string): void;
  loading: boolean;
  record: Invocation | null;
  notFound: boolean;
  failure: ApiFailure | null;
  run(id: string): Promise<void>;
}

/** The lookup state. It lives in InvocationView so the window tab can open a request ID. */
function useLookup(): Lookup {
  const client = useApiClient();
  const [requestId, setRequestId] = useState('');
  const [loading, setLoading] = useState(false);
  const [record, setRecord] = useState<Invocation | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(
    async (id: string): Promise<void> => {
      setLoading(true);
      setRecord(null);
      setNotFound(false);
      setFailure(null);
      const outcome = await client.getInvocation(id.trim());
      if (!alive.current) return;
      setLoading(false);
      if (outcome.kind === 'ok') setRecord(outcome.data);
      else if (outcome.kind === 'api-error' && outcome.code === 'INVOCATION_NOT_FOUND')
        setNotFound(true);
      else setFailure(outcome);
    },
    [client],
  );

  return { requestId, setRequestId, loading, record, notFound, failure, run };
}

function LookupTab({ lookup }: { lookup: Lookup }) {
  const { requestId, record } = lookup;
  return (
    <SpaceBetween size="m">
      <FormField label="Request ID">
        <Input value={requestId} onChange={({ detail }) => lookup.setRequestId(detail.value)} />
      </FormField>
      <Button
        variant="primary"
        disabled={requestId.trim() === ''}
        loading={lookup.loading}
        onClick={() => void lookup.run(requestId)}
      >
        Look up
      </Button>
      {lookup.notFound && <Alert type="info">No invocation with this request ID</Alert>}
      {lookup.failure !== null && <ApiErrorNotice outcome={lookup.failure} />}
      {record !== null && (
        <KeyValuePairs
          columns={3}
          items={[
            { label: 'Time', value: formatInstant(record.occurredAt) },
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
  const [activeTab, setActiveTab] = useState('window');
  const lookup = useLookup();
  return (
    <SpaceBetween size="m">
      <Header variant="h1">Invocations</Header>
      <Tabs
        activeTabId={activeTab}
        onChange={({ detail }) => setActiveTab(detail.activeTabId)}
        tabs={[
          {
            id: 'window',
            label: 'Window',
            // Lazy keeps a tab mounted once shown, so the results survive a tab switch.
            contentRenderStrategy: 'lazy',
            content: (
              <WindowTab
                initialRange={initialRange}
                onOpen={(requestId) => {
                  lookup.setRequestId(requestId);
                  setActiveTab('lookup');
                  void lookup.run(requestId);
                }}
              />
            ),
          },
          {
            id: 'lookup',
            label: 'Lookup',
            contentRenderStrategy: 'lazy',
            content: <LookupTab lookup={lookup} />,
          },
        ]}
      />
    </SpaceBetween>
  );
}
