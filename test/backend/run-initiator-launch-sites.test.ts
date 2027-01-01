import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { stripComments } from '../_helpers/source-scan.ts';

const BACKEND_SRC = resolve(import.meta.dir, '../../backend/src');

/**
 * The initiator is only trustworthy if it is decided where the launch happens. The launch input
 * types make the field required, so the compiler already stops a launch path from omitting it — what
 * the compiler cannot catch is a site that names the wrong value, or a new launch path that copies a
 * neighbouring line without anybody deciding. This inventory pins the answer at each site so either
 * change has to be made deliberately, and the completeness check below fails on a site nobody added
 * here.
 *
 * The net is drawn around sessions as well as runs. A scheduled recipe, skill, or audit reaches a
 * run through a pipeline session, and for a while the session end of that chain re-derived the
 * answer from `source` — which cannot tell a Run now apart from the timer firing, and so filed a
 * person's work as aidd's. Item 3 of `.aidd/features/run-trigger-provenance/feature.json` asks for
 * the value to be set at every launch site rather than derived downstream; a fence watching only
 * `launchRun` could not see the half of the chain where that went wrong.
 */
const DECIDES: { expects: string; file: string; why: string }[] = [
	{
		expects: "initiator: 'operator'",
		file: 'routes/audits.ts',
		why: 'the audits page Run button; the request body never says who pressed it',
	},
	{
		expects: "initiator: 'operator', launcher",
		file: 'routes/projectLaunchers.ts',
		why: 'project create, import, implementation and a retried init: a person at the panel, under the launcher the route parsed',
	},
	{
		expects: "initiator: 'operator'",
		file: 'services/pipeline/sessionSendBack.ts',
		why: 'a person pressed Send back on the page of held work',
	},
	{
		expects: "initiator: 'operator'",
		file: 'routes/recipes.ts',
		why: 'the recipe Launch button',
	},
	{
		expects: "initiator: 'operator'",
		file: 'services/project/intakeLaunch.ts',
		why: 'the project-intake recipe after a create, an import or a retried init: all operator-driven',
	},
	{
		expects: "initiator: 'operator'",
		file: 'routes/runs.ts',
		why: 'the web Launch button AND every MCP launch_run, which proxies to this one route',
	},
	{
		expects: "initiator: 'operator'",
		file: 'routes/skills.ts',
		why: 'the skill Run button',
	},
	{
		expects: "{ ...provenance, source: 'director' }",
		file: 'services/director/cycleExecutor.ts',
		why: 'threaded from the cycle entry point with its launcher: Run Cycle is operator, the sweep is automatic',
	},
	{
		expects: "initiator: 'operator'",
		file: 'services/maturity/runNext.ts',
		why: 'an audit or skill invoked from the maturity panel; the dispatch names it, the route forwards',
	},
	{
		expects: "initiator: 'operator', launcher",
		file: 'services/director/chatLaunchTools.ts',
		why: 'the chat agent is a proxy for a person who asked a moment ago, under the launcher of their message',
	},
	{
		expects: "{ initiator: 'operator', launcher }",
		file: 'services/directorService.ts',
		why: 'a person pressing Launch on a suggestion',
	},
	{
		expects: 'launcher: derivedLauncher(`director-cycle:${cycleId}`)',
		file: 'services/directorService.ts',
		why: 'an auto-launched suggestion names the cycle that chose it as its launcher',
	},
	{
		expects: 'asRunInitiator(input.session.initiator) ??',
		file: 'services/pipeline/launchService.ts',
		why: 'records the launcher answer on the session, and owns the only fallback there is: a session written before the column existed',
	},
	{
		expects: "trigger === 'manual' ? 'operator' : 'automatic'",
		file: 'services/scheduled/dispatch.ts',
		why: 'the one derivation the trigger permits, so every launch records Run now consistently',
	},
];

