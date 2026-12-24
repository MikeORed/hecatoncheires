import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';

import { groupGrants } from '../lib/grant-groups.js';
import type { FleetAgent } from '../lib/response-parsers.js';
import { useApiClient } from '../state/api-context.js';
import { useApiQuery } from '../state/use-api-query.js';
import { ApiErrorNotice } from './api-error-notice.js';
import { RouterLink } from './router-link.js';

/** The breaker state as an indicator: `tripped` stands out from `armed`. */
export function BreakerIndicator({ state }: { state: string }) {
  const armed = state === 'armed';
  return (
    <StatusIndicator type={armed ? 'success' : 'error'} iconAriaLabel={armed ? 'Armed' : 'Tripped'}>
      {state}
    </StatusIndicator>
  );
}

export function FleetView() {
  const client = useApiClient();
  const query = useApiQuery(() => client.listFleet(), [client]);
  return (
    <SpaceBetween size="m">
      {query.state === 'error' && (
        <>
          <ApiErrorNotice outcome={query.outcome} />
          <Button onClick={query.reload}>Retry</Button>
        </>
      )}
      <Table<FleetAgent>
        header={
          <Header
            variant="h1"
            actions={
              <Button
                iconName="refresh"
                ariaLabel="Refresh"
                loading={query.refreshing}
                onClick={query.reload}
              />
            }
          >
            Fleet
          </Header>
        }
        resizableColumns
        wrapLines
        loading={query.state === 'loading'}
        loadingText="Loading the fleet"
        items={query.state === 'ok' ? query.data : []}
        trackBy="agentId"
        empty={
          <Box textAlign="center" color="inherit">
            {query.state === 'error' ? 'The fleet could not be loaded' : 'No agents in this fleet'}
          </Box>
        }
        columnDefinitions={[
          {
            id: 'configName',
            header: 'Config',
            cell: (a) => (
              <RouterLink href={`/configs/${encodeURIComponent(a.configName)}`}>
                {a.configName}
              </RouterLink>
            ),
          },
          { id: 'agentType', header: 'Agent type', cell: (a) => a.agentType },
          { id: 'status', header: 'Status', cell: (a) => a.status },
          {
            id: 'breaker',
            header: 'Breaker',
            cell: (a) => <BreakerIndicator state={a.breakerState} />,
          },
          { id: 'models', header: 'Models', cell: (a) => a.modelIds.join(', ') },
          {
            id: 'grants',
            header: 'Grants',
            // Counted per shape and parameters, as the policy holds them (D80).
            cell: (a) => groupGrants(a.grants, new Date()).length,
          },
        ]}
      />
    </SpaceBetween>
  );
}
