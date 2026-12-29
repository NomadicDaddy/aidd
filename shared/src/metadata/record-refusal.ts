import type { Feature } from './features.ts';
import type { FeatureStatus } from './features/statuses.ts';
import type { AiddStore } from './store.ts';

import { isFeatureDeferred, selectionBlock, type SelectionBlock } from './features/query.ts';
import { laterMilestoneSentence } from './milestone-refusal.ts';
import { buildRoadmapFromFeatures } from './roadmap-build.ts';
import {
	evaluateRoadmapCodingGate,
	isMissingRoadmap,
	type Roadmap,
	type RoadmapCodingGate,
} from './roadmap.ts';

/** Why a coding run can't build the record it names. */
export interface RecordRefusal {
	kind: 'outside-milestone' | 'roadmap' | 'unknown' | SelectionBlock['kind'];
	/** The record's directory, or the name as given when no record has it. */
	record: string;
	/** The reason in one sentence, the same wherever it is shown. */
	sentence: string;
}

/** The project's roadmap as read, or what kept it from being read. */
export type RoadmapRead = { error: unknown } | { roadmap: Roadmap };

/**
 * The one record a coding run is told to build, by `--feature` or by a literal `id` filter. A
 * wildcard names a set, not a record.
 * @param scope The run's scope.
 * @param scope.feature The `--feature` value.
 * @param scope.filters The run's filters.
 * @returns The name as given, an id or a directory.
 */
export function namedRecord(scope: {
	feature?: string | undefined;
	filters: { field: string; value: string }[];
}): string | undefined {
	if (scope.feature) return scope.feature;
	const idFilters = scope.filters.filter((filter) => filter.field === 'id');
	const [filter] = idFilters;
	if (!filter || idFilters.length !== 1 || filter.value.includes('*')) return undefined;
	return filter.value;
}

/** The record a name means: its directory first, then its id. */
export function findNamedRecord(name: string, features: Feature[]): Feature | undefined {
	return (
		features.find((feature) => feature.directory === name) ??
		features.find((feature) => feature.id === name)
	);
}

// The states as a person reads them. A status outside the vocabulary is shown as it is stored.
const statusWords: Readonly<Record<string, string>> = {
	awaiting_acceptance: 'waiting for acceptance',
	backlog: 'not started',
	in_progress: 'in progress',
	waiting_approval: 'waiting for approval',
} satisfies Partial<Record<FeatureStatus, string>>;

function statusInWords(status: string | undefined): string {
	return status === undefined ? 'no status' : (statusWords[status] ?? status);
}

function finishedSentence(name: string, record: Feature): string {
	if (record.status !== 'completed') {
		return `Record '${name}' is marked as passing but isn't completed (${statusInWords(record.status)}), so no run builds it.`;
	}
	const open = record.passes === true ? '' : ", although it isn't marked as passing";
	return `Record '${name}' is already completed${open}.`;
}

function acceptanceOwed({ acceptance, acceptanceContext: owed }: Feature): string | undefined {
	if (owed === undefined || acceptance !== undefined) return undefined;
	return `${owed.acceptor} to accept it (${owed.owed})`;
}

function parkedWaitsFor(record: Feature): string {
	if (isFeatureDeferred(record)) return 'its owner to take it up again';
	const owed = acceptanceOwed(record);
	if (owed !== undefined) return owed;
	const context = record.blockingContext;
	return context?.waitsOn ?? context?.reason ?? "a person's approval";
}

function dependencyState(name: string, features: Feature[]): string {
	const record = findNamedRecord(name, features);
	if (record === undefined) return "doesn't exist";
	if (record.status === 'completed') return 'completed, but not passing';
	return statusInWords(record.status);
}

function waitingSentence(name: string, on: string[], features: Feature[]): string {
	const named = on.map((one) => `'${one}' (${dependencyState(one, features)})`);
	const others = on.length === 1 ? 'another record' : `${on.length} other records`;
	return `Record '${name}' waits for ${others}: ${named.join(', ')}.`;
}

function blockSentence(
	name: string,
	record: Feature,
	block: SelectionBlock,
	features: Feature[],
): string {
	if (block.kind === 'finished') return finishedSentence(name, record);
	if (block.kind === 'waiting') return waitingSentence(name, block.on, features);
	// A recorded reason can span lines and end in its own full stop.
	const waitsFor = parkedWaitsFor(record).replaceAll(/\s+/g, ' ').trim().replace(/\.$/u, '');
	return `Record '${name}' is parked (${statusInWords(record.status)}) and waits for: ${waitsFor}.`;
}

