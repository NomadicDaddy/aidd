import { describe, expect, test } from 'bun:test';

import type {
	AppLaunchRecord,
	LaunchInstance,
} from '../../backend/src/services/appLauncher/shared.ts';

import { EXT_APP_UNAVAILABLE_ENV, EXT_APP_URL_ENV } from 'aidd-shared/metadata/active-runs';

import { TargetAppLease } from '../../backend/src/services/appLauncher/targetAppLease.ts';
import { AppWatchdog } from '../../backend/src/services/appLauncher/watchdog.ts';
import { holdSessionApp } from '../../backend/src/services/pipeline/sessionApp.ts';
import { buildDetachedRunSpawnPlan } from '../../backend/src/services/run/detachedSpawnPlan.ts';
import { renderLaunchContext } from '../../cli/src/prompts/compile/launch-context.ts';

// remediation-20261113-unlaunched-target-app-parks-ui-verification: a managed run against another
// project was handed the configured address and told the app "was launched outside your session",
// so whenever the app happened to be down every record needing live UI verification parked.

const projectPath = 'D:/applications/example-app';
const rootDir = 'D:/applications/aidd';
const appUrl = 'http://localhost:3330';

interface FakeOptions {
	/** Whether the address answers once the launcher has the app running. */
	answersWhenRunning?: boolean;
	failStart?: string;
	running?: boolean;
}

/** One project's app: the launcher's record of it, and whether its address answers. */
function fakeApp(options: FakeOptions = {}) {
	const state = {
		live: options.running === true,
		pid: options.running ? 100 : (null as null | number),
		startedAt: options.running ? 1 : (null as null | number),
		starts: 0,
		status: (options.running ? 'running' : 'stopped') as AppLaunchRecord['status'],
		stops: 0,
	};
	const record = (): AppLaunchRecord => ({
		command: 'bun run dev',
		pid: state.pid,
		projectId: 'example',
		projectPath,
		startedAt: state.startedAt,
		status: state.status,
		stoppedAt: null,
	});
	const launcher = {
		async getStatus(): Promise<AppLaunchRecord> {
			return record();
		},
		async start(): Promise<AppLaunchRecord> {
			// Like the launcher, a second start of a running app is refused (its 409).
			if (state.status === 'running') throw new Error('App is already running for project');
			state.starts++;
			await Bun.sleep(5);
			if (options.failStart) throw new Error(options.failStart);
			state.status = 'running';
			state.pid = 200 + state.starts;
			state.startedAt = 1000 + state.starts;
			state.live = options.answersWhenRunning !== false;
			return record();
		},
		// Like the launcher, stops only the running instance named: a replacement is left
		// running, and a crashed row is left as it is.
		async stop(_projectId: string, expected: LaunchInstance): Promise<AppLaunchRecord> {
			await Bun.sleep(5);
			const named = state.pid === expected.pid && state.startedAt === expected.startedAt;
			if (state.status !== 'running' || !named) return record();
			state.stops++;
			state.status = 'stopped';
			state.live = false;
			return record();
		},
	};
	const finished = new Set<string>();
	const lease = new TargetAppLease({
		isRunFinished: async (runId) => finished.has(runId),
		launcher,
		probe: async () => (state.live ? 'live' : 'unreachable'),
		readyPollMs: 1,
		readyTimeoutMs: 20,
		resolveAppUrl: async () => appUrl,
		rootDir,
	});
	return { finished, launcher, lease, record, state };
}

