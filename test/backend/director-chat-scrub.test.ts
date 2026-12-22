import type { OpenAICompatibleClientConfig } from 'aidd-shared/agent/client';

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';

import type { DirectAiRunner } from '../../backend/src/services/directAiService.ts';
import type { ChatAgentToolContext } from '../../backend/src/services/director/chatAgentTools.ts';
import type { DirectorFleetSummaryService } from '../../backend/src/services/director/fleetSummaryService.ts';
import type {
	BackendFactory,
	DirectorConfigProvider,
} from '../../backend/src/services/director/types.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { directorChatMessages, directorChatSessions } from '../../backend/src/db/schema.ts';
import { DirectorChatAgent } from '../../backend/src/services/director/chatAgent.ts';
import { DirectorChatService } from '../../backend/src/services/director/chatService.ts';
import { maxChatMessageLength } from '../../backend/src/services/director/helpers.ts';
import { DirectorProfileService } from '../../backend/src/services/director/profileService.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

// audit-secret-handling-retention-1793522799-pipeline-shell-step-and-director-text-reaches-storage-
// and-later-prompts-unscrubb (Roger #70867): chat text is scrubbed before any length cap, so a
// secret straddling the cap leaves no fragment, and the kept action trail carries no secret while
// its ids survive. The sentinel is assembled at runtime and synthetic.
const sentinel = ['sk', 'SYNTHETICRETAINEDVALUE01234'].join('-');
// Twelve characters of the sentinel: too short for the `sk-` rule, so only a scrub of the whole
// text before the cut keeps it out.
const fragment = sentinel.slice(0, 12);
/** Text whose cut at the chat cap falls inside the sentinel, leaving exactly `fragment`. */
const straddling = (fill: string) =>
	`${fill.repeat(maxChatMessageLength - fragment.length - 1)} ${sentinel}`;

function message(content: string, toolCalls?: { arguments: string; name: string }[]) {
	const calls = toolCalls?.map((call, index) => ({ function: call, id: `call_${index}` }));
	return { choices: [{ message: { content, ...(calls ? { tool_calls: calls } : {}) } }] };
}

async function chatHarness(options: { replies?: unknown[]; textReply?: string }) {
	const dir = await testTempDir('aidd-chat-scrub-');
	const sqlite = new Database(':memory:');
	migrateWebDatabase(sqlite);
	const { db } = wrapWebDatabase(sqlite);
	const getConfig = (() => ({
		cli: 'native',
		web: { dataDir: dir },
	})) as unknown as DirectorConfigProvider;
	const replies = options.replies;
	let index = 0;
	const clientConfig: null | OpenAICompatibleClientConfig = replies
		? {
				baseUrl: 'https://provider.example/v1',
				fetch: async () => {
					const body = replies[Math.min(index++, replies.length - 1)];
					return new Response(JSON.stringify(body), {
						headers: { 'content-type': 'application/json' },
						status: 200,
					});
				},
				model: 'test-model',
				provider: 'test',
				stream: false,
			}
		: null;
	const directAi = {
		completeText: async () => options.textReply ?? null,
		isSurfaceEnabled: () => true,
		resolveClientConfig: () => clientConfig,
	} as unknown as DirectAiRunner;
	const toolContext = { getRun: async () => ({}) } as unknown as ChatAgentToolContext;
	const service = new DirectorChatService(
		db,
		getConfig,
		(() => {
			throw new Error('no CLI backend in this test');
		}) as BackendFactory,
		directAi,
		new DirectorProfileService(db, getConfig),
		{
			getFleetSummary: async () => ({ projects: [] }),
		} as unknown as DirectorFleetSummaryService,
		new DirectorChatAgent({ resolveClient: () => clientConfig, toolContext }),
	);
	const rows = async (sessionId: string) =>
		await db
			.select()
			.from(directorChatMessages)
			.where(eq(directorChatMessages.sessionId, sessionId))
			.orderBy(directorChatMessages.createdAt);
	const close = async () => {
		sqlite.close();
		await removeTempTree(dir);
	};
	return { close, db, rows, service };
}

describe('Director chat scrubbing before the length cap', () => {
	test('a secret straddling the cap in the message or a text-only reply leaves no fragment', async () => {
		const chat = await chatHarness({ textReply: straddling('b') });
		try {
			const session = await chat.service.createChatSession();
			await chat.service.sendChatMessage(
				session.id,
				{ content: straddling('a') },
				TEST_LAUNCHER,
			);
			const [user, assistant] = await chat.rows(session.id);
			for (const row of [user, assistant]) {
				expect(row?.content.length).toBeLessThanOrEqual(maxChatMessageLength);
				expect(row?.content).not.toContain(fragment);
			}
			expect(user?.content.startsWith('aaaa')).toBe(true);
			expect(assistant?.content.startsWith('bbbb')).toBe(true);
		} finally {
			await chat.close();
		}
	});

	test('an agentic reply over the cap and its action trail are kept with no secret', async () => {
		const chat = await chatHarness({
			replies: [
				message('', [
					{ arguments: JSON.stringify({ runId: 'run_keep_1' }), name: 'get_run' },
					// Not valid JSON, so the action's error and summary echo the raw arguments.
					{ arguments: `{"runId": "${sentinel}`, name: 'get_run' },
				]),
				message(straddling('c')),
			],
		});
		try {
			const session = await chat.service.createChatSession();
			const { assistant } = await chat.service.sendChatMessage(
				session.id,
				{ content: 'Check the run.' },
				TEST_LAUNCHER,
			);
			const stored = (await chat.rows(session.id))[1];
			expect(stored?.content).not.toContain(fragment);
			expect(stored?.content.startsWith('cccc')).toBe(true);
			expect(stored?.actions).not.toContain(fragment);
			expect(JSON.stringify(assistant.actions)).not.toContain(fragment);
			const actions = JSON.parse(stored?.actions ?? '[]') as Record<string, unknown>[];
			expect(actions).toHaveLength(2);
			expect(actions[0]).toMatchObject({
				runId: 'run_keep_1',
				summary: 'Read run run_keep_1',
			});
			expect(actions[1]?.status).toBe('error');
			expect(actions[1]?.error).toContain('[REDACTED]');
			expect(actions[1]?.summary).toContain('[REDACTED]');
		} finally {
			await chat.close();
		}
	});
	test('an explicit session title straddling its 120-character cap leaves no fragment', async () => {
		// A direct API caller may name the session (Morticia #70895).
		const chat = await chatHarness({});
		try {
			const title = `${'e'.repeat(120 - fragment.length - 1)} ${sentinel}`;
			const session = await chat.service.createChatSession(title);
			const stored = await chat.db
				.select()
				.from(directorChatSessions)
				.where(eq(directorChatSessions.id, session.id ?? ''));
			expect(stored[0]?.title).not.toContain(fragment);
			expect(stored[0]?.title.startsWith('eeee')).toBe(true);
		} finally {
			await chat.close();
		}
	});
});
