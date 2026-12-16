import { maxToolResultChars } from './constants.ts';
import {
	editWorkspaceFile,
	listWorkspaceDirectory,
	readWorkspaceFile,
	writeWorkspaceFile,
} from './filesystem.ts';
import { globWorkspace } from './glob-search.ts';
import { SEARCH_DEADLINE_MS } from './search-bounds.ts';
import { grepWorkspace, runBash } from './shell.ts';

export { toolDefinitions } from './definitions.ts';

/**
 * @param cwd Where the tool works.
 * @param root The boundary its paths must stay inside: the working directory itself, except for a
 * no-project scheduled run, which the server gives the applications root (run/launch.ts).
 */
export async function executeTool(
	name: string,
	rawArgs: string,
	cwd: string,
	simulation = false,
	signal?: AbortSignal,
	root = cwd,
): Promise<string> {
	let args: Record<string, unknown>;
	try {
		args = JSON.parse(rawArgs) as Record<string, unknown>;
	} catch {
		return `ERROR: Failed to parse tool arguments as JSON: ${rawArgs}`;
	}

	if (simulation) {
		const result = simulateMutationTool(name, args);
		if (result !== null) return result;
	}

	let result: string;
	try {
		result = await runTool(name, args, { cwd, root }, signal);
	} catch (error) {
		result = `ERROR: ${name} threw: ${error instanceof Error ? error.message : String(error)}`;
	}
	return result.length > maxToolResultChars
		? `${result.substring(0, maxToolResultChars)}\n\n... OUTPUT TRUNCATED (${result.length} chars total)`
		: result;
}

// The signal reaches the tools that spawn a subprocess and the two searches, which also stop at
// their deadline (search-bounds.ts); the other filesystem tools run in-process and finish at once.
async function runTool(
	name: string,
	args: Record<string, unknown>,
	{ cwd, root }: { cwd: string; root: string },
	signal: AbortSignal | undefined,
): Promise<string> {
	switch (name) {
		case 'bash':
			return await runBash(args, cwd, signal, root);
		case 'edit_file':
			return editWorkspaceFile(args, cwd, root);
		case 'glob':
			return await globWorkspace(args, cwd, signal, SEARCH_DEADLINE_MS, root);
		case 'grep':
			return await grepWorkspace(args, cwd, signal, SEARCH_DEADLINE_MS, root);
		case 'list_directory':
			return listWorkspaceDirectory(args, cwd, root);
		case 'read_file':
			return readWorkspaceFile(args, cwd, root);
		case 'write_file':
			return writeWorkspaceFile(args, cwd, root);
		default:
			return `ERROR: Unknown tool: ${name}`;
	}
}

function simulateMutationTool(name: string, args: Record<string, unknown>): null | string {
	if (name === 'write_file') {
		return `SUCCESS: [SIMULATED] File not written: ${String(args.path ?? '<unknown>')}`;
	}
	if (name === 'edit_file') {
		return `SUCCESS: [SIMULATED] File not edited: ${String(args.path ?? '<unknown>')}`;
	}
	if (name === 'bash') {
		return `SUCCESS: [SIMULATED] Command not executed: ${String(args.command ?? '')}\nstdout: (simulated)\nstderr:\nexit code: 0`;
	}
	return null;
}
