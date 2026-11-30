import { describe, expect, test } from 'bun:test';
import { providerDefaults, resolveDefaultNativeClientConfig } from 'aidd-shared/agent/client';

// Phillip #75384: Z.ai's GLM Coding Plan endpoint (/api/coding/paas/v4) is for the coding tools
// Z.ai lists, and its plan terms rule out calling the model API from your own application. aidd's
// native loop isn't on that list, so its zhipu default is the general, pay-as-you-go API
// (docs/reference/vendor-terms.md). A user can still set any baseUrl themselves.
const GENERAL_API = 'https://api.z.ai/api/paas/v4';

describe('the native zhipu provider defaults to Z.ai general API', () => {
	test('the provider default is the general endpoint, not the Coding Plan one', () => {
		expect(providerDefaults.zhipu.baseUrl).toBe(GENERAL_API);
		expect(providerDefaults.zhipu.baseUrl).not.toContain('/coding/');
	});

	test('a native run with no baseUrl configured calls the general endpoint', async () => {
		const resolved = await resolveDefaultNativeClientConfig(
			{ NATIVE_PROVIDER: 'zhipu', ZHIPU_API_KEY: 'zhipu-key' },
			{},
		);
		expect(resolved).toMatchObject({ config: { baseUrl: GENERAL_API, provider: 'zhipu' } });
	});

	test('a baseUrl the user configures still wins over the default', async () => {
		const coding = 'https://api.z.ai/api/coding/paas/v4';
		const resolved = await resolveDefaultNativeClientConfig(
			{ NATIVE_PROVIDER: 'zhipu', ZHIPU_API_KEY: 'zhipu-key' },
			{ providers: { zhipu: { baseUrl: coding } } },
		);
		expect(resolved).toMatchObject({ config: { baseUrl: coding, provider: 'zhipu' } });
	});
});
