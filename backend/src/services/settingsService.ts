import {
	applyEnvSecrets,
	type PartialAiddConfig,
	readConfig,
	resolveMergedConfig,
} from 'aidd-shared/config';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { WebConfigSettingsDto } from '../types.ts';
import type {
	SettingsUpdateResult,
	WebConfigSettingsInput,
	WebRuntimeConfig,
} from './settings/types.ts';

import { recordDataMovement } from './dataMovementTrace.ts';
import { buildUpdatedConfig } from './settings/configUpdate.ts';
import { buildSettingsDto } from './settings/dtoShaping.ts';

export type {
	SettingsUpdateResult,
	WebConfigSettingsInput,
	WebRuntimeConfig,
} from './settings/types.ts';

/**
 * Narrows an existing config directory and file to owner-only before secrets are written into
 * them: mkdir's and writeFile's modes apply only when they create the path, so an older or
 * hand-made 0755 directory or 0644 config would otherwise keep its access. POSIX only; Windows
 * ignores the mode. A missing file is left to writeFile's 0600 creation mode, and any other
 * failure propagates, so the save stops before a credential reaches a file it could not narrow.
 * The directory is always aidd's own: start.ts passes getUserConfigPath(), `~/.aidd/config.json`,
 * with no override. A symlinked config is followed, as writeFile already follows it: the link's
 * target holds the secrets, so it is the target that is narrowed (Morticia #70578).
 * @param dir The config directory.
 * @param file The config file.
 */
async function tightenExisting(dir: string, file: string): Promise<void> {
	if (process.platform === 'win32') return;
	await chmod(dir, 0o700);
	try {
		await chmod(file, 0o600);
	} catch (err) {
		const missing =
			typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT';
		if (!missing) throw err;
	}
}

export class SettingsService {
	private config: WebRuntimeConfig;
	private readonly configPath: string;

	constructor(config: WebRuntimeConfig, configPath: string) {
		this.config = config;
		this.configPath = configPath;
	}

	getCurrentResolvedConfig(): WebRuntimeConfig {
		return this.config;
	}

	private getConfigBaseDir(): string {
		return resolve(this.config.web.dataDir, '..');
	}

	async getConfig(): Promise<WebConfigSettingsDto> {
		// Overlay the environment so a credential supplied by AIDD_WEB_AUTH_TOKEN or
		// AIDD_TELEGRAM_BOT_TOKEN reports as configured. The write path below deliberately
		// reads the raw file instead, so a save never copies an environment secret into it.
		return await this.toDto(applyEnvSecrets(await readConfig(this.configPath)));
	}

	async updateConfig(input: WebConfigSettingsInput): Promise<SettingsUpdateResult> {
		const existing = await readConfig(this.configPath);
		const next = buildUpdatedConfig(input, existing, this.config);
		// Create the parent dir with 0700 (owner-only): it holds config.json with plaintext
		// provider API keys, web.authToken, and the Telegram botToken. Without an explicit
		// mode the directory lands at the umask default (~0755), leaving it world-traversable
		// and world-listable on POSIX (mode is ignored on Windows). Mirrors the 0600 file mode.
		await mkdir(dirname(this.configPath), { mode: 0o700, recursive: true });
		await tightenExisting(dirname(this.configPath), this.configPath);
		// Write with 0600 (owner-read-write only): the config file holds plaintext provider
		// API keys, web.authToken, and the Telegram botToken. Without an explicit mode the
		// file lands at the process umask default (~0644), leaking secrets to group/other.
		await writeFile(this.configPath, `${JSON.stringify(next, null, '\t')}\n`, {
			mode: 0o600,
		});
		recordDataMovement({
			category: 'metadata',
			operation: 'settings.config.write',
			status: 'success',
			summary: {
				applicationRoots: input.applicationRoots.length,
				ignoredFolders: input.ignoredFolders.length,
			},
			target: this.configPath,
		});
		// Overlay only after the file is written, so the environment's credentials shape the
		// running config without ever being persisted into it. Without this a save would drop an
		// environment-supplied `web.authToken` out of the live config -- and with `allowRemote`
		// on, `resolveMergedConfig` would reject the save outright for a missing token.
		const withEnvSecrets = applyEnvSecrets(next);
		const resolved = resolveMergedConfig(withEnvSecrets, {
			applicationsRoot: withEnvSecrets.applicationsRoot,
			baseDir: this.getConfigBaseDir(),
		});
		this.config = {
			...resolved,
			web: {
				...resolved.web,
				allowedOrigins: this.config.web.allowedOrigins,
				allowRemote: this.config.web.allowRemote,
				dataDir: this.config.web.dataDir,
				hostname: this.config.web.hostname,
				port: this.config.web.port,
			},
		};
		this.config.web.spernakitInitScript = resolved.web.spernakitInitScript;
		return {
			config: await this.toDto(withEnvSecrets),
			resolvedConfig: this.config,
		};
	}

	private async toDto(config: PartialAiddConfig): Promise<WebConfigSettingsDto> {
		return buildSettingsDto(config, {
			configBaseDir: this.getConfigBaseDir(),
			configPath: this.configPath,
			current: this.config,
		});
	}
}
