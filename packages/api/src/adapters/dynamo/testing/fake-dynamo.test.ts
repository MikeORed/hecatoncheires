import {
  BatchWriteItemCommand,
  GetItemCommand,
  QueryCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { describe, expect, it } from 'vitest';
import { FakeDynamo, type FakeItem } from './fake-dynamo.js';

const TABLE = 'fake-table';

function item(pk: string, sk: string, extra: Record<string, string> = {}): FakeItem {
  const out: FakeItem = { pk: { S: pk }, sk: { S: sk } };
  for (const [k, v] of Object.entries(extra)) out[k] = { S: v };
  return out;
}

function put(fake: FakeDynamo, ...items: FakeItem[]) {
  return fake.send(
    new BatchWriteItemCommand({
      RequestItems: { [TABLE]: items.map((Item) => ({ PutRequest: { Item } })) },
    }),
  );
}

function query(
  fake: FakeDynamo,
  extra: Partial<ConstructorParameters<typeof QueryCommand>[0]> = {},
  values: Record<string, AttributeValue> = { ':pk': { S: 'p' } },
) {
  return fake.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: values,
      ...extra,
    }),
  );
}

describe('FakeDynamo', () => {
  it('stores items with BatchWriteItem and reads them with GetItem', async () => {
    const fake = new FakeDynamo();
    const out = await put(fake, item('p', 'a', { v: '1' }));
    expect(out.UnprocessedItems).toEqual({});
    const got = await fake.send(
      new GetItemCommand({ TableName: TABLE, Key: item('p', 'a'), ConsistentRead: true }),
    );
    expect(got.Item?.v?.S).toBe('1');
    const missing = await fake.send(new GetItemCommand({ TableName: TABLE, Key: item('p', 'z') }));
    expect(missing.Item).toBeUndefined();
  });

  it('overwrites an item with the same key', async () => {
    const fake = new FakeDynamo();
    await put(fake, item('p', 'a', { v: '1' }));
    await put(fake, item('p', 'a', { v: '2' }));
    expect(fake.size).toBe(1);
    expect(fake.items()[0]?.v?.S).toBe('2');
  });

  it('rejects more than 25 entries and duplicate keys in one batch', async () => {
    const fake = new FakeDynamo();
    const many = Array.from({ length: 26 }, (_, i) => item('p', `k${i}`));
    await expect(put(fake, ...many)).rejects.toMatchObject({ name: 'ValidationException' });
    await expect(put(fake, item('p', 'a'), item('p', 'a'))).rejects.toMatchObject({
      name: 'ValidationException',
    });
    expect(fake.size).toBe(0);
    await expect(put(fake, ...many.slice(0, 25))).resolves.toBeDefined();
  });

  it('orders sort keys by UTF-8 bytes, not UTF-16 code units', async () => {
    const fake = new FakeDynamo();
    // U+FF5E (3 bytes, 0xEF..) sorts before U+1F600 (surrogate pair in UTF-16, 4 bytes, 0xF0..)
    // in UTF-8, but after it in UTF-16 code-unit order.
    await put(fake, item('p', '\u{1F600}'), item('p', '\uFF5E'), item('p', 'a'));
    const out = await query(fake);
    expect(out.Items?.map((i) => i.sk?.S)).toEqual(['a', '\uFF5E', '\u{1F600}']);
  });

  it('applies BETWEEN inclusively on both bounds', async () => {
    const fake = new FakeDynamo();
    await put(fake, item('p', 'a'), item('p', 'b'), item('p', 'c'), item('q', 'b'));
    const out = await query(
      fake,
      {
        KeyConditionExpression: '#p = :pk AND #s BETWEEN :lo AND :hi',
        ExpressionAttributeNames: { '#p': 'pk', '#s': 'sk' },
      },
      { ':pk': { S: 'p' }, ':lo': { S: 'b' }, ':hi': { S: 'c' } },
    );
    expect(out.Items?.map((i) => i.sk?.S)).toEqual(['b', 'c']);
  });

  it('pages with Limit, LastEvaluatedKey and ExclusiveStartKey', async () => {
    const fake = new FakeDynamo();
    await put(fake, item('p', 'a'), item('p', 'b'), item('p', 'c'));
    const first = await query(fake, { Limit: 2 });
    expect(first.Items?.map((i) => i.sk?.S)).toEqual(['a', 'b']);
    expect(first.LastEvaluatedKey).toEqual(item('p', 'b'));
    const second = await query(fake, { Limit: 2, ExclusiveStartKey: first.LastEvaluatedKey });
    expect(second.Items?.map((i) => i.sk?.S)).toEqual(['c']);
    expect(second.LastEvaluatedKey).toBeUndefined();
  });

  it('supports descending order', async () => {
    const fake = new FakeDynamo();
    await put(fake, item('p', 'a'), item('p', 'b'));
    const out = await query(fake, { ScanIndexForward: false });
    expect(out.Items?.map((i) => i.sk?.S)).toEqual(['b', 'a']);
  });

  describe('gsi1', () => {
    const withIndex = (pk: string, sk: string, g1: string, g2: string) =>
      item(pk, sk, { gsi1pk: g1, gsi1sk: g2, body: 'big' });

    it('queries by IndexName, returns keys only, and omits items without index keys', async () => {
      const fake = new FakeDynamo();
      await put(
        fake,
        withIndex('p', 'a', 'REQ#1', 'T2'),
        withIndex('p', 'b', 'REQ#1', 'T1'),
        item('p', 'c'),
      );
      const out = await query(
        fake,
        { IndexName: 'gsi1', KeyConditionExpression: 'gsi1pk = :pk' },
        { ':pk': { S: 'REQ#1' } },
      );
      expect(out.Items?.map((i) => i.sk?.S)).toEqual(['b', 'a']);
      expect(out.Items?.[0]?.body).toBeUndefined();
      expect(out.Items?.[0]?.gsi1sk?.S).toBe('T1');
    });

    it('rejects ConsistentRead on the index', async () => {
      const fake = new FakeDynamo();
      await expect(
        query(
          fake,
          { IndexName: 'gsi1', KeyConditionExpression: 'gsi1pk = :pk', ConsistentRead: true },
          { ':pk': { S: 'REQ#1' } },
        ),
      ).rejects.toMatchObject({ name: 'ValidationException' });
    });

    it('hides index entries until released, while the base table stays readable', async () => {
      const fake = new FakeDynamo();
      await put(fake, withIndex('p', 'a', 'REQ#1', 'T1'));
      fake.hideGsi1();
      const q = () =>
        query(
          fake,
          { IndexName: 'gsi1', KeyConditionExpression: 'gsi1pk = :pk' },
          { ':pk': { S: 'REQ#1' } },
        );
      expect((await q()).Items).toEqual([]);
      expect((await query(fake)).Items).toHaveLength(1);
      fake.releaseGsi1();
      expect((await q()).Items).toHaveLength(1);
    });
  });

  describe('test hooks', () => {
    it('returns UnprocessedItems for the first N attempts, without writing them', async () => {
      const fake = new FakeDynamo();
      fake.returnUnprocessedForFirstAttempts(2, 1);
      const a = await put(fake, item('p', 'a'), item('p', 'b'));
      expect(a.UnprocessedItems?.[TABLE]).toHaveLength(1);
      expect(fake.size).toBe(1);
      const retry = a.UnprocessedItems?.[TABLE] ?? [];
      const b = await fake.send(new BatchWriteItemCommand({ RequestItems: { [TABLE]: retry } }));
      expect(b.UnprocessedItems?.[TABLE]).toHaveLength(1);
      const c = await fake.send(
        new BatchWriteItemCommand({ RequestItems: { [TABLE]: b.UnprocessedItems?.[TABLE] ?? [] } }),
      );
      expect(c.UnprocessedItems).toEqual({});
      expect(fake.size).toBe(2);
    });

    it('fails a call with the given error, once by default, and records the call', async () => {
      const fake = new FakeDynamo();
      const boom = new Error('boom');
      fake.failNext(boom, { operation: 'Query' });
      await put(fake, item('p', 'a')); // other operation is unaffected
      await expect(query(fake)).rejects.toBe(boom);
      await expect(query(fake)).resolves.toBeDefined();
      expect(fake.callCount('Query')).toBe(2);
    });

    it('records every call so a test can assert on ConsistentRead and call counts', async () => {
      const fake = new FakeDynamo();
      await put(fake, item('p', 'a'));
      await query(fake, { ConsistentRead: true });
      await fake.send(
        new GetItemCommand({ TableName: TABLE, Key: item('p', 'a'), ConsistentRead: true }),
      );
      expect(fake.callCount()).toBe(3);
      expect(fake.callsTo('Query')[0]?.input.ConsistentRead).toBe(true);
      expect(fake.callsTo('GetItem')[0]?.input.ConsistentRead).toBe(true);
      expect(fake.callsTo('BatchWriteItem')).toHaveLength(1);
    });
  });
});