/**
 * Files that touch a launch but deliberately do not answer the question. A launch path is allowed to
 * forward somebody else's answer; what it is not allowed to do is quietly supply one of its own,
 * which is what the assertion below actually checks. Listing them is what makes "Director chat is
 * operator", "MCP is operator", and "a scheduled occurrence's runs are the occurrence's" checkable
 * facts rather than literals scattered where nobody looks.
 */
const DELEGATES: { file: string; why: string }[] = [
	{
		file: 'routes/projectMaturity.ts',
		why: 'hands the dispatch its launchers (audit service, pipeline service) and forwards the input it is given, choosing nothing',
	},
	{
		file: 'services/audit/launchAuditsImpl.ts',
		why: 'stamps `input.initiator` rather than deriving from `source`, which cannot see a Run now',
	},
	{
		file: 'services/auditService.ts',
		why: 'forwards the whole options object it was handed, choosing nothing',
	},
	{
		file: 'services/director/chatAgentTools/dispatch.ts',
		why: 'the chat tool calls the context method; the wiring names the initiator',
	},
	{
		file: 'services/director/chatAgentTools/types.ts',
		why: 'declares that context method and no initiator, so a tool cannot invent one',
	},
	{
		file: 'services/director/suggestionService.ts',
		why: 'takes the provenance its caller decided (the Launch button, the chat tool, or the auto-launcher) and has no default to fall back on',
	},
	{
		file: 'services/directiveLaunchService.ts',
		why: 'the one place a directive becomes a run; it stamps the caller answer, so the Directive button stays operator and a scheduled occurrence keeps the trigger it derived',
	},
	{
		file: 'services/pipeline/autoFixRunner.ts',
		why: 'an auto-fix inherits the session it is fixing, read from the execution context',
	},
	{
		file: 'services/pipeline/managedStepHandler.ts',
		why: 'a managed step inherits the session it belongs to, read from the execution context',
	},
	{
		file: 'services/pipelineService.ts',
		why: 'the facade; it hands the input on untouched',
	},
	{
		file: 'services/project/create.ts',
		why: 'calls the launcher the route injected, already carrying the route answer',
	},
	{
		file: 'services/project/implementation.ts',
		why: 'calls the launcher the route injected, already carrying the route answer',
	},
	{
		file: 'services/runService.ts',
		why: 'the continuation seam threads the caller provenance through rather than choosing one',
	},
	{
		file: 'services/run/launch.ts',
		why: 'the launcher itself; its options type makes the field required for every caller',
	},
	{
		file: 'services/skillLaunchService.ts',
		why: 'wraps a skill as a recipe launch and passes the caller answer straight through',
	},
];

function backendSourceFiles(dir: string = BACKEND_SRC): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...backendSourceFiles(full));
		else if (entry.name.endsWith('.ts')) found.push(full);
	}
	return found;
}

