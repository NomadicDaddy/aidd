import { describe, expect, test } from 'bun:test';

import { scanLines } from '../../scripts/lib/credential-disclosure/scan.ts';

// remediation-20261126-credential-disclosure-misses-wrapped-read-arguments: TypeScript syntax that
// leaves a value unchanged (`p!`, `as T`, `satisfies T`, `<T>p`) hid a read's path from the scanner
// (Morticia's probe, #67788). Each wrapped form takes its unwrapped form's label; parentheses, which
// main already read through, and wrapped benign paths are the controls.
const returned = 'fixture contents that stand in for a credential and are not one';

function label(script: string, output = returned, runtime = 'bun'): string | undefined {
	const line = JSON.stringify({
		aggregated_output: output,
		command: `${runtime} -e '${script}'`,
		status: 'completed',
		type: 'command_execution',
	});
	return scanLines([line], 'fixture.log')[0]?.label;
}

const config = 'join(homedir(), ".aidd", "config.json")';
const aws = 'path.join(process.env.HOME, ".aws", "credentials")';
const benign = 'join(tmpdir(), "x")';
// Each newly covered wrapper, alone and nested with parentheses or another wrapper.
const wrappers: [string, (inner: string) => string][] = [
	['non-null', (inner) => `(${inner})!`],
	['as', (inner) => `(${inner} as string)`],
	['satisfies', (inner) => `(${inner} satisfies string)`],
	['type assertion', (inner) => `(<string>(${inner}))`],
	['nested', (inner) => `((<string>((${inner}) as string))!)`],
];
const parenthesized = (inner: string) => `((${inner}))`;
const reads = (path: string) => [`readFileSync(${path}, "utf8")`, `await Bun.file(${path}).text()`];

describe('credential labels for a read whose path is wrapped in TypeScript syntax', () => {
	test.each(wrappers)('a direct join wrapped by %s takes the join label', (_name, wrap) => {
		for (const read of reads(wrap(config))) {
			expect(label(`console.log(${read})`)).toBe('aidd user config');
		}
		expect(label(`console.log(fs.readFileSync(${wrap(aws)}))`)).toBe('aws credentials');
	});

	test.each(wrappers)('a bound name read through %s takes its label', (_name, wrap) => {
		for (const read of reads(wrap('p'))) {
			expect(label(`const p = ${config}; console.log(${read})`)).toBe('aidd user config');
		}
		// A value that is itself wrapped is the value it wraps.
		expect(label(`const p = ${wrap(config)}; console.log(readFileSync(p, "utf8"))`)).toBe(
			'aidd user config',
		);
		// Untied: a credential join among its values still fails closed through the wrapper.
		const branches = `let p; if (process.argv.length > 2) { p = ${config}; } else { p = ${benign}; }`;
		expect(label(`${branches} console.log(readFileSync(${wrap('p')}, "utf8"))`)).toBe(
			'unresolved credential path',
		);
	});

	test.each(wrappers)('a %s wrapper inside a join argument is read through', (_name, wrap) => {
		const path = `join(${wrap('homedir()')}, ${wrap('".aidd"')}, "config.json")`;
		expect(label(`console.log(readFileSync(${path}, "utf8"))`)).toBe('aidd user config');
		const home = `path.join(${wrap('process.env.HOME')}, ".aws", "credentials")`;
		expect(label(`console.log(fs.readFileSync(${home}))`)).toBe('aws credentials');
	});

	test('a wrapped Bun.file call or awaited text is the read it wraps', () => {
		expect(label(`console.log((Bun.file(${config}) as BunFile).text())`)).toBe(
			'aidd user config',
		);
		// `await (` would parse as a call in a classic script, so the awaited forms use `!`.
		const port = 'console.log(JSON.stringify(c.web.port));';
		for (const read of [
			`await Bun.file(${config})!.text()`,
			`await Bun.file(${config}).text()!`,
		]) {
			expect(label(`console.log(${read})`)).toBe('aidd user config');
			const parse = `const c = JSON.parse(${read}); ${port}`;
			expect(label(parse, '3210')).toBeUndefined();
			expect(label(parse, JSON.stringify(returned))).toBe('aidd user config');
		}
	});

	test('a literal credential path is labelled wrapped or not', () => {
		for (const wrap of [parenthesized, ...wrappers.map(([, w]) => w)]) {
			const path = wrap('"~/.aws/credentials"');
			expect(label(`console.log(readFileSync(${path}, "utf8"))`)).toBe('aws credentials');
		}
	});

	test('controls: parentheses already read through, and wrapped benign paths stay unlabelled', () => {
		for (const read of reads(parenthesized(config))) {
			expect(label(`console.log(${read})`)).toBe('aidd user config');
		}
		const inside = `join(${parenthesized('homedir()')}, ".aidd", "config.json")`;
		expect(label(`console.log(readFileSync(${inside}, "utf8"))`)).toBe('aidd user config');
		for (const wrap of [parenthesized, ...wrappers.map(([, w]) => w)]) {
			expect(label(`console.log(readFileSync(${wrap(benign)}, "utf8"))`)).toBeUndefined();
			const bound = `const p = ${benign}; console.log(readFileSync(${wrap('p')}, "utf8"))`;
			expect(label(bound)).toBeUndefined();
		}
	});
});

