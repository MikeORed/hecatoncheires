# Phase 3 Foundations: working notes

## Superseded_Spec audit (task 5.1, Requirement 12.1)

Source: `.kiro/specs/phase-1-api-package-setup/tasks.md`. Each path below is relative to `packages/api/` and was checked against `git ls-files packages/api/src`. A task group is `delivered` when every path it names is tracked, `partial` when some are, and `not found` when none are.

Groups 4, 6 and 9 are checkpoints and name no paths. They are not audited.

| Group | Paths named | Tracked | Result |
|---|---|---|---|
| 1. Ports and shared infrastructure | `src/ports/grant-ledger.port.ts`, `src/ports/operating-policy.port.ts`, `src/ports/bus-emitter.port.ts`, `src/ports/index.ts`, `src/public-api.ts`, `src/adapters/http/dto/responses/envelope.ts`, `src/adapters/http/error-status-map.ts`, `src/shared/dependencies.ts` | all 8 | delivered |
| 2. DTOs and mappers | `src/adapters/http/dto/requests/grant-shape.request.ts`, `.../revoke-shape.request.ts`, `.../onboard-agent.request.ts`, `src/adapters/http/dto/mappers/grant-shape.mapper.ts`, `.../revoke-shape.mapper.ts`, `.../onboard-agent.mapper.ts`, `src/adapters/dynamo/dto/grant-record.mapper.ts`, `src/adapters/eventbridge/dto/event.mapper.ts` | 7 of 8 | partial |
| 3. Adapters | `src/adapters/dynamo/grant-ledger.adapter.ts`, `src/adapters/iam/operating-policy.adapter.ts`, `src/adapters/eventbridge/bus-emitter.adapter.ts` | all 3 | delivered |
| 5. Use-cases | `src/use-cases/grant-shape.ts`, `revoke-shape.ts`, `trip-breaker.ts`, `query-fleet-state.ts`, `onboard-agent.ts` | all 5 | delivered |
| 7. Lambda handlers | `src/handlers/grant-shape.http.ts`, `revoke-shape.http.ts`, `breaker-trip.alarm.ts`, `query-fleet-state.http.ts`, `onboard-agent.http.ts` | all 5 | delivered |
| 8. Barrel exports | `src/public-api.ts` | 1 of 1 | delivered |

### Gap found

- **Group 2, task 2.6 and its property test 2.7.** `src/adapters/eventbridge/dto/event.mapper.ts` is not tracked, and `toGrantChangedEvent`, `toCapabilityChangedEvent` and `toBreakerTrippedEvent` appear nowhere under `packages/` (`git grep`). `src/adapters/eventbridge/` holds only `bus-emitter.adapter.ts` and `ops-event-sink.adapter.ts` with their tests. The Phase 1 events are built another way (the port takes the `OpsEvent` type from `@hecaton/core`), so the missing file reflects a design change, not lost work. The Phase 1 requirement for event mappers (19.1 to 19.3) has no matching file, and Property 5 has no test.
- **Test-file observation (not a path gap).** The Phase 1 tasks name no test paths. Tracked tests exist for the envelope, the grant-shape mapper, the dynamo mapper, all three adapters, all use-cases, and all five handlers. There is no property test file for the envelope (`envelope.test.ts` only), and no revoke-shape or onboard-agent mapper test. This was not scored, because those tasks name no paths.

### Use in later tasks

- Task 5.2 names the group 2 gap (event mapper file not delivered) in the supersession notice.
- Task 5.7 adds one GAP-P3 row for group 2.
