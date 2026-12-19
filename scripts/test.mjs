// Runs the window's tests (vitest). Vitest on Windows fails when the drive letter in the path
// is lowercase (c:\AgentBar) – so we change it to uppercase before starting.
import { spawnSync } from "node:child_process";

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)], {
  cwd,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
