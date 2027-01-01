import type { LookList } from 'aidd-shared/runs/look-list';
import type { ReactNode } from 'react';

import type { PipelineSessionLook } from '../../../api/types.ts';

import { HeldWorkNote } from '../../../components/shared/HeldWorkNote.tsx';
import { CardHeader } from '../../../components/ui/card.tsx';
import { changeReasons, reviewCounts, taskChanges } from '../../../lib/lookPoints.ts';
import { sectionCaptionClass } from '../../../lib/typography.ts';
import { LookFold, PlainList } from './LookFold.tsx';
import { LookLog, LookPictures, type LookSource } from './LookPictures.tsx';
import { RecordChangeFolds } from './RecordChangeFolds.tsx';

const RESULTS = { met: 'Met', 'not-met': 'Not met', person: 'For you' } as const;

function Criteria({ list, source }: { list: LookList; source: LookSource }) {
	return (
		<ul className="space-y-3">
			{list.criteria.map(({ number, pictures, question, reason, record, result, title }) => (
				<li className="max-w-[75ch]" key={`${record}:${number}:${title}`}>
					<p className="break-words">
						<strong>{RESULTS[result]}:</strong> {title}
					</p>
					{(reason ?? question) === undefined ? null : (
						<p className="break-words text-muted-foreground">{reason ?? question}</p>
					)}
					{pictures.length > 0 ? (
						<LookFold
							note={`${pictures.length}`}
							title={pictures.length === 1 ? 'Picture' : 'Pictures'}>
							<LookPictures pictures={pictures} source={source} title={title} />
						</LookFold>
					) : null}
				</li>
			))}
		</ul>
	);
}

function Findings({ findings }: Pick<LookList, 'findings'>) {
	return (
		<ul className="space-y-3">
			{findings.map(({ detail, state, title }) => (
				<li className="max-w-[75ch]" key={title}>
					<p className="break-words">
						<strong>{state === 'open' ? 'Still open' : 'Found and repaired'}:</strong>{' '}
						{title}
					</p>
					<p className="break-words text-muted-foreground">{detail}</p>
				</li>
			))}
		</ul>
	);
}

function Tests({ source, tests }: { source: LookSource; tests: LookList['tests'] }) {
	return tests.map(({ log, name, result }) =>
		log === undefined ? (
			<p className="py-2 pl-6 break-words" key={name}>
				{name}: {result}, no log kept
			</p>
		) : (
			<LookFold key={name} note={result} title={name}>
				<LookLog path={log} source={source} />
			</LookFold>
		),
	);
}

function count(number: number, one: string, many: string): string {
	return `${number} ${number === 1 ? one : many}`;
}

/** "1 closes, 2 are new, 1 changed"; only what there is. */
function taskListNote(
	landed: boolean,
	counts: { closed: number; fresh: number; others: number },
): string {
	const { closed, fresh, others } = counts;
	return [
		{ number: closed, words: landed ? ['closed', 'closed'] : ['closes', 'close'] },
		{ number: fresh, words: ['is new', 'are new'] },
		{ number: others, words: ['changed', 'changed'] },
	]
		.filter(({ number }) => number > 0)
		.map(({ number, words: [one = '', many = ''] }) => count(number, one, many))
		.join(', ');
}

function TaskList({ look }: { look: PipelineSessionLook }) {
	const { landedAt, recordChanges, records } = look;
	const landed = landedAt !== null;
	const closing = records.filter(({ closes }) => landed || closes);
	const fresh = recordChanges.filter(({ kind }) => kind === 'new');
	const others = taskChanges(look);
	const counts = { closed: closing.length, fresh: fresh.length, others: others.length };
	const note = taskListNote(landed, counts);
	if (note === '') return null;
	return (
		<LookFold note={note} title="Changes to the task list">
			<PlainList
				items={closing.map(({ title }) =>
					landed ? `“${title}” is closed.` : `“${title}” closes when the work lands.`,
				)}
			/>
			<RecordChangeFolds changes={[...fresh, ...others]} why={changeReasons(look)} />
		</LookFold>
	);
}

function ReviewFolds({ list, source }: { list: LookList; source: LookSource }) {
	const { built, findings, tests, verdict } = list;
	return (
		<>
			<LookFold note={count(built.length, 'point', 'points')} title="What was built">
				<PlainList items={built} />
			</LookFold>
			<LookFold note={reviewCounts(list)} title="What the review says">
				<p className="max-w-[75ch] break-words">{verdict}</p>
				<Criteria list={list} source={source} />
				<Findings findings={findings} />
			</LookFold>
			{tests.length > 0 ? (
				<LookFold note={tests.map(({ result }) => result).join('; ')} title="Tests">
					<Tests source={source} tests={tests} />
				</LookFold>
			) : null}
		</>
	);
}

function Fact({ items, name }: { items: readonly string[]; name: string }) {
	if (items.length === 0) return null;
	return (
		<div>
			<dt className={sectionCaptionClass}>{name}</dt>
			{items.map((item) => (
				<dd className="mt-0.5 font-mono text-xs [overflow-wrap:anywhere]" key={item}>
					{item}
				</dd>
			))}
		</div>
	);
}

function VersionFacts({ look }: { look: PipelineSessionLook }) {
	const { aiCoAuthors, branch, dir, head, problems, recordChanges, records, unsaved } = look;
	const tasks = [...records.map(({ id }) => id), ...recordChanges.map(({ record }) => record)];
	const credits = aiCoAuthors?.map(({ commit, line }) => `${commit.slice(0, 8)} ${line}`) ?? [];
	return (
		<dl className="space-y-3">
			<Fact items={[branch]} name="Branch" />
			<Fact items={[head]} name="Commit" />
			<Fact items={[dir]} name="Folder of the separate copy" />
			<Fact items={unsaved} name="Changes that weren’t saved" />
			<Fact items={credits} name="Commits that name an AI as co-author" />
			<Fact items={[...new Set(tasks)]} name="Names of the tasks" />
			<Fact items={problems} name="Why the review’s list can’t be shown" />
		</dl>
	);
}

/** Everything one can read but doesn't have to, today's page last. */
export function LookFolds({
	children,
	command,
	look,
	source,
}: {
	/** The session's own report: its summary and steps. */
	children: ReactNode;
	/** The command that lands it by hand; null when it can't land. */
	command: null | string;
	look: PipelineSessionLook;
	source: LookSource;
}) {
	return (
		<section aria-labelledby="look-more-heading">
			<CardHeader className="mb-2" id="look-more-heading" title="If you want to know more" />
			<div>
				{look.list === null ? null : <ReviewFolds list={look.list} source={source} />}
				<TaskList look={look} />
				<LookFold note="Branch, commit, folder, steps and logs" title="Technical details">
					<VersionFacts look={look} />
					{command === null ? null : (
						<HeldWorkNote held={{ branch: look.branch, command }} />
					)}
					{children}
				</LookFold>
			</div>
		</section>
	);
}
