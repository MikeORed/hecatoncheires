import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';

import { useSession } from '../state/auth.js';

/** One button. It never redirects on its own, so a 401 cannot start a redirect loop. */
export function SignInScreen() {
  const session = useSession();
  return (
    <Box margin="xxl" padding="xxl">
      <SpaceBetween size="l">
        <Header variant="h1">Hecatoncheires operator</Header>
        {session.sessionEnded && <Alert type="info">Your session ended. Sign in again.</Alert>}
        {session.signInError !== undefined && (
          <Alert type="error" header="Sign-in failed">
            {session.signInError}
          </Alert>
        )}
        <Button variant="primary" onClick={() => void session.signIn()}>
          Sign in
        </Button>
      </SpaceBetween>
    </Box>
  );
}
