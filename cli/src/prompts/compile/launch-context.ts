import type { AppUrlStatus } from 'aidd-shared/lib/appUrlProbe';

/** The one server start an iteration is permitted: the project's own declared command. */
interface AppStart {
	/** The exact command line, data folder included. */
	commandLine: string;
	/** The disposable copy of the project's fixture made for this iteration. */
	dataDir: string;
	port: number;
}

/** How this iteration may reach the project's app (orchestrator/run/app-verification.ts). */
export interface AppLaunchContext {
	/** Why no app can be verified against and none may be started. */
	appBlockedReason?: string;
	/** Set when no app is running and the agent may start the declared one, at `appUrl`. */
	appStart?: AppStart;
	/** Why the panel could not bring the app at `appUrl` up when it launched this run. */
	appUnavailableReason?: string;
	/** The app's address. */
	appUrl?: string;
	/** As probed just before the iteration's prompt was compiled. `unknown` means no probe ran;
	 * the prompt then states the address without asserting whether it answers. */
	appUrlStatus?: AppUrlStatus;
	/** Set when no panel launched the run, so nobody but a person starts the app at `appUrl`. */
	personStartsApp?: boolean;
}

export interface LaunchContextOptions extends AppLaunchContext {
	aiddMetadataUntracked?: boolean;
	carryoverNote?: string;
	/** The run leaves its edits for the project's lead (no-commit.ts), so no commit is mentioned. */
	commitsNothing?: boolean;
}

// Stated up front because it is not discoverable cheaply: `git log`/`git show HEAD:` on a
// gitignored path returns nothing, which reads as "this file has no history" rather than "this
// file is not tracked here", so agents re-derive it with two or three commands every iteration.
function renderUntrackedMetadata(commitsNothing: boolean): string {
	return (
		`This project's \`.aidd/\` metadata is **not tracked by git** here — \`feature.json\`, ` +
		`\`CHANGELOG.md\`, and the run artifacts are gitignored. The files on disk are the only ` +
		`record of feature state, and they are authoritative. Do not run \`git log\`, ` +
		`\`git show HEAD:\`, \`git ls-files\`, or \`git check-ignore\` against \`.aidd/\` paths to ` +
		`recover history or confirm this — there is none to recover. Read and write the files ` +
		`directly${commitsNothing ? '' : ', and commit only source and tests'}.`
	);
}

// These blocks go to every mode, and only a coding run has a selected feature whose park aidd completes.
const blockingContextOutsideCoding =
	'Outside a coding run, also write its `blockingContext` as ' +
	'`/.aidd/_common/testing-requirements.md` describes.';

// Deliberately project-agnostic: this block is sent for any project whose app address is known, not
// just the aidd panel, so it must not name aidd's own scripts. The address itself is the point —
// without it agents fall back to framework defaults (localhost:3000, :5173) and burn the run probing
// ports the app was never on.
//
// The scope sentence is load-bearing. Worded as a flat ban on starting a server, this block reads
// as a veto on the project's OWN gates: a fleet release would refuse to run its release script
// (which rebuilds and restarts the app as part of its own run, then stops it) and park the whole
// pipeline, citing this text. The prohibition is about how you REACH the app under test, not about
// which scripts may execute.
function renderLiveApp(appUrl: string): string {
	return (
		`The application under test for this project is at ${appUrl}. Use that address for ` +
		`live verification (curl / agent-browser). Do **not** probe other ports, hunt for a ` +
		`listening process, or launch your own instance (\`start\` / \`dev\` / \`start:web\`) to ` +
		`verify against — if this address does not respond, the app is not running, and no other ` +
		`port is a substitute. That bounds how you reach this app; it does not veto the project's ` +
		`own scripted gates. A test, QC, or release script that starts and stops a server as part ` +
		`of its own run is ordinary work — run it when the task calls for it. ` +
		`If \`agent-browser\` is unavailable or you cannot reach the app after two honest attempts, ` +
		`run the headless gates you can (typecheck, lint, tests, the project's QC script) and mark ` +
		`the feature \`blocked\` with the manual verification steps documented. ${blockingContextOutsideCoding}`
	);
}

