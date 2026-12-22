import { DomainError } from './domain-error.js';

export class BreakerTrippedError extends DomainError {
  readonly code = 'BREAKER_TRIPPED' as const;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
  }
}
