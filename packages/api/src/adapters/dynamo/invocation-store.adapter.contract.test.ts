import { runInvocationRepositoryContract } from '../../ports/invocation-repository.contract.js';
import type { Logger } from '../../shared/logger.js';
import { InvocationStoreAdapter } from './invocation-store.adapter.js';
import { FakeDynamo } from './testing/fake-dynamo.js';

const TABLE_NAME = 'contract-table';
const silentLogger: Logger = { info: () => undefined, error: () => undefined };

runInvocationRepositoryContract('dynamo adapter over fake client', () => {
  const fake = new FakeDynamo({ tableName: TABLE_NAME });
  // The request-lookup index is eventually consistent: hide it until the suite settles.
  fake.hideGsi1();
  const repository = new InvocationStoreAdapter({
    client: fake.asClient(),
    tableName: TABLE_NAME,
    logger: silentLogger,
    retentionDays: 30,
    sleep: () => Promise.resolve(),
  });
  return {
    repository,
    settle: () => {
      fake.releaseGsi1();
      return Promise.resolve();
    },
  };
});
