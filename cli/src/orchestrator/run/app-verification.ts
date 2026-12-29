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
import { bashToolPattern, commandFromArgs } from 'aidd-shared/orchestrator/details/tool-args';

import type { AppLaunchContext } from '../../prompts/compile/launch-context.ts';

import { copyFixture, removeAppData } from './app-data-copy.ts';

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
	stopResult: 'still running' | 'stopped by aidd' | 'stopped by the agent';
}

/** The start an iteration is permitted. */
interface Offer {
	dataDir: string;
	declaration: AppDeclaration;
}

interface AppVerifierOptions {
	mode: AiddMode;
	/** The project whose metadata declares the app: the canonical one, not a run's worktree. */
	projectDir: string;
	/** The checkout the run works in, whose committed fixture is copied. */
	repoDir: string;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The shell command that started the offered app: it names this copy and the declared command. */
function startCommand(events: readonly AgentEvent[], offer: Offer): null | string {
	const copyId = offer.dataDir.slice(offer.dataDir.lastIndexOf('/') + 1);
	const parts = [copyId, ...offer.declaration.command];
	for (const event of events) {
		if (event.type !== 'tool_call' || !bashToolPattern.test(event.tool)) continue;
		const command = commandFromArgs(event.args);
		if (command !== undefined && parts.every((part) => command.includes(part))) return command;
	}
	return null;
}

/**
 * Decides, before each iteration, how its agent may reach the project's app: reuse the one that
 * answers, start the declared command on a copy of the declared fixture, or not at all. Afterwards
 * it says what became of a server the agent started.
 */
export class AppVerifier {
	/** The server this iteration's agent started; undefined when it started none. */
	server: undefined | VerificationServer;
	private answeredAtEnd = false;
	/** An earlier iteration's server still answered when that iteration ended. */
	private leftRunning = false;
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
		this.server = undefined;
		this.offer = undefined;
		this.answeredAtEnd = false;
		const { projectDir } = this.options;
		const handedUrl = process.env[EXT_APP_URL_ENV];
		const read = await readAppDeclaration(projectDir);
		if (read.kind === 'declared') {
			const appUrl = declaredAppUrl(read.declaration);
			if (handedUrl === undefined || handedUrl === appUrl) {
				return await this.declaredApp(read.declaration, appUrl);
			}
		}
		const appUrl = handedUrl ?? (await projectAppUrl(projectDir));
		if (appUrl) return await this.knownApp(appUrl);
		return this.noAddress(read.kind === 'invalid' ? read.problem : undefined);
	}

	/** Neither a known address nor a usable declaration; `problem` is what an invalid one gets wrong. */
	private noAddress(problem: string | undefined): AppLaunchContext {
		if (!verifyingModes.has(this.options.mode)) return {};
		return {
			appBlockedReason:
				problem === undefined
					? "aidd has no address for this project's app, and the project does not declare how to start it in `.aidd/app.json`"
					: `the project's app declaration, \`.aidd/app.json\`, is not valid: ${problem}`,
		};
	}

	private async knownApp(appUrl: string): Promise<AppLaunchContext> {
		const appUnavailableReason = process.env[EXT_APP_UNAVAILABLE_ENV];
		return {
			appUrl,
			appUrlStatus: await probeAppUrl(appUrl),
			...(appUnavailableReason ? { appUnavailableReason } : {}),
		};
	}

	private async declaredApp(
		declaration: AppDeclaration,
		appUrl: string,
	): Promise<AppLaunchContext> {
		const known = await this.knownApp(appUrl);
		if (known.appUrlStatus === 'live') {
			if (!this.leftRunning) return known;
			return {
				appBlockedReason: `a server an earlier iteration of this run started still answers at ${appUrl}, on data that iteration changed`,
			};
		}
		this.leftRunning = false;
		if (known.appUnavailableReason) return known;
		try {
			const dataDir = await copyFixture(this.options.repoDir, declaration);
			this.offer = { dataDir, declaration };
			const commandLine = declaredCommandLine(declaration, dataDir);
			return { appStart: { commandLine, dataDir, port: declaration.port }, appUrl };
		} catch (err) {
			return {
				appBlockedReason: `the project declares its app in \`.aidd/app.json\`, but no copy of its fixture could be made: ${errorText(err)}`,
			};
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
		const command = startCommand(events, offer);
		const answers = (await this.probeOffer(offer)) === 'live';
		this.leftRunning = answers;
		await removeAppData(offer.dataDir);
		if (command === null && !this.answeredAtEnd && !answers) return undefined;
		const { port } = offer.declaration;
		this.server = {
			address: declaredAppUrl(offer.declaration),
			command,
			dataDir: offer.dataDir,
			port,
			stopResult: this.stopResult(answers),
		};
		return `Verification server on port ${port}: ${this.server.stopResult} (${command ?? 'start command not seen'})`;
	}

	/** `answers`: whether the server still answers after aidd stopped what the agent left. */
	private stopResult(answers: boolean): VerificationServer['stopResult'] {
		if (answers) return 'still running';
		return this.answeredAtEnd ? 'stopped by aidd' : 'stopped by the agent';
	}

	private async probeOffer(offer: Offer): Promise<string> {
		return await probeAppUrl(declaredAppUrl(offer.declaration));
	}
}
