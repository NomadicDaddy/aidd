import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { dataMovementTracePlugin } from '../../backend/src/plugins/dataMovementTrace.ts';
import { securityHeadersPlugin } from '../../backend/src/plugins/securityHeaders.ts';
import {
	beginDataMovementTrace,
	dataMovementTraceHeader,
	recordDataMovement,
	safeTraceTarget,
} from '../../backend/src/services/dataMovementTrace.ts';
import { readJsonOrNull, readTextOrNull } from '../../backend/src/services/fsHelpers.ts';

import { testTempDir } from '../_helpers/temp.ts';
describe('backend data movement trace', () => {
	const providerToken = 'sk-ABCDEFGHIJKLMNOPQ';

	test('adds a data trace response header for opted-in API requests', async () => {
		const app = new Elysia()
			.use(securityHeadersPlugin)
			.use(dataMovementTracePlugin)
			.get('/api/v1/trace-test', () => ({ ok: true }));

		const response = await app.handle(
			new Request('http://localhost/api/v1/trace-test', {
				headers: {
					'X-AIDD-Trace-Enabled': '1',
					'X-AIDD-Trace-ID': 'frontend-trace',
				},
			}),
		);
		const header = response.headers.get('X-AIDD-Data-Trace');
		expect(response.status).toBe(200);
		expect(typeof header).toBe('string');
		expect(JSON.parse(header ?? '{}')).toMatchObject({ traceId: 'frontend-trace' });
	});

	test('omits data trace response headers unless requested', async () => {
		const app = new Elysia()
			.use(securityHeadersPlugin)
			.use(dataMovementTracePlugin)
			.get('/api/v1/trace-test', () => ({ ok: true }));

		const response = await app.handle(new Request('http://localhost/api/v1/trace-test'));

		expect(response.status).toBe(200);
		expect(response.headers.get('X-AIDD-Data-Trace')).toBeNull();
	});

	test('scrubs provider tokens from error response trace previews', async () => {
		const message = `provider rejected ${providerToken}`;
		const app = new Elysia().use(dataMovementTracePlugin).get('/api/v1/trace-error', () => {
			throw new Error(message);
		});

		const response = await app.handle(
			new Request('http://localhost/api/v1/trace-error', {
				headers: { 'X-AIDD-Trace-Enabled': '1' },
			}),
		);
		const header = response.headers.get('X-AIDD-Data-Trace') ?? '';
		const parsed = JSON.parse(header) as {
			events: { operation: string; summary?: Record<string, unknown> }[];
		};
		const errorEvent = parsed.events.find((event) => event.operation === 'api.error');

		expect(response.status).toBe(500);
		expect(header.length).toBeLessThan(7000);
		expect(header).not.toContain(providerToken);
		expect(errorEvent?.summary?.message).toEqual({
			length: message.length,
			preview: 'provider rejected [REDACTED]',
			type: 'string',
		});
	});

	test('scrubs provider tokens from neutral string previews and identifiers', () => {
		const urlPrefix = `https://provider.example/callback?state=${'x'.repeat(60)}&api_key=`;
		const url = `${urlPrefix}${providerToken}`;
		const featureId = `feature-${providerToken}`;
		beginDataMovementTrace('trace-values');
		recordDataMovement({
			category: 'event',
			operation: 'neutral.summary',
			summary: {
				location: url,
				resource: { featureId },
			},
		});

		const header = dataMovementTraceHeader();
		const parsed = JSON.parse(header) as {
			events: { operation: string; summary?: Record<string, unknown> }[];
		};
		const event = parsed.events.find((candidate) => candidate.operation === 'neutral.summary');

		expect(header.length).toBeLessThan(7000);
		expect(header).not.toContain(providerToken);
		expect(event?.summary?.location).toEqual({
			length: url.length,
			preview: `${urlPrefix}[REDACTED]`,
			type: 'string',
		});
		expect(event?.summary?.resource).toMatchObject({
			featureId: 'feature-[REDACTED]',
		});
	});

	test('collects file metadata reads into a bounded redacted header', async () => {
		const workspace = await testTempDir('aidd-trace-secret-root-');
		const metadataDir = join(workspace, 'demo', '.aidd');
		const featureDir = join(metadataDir, 'features', 'feature-secret-token');
		await mkdir(featureDir, { recursive: true });
		const featurePath = join(featureDir, 'feature.json');
		await Bun.write(
			featurePath,
			JSON.stringify({
				id: 'feature-secret-token',
				password: 'do-not-log',
				status: 'backlog',
			}),
		);

		beginDataMovementTrace('trace-test');
		await readTextOrNull(featurePath);
		await readJsonOrNull<Record<string, unknown>>(featurePath);
		recordDataMovement({
			category: 'metadata',
			operation: 'sensitive.summary',
			summary: { password: 'do-not-log', token: 'do-not-log-either' },
			target: featurePath,
		});
		const header = dataMovementTraceHeader();
		const parsed = JSON.parse(header) as {
			counts: Record<string, number>;
			events: { target?: string }[];
			traceId: string;
			truncated: boolean;
		};

		expect(parsed.traceId).toBe('trace-test');
		expect(parsed.counts.file).toBeGreaterThan(0);
		expect(parsed.counts.metadata).toBeGreaterThan(0);
		expect(header.length).toBeLessThan(7000);
		expect(header).toContain('.aidd/features/<feature>/feature.json');
		expect(header).toContain('[redacted]');
		expect(header).not.toContain(workspace.replaceAll('\\', '/'));
		expect(header).not.toContain('do-not-log');
	});

	test('does not expose absolute paths in trace targets', () => {
		expect(safeTraceTarget('D:\\applications\\demo\\.aidd\\runs.jsonl')).toBe(
			'.aidd/runs.jsonl',
		);
		expect(safeTraceTarget('D:\\applications\\demo\\package.json')).toBe('package.json');
		expect(safeTraceTarget('http://localhost/api/v1/projects')).toBe('/api/v1/projects');
	});

	// The shape no longer reads the host's own separator (CI on ea8bd338 found it cutting every
	// request route to its last segment on Linux). This file runs on Windows locally and on Linux in
	// CI, so each case below is checked under both separators (Morticia #75978).
	test('a path is shaped the same whichever separator the host uses', () => {
		expect(safeTraceTarget('D:\\applications\\demo\\src\\a.ts')).toBe('a.ts');
		expect(safeTraceTarget('D:/applications/demo/package.json')).toBe('package.json');
		expect(safeTraceTarget('/srv/demo/work/package.json')).toBe('package.json');
		expect(safeTraceTarget('src/lib/a.ts')).toBe('a.ts');
		expect(safeTraceTarget('src\\lib\\a.ts')).toBe('a.ts');
		expect(safeTraceTarget('/srv/demo/.aidd/runs.jsonl')).toBe('.aidd/runs.jsonl');
		expect(safeTraceTarget('http://localhost/api/v1/projects?limit=5')).toBe(
			'/api/v1/projects',
		);
		expect(safeTraceTarget('pipelineSessions')).toBe('pipelineSessions');
	});
});

