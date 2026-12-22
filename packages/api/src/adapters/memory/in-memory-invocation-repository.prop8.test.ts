import { runProperty8 } from '../../ports/invocation-repository.prop8.contract.js';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

runProperty8('in-memory', () => ({
  repository: new InMemoryInvocationRepository(),
}));
