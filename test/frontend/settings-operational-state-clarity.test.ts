import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

const settingsRoot = join(process.cwd(), 'frontend', 'src', 'pages', 'settings');

function read(file: string): Promise<string> {
	return Bun.file(join(settingsRoot, file)).text();
}

describe('settings operational state clarity', () => {
	test('separates project scaffolding from model routing', async () => {
		const [general, scaffolding, tabs] = await Promise.all([
			read('GeneralDefaultsSection.tsx'),
			read('SpernakitScaffoldingSection.tsx'),
			read('SettingsSectionTabs.tsx'),
		]);

		expect(general).toContain('title="Model Routing"');
		expect(general).not.toContain('spernakitInitScript');
		expect(scaffolding).toContain('title="Spernakit Scaffolding"');
		expect(scaffolding).toContain("setField('spernakitInitScript'");
		expect(tabs.indexOf('<SpernakitScaffoldingSection')).toBeLessThan(
			tabs.indexOf('<SharedMetadataSection'),
		);
	});

	test('keeps provider state intrinsic at desktop widths', async () => {
		const providers = await read('ProviderConfigSection.tsx');

		expect(providers).toContain(
			'className="inline-flex justify-self-start @min-[32rem]:justify-self-end"',
		);
		expect(providers).toContain('<Badge tone="neutral">Default</Badge>');
		expect(providers).toContain('<CredentialBadge configured={provider.apiKeyConfigured} />');
	});

	test('bounds run controls while leaving the backend matrix full width', async () => {
		const [page, tabs] = await Promise.all([
			read('SettingsPage.tsx'),
			read('SettingsSectionTabs.tsx'),
		]);
		const limits = tabs.indexOf('<RunLimitsSection');
		const matrix = tabs.indexOf('<BackendDefaultsTable', limits);

		expect(page).toContain('const PAGE_RAIL = pageRailByContentType.workflow;');
		expect(page).toContain('rail={PAGE_RAIL}');
		expect(tabs).not.toContain('contentRailClass');
		expect(limits).toBeGreaterThan(-1);
		expect(matrix).toBeGreaterThan(limits);
	});

	test('nests the provider rows inside the Providers card they belong to', async () => {
		const providers = await read('ProviderConfigSection.tsx');

		// As sibling Cards the five rows read as five top-level sections of the tab
		// (remediation-20261105-settings-ai-director-design-sweep-p2).
		const heading = providers.indexOf('id="provider-settings-heading"');
		const rows = providers.indexOf('{providerNames.map((name) => (', heading);
		const end = providers.indexOf('</section>', rows);
		expect(heading).toBeGreaterThan(-1);
		expect(rows).toBeGreaterThan(heading);
		// The empty state's card and then the Providers card itself close after the rows.
		expect(providers.slice(rows, end).match(/<\/Card>/g)).toHaveLength(2);
		expect(providers).toContain('<Card className="overflow-hidden p-0" variant="sunken">');
		expect(providers).toContain('<Card className="px-4 py-6 text-center" variant="sunken">');
	});
});
