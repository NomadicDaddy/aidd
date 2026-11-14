import { default as ArrowLeft } from 'lucide-react/dist/esm/icons/arrow-left';
import { Link } from 'react-router';

import { ApiError } from '../../api/client.ts';
import { ErrorState } from '../../components/shared/ErrorState.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';
import { touchTargetTextClass } from '../../lib/touchTarget.ts';

/**
 * Project Detail when there's no project to show. A 404 says the project doesn't exist. Any other
 * settled failure says the request failed and offers Retry, because a failed load never reads
 * "Loading project" for good.
 */
export function ProjectUnavailable({ error, onRetry }: { error: unknown; onRetry: () => void }) {
	const notFound = error instanceof ApiError && error.status === 404;
	return (
		<div className="space-y-5">
			<Link
				className={`inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground ${touchTargetTextClass}`}
				to="/projects">
				<ArrowLeft className="h-4 w-4" />
				Projects
			</Link>
			{notFound ? (
				<Card>
					<h1 className="text-xl font-semibold text-foreground">Project not found</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						No project matches this URL. The project may have been removed or the link
						may be incorrect.
					</p>
					<div className="mt-4">
						<Link to="/projects">
							<Button>Back to Projects</Button>
						</Link>
					</div>
				</Card>
			) : (
				<div role="alert">
					<h1 className="mb-3 text-xl font-semibold text-foreground">
						This project couldn't be loaded
					</h1>
					<ErrorState
						error={error}
						onRetry={onRetry}
						title="The request for this project failed."
					/>
				</div>
			)}
		</div>
	);
}
