/** Shared with 3.1-2b-2, which runs its CloudFront Function against the same cases. */
export interface ApiPathCase {
  input: string;
  stagePath: string;
  expected: string | null;
}

export const API_PATH_CASES: readonly ApiPathCase[] = [
  { input: '/api/fleet', stagePath: '/dev/', expected: '/dev/fleet' },
  { input: '/api/invocations/abc?x=1', stagePath: '/dev/', expected: '/dev/invocations/abc?x=1' },
  { input: '/api/grants', stagePath: '/itest/', expected: '/itest/grants' },
  { input: '/api', stagePath: '/dev/', expected: '/dev/' },
  { input: '/api/', stagePath: '/dev/', expected: '/dev/' },
  { input: '/api?x=1', stagePath: '/dev/', expected: '/dev/?x=1' },
  { input: '/apix', stagePath: '/dev/', expected: null },
  { input: '/api2/fleet', stagePath: '/dev/', expected: null },
  { input: '/other', stagePath: '/dev/', expected: null },
  { input: '/', stagePath: '/dev/', expected: null },
  { input: '/config.json', stagePath: '/dev/', expected: null },
];
