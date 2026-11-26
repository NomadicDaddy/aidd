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

// remediation-20261126-credential-disclosure-misses-variable-bound-join: a join bound to a name
// first (Morticia's probe, #66906). A tied name takes its value's label; an untied one with a
// credential join among its values is "unresolved credential path", and is never exempted.
describe('credential labels for inline reads through a name bound to a join', () => {
	const config = 'require("path").join(homedir(), ".aidd", "config.json")';
	const label = (script: string, output = returned) => scanInline(script, output)[0]?.label;
	const branches = (yes: string, no: string) =>
		`let p; if (process.argv.length > 2) { p = ${yes}; } else { p = ${no}; }`;
	const port = 'console.log(JSON.stringify(c.web.port));';

	test('labels the probe pair alike, direct and bound to a name', () => {
		expect(label(`console.log(readFileSync(${config}, "utf8"))`)).toBe('aidd user config');
		expect(label(`const p = ${config}; console.log(readFileSync(p, "utf8"))`)).toBe(
			'aidd user config',
		);
		expect(label(`let p = ${config}; console.log(await Bun.file(p).text())`)).toBe(
			'aidd user config',
		);
	});

	test('labels a name reassigned in straight-line code by the value the read sees', () => {
		const reassigned = `let p = join(tmpdir(), "x"); p = ${config};`;
		expect(label(`${reassigned} console.log(readFileSync(p, "utf8"))`)).toBe(
			'aidd user config',
		);
		const bound = 'const q = path.join(process.env.HOME, ".aws", "credentials"); const p = q;';
		expect(label(`${bound} console.log(fs.readFileSync(p))`)).toBe('aws credentials');
		// Reassigned to a benign path before the read: the read sees that one.
		const back = `let p = ${config}; p = join(tmpdir(), "x");`;
		expect(label(`${back} console.log(readFileSync(p, "utf8"))`)).toBeUndefined();
		// A parenthesized target is the same name (Roger #67705, Morticia #67706).
		const wrapped = `let p = "x"; ((p)) = ${config};`;
		expect(label(`${wrapped} console.log(readFileSync(p, "utf8"))`)).toBe('aidd user config');
		const wrappedBack = `let p = ${config}; (p) = join(tmpdir(), "x");`;
		expect(label(`${wrappedBack} console.log(readFileSync(p, "utf8"))`)).toBeUndefined();
		// TypeScript's other wrappers name the same binding too (Morticia #67737).
		for (const target of ['p!', '(p as string)', '(p satisfies string)', '(<string>p)']) {
			const typed = `let p: string | undefined = "x"; ${target} = ${config};`;
			expect(label(`${typed} console.log(readFileSync(p, "utf8"))`)).toBe('aidd user config');
		}
	});

	test('an untied name with a credential join among its values fails closed', () => {
		const read = 'console.log(readFileSync(p, "utf8"))';
		const unresolved = 'unresolved credential path';
		expect(label(`${branches(config, 'join(tmpdir(), "x")')} ${read}`)).toBe(unresolved);
		const later = `let p = join(tmpdir(), "x"); const f = () => { p = ${config}; }; f();`;
		expect(label(`${later} ${read}`)).toBe(unresolved);
		expect(label(`let p = process.argv[2] ?? ${config}; ${read}`)).toBe(unresolved);
		// A logical assignment can give the name its whole right-hand side (Roger #67544, Morticia
		// #67560's probe): an assignment expression, not the declaration initializer above.
		for (const operator of ['||=', '??=', '&&=']) {
			const logical = `let p = process.argv[2]; p ${operator} ${config};`;
			expect(label(`${logical} ${read}`)).toBe(unresolved);
			expect(
				label(`let p = process.argv[2]; p ${operator} join(tmpdir(), "x"); ${read}`),
			).toBe(undefined);
			const wrapped = `let p = process.argv[2]; (p) ${operator} ${config};`;
			expect(label(`${wrapped} ${read}`)).toBe(unresolved);
			const typed = `let p = process.argv[2]; (p as string) ${operator} ${config};`;
			expect(label(`${typed} ${read}`)).toBe(unresolved);
		}
		// A wrapped `++` makes the name untied too, so its earlier join is unresolved.
		expect(label(`let p = ${config}; (p)++; ${read}`)).toBe(unresolved);
		expect(label(`let p = ${config}; p!++; ${read}`)).toBe(unresolved);
		// Never exempted as a projection, even when the output would pass inspection.
		const parse = 'const c = JSON.parse(readFileSync(p, "utf8"));';
		expect(label(`${branches(config, 'join(tmpdir(), "x")')} ${parse} ${port}`, '3210')).toBe(
			unresolved,
		);
	});

	test('leaves a name with no readable credential join unlabelled', () => {
		const read = 'console.log(readFileSync(p, "utf8"))';
		const base = 'const base = join(tmpdir(), "x");';
		expect(label(`${base} function show(p) { ${read} } show(base)`)).toBeUndefined();
		expect(label(`import { p } from "./paths"; ${base} ${read}`)).toBeUndefined();
		expect(label(`${base} const p = pick(base); ${read}`)).toBeUndefined();
		const name = 'join(tmpdir(), name)';
		expect(label(`const name = "a"; ${branches(name, name)} ${read}`)).toBeUndefined();
	});

	test('a tied config path counts for the projection exemption exactly as the direct join', () => {
		const parse = `const p = ${config}; const c = JSON.parse(readFileSync(p, "utf8"));`;
		expect(scanInline(`${parse} ${port}`, '3210')).toEqual([]);
		expect(label(`${parse} ${port}`, JSON.stringify(returned))).toBe('aidd user config');
		// Nothing else is newly exempted: another file, or a name declared twice.
		const backup = 'join(homedir(), "backup", ".aidd", "config.json")';
		expect(label(`${parse.replace(config, backup)} ${port}`, '3210')).toBe('aidd user config');
		// The read is tied to the config here, and the projection still refuses the second name.
		const twice = `const p = join(tmpdir(), "x"); const p = ${config};`;
		const read = 'const c = JSON.parse(readFileSync(p, "utf8"));';
		expect(label(`${twice} ${read} ${port}`, '3210')).toBe('aidd user config');
	});
});
