import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { testTempDir } from '../_helpers/temp.ts';

// A no-project scheduled run works in aidd's data/scheduled-no-project and may reach the
// applications root (remediation-20261216-native-no-project-run-reaches-fleet, criteria 1, 4
// and 5). The fixture lays out a small applications root: aidd with its data folder, and a
// sibling app, each a git repository.
interface Fleet {
	aidd: string;
	app: string;
	root: string;
	run: string;
}

async function fleet(): Promise<Fleet> {
	const root = await testTempDir('aidd-wide-root-');
	const aidd = join(root, 'aidd');
	const run = join(aidd, 'data', 'scheduled-no-project');
	const app = join(root, 'lockstep');
	for (const dir of [run, app]) await mkdir(dir, { recursive: true });
	// The run's own repository is real: bash under a wider root refuses to start until git confirms
	// it (shell-wide-root-env.ts). The others only need a .git folder to be refused.
	spawnSync('git', ['init', '-q', run], { windowsHide: true });
	for (const repo of [aidd, app]) {
		await mkdir(join(repo, '.git'), { recursive: true });
		await writeFile(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
	}
	await writeFile(join(app, 'README.md'), 'lockstep\n');
	return { aidd, app, root, run };
}

function args(value: Record<string, unknown>): string {
	return JSON.stringify(value);
}

describe('native tools under a root wider than the working directory', () => {
	test('a no-project run lists the root and writes beside data/ (criterion 5)', async () => {
		const { root, run } = await fleet();
		const listed = await executeTool(
			'list_directory',
			args({ path: root }),
			run,
			false,
			undefined,
			root,
		);
		expect(listed).toContain('aidd/');
		expect(listed).toContain('lockstep/');

		const digest = join(root, '.news-digest', 'news', '20261217.md');
		const written = await executeTool(
			'write_file',
			args({ content: 'digest\n', path: digest }),
			run,
			false,
			undefined,
			root,
		);
		expect(written).toContain('File written successfully');
		expect(await readFile(digest, 'utf8')).toBe('digest\n');

		const shell = await executeTool(
			'bash',
			args({ command: `ls ${root.replaceAll('\\', '/')}` }),
			run,
			false,
			undefined,
			root,
		);
		expect(shell).toContain('lockstep');
		expect(shell).toContain('exit code: 0');
	});

	test('the same requests from a project run are refused (criterion 5)', async () => {
		const { root, run } = await fleet();
		expect(await executeTool('list_directory', args({ path: root }), run)).toContain('ERROR');
		const digest = join(root, '.news-digest', 'news', '20261217.md');
		expect(
			await executeTool('write_file', args({ content: 'x', path: digest }), run),
		).toContain('ERROR');
		expect(
			await executeTool('bash', args({ command: `ls ${root.replaceAll('\\', '/')}` }), run),
		).toContain('outside workspace');
	});

	test('reads and edits another app by absolute path, relative paths still resolve from the run', async () => {
		const { app, root, run } = await fleet();
		const readme = join(app, 'README.md');
		expect(
			await executeTool('read_file', args({ path: readme }), run, false, undefined, root),
		).toContain('lockstep');
		expect(
			await executeTool(
				'write_file',
				args({ content: 'here\n', path: 'notes.md' }),
				run,
				false,
				undefined,
				root,
			),
		).toContain(join(run, 'notes.md'));
		expect(
			await executeTool(
				'read_file',
				args({ path: '../../../lockstep/README.md' }),
				run,
				false,
				undefined,
				root,
			),
		).toContain('lockstep');
	});

	test('paths outside the root are still refused', async () => {
		const { root, run } = await fleet();
		const outside = join(root, '..', 'outside.md');
		for (const tool of ['read_file', 'write_file', 'list_directory']) {
			const result = await executeTool(
				tool,
				args({ content: 'x', path: outside }),
				run,
				false,
				undefined,
				root,
			);
			expect(result, tool).toContain('ERROR');
		}
		expect(
			await executeTool(
				'read_file',
				args({ path: '../../../../x' }),
				run,
				false,
				undefined,
				root,
			),
		).toContain('ERROR');
	});

	test('the file tools refuse writing into another repository’s .git folder (criterion 4)', async () => {
		const { aidd, app, root, run } = await fleet();
		for (const target of [join(aidd, '.git', 'HEAD'), join(app, '.git', 'config')]) {
			for (const tool of ['write_file', 'edit_file']) {
				const result = await executeTool(
					tool,
					args({ content: 'x', new_string: 'y', old_string: 'ref', path: target }),
					run,
					false,
					undefined,
					root,
				);
				expect(result, `${tool} ${target}`).toContain('ERROR');
			}
		}
		expect(await readFile(join(aidd, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
		// The run's own repository is its own to write, as before.
		expect(
			await executeTool(
				'write_file',
				args({ content: 'x', path: join(run, '.git', 'info', 'exclude') }),
				run,
				false,
				undefined,
				root,
			),
		).toContain('File written successfully');
	});
});
