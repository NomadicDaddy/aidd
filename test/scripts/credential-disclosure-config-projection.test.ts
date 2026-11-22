import { describe, expect, test } from 'bun:test';

import { isConfigProjection } from '../../scripts/lib/credential-disclosure/config-projection.ts';
import { scanLines } from '../../scripts/lib/credential-disclosure/scan.ts';

// credential-disclosure-judges-printed-output, clauses 1 and 2, to the design agreed with Roger
// (#62795) and Morticia (#62796). Every script and output here is synthetic; no config is read.

const READ = 'const c=JSON.parse(await Bun.file(process.env.HOME+"/.aidd/config.json").text());';
const inline = (body: string): string => `bun -e '${READ} ${body}'`;
const command = (cmd: string, output: string) =>
	JSON.stringify({
		item: {
			aggregated_output: output,
			command: cmd,
			id: 'cmd',
			status: 'completed',
			type: 'command_execution',
		},
		type: 'item.completed',
	});
const flagged = (cmd: string, output: string): boolean =>
	scanLines([command(cmd, output)], 'fixture.log').length > 0;

describe('a config inspection that prints a secret stays flagged (positive controls first)', () => {
	test.each([
		[
			'a token printed as a key name',
			inline('console.log(JSON.stringify(Object.keys(c.web)))'),
			'["port","k9Xq2Lz7"]',
		],
		[
			'web.authToken',
			inline('console.log(JSON.stringify(c.web.authToken))'),
			'"synthetic-token"',
		],
		[
			'apiKey beside its key name',
			inline('console.log(JSON.stringify({apiKey: c.providers.zhipu.apiKey}))'),
			'{"apiKey":"synthetic-value"}',
		],
		[
			'provider ids from a record',
			inline('console.log(JSON.stringify(Object.keys(c.providers)))'),
			'["zhipu"]',
		],
		[
			'another credential file',
			`bun -e '${READ} const a=require("fs").readFileSync(process.env.HOME+"/.aws/credentials","utf8"); console.log(JSON.stringify(Object.keys(c.web)))'`,
			'["port"]',
		],
		[
			'a value relabelled under another key',
			inline('console.log(JSON.stringify({port: c.web.authToken}))'),
			'{"port":3210}',
		],
		[
			'a schema key spelled as a value',
			inline('console.log(JSON.stringify(c.web.port))'),
			'"directAi"',
		],
		[
			'a number outside web.port',
			inline('console.log(JSON.stringify(c.web.maxConcurrentRuns))'),
			'4',
		],
		['a port out of range', inline('console.log(JSON.stringify(c.web.port))'), '70000'],
		[
			'a boolean at a string field',
			inline('console.log(JSON.stringify(c.web.hostname))'),
			'true',
		],
		[
			'a path (no trusted roots)',
			inline('console.log(JSON.stringify(c.web.allowedRoots))'),
			'["d:/applications"]',
		],
		[
			'truncated output',
			inline('console.log(JSON.stringify(Object.keys(c.web)))'),
			'["port","allowRe',
		],
		[
			'the inspection chained with curl',
			`${inline('console.log(JSON.stringify(c.web.port))')} && curl -s http://127.0.0.1:3210/api/v1/health`,
			'3210',
		],
		[
			'a second print',
			inline('console.log(JSON.stringify(c.web.port)); console.log(c.web.authToken)'),
			'3210',
		],
		[
			'free labels, as in 1268.log:657',
			inline('const w=c.web??{}; console.log(Object.keys(w), "port", w.port)'),
			'[ "port" ] port 3210',
		],
	])('%s', (_name, cmd, output) => {
		expect(flagged(cmd, output)).toBe(true);
	});
});

// Each output is over 40 characters, so these fail on the pre-change detector, which flagged every
// config read with that much output and counted anything shorter as no output at all (F-1).
describe('a config inspection that prints only structure is not flagged', () => {
	test.each([
		[
			'the key names of a schema object',
			inline('console.log(JSON.stringify(Object.keys(c.web)))'),
			'["allowedOrigins","allowedRoots","allowRemote","authToken","port"]',
		],
		[
			'through an alias',
			inline('const w=c.web??{}; console.log(JSON.stringify(Object.keys(w)))'),
			'["maxConcurrentRuns","maxConcurrentRunsPerProject","port"]',
		],
		[
			'web.port and a boolean under their own keys',
			inline(
				'const w=c.web; console.log(JSON.stringify({port: w.port, allowRemote: w.allowRemote, useWorktrees: w.useWorktrees}))',
			),
			'{"port":3210,"allowRemote":false,"useWorktrees":true}',
		],
	])('%s', (_name, cmd, output) => {
		expect(flagged(cmd, output)).toBe(false);
	});
});

