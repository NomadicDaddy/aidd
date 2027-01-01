import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { FileAiddStore } from 'aidd-shared/metadata/store';

import { updateFeatureStatus } from '../../backend/src/services/project/features.ts';
import { testTempDir } from '../_helpers/temp.ts';

// remediation-20261219-dashboard-dismiss-refused-for-waiting-approval: the Dashboard's waiting row
// sent a status the inline status route refuses from waiting_approval, so every click failed.
// These tests build the real row, press its buttons through their own handlers, and send what
// the press produced to the real route.

interface Press {
	featureId: string;
	status: string;
}

interface RowCase {
	buttons: string[];
	presses: Record<string, Press[]>;
	text: string;
}

// The row runs in a child so its module mock stays out of the rest of the suite. The two
// mutation hooks are the only hooks the row calls; mocked, the row can be called as a function
// and its element tree walked for buttons.
function renderRows(): Record<string, RowCase> {
	const script = String.raw`
import { mock } from 'bun:test';

let presses = [];
const mutation = () => ({
	isPending: false,
	mutate: (vars) => presses.push({ featureId: vars.featureId, status: vars.status }),
});
mock.module('./src/hooks/useProjectFeatures.ts', () => ({
	useApproveProjectFeature: () => ({ isPending: false, mutate: () => presses.push({ approve: true }) }),
	useUpdateProjectFeatureStatus: mutation,
}));
const { WaitingFeatureRow } = await import('./src/pages/dashboard/WaitingFeatureRow.tsx');

function walk(node, found) {
	if (node === null || typeof node !== 'object') {
		if (typeof node === 'string') found.text.push(node);
		return;
	}
	if (Array.isArray(node)) return node.forEach((child) => walk(child, found));
	const props = node.props ?? {};
	if (typeof props['aria-label'] === 'string' && typeof props.onClick === 'function') {
		found.buttons.push({ label: props['aria-label'], onClick: props.onClick });
	}
	if (props.session !== undefined) found.text.push('page of ' + props.session.id);
	walk(props.action, found);
	walk(props.children, found);
}

const base = { id: 'parked', title: 'Parked', updatedAt: '2026-12-22T00:00:00.000Z' };
const cases = {
	awaiting_acceptance: { ...base, status: 'awaiting_acceptance' },
	blocked: { ...base, status: 'blocked', waitsOn: 'A person decides.' },
	held: { ...base, heldBranch: 'agent/parked', status: 'waiting_approval' },
	held_by_session: { ...base, heldBranch: 'agent/parked', status: 'waiting_approval' },
	waiting_approval: { ...base, status: 'waiting_approval' },
};
const out = {};
for (const [name, feature] of Object.entries(cases)) {
	const found = { buttons: [], text: [] };
	const heldBy = name === 'held_by_session' ? { id: 'pipe_1' } : undefined;
	walk(WaitingFeatureRow({ feature, heldBy, projectId: 'p', projectName: 'P', showKind: false }), found);
	const result = { buttons: found.buttons.map((b) => b.label), presses: {}, text: found.text.join(' ') };
	for (const button of found.buttons) {
		presses = [];
		button.onClick();
		result.presses[button.label] = presses;
	}
	out[name] = result;
}
console.log(JSON.stringify(out));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: resolve(import.meta.dir, '../../frontend'),
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, RowCase>;
}

const rows = renderRows();

async function waitingRecord(): Promise<{ projectDir: string; featurePath: string }> {
	const projectDir = await testTempDir('aidd-waiting-row-defer-');
	const featurePath = join(projectDir, '.aidd', 'features', 'parked', 'feature.json');
	await mkdir(join(projectDir, '.aidd', 'features', 'parked'), { recursive: true });
	await Bun.write(
		featurePath,
		JSON.stringify({
			dependencies: [],
			id: 'parked',
			passes: false,
			status: 'waiting_approval',
		}),
	);
	return { featurePath, projectDir };
}

describe('the Dashboard row for a record waiting on approval', () => {
	test('offers Approve and Defer, and no Dismiss', () => {
		const row = rows['waiting_approval'];
		expect(row?.buttons).toEqual(['Approve feature: Parked', 'Defer feature: Parked']);
		expect(row?.text).toContain('Defer');
		expect(row?.text).not.toContain('Dismiss');
	});

	// Found by role, not by label, so the press of whatever the row offers besides Approve (main's
	// Dismiss included) goes to the route.
	test('pressing its other button sends a status the route accepts, and the record is deferred', async () => {
		const row = rows['waiting_approval'];
		const other = row?.buttons.find((label) => !label.startsWith('Approve'));
		const presses = other === undefined ? undefined : row?.presses[other];
		expect(presses).toHaveLength(1);
		const press = presses?.[0];
		expect(press?.featureId).toBe('parked');

		const { featurePath, projectDir } = await waitingRecord();
		const store = new FileAiddStore(projectDir);
		const context = {
			resolveDiscoveredProject: async () => projectDir,
			storeForProject: async () => store,
		};
		await updateFeatureStatus(context, 'p', 'parked', String(press?.status), () =>
			Promise.resolve(false),
		);
		const persisted = JSON.parse(await readFile(featurePath, 'utf-8')) as { status: string };
		expect(persisted.status).toBe('deferred');
	});
});

describe('the other parked rows are unchanged', () => {
	test('a blocked row offers Return to backlog, which sends backlog', () => {
		const row = rows['blocked'];
		expect(row?.buttons).toEqual(['Return feature to backlog: Parked']);
		expect(row?.presses['Return feature to backlog: Parked']).toEqual([
			{ featureId: 'parked', status: 'backlog' },
		]);
	});

	test('a row awaiting acceptance, or held for review, offers no button', () => {
		expect(rows['awaiting_acceptance']?.buttons).toEqual([]);
		expect(rows['awaiting_acceptance']?.text).toContain('Awaiting acceptance');
		expect(rows['held']?.buttons).toEqual([]);
		expect(rows['held']?.text).toContain('Held for review on');
	});

	test('a row whose work a session holds leads to that session’s page', () => {
		const row = rows['held_by_session'];
		expect(row?.buttons).toEqual([]);
		expect(row?.text).toContain('page of pipe_1');
		expect(row?.text).not.toContain('agent/parked');
		expect(rows['held']?.text).not.toContain('page of');
	});
});
