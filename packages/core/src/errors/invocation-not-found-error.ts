import { DomainError } from './domain-error.js';
export class InvocationNotFoundError extends DomainError {
  readonly code = 'INVOCATION_NOT_FOUND' as const;
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
