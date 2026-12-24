import { SHAPE_CATALOG } from '@hecaton/core';
import Alert from '@cloudscape-design/components/alert';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import { useState } from 'react';

import type { ApiOutcome } from '../lib/api-outcome.js';
import { formatActor, formatInstant } from '../lib/format.js';
import { revokeImpact, type GrantGroup } from '../lib/grant-groups.js';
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

function parameterText(parameters: Record<string, string>): string {
  return (
    Object.entries(parameters)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ') || 'none'
  );
}

function RevokeImpactNotes({ target, groups }: { target: GrantGroup; groups: GrantGroup[] }) {
  const impact = revokeImpact(target, groups);
  return (
    <>
      {impact.rowCount > 1 && (
        <Alert type="info">
          The ledger holds {impact.rowCount} rows for this shape and these parameters. The revoke
          deletes all of them.
        </Alert>
      )}
      {impact.removesModelAccess && (
        <Alert type="warning">
          This shape gives the agent its Bedrock model access. After the revoke the agent cannot
          invoke any model.
        </Alert>
      )}
      {impact.leavesNoGrants && (
        <Alert type="warning">
          This is the agent&apos;s last active grant. The operating policy returns to deny by
          default.
        </Alert>
      )}
    </>
  );
}

/**
 * One row per Grant_Identity (D80). Legacy duplicate ledger rows (D4) show as a row count, and a
 * revoke deletes every row of the identity, as the API does.
 */
export function GrantsTable({
  configName,
  agentId,
  groups,
  refreshing,
  onChanged,
}: {
  agentId: string;
  configName: string;
  groups: GrantGroup[];
  refreshing: boolean;
  onChanged(): void;
}) {
  const client = useApiClient();
  const [target, setTarget] = useState<GrantGroup | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  async function confirmRevoke(): Promise<void> {
    if (target?.revokeGrantId === undefined || pending) return;
    setPending(true);
    setFailure(null);
    const outcome = await client.revokeShape(buildRevokeShapeBody(agentId, target.revokeGrantId));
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
      <Table<GrantGroup>
        header={
          <Header
            variant="h2"
            counter={`(${groups.length})`}
            description="One row per shape and parameters. The policy holds each once."
          >
            Grants
          </Header>
        }
        items={groups}
        trackBy="key"
        resizableColumns
        wrapLines
        variant="container"
        empty={<Box textAlign="center">No grants</Box>}
        columnDefinitions={[
          { id: 'shape', header: 'Shape', cell: (g) => g.shapeName, width: 170 },
          { id: 'risk', header: 'Risk tier', cell: (g) => riskTier(g.shapeName), width: 100 },
          {
            id: 'parameters',
            header: 'Parameters',
            // ARNs have no spaces, so let them break anywhere instead of widening the table.
            cell: (g) => (
              <span style={{ overflowWrap: 'anywhere' }}>{parameterText(g.parameters)}</span>
            ),
            minWidth: 200,
          },
          {
            id: 'rows',
            header: 'Ledger rows',
            cell: (g) =>
              g.rows.length > 1 ? <Badge color="blue">{`${g.rows.length} rows`}</Badge> : '1',
            width: 110,
          },
          {
            id: 'grantedBy',
            header: 'Granted by',
            cell: (g) => <span title={g.latest.grantedBy}>{formatActor(g.latest.grantedBy)}</span>,
            width: 170,
          },
          {
            id: 'grantedAt',
            header: 'Granted at',
            cell: (g) => formatInstant(g.latest.grantedAt),
            width: 190,
          },
          {
            id: 'expiresAt',
            header: 'Expires',
            cell: (g) => (
              <SpaceBetween size="xxs">
                <span>{g.expiresAt === undefined ? 'never' : formatInstant(g.expiresAt)}</span>
                {g.expired && <Badge color="red">Expired, waiting for the sweep</Badge>}
              </SpaceBetween>
            ),
            width: 210,
          },
          {
            id: 'actions',
            header: 'Actions',
            cell: (g) => (
              <Button
                disabled={g.revokeGrantId === undefined || refreshing}
                disabledReason={
                  g.revokeGrantId === undefined
                    ? NO_GRANT_ID
                    : refreshing
                      ? 'Refreshing the grants'
                      : undefined
                }
                onClick={() => {
                  setFailure(null);
                  setTarget(g);
                }}
              >
                Revoke
              </Button>
            ),
            width: 110,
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
        {target !== null && (
          <SpaceBetween size="m">
            <p>
              Revoke <b>{target.shapeName}</b> from config <b>{configName}</b>?
            </p>
            <RevokeImpactNotes target={target} groups={groups} />
            {failure !== null && <ApiErrorNotice outcome={failure} />}
          </SpaceBetween>
        )}
      </Modal>
    </>
  );
}