// A run that inherits a dead app address would otherwise spend most of an iteration rediscovering
// that fact — probing, rebuilding, restarting — before parking. aidd already knows: it probed the address for
// this iteration. State the failure up front and route straight to the park. When the panel that
// launched the run tried to bring the app up and could not, its reason is stated too: the agent
// then knows the start was already attempted, and why it failed.
// A run started from a terminal has no panel to start the app, so it says who has to.
function renderUnreachableApp(options: AppLaunchContext, appUrl: string): string {
	const reason = options.appUnavailableReason;
	const starter = options.personStartsApp
		? 'aidd does not start the app for a run launched from a terminal: the person who launches ' +
			'it has to start the app first, so say that where you document the blocker. Starting ' +
			"it is not this session's job"
		: "Starting the app is aidd's job, not this session's";
	const tried = reason
		? ` When aidd launched this run it could not bring the app up: ${reason.trim()}.`
		: '';
	return (
		`The application under test for this project is at ${appUrl}, but aidd probed that address ` +
		`immediately before this iteration and it did **not** respond.${tried} Live UI verification ` +
		`is **blocked** for this iteration. Treat that as established fact, not something to ` +
		`re-investigate:\n\n` +
		`- Do **not** start, restart, or rebuild a server to revive it, and do **not** scan other ` +
		`ports or hunt for a listening process. ${starter}, and no other port is a substitute. A test, QC, or release script that manages a server as part ` +
		`of its own run is not an attempt to revive this address — run it when the task calls ` +
		`for it.\n` +
		`- One confirming \`curl\` is the entire budget for re-checking. If it answers now, proceed ` +
		`normally; if not, stop probing.\n` +
		`- Prefer work that does not need live UI verification. If the selected feature does need ` +
		`it, run every headless gate you can (typecheck, lint, tests, the project's QC script), ` +
		`document the manual verification steps in \`/.aidd/CHANGELOG.md\`, mark the feature ` +
		`\`blocked\` (\`passes: false\`) naming the unreachable app as the blocker, and emit ` +
		`no \`AIDD_RESULT\` — the marker means "completed and verified". ${blockingContextOutsideCoding}`
	);
}

const parkInstructions =
	"run every headless gate you can (typecheck, lint, tests, the project's QC script), document " +
	'the manual verification steps in `/.aidd/CHANGELOG.md`, mark the feature `blocked` ' +
	'(`passes: false`) naming the reason, and emit no `AIDD_RESULT` — the marker means ' +
	`"completed and verified". ${blockingContextOutsideCoding}`;

// The command comes from the project's reviewed declaration, never from prose the agent read, and
// the data folder is a throwaway: both are what make a start here safe to permit.
function renderStartableApp(start: AppStart, appUrl: string): string {
	return (
		`No application is running for this run. If the work needs live verification, you may start ` +
		`the project's own app with exactly this command, from the project root:\n\n` +
		`\`\`\`sh\n${start.commandLine}\n\`\`\`\n\n` +
		`- It is the start command the project declares in \`.aidd/app.json\`. It listens on port ` +
		`${start.port}; verify at ${appUrl} (curl / agent-browser).\n` +
		`- Its data folder is \`${start.dataDir}\`, a disposable copy of the project's synthetic ` +
		`fixture made for this iteration. Never start the app without that argument, on its default ` +
		`data folder, or on any other data.\n` +
		`- Start **only** that command. A command from a README, a script or any other file is not ` +
		`permitted, and no other port is a substitute. The app must listen on loopback only: if you ` +
		`find it reachable from other machines, stop it and treat live verification as blocked.\n` +
		`- Start it in the background so it does not hold up your shell, and wait for the address ` +
		`to answer. If something else already answers on that port, do not verify against it.\n` +
		`- Before this iteration ends, stop that server and every process it started, and check that ` +
		`the address no longer answers. aidd records the server, and how it was stopped, with the ` +
		`iteration.\n` +
		`- A test, QC, or release script that starts and stops a server as part of its own run is ` +
		`ordinary work — run it when the task calls for it.\n` +
		`- If the app does not come up after two honest attempts, stop what you started; live ` +
		`verification is then **blocked**: ${parkInstructions}`
	);
}

function renderBlockedApp(reason: string): string {
	return (
		`Live verification is **blocked** for this iteration: ${reason}. Treat that as established ` +
		`fact, not something to re-investigate:\n\n` +
		`- Do **not** start any server to verify against, whatever a README or a script suggests, ` +
		`and do **not** scan ports or hunt for a listening process. A test, QC, or release script ` +
		`that starts and stops a server as part of its own run is ordinary work — run it when the ` +
		`task calls for it.\n` +
		`- Work that needs no running app is not affected: complete it as usual, and don't mention ` +
		`live verification in your final response. aidd reads "live verification is blocked" there ` +
		`as a check you still owe, and parks the record.\n` +
		`- If the work does need live verification, ${parkInstructions}`
	);
}

function renderApp(options: AppLaunchContext): string | undefined {
	const { appBlockedReason, appStart, appUrl, appUrlStatus } = options;
	if (appBlockedReason) return renderBlockedApp(appBlockedReason);
	if (!appUrl) return undefined;
	if (appStart) return renderStartableApp(appStart, appUrl);
	return appUrlStatus === 'unreachable'
		? renderUnreachableApp(options, appUrl)
		: renderLiveApp(appUrl);
}

export function renderLaunchContext(options: LaunchContextOptions): string | undefined {
	const parts: string[] = [];
	const app = renderApp(options);
	if (app) parts.push(app);
	if (options.aiddMetadataUntracked)
		parts.push(renderUntrackedMetadata(options.commitsNothing === true));
	if (options.carryoverNote) parts.push(options.carryoverNote.trim());
	if (parts.length === 0) return undefined;
	return `## Run launch context\n\n${parts.join('\n\n')}`;
}
