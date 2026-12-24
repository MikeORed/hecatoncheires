import Alert from '@cloudscape-design/components/alert';

import type { ApiOutcome } from '../lib/api-outcome.js';

export type ApiFailure = Exclude<ApiOutcome<unknown>, { kind: 'ok' }>;

/** Renders an error outcome. A `session-ended` outcome shows nothing: the sign-in screen takes over. */
export function ApiErrorNotice({ outcome }: { outcome: ApiFailure }) {
  switch (outcome.kind) {
    case 'session-ended':
      return null;
    case 'forbidden':
      return (
        <Alert type="error" header="Not allowed">
          You do not have permission for this action.
        </Alert>
      );
    case 'api-error':
      return (
        <Alert type="error" header={outcome.code}>
          {outcome.message}
        </Alert>
      );
    case 'contract-error':
      return (
        <Alert type="error" header="Unexpected response">
          The API returned a response this UI does not understand (status {outcome.status}).
        </Alert>
      );
  }
}
