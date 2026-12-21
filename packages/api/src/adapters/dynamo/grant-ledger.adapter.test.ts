import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  ProvisionedThroughputExceededException,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb';
import { GrantConflictError, InternalError } from '@hecaton/core';

import { GrantLedgerAdapter } from './grant-ledger.adapter.js';
import { toPersistence } from './dto/grant-record.mapper.js';
import type { GrantRecord } from '@hecaton/core';

function conditionalCheckFailed(): ConditionalCheckFailedException {
  return new ConditionalCheckFailedException({
    message: 'The conditional request failed',
    $metadata: {},
  });
}

describe('GrantLedgerAdapter', () => {
  let mockClient: { send: ReturnType<typeof vi.fn> };
  let adapter: GrantLedgerAdapter;

  const testGrant: GrantRecord = {
    grantId: '01912345-6789-7abc-8def-0123456789ab',
    configName: 'test-agent',
    shapeName: 'core-invocation',
    parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
    grantedAt: '2026-07-20T12:00:00.000Z',
    grantedBy: 'admin@company.com',
  };

  beforeEach(() => {
    mockClient = { send: vi.fn() };
    adapter = new GrantLedgerAdapter(mockClient as unknown as DynamoDBClient, 'test-table');
  });

  describe('putGrant', () => {
    it('sends PutItemCommand with correct table and item', async () => {
      mockClient.send.mockResolvedValue({});
      await adapter.putGrant(testGrant);

      expect(mockClient.send).toHaveBeenCalledOnce();
      const command = mockClient.send.mock.calls[0][0];
      expect(command.input.TableName).toBe('test-table');
      expect(command.input.Item?.configName).toEqual({ S: 'test-agent' });
      expect(command.input.Item?.grantId).toEqual({ S: '01912345-6789-7abc-8def-0123456789ab' });
    });

    it('wraps SDK errors in InternalError', async () => {
      mockClient.send.mockRejectedValue(new Error('DynamoDB timeout'));
      await expect(adapter.putGrant(testGrant)).rejects.toThrow(InternalError);
    });
  });

  describe('putGrantIfAbsent', () => {
    it('sends a conditional PutItemCommand with the mapped item and returns created', async () => {
      mockClient.send.mockResolvedValueOnce({});

      const result = await adapter.putGrantIfAbsent(testGrant);

      expect(result).toEqual({ status: 'created' });
      expect(mockClient.send).toHaveBeenCalledOnce();
      const command = mockClient.send.mock.calls[0][0] as PutItemCommand;
      expect(command).toBeInstanceOf(PutItemCommand);
      expect(command.input).toEqual({
        TableName: 'test-table',
        Item: toPersistence(testGrant),
        ConditionExpression: 'attribute_not_exists(grantId)',
      });
    });

    it('returns the stored row from a consistent GetItem when the condition fails', async () => {
      const storedGrant: GrantRecord = {
        ...testGrant,
        grantedAt: '2026-07-19T08:30:00.000Z',
        grantedBy: 'first-operator@company.com',
      };
      mockClient.send
        .mockRejectedValueOnce(conditionalCheckFailed())
        .mockResolvedValueOnce({ Item: toPersistence(storedGrant) });

      const result = await adapter.putGrantIfAbsent(testGrant);

      expect(result).toEqual({ status: 'exists', existing: storedGrant });
      expect(mockClient.send).toHaveBeenCalledTimes(2);
      const command = mockClient.send.mock.calls[1][0] as GetItemCommand;
      expect(command).toBeInstanceOf(GetItemCommand);
      expect(command.input).toEqual({
        TableName: 'test-table',
        Key: {
          configName: { S: 'test-agent' },
          grantId: { S: '01912345-6789-7abc-8def-0123456789ab' },
        },
        ConsistentRead: true,
      });
    });

    it('wraps any other PutItem error in InternalError and sends no GetItem', async () => {
      mockClient.send.mockRejectedValueOnce(
        new ProvisionedThroughputExceededException({ message: 'Rate exceeded', $metadata: {} }),
      );

      const attempt = adapter.putGrantIfAbsent(testGrant);

      await expect(attempt).rejects.toThrow(InternalError);
      await expect(attempt).rejects.toMatchObject({ details: { originalError: 'Rate exceeded' } });
      expect(mockClient.send).toHaveBeenCalledOnce();
    });

    it('throws GrantConflictError when the row is gone by the time it is read', async () => {
      mockClient.send.mockRejectedValueOnce(conditionalCheckFailed()).mockResolvedValueOnce({});

      const attempt = adapter.putGrantIfAbsent(testGrant);

      await expect(attempt).rejects.toThrow(GrantConflictError);
      await expect(attempt).rejects.toMatchObject({
        code: 'GRANT_CONFLICT',
        details: { configName: 'test-agent', grantId: '01912345-6789-7abc-8def-0123456789ab' },
      });
      expect(mockClient.send).toHaveBeenCalledTimes(2);
    });

    it('wraps a GetItem error in InternalError', async () => {
      mockClient.send
        .mockRejectedValueOnce(conditionalCheckFailed())
        .mockRejectedValueOnce(new Error('Service unavailable'));

      await expect(adapter.putGrantIfAbsent(testGrant)).rejects.toThrow(InternalError);
    });

    it('throws InternalError without calling DynamoDB when grantId is missing', async () => {
      const { grantId: _grantId, ...grantWithoutId } = testGrant;

      await expect(adapter.putGrantIfAbsent(grantWithoutId)).rejects.toThrow(InternalError);
      expect(mockClient.send).not.toHaveBeenCalled();
    });
  });

  describe('deleteGrant', () => {
    it('sends DeleteItemCommand with correct keys', async () => {
      mockClient.send.mockResolvedValue({});
      await adapter.deleteGrant('test-agent', 'grant-123');

      expect(mockClient.send).toHaveBeenCalledOnce();
      const command = mockClient.send.mock.calls[0][0];
      expect(command.input.TableName).toBe('test-table');
      expect(command.input.Key).toEqual({
        configName: { S: 'test-agent' },
        grantId: { S: 'grant-123' },
      });
    });

    it('wraps SDK errors in InternalError', async () => {
      mockClient.send.mockRejectedValue(new Error('Access denied'));
      await expect(adapter.deleteGrant('test-agent', 'grant-123')).rejects.toThrow(InternalError);
    });
  });

  describe('queryGrantsByConfig', () => {
    it('sends QueryCommand and maps items to domain objects', async () => {
      mockClient.send.mockResolvedValue({
        Items: [
          {
            configName: { S: 'test-agent' },
            grantId: { S: '01912345-6789-7abc-8def-0123456789ab' },
            shapeName: { S: 'core-invocation' },
            parameters: {
              S: '{"inferenceProfileArn":"arn:aws:bedrock:us-east-1:123:profile/test"}',
            },
            grantedAt: { S: '2026-07-20T12:00:00.000Z' },
            grantedBy: { S: 'admin@company.com' },
          },
        ],
      });

      const results = await adapter.queryGrantsByConfig('test-agent');
      expect(results).toHaveLength(1);
      expect(results[0].configName).toBe('test-agent');
      expect(results[0].shapeName).toBe('core-invocation');
    });

    it('returns empty array when no items', async () => {
      mockClient.send.mockResolvedValue({ Items: undefined });
      const results = await adapter.queryGrantsByConfig('empty-config');
      expect(results).toEqual([]);
    });

    it('wraps SDK errors in InternalError', async () => {
      mockClient.send.mockRejectedValue(new Error('Throttled'));
      await expect(adapter.queryGrantsByConfig('test-agent')).rejects.toThrow(InternalError);
    });
  });

  describe('queryExpiredGrants', () => {
    const expiredItem = (grantId: string) => ({
      configName: { S: 'test-agent' },
      grantId: { S: grantId },
      shapeName: { S: 'core-invocation' },
      parameters: { S: '{}' },
      grantedAt: { S: '2026-07-20T12:00:00.000Z' },
      grantedBy: { S: 'admin@company.com' },
      expiresAt: { S: '2026-07-20T12:30:00Z' },
      expiryScope: { S: 'GRANT' },
      expiryAt: { S: '2026-07-20T12:30:00.000Z' },
    });

    it('queries expiry-index and follows LastEvaluatedKey across two pages', async () => {
      const lastKey = {
        configName: { S: 'test-agent' },
        grantId: { S: 'g1' },
        expiryScope: { S: 'GRANT' },
        expiryAt: { S: '2026-07-20T12:30:00.000Z' },
      };
      mockClient.send
        .mockResolvedValueOnce({ Items: [expiredItem('g1')], LastEvaluatedKey: lastKey })
        .mockResolvedValueOnce({ Items: [expiredItem('g2')] });

      const results = await adapter.queryExpiredGrants('2026-07-20T13:00:00Z');

      expect(results.map((g) => g.grantId)).toEqual(['g1', 'g2']);
      expect(results[0]).not.toHaveProperty('expiryScope');
      expect(results[0]).not.toHaveProperty('expiryAt');
      expect(mockClient.send).toHaveBeenCalledTimes(2);
      const first = mockClient.send.mock.calls[0][0];
      const second = mockClient.send.mock.calls[1][0];
      expect(first.input).toMatchObject({
        TableName: 'test-table',
        IndexName: 'expiry-index',
        KeyConditionExpression: 'expiryScope = :scope AND expiryAt <= :at',
        ExpressionAttributeValues: {
          ':scope': { S: 'GRANT' },
          ':at': { S: '2026-07-20T13:00:00.000Z' },
        },
      });
      expect(first.input.ExclusiveStartKey).toBeUndefined();
      expect(second.input.ExclusiveStartKey).toEqual(lastKey);
    });

    it('returns an empty array when no items', async () => {
      mockClient.send.mockResolvedValue({});
      expect(await adapter.queryExpiredGrants('2026-07-20T13:00:00.000Z')).toEqual([]);
    });

    it('wraps SDK errors from a later page in InternalError', async () => {
      mockClient.send
        .mockResolvedValueOnce({
          Items: [expiredItem('g1')],
          LastEvaluatedKey: { grantId: { S: 'g1' } },
        })
        .mockRejectedValueOnce(new Error('Throttled'));
      await expect(adapter.queryExpiredGrants('2026-07-20T13:00:00.000Z')).rejects.toThrow(
        InternalError,
      );
    });
  });

  describe('scanAllConfigs', () => {
    it('sends ScanCommand and maps items', async () => {
      mockClient.send.mockResolvedValue({
        Items: [
          {
            configName: { S: 'agent-a' },
            grantId: { S: '01912345-6789-7abc-8def-0123456789ab' },
            shapeName: { S: 's3-prefix-read' },
            parameters: { S: '{"bucketArn":"arn:aws:s3:::bucket","prefix":"data/"}' },
            grantedAt: { S: '2026-07-20T12:00:00.000Z' },
            grantedBy: { S: 'admin@company.com' },
          },
        ],
      });

      const results = await adapter.scanAllConfigs();
      expect(results).toHaveLength(1);
      expect(results[0].configName).toBe('agent-a');
    });

    it('wraps SDK errors in InternalError', async () => {
      mockClient.send.mockRejectedValue(new Error('Service unavailable'));
      await expect(adapter.scanAllConfigs()).rejects.toThrow(InternalError);
    });
  });
});
