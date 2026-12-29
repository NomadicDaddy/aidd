import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { printJson } from '../../shared/src/metadata/json-format.ts';
import { recordsProject } from '../_helpers/records-project.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { cliRunEnv } from './_helpers/cli-run-env.ts';
import { initializeGitProject, rootDir } from './_helpers/orchestrator-fixture.ts';
import { startStubProvider, type StubProvider, type StubReply } from './_helpers/stub-provider.ts';

// records-command-in-aidd-runs through the production launch path (Roger #101839): the real CLI
// starts a consolidate-features directive run on the native backend, which stages the records
// bundle and holds the checkout lease. A stub provider scripts the agent through the skill's fold
// (Phase 4) and notes trim (Phase 5a), and the real bash tool runs the bundle as a child of the
// run, so the ancestry the proof walks is the real one. While the run holds the lease, the bare
// CLI and the bundle started from outside the run, naming the run's id, are both refused.

const FINDING = 'remediation-20261201-say-what-failed';
const GRID = '.aidd/features/notes-grid/feature.json';
const CLI = join(rootDir, 'cli', 'src', 'index.ts').replaceAll('\\', '/');
const RUN_ENTRY = join(import.meta.dir, '_helpers', 'run-cli-without-call-log.ts');
const BUNDLE = 'bun .aidd/bin/aidd-records.js';

let provider: StubProvider | undefined;
afterEach(() => provider?.stop());

interface Ran {
	code: number;
	out: string;
}

/**
 * Run a command to its end, from a temp folder of its own (a run writes its AI-call log under its
 * working directory); its exit code and everything it printed.
 */
async function spawnText(argv: string[], env: NodeJS.ProcessEnv): Promise<Ran> {
	const cwd = await testTempDir('records-in-run-cwd-');
	const proc = Bun.spawn(argv, { cwd, env, stderr: 'pipe', stdout: 'pipe', windowsHide: true });
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out: `${out}${err}` };
}

const lineAfter = (out: string | undefined, label: string): string =>
	(out ?? '')
		.split('\n')
		.find((line) => line.includes(label))
		?.split(label)[1]
		?.trim() ?? '';

/** A project whose notes-grid has history long enough to trim, tracked as a real one is. */
async function project(): Promise<string> {
	const dir = await recordsProject();
	const gridPath = join(dir, GRID);
	const grid = JSON.parse(await readFile(gridPath, 'utf8')) as Record<string, unknown>;
	const history = Array.from(
		{ length: 40 },
		(_, n) =>
			`2026-11-${String((n % 28) + 1).padStart(2, '0')}: revision ${String(n)} of the grid, now superseded.`,
	);
	await writeFile(gridPath, printJson({ ...grid, notes: history }));
	await writeFile(join(dir, '.gitignore'), '/.aidd/\n');
	await mkdir(join(dir, '.aidd', 'reports'), { recursive: true });
	await writeFile(
		join(dir, '.aidd', 'reports', 'fold-spec.txt'),
		'1. Verify the grid lists every note.\n2. Verify a note opens in the editor.\n3. Verify a failed save names the note.',
	);
	await writeFile(
		join(dir, '.aidd', 'reports', 'notes-grid-notes.json'),
		'{"notes": ["draft"]}\n',
	);
	await initializeGitProject(dir);
	return dir;
}

async function onlyRunFile(dir: string): Promise<string> {
	const [file] = await readdir(join(dir, '.aidd', 'active-runs'));
	return join(dir, '.aidd', 'active-runs', file ?? '');
}

