import {
  DynamoDBClient,
  PutItemCommand,
  GetItemCommand,
  DeleteItemCommand,
  QueryCommand,
  ScanCommand,
} from '@aws-sdk/client-dynamodb';
import type { GrantRecord } from '@hecaton/core';
import { GrantConflictError, InternalError } from '@hecaton/core';

import type { GrantLedgerPort, PutGrantResult } from '../../ports/grant-ledger.port.js';
import { toPersistence, fromPersistence } from './dto/grant-record.mapper.js';

export class GrantLedgerAdapter implements GrantLedgerPort {
  constructor(
    private readonly client: DynamoDBClient,
    private readonly tableName: string,
  ) {}

  async putGrant(grant: GrantRecord): Promise<void> {
    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: toPersistence(grant),
        }),
      );
    } catch (err) {
      throw new InternalError('Failed to put grant record', {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async putGrantIfAbsent(grant: GrantRecord): Promise<PutGrantResult> {
    const { configName, grantId } = grant;
    if (grantId === undefined) {
      throw new InternalError('Cannot conditionally put a grant record without a grantId', {
        configName,
        shapeName: grant.shapeName,
      });
    }

    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: toPersistence(grant),
          ConditionExpression: 'attribute_not_exists(grantId)',
        }),
      );
      return { status: 'created' };
    } catch (err) {
      if (!isConditionalCheckFailed(err)) {
        throw new InternalError('Failed to conditionally put grant record', {
          originalError: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // The key is taken. A strongly consistent read sees a row that a concurrent request just wrote.
    const existing = await this.getGrantConsistent(configName, grantId);
    if (existing === null) {
      // The row was deleted between the failed write and the read, by a concurrent revoke or a
      // size-check rollback. Returning the input would report a row the ledger does not hold.
      throw new GrantConflictError(
        `Grant '${grantId}' for configName '${configName}' was deleted by a concurrent request; retry the grant`,
        { configName, grantId },
      );
    }
    return { status: 'exists', existing };
  }

  async deleteGrant(configName: string, grantId: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteItemCommand({
          TableName: this.tableName,
          Key: {
            configName: { S: configName },
            grantId: { S: grantId },
          },
        }),
      );
    } catch (err) {
      throw new InternalError('Failed to delete grant record', {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async queryGrantsByConfig(configName: string): Promise<GrantRecord[]> {
    try {
      const result = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'configName = :pk',
          ExpressionAttributeValues: {
            ':pk': { S: configName },
          },
        }),
      );
      return (result.Items ?? []).map(fromPersistence);
    } catch (err) {
      throw new InternalError('Failed to query grants by config', {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async scanAllConfigs(): Promise<GrantRecord[]> {
    try {
      const result = await this.client.send(
        new ScanCommand({
          TableName: this.tableName,
        }),
      );
      return (result.Items ?? []).map(fromPersistence);
    } catch (err) {
      throw new InternalError('Failed to scan all configs', {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async getGrantConsistent(
    configName: string,
    grantId: string,
  ): Promise<GrantRecord | null> {
    try {
      const result = await this.client.send(
        new GetItemCommand({
          TableName: this.tableName,
          Key: {
            configName: { S: configName },
            grantId: { S: grantId },
          },
          ConsistentRead: true,
        }),
      );
      return result.Item ? fromPersistence(result.Item) : null;
    } catch (err) {
      throw new InternalError('Failed to read existing grant record', {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

function isConditionalCheckFailed(err: unknown): boolean {
  return err instanceof Error && err.name === 'ConditionalCheckFailedException';
}
