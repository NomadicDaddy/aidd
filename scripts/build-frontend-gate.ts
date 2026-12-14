/**
 * The gate's build step: `bun run build:frontend:gate`, which scripts/smokestack/smokestack.json
 * runs as the `build:frontend` step. It is `build:frontend` with its output also kept at
 * data/smoke-qc/build-frontend.log (lib/build-diagnostics.ts), a job the gate did around the step
 * before the smokestack runner, which runs each step as a plain argument list.
 */
import { cwd, exit } from 'node:process';

import {
	BUILD_DIAGNOSTICS_RELATIVE_PATH,
	runWithBuildDiagnostics,
} from './lib/build-diagnostics.ts';

const exitCode = await runWithBuildDiagnostics(['bun', 'run', 'build:frontend'], cwd());
console.log(`[DIAG] build:frontend output retained at ${BUILD_DIAGNOSTICS_RELATIVE_PATH}`);
exit(exitCode);