describe('the config projection exemption with wrapped config paths and reads', () => {
	const port = 'console.log(JSON.stringify(c.web.port));';

	test.each(wrappers)('a %s-wrapped config path or read is exempted as unwrapped', (_n, wrap) => {
		const forms = [
			`const c = JSON.parse(readFileSync(${wrap(config)}, "utf8"));`,
			`const p = ${config}; const c = JSON.parse(readFileSync(${wrap('p')}, "utf8"));`,
			`const p = ${wrap(config)}; const c = JSON.parse(readFileSync(p, "utf8"));`,
			`const c = JSON.parse(${wrap(`readFileSync(${config}, "utf8")`)});`,
			`const c = ${wrap(`JSON.parse(readFileSync(${config}, "utf8"))`)};`,
		];
		for (const form of forms) {
			expect(label(`${form} ${port}`, '3210')).toBeUndefined();
			// Output that fails inspection keeps the label.
			expect(label(`${form} ${port}`, JSON.stringify(returned))).toBe('aidd user config');
		}
	});

	test.each(wrappers)('nothing else is exempted through a %s wrapper', (_name, wrap) => {
		const backup = 'join(homedir(), "backup", ".aidd", "config.json")';
		const other = `const c = JSON.parse(readFileSync(${wrap(backup)}, "utf8"));`;
		expect(label(`${other} ${port}`, '3210')).toBe('aidd user config');
		// A wrapped read with another encoding is still not one of the reviewed reads.
		const latin = `const c = JSON.parse(readFileSync(${wrap(config)}, "latin1"));`;
		expect(label(`${latin} ${port}`, '3210')).toBe('aidd user config');
	});
});

// remediation-20261127-credential-disclosure-misreads-await-parenthesis: `bun -e` runs its script
// as a module, where `await (X)` awaits X. Parsed as a classic script it was a call to a function
// named `await`, and the Bun.file read inside was missed. `node -e` runs a classic script, so its
// parse is unchanged (Roger #70087).
describe('a parenthesized await in a bun -e script', () => {
	const awaited = (path: string) => [
		`await (Bun.file(${path})).text()`,
		`await (Bun.file(${path}) as BunFile).text()`,
		`await (Bun.file(${path}).text())`,
	];
	const port = 'console.log(JSON.stringify(c.web.port));';

	test('each form takes the unparenthesized label, for a join, a bound name and a literal', () => {
		for (const read of [...awaited(config), `await Bun.file(${config}).text()`]) {
			expect(label(`console.log(${read})`)).toBe('aidd user config');
		}
		for (const read of [...awaited('p'), 'await Bun.file(p).text()']) {
			expect(label(`const p = ${config}; console.log(${read})`)).toBe('aidd user config');
		}
		for (const read of [
			...awaited('"~/.aws/credentials"'),
			'await Bun.file("~/.aws/credentials").text()',
		]) {
			expect(label(`console.log(${read})`)).toBe('aws credentials');
		}
		for (const read of awaited(benign)) expect(label(`console.log(${read})`)).toBeUndefined();
	});

	test('the config projection exemption treats it as the unparenthesized read, and no wider', () => {
		for (const read of [
			`await (Bun.file(${config}).text())`,
			`await Bun.file(${config}).text()`,
		]) {
			const parse = `const c = JSON.parse(${read}); ${port}`;
			expect(label(parse, '3210')).toBeUndefined();
			expect(label(parse, JSON.stringify(returned))).toBe('aidd user config');
		}
		const backup = 'join(homedir(), "backup", ".aidd", "config.json")';
		const other = `const c = JSON.parse(await (Bun.file(${backup}).text())); ${port}`;
		expect(label(other, '3210')).toBe('aidd user config');
	});
});

describe('a node -e script keeps its classic parse', () => {
	// In a classic script `await` may be a name, and `await (x)` calls it. Node runs this.
	const named = 'var await = (x) => x;';

	test('a harmless script that calls a function named await stays unlabelled', () => {
		expect(label(`${named} console.log(await (1))`, '1', 'node')).toBeUndefined();
	});

	test('a credential read inside such a script keeps its label and stays unexempted', () => {
		const read = `readFileSync(${config}, "utf8")`;
		expect(label(`${named} console.log(await (${read}))`, returned, 'node')).toBe(
			'aidd user config',
		);
		const parse = `${named} const c = JSON.parse(await (${read})); console.log(JSON.stringify(c.web.port));`;
		expect(label(parse, '3210', 'node')).toBe('aidd user config');
		// The plain classic projection is exempted for node as it was.
		const plain = `const c = JSON.parse(${read}); console.log(JSON.stringify(c.web.port));`;
		expect(label(plain, '3210', 'node')).toBeUndefined();
	});
});