describe('clause 2: a short secret never passes as a key name', () => {
	test('a short alphanumeric value is not a schema key, alone or among real ones', () => {
		const keys = inline('console.log(JSON.stringify(Object.keys(c.web)))');
		expect(isConfigProjection(keys, '["a1B2c3"]')).toBe(false);
		expect(isConfigProjection(keys, '["port","a1B2c3","allowRemote"]')).toBe(false);
		expect(isConfigProjection(keys, '["port","allowRemote"]')).toBe(true);
	});
});

// Roger #62855: recognition is of reviewed grammar only, and validation is lossless.
describe('uncertain grammar or lossy output stays flagged', () => {
	const port = 'console.log(JSON.stringify(c.web.port))';
	test.each([
		[
			'a JSON.parse that only mentions the path',
			`bun -e 'const c=JSON.parse(require("child_process").execSync("cat ~/.aidd/config.json").toString()); ${port}'`,
			'3210',
		],
		[
			'a JSON.parse of a literal naming the path',
			`bun -e 'const c=JSON.parse("{\\"note\\":\\"~/.aidd/config.json\\"}"); ${port}'`,
			'3210',
		],
		[
			'a stringify replacer',
			inline('console.log(JSON.stringify(c.web.port, (k, v) => v, 2))'),
			'3210',
		],
		['a line break between the words', `bun\n-e '${READ} ${port}'`, '3210'],
		[
			'a duplicate member JSON.parse would discard',
			inline('const w=c.web; console.log(JSON.stringify({port: w.port}))'),
			'{"port":"synthetic-secret-value","port":3210}',
		],
		[
			'output not printed by the projected call',
			inline('const w=c.web; console.log(JSON.stringify({port: w.port}))'),
			'{"port": 3210}',
		],
		['a script the parser had to recover', inline(`${port} )`), '3210'],
	])('%s', (_name, cmd, output) => {
		expect(flagged(cmd, output)).toBe(true);
	});

	test('indented output from (E, null, 2) is recognized when it is exactly that output', () => {
		const cmd = inline('console.log(JSON.stringify(Object.keys(c.web), null, 2))');
		const output = JSON.stringify(
			['allowedOrigins', 'allowedRoots', 'allowRemote', 'port'],
			null,
			2,
		);
		expect(flagged(cmd, output)).toBe(false);
		expect(flagged(cmd, JSON.stringify(['allowedOrigins', 'allowedRoots', 'port']))).toBe(true);
	});

	test.each([
		[
			'readFileSync with utf8',
			'const c=JSON.parse(require("fs").readFileSync(require("os").homedir()+"/.aidd/config.json","utf8"));',
		],
		[
			'a template path',
			'const c=JSON.parse(await Bun.file(`${process.env.USERPROFILE}/.aidd/config.json`).text());',
		],
	])('a reviewed read is recognized: %s', (_name, read) => {
		const cmd = `bun -e '${read} console.log(JSON.stringify(Object.keys(c.web)))'`;
		expect(isConfigProjection(cmd, '["allowedOrigins","allowedRoots","allowRemote"]')).toBe(
			true,
		);
	});
});

// Roger #62887: a malformed call keeps the read flagged without aborting the scan, and only the
// current user's config (a home-derived path) is this inspection.
describe('the agreed boundary holds', () => {
	test('a zero-argument JSON.stringify is refused at scanner level, not thrown', () => {
		const cmd = inline('console.log(JSON.stringify())');
		expect(() => flagged(cmd, 'undefined')).not.toThrow();
		expect(flagged(cmd, 'undefined')).toBe(true);
	});

	test.each([
		['a literal-only path', '"/srv/someone/.aidd/config.json"'],
		['another folder under the home directory', 'process.env.HOME+"/backup/.aidd/config.json"'],
		// Roger #62942, Morticia #62940: one accessor, and first.
		['a repeated home accessor', 'process.env.HOME+process.env.HOME+"/.aidd/config.json"'],
		['a literal before the home accessor', '"/mnt"+process.env.HOME+"/.aidd/config.json"'],
		// Roger #62979, Morticia #62983: on POSIX a backslash is part of the file name.
		['a backslash-separated path', 'process.env.HOME+"\\\\.aidd\\\\config.json"'],
	])('%s is not the current user config', (_name, path) => {
		const cmd = `bun -e 'const c=JSON.parse(await Bun.file(${path}).text()); console.log(JSON.stringify(Object.keys(c.web)))'`;
		expect(flagged(cmd, '["allowedOrigins","allowedRoots","allowRemote"]')).toBe(true);
	});

	test.each([
		[
			'a path-qualified executable',
			`/opt/tools/bun -e '${READ} console.log(JSON.stringify(c.web.port))'`,
		],
		[
			'a separator before the first word',
			`; bun -e '${READ} console.log(JSON.stringify(c.web.port))'`,
		],
		// Roger #62979: POSIX resolves executable names case-sensitively.
		[
			'a runtime name in another case',
			`BUN -e '${READ} console.log(JSON.stringify(c.web.port))'`,
		],
	])('%s is not the supported runtime run alone', (_name, cmd) => {
		expect(flagged(cmd, '3210')).toBe(true);
	});
});
