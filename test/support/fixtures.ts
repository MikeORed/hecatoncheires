import { join } from 'node:path';
import { REPO_ROOT } from './synth.js';

/** Bedrock invocation log records captured from a real account, with content removed. */
export const INVOCATION_LOG_FIXTURES = join(REPO_ROOT, 'test', 'fixtures', 'invocation-logs');
