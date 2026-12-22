import { parseArgs as parseNodeArgs } from 'node:util';

export interface StartWebOptions {
	foreground: boolean;
	/** The panel restart's id: stop only the backend that issued it (restart-handoff.ts). */
	restartHandoff: null | string;
	/** Wait for the listener on the release port to go, stopping nothing. */
	waitForRelease: boolean;
	waitForReleasePort: null | number;
}

export function parseStartWebArgs(argv: string[]): StartWebOptions {
	const { values } = parseNodeArgs({
		args: argv,
		options: {
			foreground: { type: 'boolean' },
			'restart-handoff': { type: 'string' },
			'wait-for-release': { type: 'boolean' },
			'wait-for-release-port': { type: 'string' },
		},
		strict: true,
	});

	const releasePort =
		typeof values['wait-for-release-port'] === 'string'
			? Number(values['wait-for-release-port'])
			: null;
	if (
		releasePort !== null &&
		(!Number.isInteger(releasePort) || releasePort < 1 || releasePort > 65535)
	) {
		throw new Error('--wait-for-release-port must be an integer between 1 and 65535');
	}

	const handoff = values['restart-handoff'];
	if (handoff !== undefined && handoff.length === 0) {
		throw new Error('--restart-handoff needs the id the restarting panel gave it');
	}

	return {
		foreground: values.foreground === true,
		restartHandoff: handoff ?? null,
		waitForRelease: values['wait-for-release'] === true,
		waitForReleasePort: releasePort,
	};
}

export function resolveReleasePort(options: StartWebOptions, targetPort: number): number {
	return options.waitForReleasePort ?? targetPort;
}
