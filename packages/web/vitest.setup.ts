import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Unmount rendered trees between tests. Loads nothing from AWS.
afterEach(() => {
  cleanup();
});
