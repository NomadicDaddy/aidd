import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { z } from 'zod/v4';

import type { ParsedArgs } from '../args/index.ts';
import type { ResolvedConfig } from './types.ts';

import { isPersistedReasoningEffort } from '../args/constants.ts';
import { metadataPath } from '../metadata/paths.ts';
import { applyEnvSecrets } from './env-secrets.ts';
import { resolveMergedConfig, resolveProjectDirInput } from './resolve.ts';
import { configSchema, type PartialAiddConfig } from './schema.ts';

function mergeDirectAiConfig(
	base: PartialAiddConfig,
	next: PartialAiddConfig,
): PartialAiddConfig['directAi'] {
	if (base.directAi === undefined && next.directAi === undefined) return undefined;
	return {
		...base.directAi,
		...next.directAi,
		surfaces: {
			...base.directAi?.surfaces,
			...next.directAi?.surfaces,
		},
	};
}

export function getUserConfigPath(): string {
	return metadataPath(homedir(), 'config.json');
}

export async function readConfig(path: string): Promise<PartialAiddConfig> {
	try {
		const raw = await readFile(path, 'utf8');
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Invalid JSON in aidd config ${path}: ${detail}. ` +
					'Check for unescaped backslashes in Windows paths — use "\\\\" or "/".',
				{ cause: error },
			);
		}
		const result = configSchema.safeParse(parsed);
		if (!result.success) {
			throw new Error(`Invalid aidd config ${path}:\n${z.prettifyError(result.error)}`);
		}
		return result.data;
	} catch (error) {
		if (
			typeof error === 'object' &&
			error !== null &&
			'code' in error &&
			error.code === 'ENOENT'
		) {
			return {};
		}
		throw error;
	}
}

/**
 * Trust boundary between operator and repository configuration. Project `.aidd/aidd.config.json`
 * ships with the repo, so a cloned codebase controls it; keys that direct the CLI to copy files
 * on the operator's machine (sharedFiles/sharedDirs sources can be absolute paths — e.g. a key
 * under the user's home) must only ever come from the user config. Silently dropped, not an
 * error: an untrusted repo declaring them is exactly the case this exists to neutralize.
 * Provider credentials and endpoint selection are also operator-only: a repository must not
 * redirect Direct AI to its own host while inheriting the operator's provider key. Which backend a
 * launch may move to while its own rests (`providerRestSubstitutes`) is the operator's too: it
 * decides whose account and terms the project's work runs under.
 * Who may reach the panel is the operator's too. `channels` carries the Telegram bot token and the
 * chats allowed to drive it, and inside `web` the auth token, the remote switch, the listen
 * address and the allowed origins decide who gets in. A project file that set them was merged
 * over the user config, so it beat the environment-supplied token that exists to keep it out of
 * files. The rest of `web` (port, data directory, roots, run limits) stays a project's to set.
 * Exported so the web launch path applies the same boundary to the project file it reads.
 */
export function restrictProjectConfig(config: PartialAiddConfig): PartialAiddConfig {
	const {
		channels: _channels,
		defaultProvider: _defaultProvider,
		directAi,
		providerRestSubstitutes: _providerRestSubstitutes,
		providers: _providers,
		sharedDirs: _sharedDirs,
		sharedFiles: _sharedFiles,
		web,
		...rest
	} = config;
	const restricted: PartialAiddConfig = { ...rest };
	if (web) {
		const {
			allowedOrigins: _allowedOrigins,
			allowRemote: _allowRemote,
			authToken: _authToken,
			hostname: _hostname,
			...safeWeb
		} = web;
		restricted.web = safeWeb;
	}
	if (directAi) {
		const { baseUrl: _baseUrl, provider: _provider, ...safeDirectAi } = directAi;
		restricted.directAi = safeDirectAi;
	}
	return restricted;
}

function applyConfig(base: PartialAiddConfig, next: PartialAiddConfig): PartialAiddConfig {
	const directAi = mergeDirectAiConfig(base, next);
	return {
		...base,
		...next,
		backends: {
			...base.backends,
			...next.backends,
		},
		...(directAi !== undefined ? { directAi } : {}),
		triumvirate: {
			...base.triumvirate,
			...next.triumvirate,
		},
		web: {
			...base.web,
			...next.web,
		},
	};
}

function pickCliOverrides(args: ParsedArgs): PartialAiddConfig {
	const overrides: PartialAiddConfig = {};
	if (args.cli !== undefined) overrides.cli = args.cli;
	if (args.model !== undefined) overrides.model = args.model;
	if (args.codeModel !== undefined) overrides.codeModel = args.codeModel;
	if (args.auditModel !== undefined) overrides.auditModel = args.auditModel;
	if (args.reasoningEffort !== undefined && isPersistedReasoningEffort(args.reasoningEffort)) {
		overrides.reasoningEffort = args.reasoningEffort;
	}
	if (args.maxIterations !== undefined) overrides.maxIterations = args.maxIterations;
	if (args.maxCostUsd !== undefined) overrides.maxCostUsd = args.maxCostUsd;
	if (args.maxTokens !== undefined) overrides.maxTokens = args.maxTokens;
	if (args.timeoutSeconds !== undefined) overrides.timeoutSeconds = args.timeoutSeconds;
	if (args.idleTimeoutSeconds !== undefined)
		overrides.idleTimeoutSeconds = args.idleTimeoutSeconds;
	if (args.idleNudgeTimeoutSeconds !== undefined)
		overrides.idleNudgeTimeoutSeconds = args.idleNudgeTimeoutSeconds;
	if (args.dirtyTreeThreshold !== undefined)
		overrides.dirtyTreeThreshold = args.dirtyTreeThreshold;
	if (args.complexityTiering) overrides.complexityTieredPlanning = true;
	if (args.consistencyGate) overrides.consistencyGateEnabled = true;
	if (args.noWorkBackoffMs !== undefined) overrides.noWorkBackoffMs = args.noWorkBackoffMs;
	if (args.noClean) overrides.noClean = true;
	if (args.quitOnAbort !== undefined) overrides.quitOnAbort = args.quitOnAbort;
	if (args.webPort !== undefined) overrides.web = { port: args.webPort };
	return overrides;
}

export interface ResolveConfigOptions {
	applyCliOverrides?: boolean | undefined;
	baseDir?: string | undefined;
	/**
	 * Source for the credential overlay, defaulting to the real environment.
	 *
	 * Injectable because the overlay makes the resolved config depend on the ambient shell: a
	 * test asserting the exact shape of `config.web` passes on a machine with no
	 * `AIDD_WEB_AUTH_TOKEN` and fails on the machine of anyone who took this indirection's
	 * advice. Pinning the source is what keeps the assertion about the resolver.
	 */
	env?: NodeJS.ProcessEnv | undefined;
	userConfigPath?: string | undefined;
}

export async function resolveConfig(
	args: ParsedArgs,
	options: ResolveConfigOptions = {},
): Promise<ResolvedConfig> {
	// Environment-supplied credentials overlay the user config only. Project configs are
	// restricted below and must never carry one.
	const userConfig = applyEnvSecrets(
		await readConfig(options.userConfigPath ?? getUserConfigPath()),
		options.env,
	);
	const applicationsRoot = userConfig.applicationsRoot;
	const resolvedProjectDir = resolveProjectDirInput(args.projectDir, applicationsRoot);
	const projectConfigPath = resolvedProjectDir
		? metadataPath(resolvedProjectDir, 'aidd.config.json')
		: undefined;
	const projectConfig = restrictProjectConfig(
		projectConfigPath ? await readConfig(projectConfigPath) : {},
	);
	const cliOverrides = options.applyCliOverrides === false ? {} : pickCliOverrides(args);
	const merged = applyConfig(applyConfig(userConfig, projectConfig), cliOverrides);
	return resolveMergedConfig(merged, {
		applicationsRoot,
		baseDir: options.baseDir,
		modelOverride: options.applyCliOverrides === false ? undefined : args.model,
		resolvedProjectDir,
	});
}
