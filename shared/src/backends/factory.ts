import type { AiCallSurface } from '../lib/aiCallLog.ts';
import type { BackendName } from '../plan/types.ts';
import type { CLIBackend } from './types.ts';

import { runsInProcess } from './in-process.ts';
import { NativeBackend } from './native.ts';
import { createProcessCliBackend } from './process-cli-backend.ts';

/** Builds a backend: the in-process family through NativeBackend, every other by its vendor CLI. */
export function createBackend(name: BackendName, callSurface?: AiCallSurface): CLIBackend {
	if (!runsInProcess(name)) return createProcessCliBackend(name);
	if (name === 'native') return new NativeBackend(callSurface ? { callSurface } : {});
	// The other in-process backends are NativeBackend pinned to the provider of the same name.
	return new NativeBackend(
		callSurface
			? { callSurface, name, providerOverride: name }
			: { name, providerOverride: name },
	);
}
