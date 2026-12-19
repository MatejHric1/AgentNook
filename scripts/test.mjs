// Spustí testy okna (vitest). Vitest na Windows zlyhá, keď je písmeno disku v ceste
// malé (c:\AgentBar) – tak ho pred spustením zmeníme na veľké.
import { spawnSync } from "node:child_process";

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)], {
  cwd,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
