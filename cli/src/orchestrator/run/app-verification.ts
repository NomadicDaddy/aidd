import type { AgentEvent } from 'aidd-shared/backends/types';
import type { AiddMode } from 'aidd-shared/plan/types';

import { probeAppUrl } from 'aidd-shared/lib/appUrlProbe';
import { EXT_APP_UNAVAILABLE_ENV, EXT_APP_URL_ENV } from 'aidd-shared/metadata/active-runs';
import { projectAppUrl } from 'aidd-shared/metadata/app-address';
import {
	type AppDeclaration,
	declaredAppUrl,
	declaredCommandLine,
	readAppDeclaration,
} from 'aidd-shared/metadata/app-declaration';

import type { AppLaunchContext } from '../../prompts/compile/launch-context.ts';

import { AnswerWatch } from './answer-watch.ts';
import { copyFixture, removeAppData } from './app-data-copy.ts';
import { claimPort, type PortClaimant, portClaimedBy, releasePort } from './app-port-claim.ts';
import { commandText, isShellTool } from './commit-attribution.ts';

/** Modes whose work can owe a live check. The others hear only about an app they can reach. */
const verifyingModes: ReadonlySet<AiddMode> = new Set<AiddMode>([
	'coding',
	'todo',
	'triumvirate',
	'validate',
]);

/** The server an iteration's agent started to verify against, as its iteration record names it. */
export interface VerificationServer {
	address: string;
	/** The command as the agent ran it; null when only the answering port was seen. */
	command: null | string;
	dataDir: string;
	port: number;
	/** `never seen answering`: the command ran, but no server was ever there to check against. */
	stopResult:
		'never seen answering' | 'still running' | 'stopped by aidd' | 'stopped by the agent';
}

/** The start an iteration is permitted. */
interface Offer {
	dataDir: string;
	declaration: AppDeclaration;
	watch: AnswerWatch;
}

interface AppVerifierOptions {
	mode: AiddMode;
	/** The panel's address, when the project is aidd itself: its app is the panel. */
	panelUrl?: string;
	/** The project whose metadata declares the app: the canonical one, not a run's worktree. */
	projectDir: string;
	/** The checkout the run works in, whose committed fixture is copied. */
	repoDir: string;
	runId: string;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The shell command that started the offered app: it names this copy and the declared command. */
function startCommand(events: readonly AgentEvent[], offer: Offer): null | string {
	const copyId = offer.dataDir.slice(offer.dataDir.lastIndexOf('/') + 1);
	const parts = [copyId, ...offer.declaration.command];
	for (const event of events) {
		if (event.type !== 'tool_call' || !isShellTool(event.tool)) continue;
		const command = commandText(event.args);
		if (parts.every((part) => command.includes(part))) return command;
	}
	return null;
}

/**
 * Decides, before each iteration, how its agent may reach the project's app: reuse the one that
 * answers, start the declared command on a copy of the declared fixture, or not at all. Afterward
 * it says what became of a server the agent started.
 */
export class AppVerifier {
	/** The server this iteration's agent started; undefined when it started none. */
	server: undefined | VerificationServer;
	private answeredAtEnd = false;
	private offer: Offer | undefined;
	private readonly options: AppVerifierOptions;

	constructor(options: AppVerifierOptions) {
		this.options = options;
	}

	/**
	 * What the next iteration's prompt says about the app. Asked every iteration, since an app that
	 * was up at launch can be gone by the fifth.
	 * @returns The app part of the launch context; empty when there is nothing to say.
	 */
	async prepare(): Promise<AppLaunchContext> {
		this.reset();
		const { projectDir } = this.options;
		const handedUrl = process.env[EXT_APP_URL_ENV];
		const read = await readAppDeclaration(projectDir);
		if (read.kind === 'declared') {
			const appUrl = declaredAppUrl(read.declaration);
			if (handedUrl === undefined || handedUrl === appUrl) {
				return await this.declaredApp(read.declaration, appUrl);
			}
		}
		const appUrl = handedUrl ?? (await this.configuredUrl());
		if (appUrl) return await this.knownApp(appUrl);
		return this.noAddress(read.kind === 'invalid' ? read.problem : undefined);
	}

	private reset(): void {
		this.server = undefined;
		this.offer?.watch.stop();
		this.offer = undefined;
		this.answeredAtEnd = false;
	}

	/** The address aidd finds itself when the panel handed none over. */
	private async configuredUrl(): Promise<null | string> {
		return this.options.panelUrl ?? (await projectAppUrl(this.options.projectDir));
	}

