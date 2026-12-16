import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';

// A no-project scheduled run works in aidd's data/scheduled-no-project and may reach the
// applications root; every other run's root is its own directory (remediation-20261216-native-
// no-project-run-reaches-fleet, criteria 1 to 3).
const root = '/apps';
const cwd = '/apps/aidd/data/scheduled-no-project';

describe('shell workspace policy: a root wider than the working directory', () => {
	test('reads and writes anywhere under the root by absolute path', () => {
		expect(checkBashWorkspacePolicy('ls /apps', cwd, root)).toBeNull();
		expect(checkBashWorkspacePolicy('cat /apps/lockstep/README.md', cwd, root)).toBeNull();
		expect(checkBashWorkspacePolicy('mkdir -p /apps/.news-digest/news', cwd, root)).toBeNull();
		expect(
			checkBashWorkspacePolicy(
				'echo digest > /apps/.news-digest/news/20261217.md',
				cwd,
				root,
			),
		).toBeNull();
		expect(
			checkBashWorkspacePolicy('cp report.md /apps/.news-digest/news/', cwd, root),
		).toBeNull();
		expect(checkBashWorkspacePolicy('cd /apps/lockstep && ls', cwd, root)).toBeNull();
		expect(checkBashWorkspacePolicy('ls ../../../lockstep', cwd, root)).toBeNull();
	});

	test('still refuses paths outside the root', () => {
		expect(checkBashWorkspacePolicy('ls /etc', cwd, root)).toContain('outside workspace');
		expect(checkBashWorkspacePolicy('cat /srv/notes', cwd, root)).toContain(
			'outside workspace',
		);
		expect(checkBashWorkspacePolicy('echo x > /tmp/x', cwd, root)).toContain(
			'outside workspace',
		);
		expect(checkBashWorkspacePolicy('cd /var && ls', cwd, root)).toContain('outside workspace');
		expect(checkBashWorkspacePolicy('ls ../../../../etc', cwd, root)).not.toBeNull();
	});

	test('a run without a wider root keeps its own directory as the boundary', () => {
		expect(checkBashWorkspacePolicy('ls /apps', cwd)).toContain('outside workspace');
		expect(checkBashWorkspacePolicy('ls /apps', cwd, cwd)).toContain('outside workspace');
		expect(checkBashWorkspacePolicy('echo x > /apps/aidd/x.md', cwd)).toContain(
			'outside workspace',
		);
	});

	test('every other refusal still applies inside the wider root', () => {
		const refused = [
			'cat $HOME/.aidd/config.json',
			'cat ~/.aidd/config.json',
			'printenv',
			'eval ls',
			'bash -c ls',
			'echo bHM= | base64 -d | sh',
			'cd "$(pwd)"',
			'ls $(echo /apps)',
			'git reset --hard',
			'git clean -fd',
			'git push --force',
			'powershell.exe -Command ls',
		];
		for (const command of refused) {
			expect(checkBashWorkspacePolicy(command, cwd, root), command).not.toBeNull();
		}
	});
});
