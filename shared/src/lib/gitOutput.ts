import { buildProjectCommandEnv } from '../subprocess-env.ts';
import { gitExecutable } from './executables.ts';

// A missing git (clean machine, no install) maps to the same "no repo" signal these return on a
// non-zero exit — never a throw, so run-time git tracking degrades instead of crashing the run.
export async function gitOutput(projectDir: string, args: string[]): Promise<string | undefined> {
	try {
		const proc = Bun.spawn([gitExecutable(), '-C', projectDir, ...args], {
			env: buildProjectCommandEnv(),
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		if ((await proc.exited) !== 0) return undefined;
		return await new Response(proc.stdout).text();
	} catch {
		return undefined;
	}
}
