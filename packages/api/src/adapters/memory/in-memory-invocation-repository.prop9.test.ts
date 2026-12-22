import { runProperty9 } from '../../ports/invocation-repository.prop9.contract.js';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

runProperty9('in-memory', () => ({
  repository: new InMemoryInvocationRepository(),
}));
