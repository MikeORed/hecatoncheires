import { NamingGenerator, dashboardConsoleUrl } from '@hecaton/core';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Header from '@cloudscape-design/components/header';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import { useParams } from 'react-router';

import { breakerNotices, type BreakerNotice } from '../lib/breaker-notices.js';
import type { FleetAgent } from '../lib/response-parsers.js';
import { useApiClient, useRuntimeConfig } from '../state/api-context.js';
import { useApiQuery } from '../state/use-api-query.js';
import { ApiErrorNotice } from './api-error-notice.js';
import { BreakerIndicator } from './fleet-view.js';
import { GrantForm } from './grant-form.js';
import { GrantsTable } from './grants-table.js';

const NOTICE_TEXT: Record<BreakerNotice, { type: 'warning' | 'info'; text: string }> = {
  'lookup-not-found': { type: 'warning', text: 'The breaker alarm was not found.' },
  'lookup-failed': {
    type: 'warning',
    text: 'The breaker alarm lookup failed. The alarm details are unavailable.',
  },
  'state-mismatch': {
    type: 'warning',
    text: 'The stored breaker state and the alarm state disagree.',
  },
  'rearm-by-runbook': {
    type: 'info',
    text: 'This breaker is tripped. Re-arm it by the runbook. This UI has no re-arm control.',
  },
};

function ConfigDetail({ agent, reloadFleet }: { agent: FleetAgent; reloadFleet(): void }) {
  const client = useApiClient();
  const config = useRuntimeConfig();
  const breakers = useApiQuery(() => client.listBreakers(agent.agentId), [client, agent.agentId]);
  const breaker = breakers.state === 'ok' ? breakers.data[0] : undefined;
  const dashboardUrl = dashboardConsoleUrl(
    config.region,
    new NamingGenerator(config.stage).configDashboardName(agent.configName),
  );

  function changed(): void {
    reloadFleet();
    breakers.reload();
  }

  return (
    <SpaceBetween size="l">
      <Header
        variant="h1"
        actions={
          <Link
            href={dashboardUrl}
            external
            target="_blank"
            externalIconAriaLabel="opens a new tab"
          >
            Dashboard
          </Link>
        }
      >
        {agent.configName}
      </Header>
      {breakers.state === 'loading' && <Spinner />}
      {breakers.state === 'error' && <ApiErrorNotice outcome={breakers.outcome} />}
      {breaker !== undefined && (
        <SpaceBetween size="s">
          {breakerNotices(breaker).map((n) => (
            <Alert key={n} type={NOTICE_TEXT[n].type}>
              {NOTICE_TEXT[n].text}
            </Alert>
          ))}
          <KeyValuePairs
            columns={4}
            items={[
              { label: 'Breaker', value: <BreakerIndicator state={breaker.breakerState} /> },
              { label: 'Status', value: breaker.status },
              { label: 'Alarm', value: breaker.alarm?.name ?? 'none' },
              { label: 'Alarm state', value: breaker.alarm?.state ?? 'unknown' },
              { label: 'Alarm reason', value: breaker.alarm?.reason ?? 'none' },
              { label: 'Alarm updated', value: breaker.alarm?.updatedAt ?? 'none' },
              { label: 'Alarm lookup', value: breaker.alarmLookup },
              { label: 'Re-armable', value: breaker.rearmable ? 'yes' : 'no' },
            ]}
          />
        </SpaceBetween>
      )}
      <GrantsTable
        agentId={agent.agentId}
        configName={agent.configName}
        grants={agent.grants}
        onChanged={changed}
      />
      <GrantForm
        agentId={agent.agentId}
        configName={agent.configName}
        breakerState={breaker?.breakerState ?? agent.breakerState}
        onGranted={changed}
      />
    </SpaceBetween>
  );
}

export function ConfigView() {
  const { configName } = useParams();
  const client = useApiClient();
  const fleet = useApiQuery(() => client.listFleet(), [client]);
  if (fleet.state === 'loading') return <Spinner size="large" />;
  if (fleet.state === 'error') return <ApiErrorNotice outcome={fleet.outcome} />;
  const agent = fleet.data.find((a) => a.configName === configName);
  if (agent === undefined) return <Box padding="l">Unknown config</Box>;
  return <ConfigDetail agent={agent} reloadFleet={fleet.reload} />;
}
