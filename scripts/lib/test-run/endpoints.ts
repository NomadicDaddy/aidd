/**
 * OS-held endpoints for the test-run lock
 * (remediation-20261217-test-run-lock-rewrite-race-clears-live-fixtures).
 *
 * Each process of a test run listens on an endpoint of its own, named for the checkout's key, the
 * run's token and its pid. The OS frees an endpoint when its process dies, however it dies, so
 * whether a run or one of its processes is alive is read from the OS's list of endpoints, never
 * from a file, a pid probe or a start time. A pid inside an endpoint name proves something only
 * because the listing shows the name. A listing that fails or has an unexpected shape is "held".
 *
 * - Windows: named pipes, listed by reading `\\.\pipe\`.
 * - Linux: abstract sockets, listed from the `@` entries of `/proc/net/unix`. An abstract socket
 *   belongs to a network namespace, so a container and the host running over one checkout do not
 *   exclude each other.
 * - macOS has no abstract namespace: endpoints are socket files in one directory, which survive a
 *   crash. A uniquely named member, holder or phase file whose connect is refused counts as gone,
 *   because those names never recur. The lock's own file stays fail-closed: a leftover stops the
 *   run, naming the file to delete.
 */
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type EndpointPlatform = 'linux' | 'mac' | 'windows';

export interface Endpoint {
	/** Stops listening and resolves once the OS has released the name. */
	close(): Promise<void>;
	readonly name: string;
}

export type EndpointListing =
	| { readonly kind: 'held'; readonly reason: string }
	| { readonly kind: 'listed'; readonly names: ReadonlySet<string> };

export const ENDPOINT_PREFIX = 'aidd-test-run-';
const WINDOWS_PIPE_DIR = '\\\\.\\pipe\\';

export function currentEndpointPlatform(): EndpointPlatform {
	if (process.platform === 'win32') return 'windows';
	if (process.platform === 'darwin') return 'mac';
	return 'linux';
}

/** The directory macOS endpoint files live in. */
export function macEndpointDir(): string {
	return join(tmpdir(), 'aidd-test-run-endpoints');
}

export function endpointAddress(name: string, platform: EndpointPlatform): string {
	if (platform === 'windows') return `${WINDOWS_PIPE_DIR}${name}`;
	if (platform === 'linux') return `\0${name}`;
	return join(macEndpointDir(), name);
}

/**
 * Listens on `name`, or returns 'in-use' when a live process already holds it. The endpoint never
 * keeps its process alive (it is unref'd), and it lives exactly as long as the process unless
 * closed.
 */
export async function listenEndpoint(
	name: string,
	platform: EndpointPlatform = currentEndpointPlatform(),
): Promise<'in-use' | Endpoint> {
	if (platform === 'mac') mkdirSync(macEndpointDir(), { recursive: true });
	const server = createServer((socket) => socket.destroy());
	const outcome = await new Promise<'in-use' | 'listening'>((resolve, reject) => {
		server.once('error', (err: NodeJS.ErrnoException) => {
			if (err.code === 'EADDRINUSE') resolve('in-use');
			else reject(err);
		});
		server.listen(endpointAddress(name, platform), () => resolve('listening'));
	});
	if (outcome === 'in-use') return 'in-use';
	server.unref();
	return {
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
		name,
	};
}

/** True when something accepts a connection on `name`. Used only on macOS. */
export function endpointAnswers(name: string, platform: EndpointPlatform): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect(endpointAddress(name, platform));
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('error', () => resolve(false));
	});
}

/**
 * The aidd test-run endpoints the OS shows right now. Anything unexpected is 'held', never an
 * empty listing, so a reader that cannot see clearly never treats a run as gone.
 */
export async function listEndpoints(
	platform: EndpointPlatform = currentEndpointPlatform(),
): Promise<EndpointListing> {
	try {
		if (platform === 'windows') return listed(readdirSync(WINDOWS_PIPE_DIR));
		if (platform === 'linux') return listLinux(readFileSync('/proc/net/unix', 'utf8'));
		return await listMac();
	} catch (err) {
		return { kind: 'held', reason: `endpoint listing failed: ${describeError(err)}` };
	}
}

function listed(names: readonly string[]): EndpointListing {
	return { kind: 'listed', names: new Set(names.filter((n) => n.startsWith(ENDPOINT_PREFIX))) };
}

/** Parses `/proc/net/unix`; the path column of an abstract socket starts with `@`. */
export function listLinux(text: string): EndpointListing {
	const lines = text.split('\n').filter((line) => line.trim() !== '');
	if (lines.length === 0 || !lines[0]!.startsWith('Num')) {
		return { kind: 'held', reason: '/proc/net/unix has an unexpected header' };
	}
	const names: string[] = [];
	for (const line of lines.slice(1)) {
		const columns = line.trim().split(/\s+/);
		if (columns.length < 7) return { kind: 'held', reason: '/proc/net/unix has a short line' };
		const path = columns.length > 7 ? columns.slice(7).join(' ') : '';
		if (path.startsWith('@')) names.push(path.slice(1));
	}
	return listed(names);
}

async function listMac(): Promise<EndpointListing> {
	let files: string[];
	try {
		files = readdirSync(macEndpointDir());
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return listed([]);
		throw err;
	}
	return listed(await macLiveNames(files, (name) => endpointAnswers(name, 'mac')));
}

/**
 * The macOS endpoint files that count as live: every file that answers, plus any file that does not
 * answer but whose name can recur (the lock's own), which stays held until a person deletes it.
 */
export async function macLiveNames(
	files: readonly string[],
	answers: (name: string) => Promise<boolean>,
): Promise<string[]> {
	const live: string[] = [];
	for (const name of files.filter((n) => n.startsWith(ENDPOINT_PREFIX))) {
		if (!isUniqueEndpointName(name) || (await answers(name))) live.push(name);
	}
	return live;
}

/** Holder, member and phase names carry a token and never recur; the lock name does. */
function isUniqueEndpointName(name: string): boolean {
	return /-[tmp]-[0-9a-f]+-/.test(name);
}

function describeError(err: unknown): string {
	if (err instanceof Error) return err.message;
	return String(err);
}
