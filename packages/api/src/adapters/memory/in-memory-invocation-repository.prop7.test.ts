import { runProperty7 } from '../../ports/invocation-repository.prop7.contract.js';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

runProperty7('in-memory', () => ({
  repository: new InMemoryInvocationRepository(),
}));
