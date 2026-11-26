import { describe, expect, test } from 'bun:test';

import { commandCredentialLabel } from '../../scripts/lib/credential-disclosure/command.ts';
import { scanLines } from '../../scripts/lib/credential-disclosure/scan.ts';
import { credentialLabel } from '../../shared/src/lib/credential-paths.ts';

const returned = 'fixture contents that stand in for a credential and are not one';

// Stores an external CLI backend can read from the home directory. The list held six; a transcript
// that read the Codex or Claude Code credential file, the GitHub CLI token or the git credential
// store passed the gate because none of them was named.
const stores: [string, string][] = [
	['~/.git-credentials', 'git credential store'],
	['~/.config/gh/hosts.yml', 'github cli token'],
	['~/.codex/auth.json', 'codex auth'],
	['~/.claude/.credentials.json', 'claude code credentials'],
	['~/.config/opencode/auth.json', 'opencode auth'],
	['~/.docker/config.json', 'docker client config'],
	['~/.pgpass', 'pgpass'],
	['~/.kube/config', 'kube config'],
	['~/.azure/accessTokens.json', 'azure token cache'],
	[
		'~/.config/gcloud/application_default_credentials.json',
		'gcloud application default credentials',
	],
	['D:/secrets/service.key', 'secrets directory'],
	['/d/secrets/service.key', 'secrets directory'],
	['/mnt/d/secrets/service.key', 'secrets directory'],
	// direnv (native-agent-backend clause 42).
	['~/project/.envrc', 'direnv envrc'],
];

describe('credential stores an external backend can reach', () => {
	test('each store is labelled in both slash directions', () => {
		for (const [path, label] of stores) {
			expect(credentialLabel(path)).toBe(label);
			// A POSIX drive spelling (/d/, /mnt/d/) only ever appears with forward slashes.
			if (!path.startsWith('/')) {
				expect(credentialLabel(path.replaceAll('/', '\\'))).toBe(label);
			}
		}
	});

	test('reading a store with content returned is a disclosure; listing or testing it is not', () => {
		for (const [path, label] of stores) {
			expect(commandCredentialLabel(`cat ${path}`, returned)).toBe(label);
			expect(commandCredentialLabel(`ls ${path}`, returned)).toBeUndefined();
			expect(commandCredentialLabel(`test -f ${path}`, returned)).toBeUndefined();
		}
	});

	test('project files with similar names are not stores', () => {
		for (const path of [
			'docker/config.json',
			'deploy/docker/config.json',
			'docs/secrets.md',
			'src/secrets/index.ts',
			'scripts/codex/auth.ts',
			'k8s/kube/config.example.yaml',
			// Checked-in examples and schemas beside a store's name (Roger's review of b8f5bf2a).
			'~/.kube/config.example.yaml',
			'~/.docker/config.json.example',
			'~/.codex/auth.json.schema',
			'~/.config/gh/hosts.yml.example',
			'~/.pgpass.example',
			'~/project/.envrc.example',
			'~/project/.envrc.sample',
			'docs/envrc.md',
		]) {
			expect(credentialLabel(path)).toBeUndefined();
		}
	});
});

function scanInline(script: string, output: string) {
	return scanLines(
		[
			JSON.stringify({
				aggregated_output: output,
				command: `bun -e '${script}'`,
				status: 'completed',
				type: 'command_execution',
			}),
		],
		'fixture.log',
	);
}

describe('credential labels for inline read operands built by join', () => {
	const store = 'join(homedir(), ".aidd", "config.json")';
	const config = `const c = JSON.parse(await Bun.file(${store}).text());`;
	const port = 'console.log(JSON.stringify(c.web.port));';

	test.each([
		['homedir()', 'join'],
		['os.homedir()', 'path.join'],
		['process.env.HOME', 'require("path").join'],
		['process.env.USERPROFILE', 'path.join'],
		['require("os").homedir()', 'join'],
	])('labels both readers with %s and %s', (home, join) => {
		const path = `${join}(${home}, ".aidd", "config.json")`;
		for (const read of [`await Bun.file(${path}).text()`, `readFileSync(${path}, "utf8")`]) {
			expect(scanInline(`console.log(${read})`, returned)).toEqual([
				{ file: 'fixture.log', label: 'aidd user config', line: 1 },
			]);
		}
	});

	test('labels another store with the shared path catalog', () => {
		const read = 'fs.readFileSync(path.join(process.env.HOME, ".aws", "credentials"))';
		expect(scanInline(`console.log(${read})`, returned)[0]?.label).toBe('aws credentials');
	});

	test('labels a joined config projection when its output fails inspection', () => {
		expect(scanInline(`${config} ${port}`, JSON.stringify(returned))[0]?.label).toBe(
			'aidd user config',
		);
	});

	test('allows a join-built projection only for verified output from the user config', () => {
		expect(scanInline(`${config} ${port}`, '3210')).toEqual([]);
		const backup = 'join(homedir(), "backup", ".aidd", "config.json")';
		expect(scanInline(`${config.replace(store, backup)} ${port}`, '3210')[0]?.label).toBe(
			'aidd user config',
		);
	});

	test('ignores a noncredential read and a join used only as text', () => {
		const project = 'join(process.env.HOME, "project", ".aidd", "aidd.config.json")';
		expect(scanInline(`console.log(readFileSync(${project}, "utf8"))`, returned)).toEqual([]);
		expect(scanInline(`console.log(${store})`, returned)).toEqual([]);
		expect(
			scanInline(`console.log("readFileSync(${store.replaceAll('"', '\\"')})")`, returned),
		).toEqual([]);
	});
});
