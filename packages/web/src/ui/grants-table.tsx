import { SHAPE_CATALOG, isGrantExpired, type GrantRecord } from '@hecaton/core';
import Badge from '@cloudscape-design/components/badge';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Box from '@cloudscape-design/components/box';
import { useMemo, useState } from 'react';

import type { ApiOutcome } from '../lib/api-outcome.js';
import { buildRevokeShapeBody } from '../lib/request-builders.js';
import { useApiClient } from '../state/api-context.js';
import { ApiErrorNotice, type ApiFailure } from './api-error-notice.js';

const NO_GRANT_ID = 'This grant has no grantId and cannot be revoked here';

function riskTier(shapeName: string): string {
  return SHAPE_CATALOG.find((s) => s.shapeName === shapeName)?.riskTier ?? 'unknown';
}

function isFailure(outcome: ApiOutcome<unknown>): outcome is ApiFailure {
  return outcome.kind !== 'ok';
}

export function GrantsTable({
  agentId,
  configName,
  grants,
  onChanged,
}: {
  agentId: string;
  configName: string;
  grants: readonly GrantRecord[];
  onChanged(): void;
}) {
  const client = useApiClient();
  const [target, setTarget] = useState<GrantRecord | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  // Recomputed when the grants change, so a reload refreshes the expiry badges.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => new Date(), [grants]);

  async function confirmRevoke(): Promise<void> {
    if (target?.grantId === undefined || pending) return;
    setPending(true);
    setFailure(null);
    const outcome = await client.revokeShape(buildRevokeShapeBody(agentId, target.grantId));
    setPending(false);
    if (isFailure(outcome)) {
      setFailure(outcome);
      return;
    }
    setTarget(null);
    onChanged();
  }

  return (
    <>
      <Table<GrantRecord>
        header={<Header variant="h2">Grants</Header>}
        items={[...grants]}
        trackBy={(g) => g.grantId ?? `${g.shapeName}:${JSON.stringify(g.parameters)}`}
        empty={<Box textAlign="center">No grants</Box>}
        columnDefinitions={[
          { id: 'shape', header: 'Shape', cell: (g) => g.shapeName },
          { id: 'risk', header: 'Risk tier', cell: (g) => riskTier(g.shapeName) },
          {
            id: 'parameters',
            header: 'Parameters',
            cell: (g) =>
              Object.entries(g.parameters)
                .map(([k, v]) => `${k}=${v}`)
                .join(', ') || 'none',
          },
          { id: 'grantedBy', header: 'Granted by', cell: (g) => g.grantedBy },
          { id: 'grantedAt', header: 'Granted at', cell: (g) => g.grantedAt },
          {
            id: 'expiresAt',
            header: 'Expires',
            cell: (g) => (
              <SpaceBetween size="xs" direction="horizontal">
                <span>{g.expiresAt ?? 'never'}</span>
                {isGrantExpired(g, now) && (
                  <Badge color="red">Expired, waiting for the sweep</Badge>
                )}
              </SpaceBetween>
            ),
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: (g) => (
              <Button
                disabled={g.grantId === undefined}
                disabledReason={g.grantId === undefined ? NO_GRANT_ID : undefined}
                onClick={() => {
                  setFailure(null);
                  setTarget(g);
                }}
              >
                Revoke
              </Button>
            ),
          },
        ]}
      />
      <Modal
        visible={target !== null}
        onDismiss={() => setTarget(null)}
        header="Revoke grant"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={pending}
                disabled={pending}
                onClick={() => void confirmRevoke()}
              >
                Confirm revoke
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <p>
            Revoke <b>{target?.shapeName}</b> from config <b>{configName}</b>?
          </p>
          {failure !== null && <ApiErrorNotice outcome={failure} />}
        </SpaceBetween>
      </Modal>
    </>
  );
}