	/** Neither a known address nor a usable declaration; `problem` is what an invalid one gets wrong. */
	private noAddress(problem: string | undefined): AppLaunchContext {
		return this.blocked(
			problem === undefined
				? "aidd has no address for this project's app, and the project does not declare how to start it in `.aidd/app.json`"
				: `the project's app declaration, \`.aidd/app.json\`, is not valid: ${problem}`,
		);
	}

	/** Said only to a run that can owe a live check. */
	private blocked(appBlockedReason: string): AppLaunchContext {
		return this.owesLiveChecks() ? { appBlockedReason } : {};
	}

	private owesLiveChecks(): boolean {
		return verifyingModes.has(this.options.mode);
	}

	private async knownApp(appUrl: string): Promise<AppLaunchContext> {
		const appUnavailableReason = process.env[EXT_APP_UNAVAILABLE_ENV];
		return {
			appUrl,
			appUrlStatus: await probeAppUrl(appUrl),
			...(appUnavailableReason ? { appUnavailableReason } : {}),
			// Only the panel starts a project's app, and it hands the address over when it does.
			...(process.env[EXT_APP_URL_ENV] === undefined ? { personStartsApp: true } : {}),
		};
	}

	private async declaredApp(
		declaration: AppDeclaration,
		appUrl: string,
	): Promise<AppLaunchContext> {
		const known = await this.knownApp(appUrl);
		const claimant = this.claimant(declaration);
		if (known.appUrlStatus === 'live') {
			const starter = await portClaimedBy(claimant);
			if (starter === undefined) return known;
			return this.blocked(
				`the server that answers at ${appUrl} is not the project's own app: ${starter} was permitted to start it for its own checks, on its own code and data. The address can be used again once that server is stopped`,
			);
		}
		if (known.appUnavailableReason) return known;
		// An offer holds the port, so a run that owes no live check must not take it from one that does.
		if (!this.owesLiveChecks()) return {};
		try {
			const dataDir = await this.prepareStart(declaration);
			this.offer = { dataDir, declaration, watch: new AnswerWatch(appUrl) };
			const commandLine = declaredCommandLine(declaration, dataDir);
			return { appStart: { commandLine, dataDir, port: declaration.port }, appUrl };
		} catch (err) {
			return this.blocked(
				`the project declares its app in \`.aidd/app.json\`, but it can't be started for this iteration: ${errorText(err)}`,
			);
		}
	}

	private claimant({ port }: AppDeclaration): PortClaimant {
		const { projectDir, runId } = this.options;
		return { port, projectDir, runId };
	}

	/** Claim the port and copy the fixture. The claim is given back when no copy could be made. */
	private async prepareStart(declaration: AppDeclaration): Promise<string> {
		await claimPort(this.claimant(declaration));
		try {
			return await copyFixture(this.options.repoDir, declaration);
		} catch (err) {
			await releasePort(this.claimant(declaration));
			throw err;
		}
	}

	/** Called once the backend has exited and before aidd stops the processes it left. */
	async beforeReap(): Promise<void> {
		if (!this.offer) return;
		if ((await this.probeOffer(this.offer)) === 'live') this.answeredAtEnd = true;
	}

	/**
	 * Settle the iteration once its processes are gone: name the server its agent started, if any,
	 * and remove the copy of the fixture.
	 * @param events What the agent did.
	 * @returns A line for the run log, or undefined when the agent started no server.
	 */
	async settle(events: readonly AgentEvent[]): Promise<string | undefined> {
		const { offer } = this;
		if (!offer) return undefined;
		this.offer = undefined;
		offer.watch.stop();
		const command = startCommand(events, offer);
		const answers = (await this.probeOffer(offer)) === 'live';
		if (!answers) await releasePort(this.claimant(offer.declaration));
		await removeAppData(offer.dataDir);
		if (command === null && !this.answeredAtEnd && !answers) return undefined;
		const { port } = offer.declaration;
		this.server = {
			address: declaredAppUrl(offer.declaration),
			command,
			dataDir: offer.dataDir,
			port,
			stopResult: this.stopResult(answers, offer.watch.answered),
		};
		return `Verification server on port ${port}: ${this.server.stopResult} (${command ?? 'start command not seen'})`;
	}

	/**
	 * @param answers Whether the server still answers after aidd stopped what the agent left.
	 * @param answered Whether it answered at all while the agent worked.
	 */
	private stopResult(answers: boolean, answered: boolean): VerificationServer['stopResult'] {
		if (answers) return 'still running';
		if (this.answeredAtEnd) return 'stopped by aidd';
		return answered ? 'stopped by the agent' : 'never seen answering';
	}

	private async probeOffer(offer: Offer): Promise<string> {
		return await probeAppUrl(declaredAppUrl(offer.declaration));
	}
}
