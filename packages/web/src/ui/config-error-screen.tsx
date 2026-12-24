import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';

/** Shown when config.json is missing or invalid. No sign-in can start from here. */
export function ConfigErrorScreen({ field, message }: { field: string; message: string }) {
  return (
    <Box margin="xxl" padding="xxl">
      <Alert type="error" header="The app configuration is not valid">
        {field}: {message}. Run <code>pnpm --filter @hecaton/web config:local -- --stage dev</code>{' '}
        and reload.
      </Alert>
    </Box>
  );
}
