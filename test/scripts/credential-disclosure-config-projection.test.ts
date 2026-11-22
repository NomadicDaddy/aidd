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
