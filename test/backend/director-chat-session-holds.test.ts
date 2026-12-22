import type { DirectorCycleInput } from 'aidd-shared';
import type { RunLauncher } from 'aidd-shared/contracts/launcher';
import type { ResolvedConfig, ResolvedWebConfig } from 'aidd-shared/config';

import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { DirectAiRunner } from '../../backend/src/services/directAiService.ts';
import type { DirectorChatService } from '../../backend/src/services/director/chatService.ts';

import { wrapWebDatabase } from '../../backend/src/db/client.ts';
import { migrateWebDatabase } from '../../backend/src/db/migrate.ts';
import { chatSessionHolds } from '../../backend/src/services/director/chatSessionHolds.ts';
import { runCycleInBackground } from '../../backend/src/services/director/cycleChatNotify.ts';
import { DirectorService } from '../../backend/src/services/directorService.ts';
import { ProjectService } from '../../backend/src/services/projectService.ts';
import { pruneDirectorHistory } from '../../backend/src/services/retention/directorHistory.ts';
import { RunService } from '../../backend/src/services/runService.ts';
import { TelemetryService } from '../../backend/src/services/telemetryService.ts';
import { WebSocketHub } from '../../backend/src/webSocketHub.ts';
import { testTempDir } from '../_helpers/temp.ts';
import { writeFakeCliEntrypoint } from './_helpers/heartbeat-stub.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';
import { unusedJournalPath } from './_helpers/telemetry-journal.ts';
import { TEST_LAUNCHER } from './_helpers/launcher.ts';

const DAY = 24 * 60 * 60 * 1_000;
const OUTPUT = {
	fleetSummary: {
		byRisk: { HIGH: 0, LOW: 0, MEDIUM: 0 },
		byType: {},
		crossProjectPatterns: [],
		totalSuggestions: 0,
	},
	suggestions: [],
};
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
	for (let turn = 0; turn < 500; turn += 1) {
		if (await check()) return;
		await Bun.sleep(5);
	}
	throw new Error(`timed out waiting for ${what}`);
}

// A DirectorService whose cycles finish through the Direct AI path once the test opens `gate`.
async function harness() {
	const workspace = await testTempDir('aidd-chat-holds-');
	const rootDir = await testTempDir('aidd-chat-holds-root-');
	await writeFakeCliEntrypoint(rootDir, 'console.log("unused");\n');
	const dataDir = join(workspace, 'data');
	const web = {
		allowRemote: false,
		allowedOrigins: [],
		allowedRoots: [workspace],
		autoChainLimit: 3,
		autoChainRuns: false,
		dataDir,
		hostname: '127.0.0.1',
		ignoredFolders: ['.git', 'node_modules'],
		maxConcurrentRuns: 2,
		maxConcurrentRunsPerProject: 2,
		port: 3212,
		showSpernakitProject: false,
		spernakitFleetManifest: null,
		spernakitInitScript: null,
		spernakitTemplateRef: null,
		spernakitTemplateRepo: 'NomadicDaddy/spernakit',
		templates: [],
		traceDataMovement: true,
		useWorktrees: false,
	} as ResolvedWebConfig;
	const config = {
		cli: 'native',
		directAi: {
			enabled: true,
			surfaces: {
				directorChat: false,
				directorCycle: true,
				projectAdvisor: false,
				runSummaries: false,
			},
			timeoutSeconds: 45,
		},
		dirtyTreeThreshold: 50,
		idleNudgeTimeoutSeconds: 600,
		idleTimeoutSeconds: 900,
		maxConsecutiveTimeoutRetries: 2,
		maxIterations: null,
		noClean: false,
		noWorkBackoffMs: 30_000,
		preflightDoctor: false,
		quitOnAbort: 0,
		rateLimitBackoffSeconds: 300,
		rateLimitBufferSeconds: 60,
		reasoningEffort: 'low',
		timeoutSeconds: 3600,
		web,
	} as unknown as { web: ResolvedWebConfig } & ResolvedConfig;
	const sqlite = new Database(':memory:');
	sqlite.run('PRAGMA foreign_keys = ON;');
	migrateWebDatabase(sqlite);
	const { commands, db } = wrapWebDatabase(sqlite);
	const hub = new WebSocketHub();
	const projectService = new ProjectService(web);
	const runService = new RunService(
		config,
		db,
		commands,
		hub,
		projectService,
		rootDir,
		new TelemetryService({ commands, db, journalPath: unusedJournalPath() }),
	);
	let open: () => void = () => undefined;
	const gate = new Promise<void>((resolve) => (open = resolve));
	let asked = 0;
	const direct = {
		completeJson: async () => {
			asked += 1;
			await gate;
			return OUTPUT;
		},
		completeText: async () => 'Direct reply.',
		isSurfaceEnabled: () => true,
		resolveClientConfig: () => null,
		resolveSurfaceMeta: () => ({ model: 'm', provider: 'p', reasoningEffort: 'low' }),
		updateConfig: () => undefined,
	} as unknown as DirectAiRunner;
	const service = new DirectorService(
		config,
		db,
		commands,
		hub,
		projectService,
		runService,
		() => {
			throw new Error('backend should not launch');
		},
		direct,
	);
	const internals = service as unknown as {
		chatService: DirectorChatService;
		cycleService: {
			startCycle(
				launcher: RunLauncher,
				input: DirectorCycleInput,
			): Promise<{ cycleId: string }>;
		};
	};
	cleanups.push(async () => {
		runService.markDisposed();
		sqlite.close();
		await removeTempTree(workspace);
		await removeTempTree(rootDir);
	});
	const idleSession = async (): Promise<string> => {
		const session = await service.createChatSession();
		sqlite
			.query('UPDATE director_chat_sessions SET updated_at = ? WHERE id = ?')
			.run(Date.now() - 400 * DAY, session.id);
		return session.id;
	};
	const exists = (id: string) =>
		sqlite.query('SELECT id FROM director_chat_sessions WHERE id = ?').get(id) !== null;
	const notices = (id: string) =>
		sqlite
			.query(
				"SELECT content FROM director_chat_messages WHERE session_id = ? AND role = 'system'",
			)
			.all(id).length;
	const sweep = (at: number) => pruneDirectorHistory(db, dataDir, at);
	return {
		asked: () => asked,
		dataDir,
		exists,
		idleSession,
		internals,
		notices,
		open,
		service,
		sqlite,
		sweep,
	};
}

