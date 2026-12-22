import { parseArgs as parseNodeArgs } from 'node:util';

import { isRestartId, type RestartRequester } from '../../../backend/src/restartSignal.ts';

export interface StartWebOptions {
	foreground: boolean;
	/** The backend that asked for this panel restart; only it is signalled (restart-handoff.ts). */
	restartFrom: null | RestartRequester;
	/** Wait for the listener on the release port to go, stopping nothing. */
	waitForRelease: boolean;
	waitForReleasePort: null | number;
}

type ParsedValues = Partial<Record<string, boolean | string>>;

function parseReleasePort(values: ParsedValues): null | number {
	const raw = values['wait-for-release-port'];
	if (typeof raw !== 'string') return null;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error('--wait-for-release-port must be an integer between 1 and 65535');
	}
	return port;
}

/** `--restart-handoff <id> --restart-from-pid <pid> [--restart-from-start-id <id>]`, or none. */
function parseRestartFrom(values: ParsedValues): null | RestartRequester {
	const id = values['restart-handoff'];
	const pid = values['restart-from-pid'];
	const startId = values['restart-from-start-id'];
	if (id === undefined && pid === undefined && startId === undefined) return null;
	if (typeof id !== 'string' || id.length === 0 || typeof pid !== 'string') {
		throw new Error('--restart-handoff needs its id and --restart-from-pid');
	}
	// The id becomes part of a file name in logs/, and the backend only ever issues UUIDs.
	if (!isRestartId(id)) throw new Error('--restart-handoff must be a UUID');
	const requesterPid = Number(pid);
	if (!Number.isInteger(requesterPid) || requesterPid < 1) {
		throw new Error('--restart-from-pid must be a process id');
	}
	return { id, pid: requesterPid, startId: typeof startId === 'string' ? startId : null };
}

export function parseStartWebArgs(argv: string[]): StartWebOptions {
	const { values } = parseNodeArgs({
		args: argv,
		options: {
			foreground: { type: 'boolean' },
			'restart-from-pid': { type: 'string' },
			'restart-from-start-id': { type: 'string' },
			'restart-handoff': { type: 'string' },
			'wait-for-release': { type: 'boolean' },
			'wait-for-release-port': { type: 'string' },
		},
		strict: true,
	});

	return {
		foreground: values.foreground === true,
		restartFrom: parseRestartFrom(values),
		waitForRelease: values['wait-for-release'] === true,
		waitForReleasePort: parseReleasePort(values),
	};
}

export function resolveReleasePort(options: StartWebOptions, targetPort: number): number {
	return options.waitForReleasePort ?? targetPort;
}
