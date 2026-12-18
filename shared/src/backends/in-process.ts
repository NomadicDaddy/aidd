import type { BackendName } from '../plan/types.ts';

/**
 * The backends that run inside aidd through NativeBackend, as opposed to spawning a vendor CLI.
 * They emit structured events and no raw transcript, share the native tool-use prompt, and are
 * built by the backend factory from this list, so every caller that needs to tell the two families
 * apart reads it here.
 */
export const inProcessBackendNames = [
	'lmstudio',
	'native',
	'ollama',
	'openai',
] as const satisfies readonly BackendName[];

export type InProcessBackendName = (typeof inProcessBackendNames)[number];

/** The backends driven by spawning a vendor CLI: every backend that does not run in process. */
export type ProcessCliBackendName = Exclude<BackendName, InProcessBackendName>;

const inProcessBackendSet = new Set<string>(inProcessBackendNames);

export function runsInProcess(name: string): name is InProcessBackendName {
	return inProcessBackendSet.has(name);
}