// Sessions as well as runs: a scheduled recipe, skill, or audit becomes runs only after a session
// has already had to answer the question, so the session launchers belong inside the fence too. A
// directive is the one target that reaches a run without a session, so its launcher is named here
// too rather than being visible only through the `launchRun` call inside it.
const LAUNCH_CALLS =
	/launchRun\(|launchRecipe\(|launchSkill\(|launchAudits\(|launchAuditsForPaths\(|launchDirective\(/;

/** Every backend file that calls or declares a run or session launch. */
function filesTouchingLaunches(): string[] {
	const hits: string[] = [];
	for (const file of backendSourceFiles()) {
		if (LAUNCH_CALLS.test(readFileSync(file, 'utf8'))) {
			hits.push(relative(BACKEND_SRC, file).replaceAll('\\', '/'));
		}
	}
	return hits.sort();
}

describe('run initiator launch sites', () => {
	test('every launch path either names an initiator or provably forwards one', () => {
		// A new launch path shows up here as a failure rather than as a run whose provenance is a
		// guess, which is the outcome the whole feature exists to prevent.
		const inventory = [...DECIDES.map((site) => site.file), ...DELEGATES.map((s) => s.file)];
		expect(filesTouchingLaunches()).toEqual([...new Set(inventory)].sort());

		for (const site of DECIDES) {
			expect(readFileSync(join(BACKEND_SRC, site.file), 'utf8')).toContain(site.expects);
		}
	});

	test('no delegate quietly chooses', () => {
		// Forwarding is safe; naming a value is a second answer nobody decided to give, and a
		// literal is exactly what a line copied from a neighbouring launch site looks like. Its
		// absence is therefore the property worth pinning, and it needs no bookkeeping about which
		// file answers for which.
		for (const site of DELEGATES) {
			const source = stripComments(readFileSync(join(BACKEND_SRC, site.file), 'utf8'));
			expect(source).not.toContain("initiator: 'operator'");
			expect(source).not.toContain("initiator: 'automatic'");
		}
	});

	test('the launcher makes the field required, so nothing above it can stay silent', () => {
		// The terminus of every chain above. If this stops being required, every delegate becomes
		// free to omit the field and the compiler stops asking on their behalf.
		const launcher = readFileSync(join(BACKEND_SRC, 'services/run/launch.ts'), 'utf8');
		expect(launcher).toContain('initiator: RunInitiator;');
		expect(launcher).toContain('launcher: RunLauncher;');
	});
});

// A route handler that starts work: a run, a session, a cycle, a chat turn that may launch, or a
// project whose creation launches its intake.
const ROUTE_LAUNCHES =
	/\.(launchRun|launchRecipe|launchSkill|launchAudits|launchDirective|runNow|runCycle|sendChatMessage|launchSuggestion|createProject|importProjects|startImplementation|continueRun)\(|launchTrackedRun\(|dispatchMaturityRunNext\(/;
const PARSES_LAUNCHER = /requireCallerLauncher\(|projectLaunchers\(context/;

/** Each POST handler in the route files, with its path, read from comment-free source. */
function postHandlers(): { body: string; route: string }[] {
	const handlers: { body: string; route: string }[] = [];
	for (const file of backendSourceFiles(join(BACKEND_SRC, 'routes'))) {
		const chunks = stripComments(readFileSync(file, 'utf8')).split(
			/\.(?=(?:get|post|put|patch|delete)\()/,
		);
		for (const chunk of chunks.slice(1)) {
			const match = /^post\(\s*'([^']*)'/.exec(chunk);
			if (match)
				handlers.push({ body: chunk, route: `${relative(BACKEND_SRC, file)} ${match[1]}` });
		}
	}
	return handlers;
}

describe('run launcher at the launch routes', () => {
	test('every route that launches work parses the caller\u2019s launcher', () => {
		const launching = postHandlers().filter((handler) => ROUTE_LAUNCHES.test(handler.body));
		// The fifteen the record names. A sixteenth shows up here before it ships without one.
		expect(launching).toHaveLength(15);
		const silent = launching.filter((handler) => !PARSES_LAUNCHER.test(handler.body));
		expect(silent.map((handler) => handler.route)).toEqual([]);
	});

	test('aidd derives a launcher only where it started the work itself', () => {
		const derived: [string, string][] = [
			['services/scheduled/runtime.ts', 'derivedLauncher(`schedule:${task.id}`)'],
			['services/run/continuation.ts', 'derivedLauncher(`chain:${runId}`)'],
			['services/directorService.ts', 'derivedLauncher(`director-cycle:${cycleId}`)'],
			[
				'services/pipeline/launchTarget.ts',
				'derivedLauncher(`pipeline-session:${session.id}`)',
			],
		];
		const found = backendSourceFiles()
			.filter((file) =>
				stripComments(readFileSync(file, 'utf8')).includes('derivedLauncher('),
			)
			.map((file) => relative(BACKEND_SRC, file).replaceAll('\\', '/'))
			.sort();
		expect(found).toEqual(derived.map(([file]) => file).sort());
		for (const [file, call] of derived) {
			expect(readFileSync(join(BACKEND_SRC, file), 'utf8')).toContain(call);
		}
	});
});
