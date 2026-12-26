# runtime-strands

An example agent for an AgentCore Runtime, written with the [Strands Agents TypeScript SDK](https://github.com/strands-agents/sdk-typescript) (`@strands-agents/sdk` 1.30.0, `zod` ^4.5.4, Node.js 22 or later). It imports no `@hecaton/*` package. It knows only the variables below, so you can write your own agent against the same contract.

The platform builds `src/main.ts` into one esbuild bundle and deploys it as the Runtime's code.

## Agent_Contract

The platform sets these environment variables on the Runtime. If one is missing or invalid, the agent logs the variable name (never its value) and exits with code 1.

| Variable                     | Value                                                     |
| ---------------------------- | --------------------------------------------------------- |
| `AGENT_CONFIG_NAME`          | The config name                                           |
| `AGENT_MODEL_PROFILES`       | JSON object, label to inference profile ARN, at least one |
| `AGENT_DEFAULT_PROFILE`      | A key of `AGENT_MODEL_PROFILES`                           |
| `AGENT_GUARDRAIL_IDENTIFIER` | The guardrail ARN                                         |
| `AGENT_GUARDRAIL_VERSION`    | `DRAFT` or a version number                               |
| `AGENT_MAX_OUTPUT_TOKENS`    | Integer from 1 to 4096                                    |
| `AGENT_SYSTEM_PROMPT`        | The system prompt                                         |

Every model call carries the guardrail identifier and version. The output token count of a call never exceeds `AGENT_MAX_OUTPUT_TOKENS`.

## HTTP interface

The agent listens on `0.0.0.0:8080`.

`GET /ping` answers `200` with `{ "status": "Healthy" }`.

`POST /invocations` takes:

```json
{
  "prompt": "non-empty string",
  "profileLabel": "optional label",
  "modelOverride": "optional model or profile ID",
  "maxTokens": 32
}
```

`profileLabel` defaults to `AGENT_DEFAULT_PROFILE`. `modelOverride` replaces the profile ARN for that call, and the role still decides whether the call is allowed. The effective token cap is `min(maxTokens, AGENT_MAX_OUTPUT_TOKENS)`.

| Status | Body                                                                                                | When                                                                                         |
| ------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 200    | `{ "output", "profileLabel", "modelId", "stopReason", "usage": { "inputTokens", "outputTokens" } }` | The turn finished, or stopped at the output cap (`stopReason` `maxTokens`, partial `output`) |
| 400    | `{ "error": "bad-request", "field" }` or `{ "error": "unknown-profile", "label" }`                  | Bad body, or a label the contract does not hold; no model call                               |
| 403    | `{ "error": "access-denied" }`                                                                      | IAM denied the model call, also when Strands wraps the deny as a cause                       |
| 424    | `{ "error": "model-error", "errorName" }`                                                           | Any other model failure; the message is logged, not returned                                 |
| 404    | `{ "error": "not-found" }`                                                                          | Another path                                                                                 |

The agent never answers 5xx for a model call, because AgentCore sends a request again when the answer is 5xx.

## Source files

| File                | Role                                                        |
| ------------------- | ----------------------------------------------------------- |
| `src/contract.ts`   | `parseContract`, pure                                       |
| `src/request.ts`    | `parseRequest`, pure                                        |
| `src/model-call.ts` | `buildModelCall`, pure                                      |
| `src/errors.ts`     | `toErrorResponse`, pure                                     |
| `src/turn.ts`       | `runTurn`, the only file that imports `@strands-agents/sdk` |
| `src/server.ts`     | `createServer(deps)` on `node:http`                         |
| `src/main.ts`       | The entry: parse the contract or exit 1, then listen        |

Run the tests with `pnpm --filter @hecaton/examples test`.