describe('Director chat sessions held against the retention sweep', () => {
	test('a foreground cycle holds its session until its notice', async () => {
		const h = await harness();
		const id = await h.idleSession();
		const running = h.service.runCycle(TEST_LAUNCHER, { sessionId: id });
		await until(() => h.asked() > 0, 'the cycle to reach Direct AI');
		expect((await h.sweep(Date.now())).chatSessions).toBe(0);
		h.open();
		await running;
		expect(h.notices(id)).toBe(1);
		expect((await h.sweep(Date.now() + 400 * DAY)).chatSessions).toBe(1);
	});

	test('a cycle started from a turn keeps the session after the turn ends', async () => {
		const h = await harness();
		const id = await h.idleSession();
		const turn = chatSessionHolds.hold(id);
		await h.internals.cycleService.startCycle(TEST_LAUNCHER, { sessionId: id });
		await until(() => h.asked() > 0, 'the cycle to reach Direct AI');
		turn?.();
		expect((await h.sweep(Date.now())).chatSessions).toBe(0);
		expect(h.exists(id)).toBe(true);
		h.open();
		await until(() => h.notices(id) === 1, 'the cycle notice');
		await until(
			async () => (await h.sweep(Date.now() + 400 * DAY)).chatSessions === 1,
			'the release',
		);
	});

	test('a chat turn holds its session across the profile wait', async () => {
		const h = await harness();
		const id = await h.idleSession();
		const chat = h.internals.chatService as unknown as {
			profileService: { ensureDefaultProfile: () => Promise<unknown> };
		};
		const real = chat.profileService.ensureDefaultProfile.bind(chat.profileService);
		let reached = false;
		let resume: () => void = () => undefined;
		const paused = new Promise<void>((resolve) => (resume = resolve));
		chat.profileService.ensureDefaultProfile = async () => {
			reached = true;
			await paused;
			return real();
		};
		const sending = h.service.sendChatMessage(id, { content: 'hello' }, TEST_LAUNCHER);
		await until(() => reached, 'the turn to reach the profile');
		expect((await h.sweep(Date.now())).chatSessions).toBe(0);
		resume();
		await sending;
		expect(h.exists(id)).toBe(true);
	});

	test('a claimed session refuses a turn as not found, and a cycle runs without it', async () => {
		const h = await harness();
		const id = await h.idleSession();
		expect(chatSessionHolds.claimForPrune([id])).toEqual([id]);
		try {
			await expect(
				h.service.sendChatMessage(id, { content: 'hello' }, TEST_LAUNCHER),
			).rejects.toThrow('not found');
			h.open();
			await h.service.runCycle(TEST_LAUNCHER, { sessionId: id });
			expect(h.notices(id)).toBe(0);
		} finally {
			chatSessionHolds.releasePrune([id]);
		}
	});

	test('a cycle refused at admission releases its hold, whether busy or failing', async () => {
		const h = await harness();
		const id = await h.idleSession();
		// A file where the director folder belongs makes beginCycle's mkdir reject.
		await mkdir(h.dataDir, { recursive: true });
		await writeFile(join(h.dataDir, 'director'), 'not a folder');
		await expect(
			h.internals.cycleService.startCycle(TEST_LAUNCHER, { sessionId: id }),
		).rejects.toThrow();
		expect(chatSessionHolds.claimForPrune([id])).toEqual([id]);
		chatSessionHolds.releasePrune([id]);
		await unlink(join(h.dataDir, 'director'));
		h.sqlite
			.query(
				"INSERT INTO director_cycles (id, status, started_at) VALUES ('busy', 'running', ?)",
			)
			.run(Date.now());
		await expect(
			h.internals.cycleService.startCycle(TEST_LAUNCHER, { sessionId: id }),
		).rejects.toThrow('already running');
		expect(chatSessionHolds.claimForPrune([id])).toEqual([id]);
		chatSessionHolds.releasePrune([id]);
	});

	test('a background failure releases the hold only after its failure notice', async () => {
		const events: string[] = [];
		const chatService = {
			insertChatMessage: async () => void events.push('notice'),
			touchChatSession: async () => void events.push('touch'),
		} as unknown as DirectorChatService;
		runCycleInBackground(
			async () => {
				throw new Error('cycle failed');
			},
			chatService,
			'cycle_1',
			'session_1',
			() => void events.push('release'),
		);
		await until(() => events.includes('release'), 'the release');
		expect(events).toEqual(['notice', 'touch', 'release']);
	});
});
