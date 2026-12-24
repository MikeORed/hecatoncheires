import fc from 'fast-check';
import { describe, it } from 'vitest';

import { mapApiPath } from './api-paths.js';

const arbSegment = fc.stringMatching(/^[A-Za-z0-9._~-]{1,12}$/);
const arbRoute = fc.array(arbSegment, { minLength: 1, maxLength: 4 }).map((s) => `/${s.join('/')}`);
const arbQuery = fc.oneof(
  fc.constant(''),
  fc.stringMatching(/^[a-z]{1,5}=[a-z0-9]{0,5}$/).map((q) => `?${q}`),
);
const arbStage = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/).map((s) => `/${s}/`);

// Feature: operator-ui-local, Property 6: The dev proxy maps every API path and only API paths
describe('Property 6: mapApiPath', () => {
  it('maps /api/{route}{query} to {stagePath}{route}{query}', () => {
    fc.assert(
      fc.property(arbRoute, arbQuery, arbStage, (route, query, stage) => {
        return (
          mapApiPath(`/api${route}${query}`, stage) === `${stage.slice(0, -1)}${route}${query}`
        );
      }),
      { numRuns: 100 },
    );
  });

  it('maps an empty route to the stage path', () => {
    fc.assert(
      fc.property(arbQuery, arbStage, (query, stage) => {
        return mapApiPath(`/api${query}`, stage) === `${stage}${query}`;
      }),
      { numRuns: 100 },
    );
  });

  it('returns null for every path outside /api', () => {
    fc.assert(
      fc.property(fc.string(), arbStage, (path, stage) => {
        const isApi = path === '/api' || path.startsWith('/api/') || path.startsWith('/api?');
        return isApi || mapApiPath(path, stage) === null;
      }),
      { numRuns: 200 },
    );
  });
});
