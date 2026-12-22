import type { ResolvedConfig } from 'aidd-shared/config';

import {
	isProviderName,
	providerBaseUrl,
	providerDefaults,
	providerEnvVar,
	resolveProviderKey,
} from 'aidd-shared/agent/client';

import { webLogger } from './logger.ts';

/** One provider the panel would call, and the endpoint the call would go to. */
interface ProviderCall {
	baseUrl: string | undefined;
	provider: string;
}

/** The providers used by native runs, or given a key file, which is meant to work either way. */
function nativeCalls(config: ResolvedConfig, defaultProvider: string): ProviderCall[] {
	const providers = config.providers ?? {};
	return [...new Set([defaultProvider, ...Object.keys(providers)])]
		.filter((name) => {
			const usedByNative = name === defaultProvider && config.cli === 'native';
			return usedByNative || Boolean(providers[name]?.apiKeyFile);
		})
		.map((name) => ({ baseUrl: providerBaseUrl(name, providers[name]), provider: name }));
}

function directAiCall(config: ResolvedConfig, defaultProvider: string): ProviderCall[] {
	const { directAi } = config;
	if (!directAi?.enabled) return [];
	const provider = directAi.provider ?? defaultProvider;
	const baseUrl = directAi.baseUrl ?? providerBaseUrl(provider, config.providers?.[provider]);
	return [{ baseUrl, provider }];
}

function requiresKey(provider: string): boolean {
	return isProviderName(provider) && providerDefaults[provider].apiKeyRequired;
}

function missingKeyLine(provider: string, problem: string | undefined): string {
	return (
		`Provider "${provider}" has no API key${problem ? `: ${problem}` : ''}. ` +
		`Set ${providerEnvVar(provider) ?? 'NATIVE_API_KEY'} where the panel starts, ` +
		`or name a key file in providers.${provider}.apiKeyFile in ~/.aidd/config.json.`
	);
}

/**
 * One line for each provider the panel would call without a key it needs, naming both ways to
 * supply one. Without it, a panel started from a plain shell looks healthy until a Director cycle
 * or a native run fails.
 * @param config The resolved config.
 * @param env The environment the panel runs in.
 * @returns The lines, which hold a path or a reason but never a key.
 */
export function missingProviderKeyLines(
	config: ResolvedConfig,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const defaultProvider = config.defaultProvider ?? 'zhipu';
	const calls = [
		...nativeCalls(config, defaultProvider),
		...directAiCall(config, defaultProvider),
	];
	const lines = calls.flatMap(({ baseUrl, provider }) => {
		const settings = config.providers?.[provider];
		const { apiKey, problem } = resolveProviderKey(provider, settings, baseUrl, env);
		if (apiKey || !(problem || requiresKey(provider))) return [];
		return [missingKeyLine(provider, problem)];
	});
	return [...new Set(lines)];
}

/** Log those lines once at startup. The panel starts either way. */
export function warnMissingProviderKeys(config: ResolvedConfig): void {
	for (const line of missingProviderKeyLines(config)) webLogger.warn(line);
}
