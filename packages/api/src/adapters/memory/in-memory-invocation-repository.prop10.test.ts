import { runProperty10 } from '../../ports/invocation-repository.prop10.contract.js';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

runProperty10('in-memory', () => ({
  repository: new InMemoryInvocationRepository(),
}));
