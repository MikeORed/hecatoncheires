import { parseContract } from './contract.js';
import { createServer } from './server.js';
import { runTurn } from './turn.js';

const PORT = 8080;

const parsed = parseContract(process.env);
if (!parsed.ok) {
  // The variable name and a fixed reason. The value is never logged.
  console.error(
    JSON.stringify({ event: 'invalid-contract', variable: parsed.variable, reason: parsed.reason }),
  );
  process.exit(1);
}

createServer({ contract: parsed.contract, runTurn }).listen(PORT, '0.0.0.0', () => {
  console.log(
    JSON.stringify({ event: 'listening', port: PORT, config: parsed.contract.configName }),
  );
});