const roadmapGateDetailLimit = 10;

// Names the offending feature directories (capped) so the operator can fix the mapping
// without spelunking roadmap.json — the bare count gave them nothing to act on.
export function roadmapGateDetail(gate: RoadmapCodingGate): string {
	if (gate.blockReason === 'invalid_milestone_mapping') {
		const names = gate.invalidMappings
			.slice(0, roadmapGateDetailLimit)
			.map((mapping) => `${mapping.featureDirectory}→'${mapping.milestone}'`);
		const more = gate.invalidMappings.length > roadmapGateDetailLimit ? ', …' : '';
		return `${gate.invalidMappings.length} feature(s) reference an unknown roadmap milestone (${names.join(', ')}${more})`;
	}
	const names = gate.unmappedFeatureDirectories.slice(0, roadmapGateDetailLimit);
	const more = gate.unmappedFeatureDirectories.length > roadmapGateDetailLimit ? ', …' : '';
	return `${gate.unmappedFeatureDirectories.length} feature(s) are missing roadmap milestone assignments (unmapped: ${names.join(', ')}${more})`;
}

function roadmapRefusal(
	name: string,
	features: Feature[],
	read: RoadmapRead,
): RecordRefusal | undefined {
	if ('error' in read) {
		const message = read.error instanceof Error ? read.error.message : String(read.error);
		return refusedByRoadmap(name, `roadmap.json is invalid (${message})`);
	}
	const gate = evaluateRoadmapCodingGate(read.roadmap, features);
	if (gate.blocked) return refusedByRoadmap(name, roadmapGateDetail(gate));
	if (gate.allowedFeatureDirectories.includes(name)) return undefined;
	const own = read.roadmap.features[name]?.milestone ?? 'none';
	return {
		kind: 'outside-milestone',
		record: name,
		sentence: laterMilestoneSentence(name, own, gate.activeMilestone ?? 'none'),
	};
}

function refusedByRoadmap(record: string, why: string): RecordRefusal {
	return { kind: 'roadmap', record, sentence: `Roadmap gate blocked coding: ${why}` };
}

// A finished record stays finished, and only its owner brings a deferred one back.
function blockedInAnyMilestone(record: Feature, block: SelectionBlock | undefined): boolean {
	return block?.kind === 'finished' || isFeatureDeferred(record);
}

/**
 * Whether a coding run could build this record now, by the rules selection itself filters on.
 * @param name The record's directory or id.
 * @param features Every record of the project, audit findings included.
 * @param read The project's roadmap, or why it couldn't be read.
 * @returns Why it can't, or undefined when it can.
 */
export function recordRefusal(
	name: string,
	features: Feature[],
	read: RoadmapRead,
): RecordRefusal | undefined {
	const record = findNamedRecord(name, features);
	if (record === undefined) {
		const sentence = `Record '${name}' doesn't exist: no readable record in .aidd/features has that id or directory.`;
		return { kind: 'unknown', record: name, sentence };
	}
	const directory = record.directory ?? record.id;
	const block = selectionBlock(record, features);
	// Work planned for a later milestone is parked until then, so the milestone is the reason to give.
	const byRoadmap = blockedInAnyMilestone(record, block)
		? undefined
		: roadmapRefusal(directory, features, read);
	if (byRoadmap !== undefined || block === undefined) return byRoadmap;
	const sentence = blockSentence(directory, record, block, features);
	return { kind: block.kind, record: directory, sentence };
}

/**
 * Asks {@link recordRefusal} about the records as they are on disk now. It only reads: a project
 * without a roadmap is judged by the one its first run would write.
 * @param store The project's store.
 * @param name The record's directory or id.
 * @returns The record, when there is one, and why it can't be built, when it can't.
 */
export async function checkNamedRecord(
	store: Pick<AiddStore, 'listFeatures' | 'readRoadmap'>,
	name: string,
): Promise<{ record?: Feature; refusal?: RecordRefusal }> {
	const features = await store.listFeatures({ includeAudit: true });
	const read = await store.readRoadmap().then(
		(roadmap): RoadmapRead => ({ roadmap }),
		(error: unknown): RoadmapRead =>
			isMissingRoadmap(error) ? { roadmap: buildRoadmapFromFeatures(features) } : { error },
	);
	const record = findNamedRecord(name, features);
	const refusal = recordRefusal(name, features, read);
	return {
		...(record === undefined ? {} : { record }),
		...(refusal === undefined ? {} : { refusal }),
	};
}
