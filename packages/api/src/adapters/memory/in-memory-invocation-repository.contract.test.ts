import { runInvocationRepositoryContract } from '../../ports/invocation-repository.contract.js';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

runInvocationRepositoryContract('in-memory', () => ({
  repository: new InMemoryInvocationRepository(),
}));
