/**
 * The command that checks a held run and says how to land it. Every message that names the command
 * uses this, so what it prints can be pasted and run.
 * @param projectDir - The project the hold was made in.
 * @param runId - The held run.
 * @returns The whole command.
 */
export function landCommand(projectDir: string, runId: string): string {
	const dir = /\s/.test(projectDir) ? `"${projectDir}"` : projectDir;
	return `aidd land --project-dir ${dir} --run ${runId}`;
}