// audit-secret-handling-retention-1792503635-trace-targets-bypass-secret-scrubbing-for-url-path-
// segments: an event's source and target were shaped but never scrubbed, so a secret in a path
// reached X-AIDD-Data-Trace whole. Each case goes through the real plugin and reads the header's
// own event fields (Roger #70703). The sentinels are assembled at runtime and are synthetic.
describe('trace sources and targets are scrubbed', () => {
	const sentinel = ['sk', 'SYNTHETICSENTINELVALUE0123'].join('-');
	const botToken = `${'1234567'}:${'S'.repeat(34)}`;

	interface TraceEvent {
		operation: string;
		source?: string;
		target?: string;
	}

	async function traced(
		path: string,
		record?: () => void,
	): Promise<{ events: TraceEvent[]; header: string }> {
		const app = new Elysia()
			.use(dataMovementTracePlugin)
			.get('/api/v1/probe/:value', () => {
				record?.();
				return { ok: true };
			})
			.get('/api/v1/pair/:first/:second', () => ({ ok: true }));
		const response = await app.handle(
			new Request(`http://localhost${path}`, { headers: { 'X-AIDD-Trace-Enabled': '1' } }),
		);
		expect(response.status).toBe(200);
		const header = response.headers.get('X-AIDD-Data-Trace') ?? '';
		return { events: (JSON.parse(header) as { events: TraceEvent[] }).events, header };
	}

	const byOperation = (events: TraceEvent[], operation: string) =>
		events.find((event) => event.operation === operation);

	test('the automatic request path keeps its route and loses the secret', async () => {
		const { events, header } = await traced(`/api/v1/probe/${sentinel}`);
		expect(header).not.toContain(sentinel);
		expect(byOperation(events, 'api.request')?.target).toBe('/api/v1/probe/[REDACTED]');
		expect(byOperation(events, 'api.response')?.target).toBe('/api/v1/probe/[REDACTED]');
	});

	// Roger #75980: the plugin marks its targets as routes, so a route is never shaped as a file
	// path, even one with an `.aidd` or drive-path segment, which the path shaping would cut down.
	test('a request route keeps its whole pathname, whatever its segments look like', async () => {
		for (const route of ['/api/v1/pair/.aidd/runs.jsonl', '/api/v1/pair/D%3A%5Capps/a.ts']) {
			const { events } = await traced(route);
			expect(byOperation(events, 'api.request')?.target).toBe(route);
			expect(byOperation(events, 'api.response')?.target).toBe(route);
		}
		const failing = new Elysia().use(dataMovementTracePlugin).get('/api/v1/fail/:value', () => {
			throw new Error('synthetic failure');
		});
		const response = await failing.handle(
			new Request('http://localhost/api/v1/fail/.aidd', {
				headers: { 'X-AIDD-Trace-Enabled': '1' },
			}),
		);
		const header = response.headers.get('X-AIDD-Data-Trace') ?? '';
		const { events } = JSON.parse(header) as { events: TraceEvent[] };
		expect(byOperation(events, 'api.error')?.target).toBe('/api/v1/fail/.aidd');
	});

	// Morticia #70706, Roger #70709: the path stays percent-encoded, so `api_key=<value>` arrives as
	// `api_key%3D<value>`. The whole header is checked, summary.route included, and a benign
	// encoded segment beside it keeps its exact text and boundaries.
	test('a percent-encoded secret in the request path is redacted, and benign encoding is kept', async () => {
		const value = ['SYNTHETIC', 'ENCODED', 'VALUE', '0123'].join('');
		const secretSegment = encodeURIComponent(`api_key=${value}`);
		expect(secretSegment).toContain('%3D');
		const { events, header } = await traced(`/api/v1/pair/hello%20world/${secretSegment}`);
		expect(header).not.toContain(value);
		expect(header).not.toContain(secretSegment);
		// The rewritten segment stays encoded around the marker (Roger #70742).
		const target = '/api/v1/pair/hello%20world/api_key%3D[REDACTED]';
		expect(byOperation(events, 'api.request')?.target).toBe(target);
		expect(byOperation(events, 'api.response')?.target).toBe(target);
	});

	// Morticia #70727: a base64-style value with `/` and `+`, which the URL layer only carries
	// encoded (`%2F`, `%2B`), so it reaches the scrubber in that form and stays one segment.
	test('a secret with / and + in it is redacted whole from the encoded request path', async () => {
		const value = ['SYNTH', 'ETIC', 'BASE', '64', 'VALUE'].join('/').replace('BASE/', 'BASE+');
		const secretSegment = encodeURIComponent(`token=${value}`);
		expect(secretSegment).toContain('%2F');
		expect(secretSegment).toContain('%2B');
		const { events, header } = await traced(`/api/v1/pair/hello%20world/${secretSegment}`);
		for (const part of [value, secretSegment, encodeURIComponent(value), 'SYNTH']) {
			expect(header).not.toContain(part);
		}
		const target = '/api/v1/pair/hello%20world/token%3D[REDACTED]';
		expect(byOperation(events, 'api.request')?.target).toBe(target);
		expect(byOperation(events, 'api.response')?.target).toBe(target);
	});

	// Roger #70742: in a rewritten segment the surviving text is encoded again, so a decoded `?` or
	// `#` cannot become URL syntax and a non-ASCII character cannot break the header.
	test('a mixed segment keeps its benign text encoded around the redaction', async () => {
		const value = ['SYNTHETIC', 'MIXED', 'VALUE', '0123'].join('');
		const benign = 'résumé?a=1#frag ';
		const secretSegment = encodeURIComponent(`${benign}api_key=${value}`);
		const { events, header } = await traced(`/api/v1/pair/hello%20world/${secretSegment}`);
		expect(header).not.toContain(value);
		expect(/^[\x20-\x7e]*$/.test(header)).toBe(true);
		const target = `/api/v1/pair/hello%20world/${encodeURIComponent(`${benign}api_key=`)}[REDACTED]`;
		expect(byOperation(events, 'api.request')?.target).toBe(target);
		expect(byOperation(events, 'api.response')?.target).toBe(target);
	});

	test('recorded URLs, basenames, .aidd paths and sources keep their shape and lose the secret', async () => {
		const { events, header } = await traced('/api/v1/probe/harmless', () => {
			recordDataMovement({
				category: 'request',
				operation: 'probe.url',
				target: `https://provider.example/v1/${sentinel}/models`,
			});
			recordDataMovement({
				category: 'request',
				operation: 'probe.telegram',
				target: `https://api.telegram.org/bot${botToken}/sendMessage`,
			});
			recordDataMovement({
				category: 'file',
				operation: 'probe.basename',
				target: `D:\\work\\exports\\${sentinel}.json`,
			});
			recordDataMovement({
				category: 'metadata',
				operation: 'probe.aidd',
				target: `D:\\applications\\demo\\.aidd\\reports\\${sentinel}.md`,
			});
			recordDataMovement({
				category: 'event',
				operation: 'probe.source',
				source: `https://provider.example/hooks/${sentinel}`,
				target: 'D:\\applications\\demo\\package.json',
			});
		});
		expect(header).not.toContain(sentinel);
		expect(header).not.toContain(botToken);
		expect(byOperation(events, 'api.request')?.target).toBe('/api/v1/probe/harmless');
		expect(byOperation(events, 'probe.url')?.target).toBe('/v1/[REDACTED]/models');
		// The host-dependent rule: scrubbed before the URL branch drops the host.
		expect(byOperation(events, 'probe.telegram')?.target).toBe('/bot[REDACTED]/sendMessage');
		expect(byOperation(events, 'probe.basename')?.target).toBe('[REDACTED].json');
		expect(byOperation(events, 'probe.aidd')?.target).toBe('.aidd/reports/[REDACTED].md');
		expect(byOperation(events, 'probe.source')?.source).toBe('/hooks/[REDACTED]');
		expect(byOperation(events, 'probe.source')?.target).toBe('package.json');
	});
});
