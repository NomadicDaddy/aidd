import { parseArgs as parseNodeArgs } from 'node:util';

export interface StartWebOptions {
	foreground: boolean;
	waitForRelease: boolean;
	waitForReleasePort: null | number;
}

export function parseStartWebArgs(argv: string[]): StartWebOptions {
	const { values } = parseNodeArgs({
		args: argv,
		options: {
			foreground: { type: 'boolean' },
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

	return {
		foreground: values.foreground === true,
		waitForRelease: values['wait-for-release'] === true,
		waitForReleasePort: releasePort,
	};
}

export function resolveReleasePort(options: StartWebOptions, targetPort: number): number {
	return options.waitForReleasePort ?? targetPort;
}