/** The agent's turns: the fold checked and applied, then the trim checked, applied and verified. */
function agentScript(
	dir: string,
	outside: Ran[],
): (turn: number, output?: string) => Promise<StubReply> {
	const slash = dir.replaceAll('\\', '/');
	const at = `${new Date(Date.now() - 60_000).toISOString().slice(0, 19)}.000Z`;
	const fold = `fold --project-dir ${slash} --finding ${FINDING} --into notes-grid --spec-file ${slash}/.aidd/reports/fold-spec.txt --at ${at}`;
	const trim = `change --project-dir ${slash} --feature notes-grid --patch ${slash}/.aidd/reports/notes-grid-notes.json --at ${at}`;
	let archive = '';
	let hash = '';
	return async (turn, output) => {
		switch (turn) {
			case 0:
				return { command: `${BUNDLE} ${fold}` };
			case 1: {
				const apply = [
					...fold.split(' '),
					'--apply',
					...lineAfter(output, 'to apply, add: ').split(' '),
				];
				const runId = (await onlyRunFile(dir))
					.split(/[\\/]/u)
					.pop()
					?.replace(/\.json$/u, '');
				const env = { ...cliRunEnv('records-in-run-outside'), AIDD_AGENT_RUN_ID: runId };
				outside.push(await spawnText(['bun', CLI, 'records', ...apply], env));
				outside.push(
					await spawnText(
						['bun', join(dir, '.aidd', 'bin', 'aidd-records.js'), ...apply],
						env,
					),
				);
				return {
					command: `${BUNDLE} ${fold} --apply ${lineAfter(output, 'to apply, add: ')}`,
				};
			}
			case 2:
				return { command: `${BUNDLE} ${trim}` };
			case 3: {
				archive = `${lineAfter(output, 'archive, named by --at: ')}/files/features/notes-grid/feature.json`;
				const flags = lineAfter(output, 'to apply, add: ');
				hash = flags.split('=').pop() ?? '';
				const note = `Notes trimmed 2026-12-17: 40 characters of history removed (original sha256 ${hash}).`;
				await writeFile(
					join(dir, '.aidd', 'reports', 'notes-grid-notes.json'),
					JSON.stringify({ notes: [note] }),
				);
				return { command: `${BUNDLE} ${trim} --apply ${flags}` };
			}
			case 4:
				return {
					command: `bun .aidd/skills/consolidate-features/scripts/trim-notes.ts verify --source ${GRID} --archive ${archive} --expect-sha256 ${hash}`,
				};
			default:
				return { content: 'Folded and trimmed.\nAIDD_RESULT: {"directiveCompleted":true}' };
		}
	};
}

describe('aidd records inside a real consolidate-features run', () => {
	test('the staged bundle folds and trims from the run; outside callers are refused', async () => {
		const dir = await project();
		const outside: Ran[] = [];
		provider = startStubProvider(agentScript(dir, outside));
		const argv = [
			'bun',
			RUN_ENTRY,
			'--project-dir',
			dir,
			'--cli',
			'native',
			'--skill',
			'consolidate-features',
			'--skill-intent',
			'apply-changes',
		];
		const run = await spawnText(argv, {
			...cliRunEnv('records-in-run'),
			NATIVE_BASE_URL: provider.baseUrl,
			NATIVE_MODEL: 'stub',
			NATIVE_PROVIDER: 'lmstudio',
		});
		const [foldCheck, folded, trimCheck, trimmed, verified] = provider.toolOutputs;
		expect(foldCheck).toContain('CHECK ONLY, nothing written');
		expect(outside).toHaveLength(2);
		for (const refused of outside) {
			expect(refused.code).not.toBe(0);
			expect(refused.out).toContain("the project's checkout is in use (held by");
		}
		expect(folded).toContain(`records fold ${FINDING}: APPLIED`);
		expect(await readdir(join(dir, '.aidd', 'features'))).not.toContain(FINDING);
		expect(trimCheck).toContain('archive, named by --at: .aidd/reports/records/');
		expect(trimmed).toContain('records change notes-grid: APPLIED');
		expect(verified).toContain('"reason":"trimmed"');
		// The run recorded the hash of exactly the bundle it staged.
		const record = JSON.parse(await readFile(await onlyRunFile(dir), 'utf8')) as Record<
			string,
			unknown
		>;
		const bundle = await readFile(join(dir, '.aidd', 'bin', 'aidd-records.js'));
		expect(record.recordsBundleSha256).toBe(createHash('sha256').update(bundle).digest('hex'));
		expect(run.code).toBe(0);
	}, 180_000);
});