describe('TargetAppLease', () => {
	test('starts a down app for a run, and stops it when the run ends', async () => {
		const { finished, lease, state } = fakeApp();
		expect(await lease.holdForRun(projectPath, appUrl, 'run-1')).toEqual({});
		expect(state.starts).toBe(1);
		expect(state.live).toBe(true);

		await lease.reap();
		expect(state.stops).toBe(0);
		finished.add('run-1');
		await lease.reap();
		expect(state.stops).toBe(1);
		lease.dispose();
	});

	test('reuses an app that was already running and leaves it running', async () => {
		const { finished, lease, state } = fakeApp({ running: true });
		expect(await lease.holdForRun(projectPath, appUrl, 'run-1')).toEqual({});
		finished.add('run-1');
		await lease.reap();
		expect(state.starts).toBe(0);
		expect(state.stops).toBe(0);
		expect(state.status).toBe('running');
		lease.dispose();
	});

	test('a cancelled run gives its hold back like a finished one', async () => {
		const { finished, lease, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-cancelled');
		// Whatever drove the row terminal (cancel, kill, reconcile), the reap sees it.
		finished.add('run-cancelled');
		await lease.reap();
		expect(state.stops).toBe(1);
		lease.dispose();
	});

	test('two runs that find the app down at once start it once, and it stops after the last', async () => {
		const { finished, lease, state } = fakeApp();
		const grants = await Promise.all([
			lease.holdForRun(projectPath, appUrl, 'run-a'),
			lease.holdForRun(projectPath, appUrl, 'run-b'),
		]);
		expect(grants).toEqual([{}, {}]);
		expect(state.starts).toBe(1);
		finished.add('run-a');
		await lease.reap();
		expect(state.stops).toBe(0);
		finished.add('run-b');
		await lease.reap();
		expect(state.stops).toBe(1);
		lease.dispose();
	});

	test('never stops an app the operator restarted while aidd held it', async () => {
		const { finished, lease, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-1');
		// The operator stops it and starts it again: a different instance, which is theirs.
		state.pid = 999;
		state.startedAt = 5000;
		finished.add('run-1');
		await lease.reap();
		expect(state.stops).toBe(0);
		expect(state.status).toBe('running');
		lease.dispose();
	});

	test('an operator stop ends ownership: a later run starts and owns a fresh instance', async () => {
		const { finished, lease, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-1');
		state.status = 'stopped';
		state.live = false;
		await lease.holdForRun(projectPath, appUrl, 'run-2');
		expect(state.starts).toBe(2);
		finished.add('run-1');
		finished.add('run-2');
		await lease.reap();
		expect(state.stops).toBe(1);
		expect(state.status).toBe('stopped');
		lease.dispose();
	});

	test("a watchdog restart of aidd's crashed app stays aidd's to stop", async () => {
		const { finished, launcher, lease, record, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-1');
		state.status = 'crashed';
		await lease.restartCrashed(projectPath, record(), () => launcher.start());
		expect(state.starts).toBe(2);
		finished.add('run-1');
		await lease.reap();
		expect(state.stops).toBe(1);
		lease.dispose();
	});

	test('a session that ends while a watchdog restart is in flight still has it stopped', async () => {
		const { launcher, lease, record, state } = fakeApp();
		const release = await holdSessionApp(
			{ appWatchdog: undefined, targetAppLease: lease },
			projectPath,
			'session-1',
		);
		state.status = 'crashed';
		const crashed = record();
		// The last holder goes just before the watchdog's restart: the keyed stop finds only the
		// crashed row and does nothing, and the restart that follows is stopped.
		await release();
		expect(state.stops).toBe(0);
		await lease.restartCrashed(projectPath, crashed, () => launcher.start());
		expect(state.starts).toBe(2);
		expect(state.stops).toBe(1);
		expect(record().status).toBe('stopped');
		lease.dispose();
	});

	for (const restartFirst of [true, false]) {
		const order = restartFirst ? 'after the restart starts' : 'before the restart';
		test(`a step run acquiring ${order} leaves the restart aidd's, stopped at the end`, async () => {
			const { finished, launcher, lease, record, state } = fakeApp();
			const release = await holdSessionApp(
				{ appWatchdog: undefined, targetAppLease: lease },
				projectPath,
				'session-1',
			);
			// The real watchdog, wired as the panel wires it.
			const watchdog = new AppWatchdog({
				intervalMs: 60_000,
				launcher,
				restartThrough: (path, crashed, start) =>
					lease.restartCrashed(path, crashed, start),
			});
			await watchdog.watch(projectPath);
			state.status = 'crashed';
			state.live = false;
			let acquired: Promise<unknown>;
			if (restartFirst) {
				const ticked = watchdog.tick();
				await Bun.sleep(1);
				acquired = lease.holdForRun(projectPath, appUrl, 'step-1');
				await ticked;
			} else {
				acquired = lease.holdForRun(projectPath, appUrl, 'step-1');
				await watchdog.tick();
			}
			expect(await acquired).toEqual({});
			expect(record().status).toBe('running');
			expect(state.starts).toBe(2);
			finished.add('step-1');
			await lease.reap();
			expect(state.stops).toBe(0);
			watchdog.unwatch(projectPath);
			await release();
			expect(state.stops).toBe(1);
			expect(state.live).toBe(false);
			lease.dispose();
		});
	}

	test("a watchdog restart of the operator's crashed replacement stays theirs", async () => {
		const { finished, launcher, lease, record, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-1');
		state.pid = 999;
		state.startedAt = 5000;
		state.status = 'crashed';
		await lease.restartCrashed(projectPath, record(), () => launcher.start());
		expect(state.starts).toBe(2);
		finished.add('run-1');
		await lease.reap();
		expect(state.stops).toBe(0);
		expect(record().status).toBe('running');
		lease.dispose();
	});

	test('a new run racing the last release never inherits an app being stopped', async () => {
		const { finished, lease, state } = fakeApp();
		await lease.holdForRun(projectPath, appUrl, 'run-1');
		finished.add('run-1');
		const [, grant] = await Promise.all([
			lease.reap(),
			lease.holdForRun(projectPath, appUrl, 'run-2'),
		]);
		expect(grant).toEqual({});
		expect(state.status).toBe('running');
		expect(state.live).toBe(true);
		finished.add('run-2');
		await lease.reap();
		expect(state.status).toBe('stopped');
		lease.dispose();
	});

	test('a pipeline session keeps the app up between its step runs', async () => {
		const { finished, lease, state } = fakeApp();
		const release = await holdSessionApp(
			{ appWatchdog: undefined, targetAppLease: lease },
			projectPath,
			'session-1',
		);
		await lease.holdForRun(projectPath, appUrl, 'step-1');
		finished.add('step-1');
		await lease.reap();
		await lease.holdForRun(projectPath, appUrl, 'step-2');
		finished.add('step-2');
		await lease.reap();
		expect(state.starts).toBe(1);
		expect(state.stops).toBe(0);
		await release();
		expect(state.stops).toBe(1);
		lease.dispose();
	});

	test('leaves the aidd checkout alone: its app is the panel itself', async () => {
		const { lease, state } = fakeApp();
		expect(await lease.holdForSession(rootDir, 'session-dogfood')).toEqual({});
		expect(state.starts).toBe(0);
		lease.dispose();
	});

	test('a project with no launcher command reports why, and the prompt carries it', async () => {
		const { lease, state } = fakeApp({ failStart: 'Project is missing required dev script' });
		const grant = await lease.holdForRun(projectPath, appUrl, 'run-1');
		expect(grant.unavailableReason).toBe(
			'aidd could not start it: Project is missing required dev script',
		);
		expect(state.stops).toBe(0);

		const prompt =
			renderLaunchContext({
				appUnavailableReason: grant.unavailableReason ?? '',
				appUrl,
				appUrlStatus: 'unreachable',
			}) ?? '';
		expect(prompt).toContain(
			'When aidd launched this run it could not bring the app up: aidd could not start it: Project is missing required dev script.',
		);
		expect(prompt).not.toContain('launched outside your session');
		lease.dispose();
	});

	test('an app the launcher shows running whose address does not answer is named as such', async () => {
		const { lease, state } = fakeApp({ running: true });
		state.live = false;
		const grant = await lease.holdForRun(projectPath, appUrl, 'run-1');
		expect(grant.unavailableReason).toBe(
			`the launcher shows it running, but ${appUrl} does not answer`,
		);
		expect(state.starts).toBe(0);
		lease.dispose();
	});

	test('a started app that never answers is reported, and still stopped at the end', async () => {
		const { finished, lease, state } = fakeApp({ answersWhenRunning: false });
		const grant = await lease.holdForRun(projectPath, appUrl, 'run-1');
		expect(grant.unavailableReason).toBe(
			`aidd started it (bun run dev), but ${appUrl} did not answer within 0s`,
		);
		finished.add('run-1');
		await lease.reap();
		expect(state.stops).toBe(1);
		lease.dispose();
	});
});

describe('the unreachable-app launch context', () => {
	test('no longer says the app was launched outside the session, with or without a reason', () => {
		const bare = renderLaunchContext({ appUrl, appUrlStatus: 'unreachable' }) ?? '';
		expect(bare).toContain(`at ${appUrl}, but aidd probed that address`);
		expect(bare).toContain("Starting the app is aidd's job, not this session's");
		expect(bare).not.toContain('launched outside your session');
		expect(bare).not.toContain('could not bring the app up');
	});

	test('the live address keeps telling the agent not to start its own instance', () => {
		const live = renderLaunchContext({ appUrl, appUrlStatus: 'live' }) ?? '';
		expect(live).toContain('launch your own instance');
		expect(live).not.toContain('could not bring the app up');
	});
});

describe('the handoff to the run', () => {
	const base = {
		args: ['bun', 'cli/src/index.ts', '--project-dir', projectPath],
		initiator: 'operator' as const,
		launcherPrefix: ['bun', 'cli/src/index.ts'],
		logPath: `${rootDir}/data/run-logs/run_demo.log`,
		payloadPath: null,
		platform: 'linux' as const,
		rootDir,
		runId: 'run_demo',
		source: 'web' as const,
	};

	test('passes the reason beside the address when the app could not be brought up', () => {
		const plan = buildDetachedRunSpawnPlan({
			...base,
			appUnavailableReason: 'aidd could not start it: launch refused',
			appUrl,
		});
		expect(plan.options.env[EXT_APP_URL_ENV]).toBe(appUrl);
		expect(plan.options.env[EXT_APP_UNAVAILABLE_ENV]).toBe(
			'aidd could not start it: launch refused',
		);
	});

	test('passes no reason when the app answered', () => {
		const plan = buildDetachedRunSpawnPlan({ ...base, appUrl });
		expect(plan.options.env[EXT_APP_URL_ENV]).toBe(appUrl);
		expect(plan.options.env[EXT_APP_UNAVAILABLE_ENV]).toBeUndefined();
	});
});
