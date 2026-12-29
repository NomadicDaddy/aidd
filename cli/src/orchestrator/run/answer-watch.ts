import { probeAppUrl } from 'aidd-shared/lib/appUrlProbe';

const POLL_MS = 500;

/**
 * Asks an address, until it answers once, whether anything is there. A start command that ran is no
 * proof that a server came up; only an answer is.
 */
export class AnswerWatch {
	answered = false;
	private stopped = false;

	constructor(url: string) {
		void this.poll(url);
	}

	stop(): void {
		this.stopped = true;
	}

	private async poll(url: string): Promise<void> {
		while (!this.stopped) {
			if ((await probeAppUrl(url)) === 'live') {
				this.answered = true;
				return;
			}
			// Unreferenced: a run that ends early must not be kept alive by its watch.
			await new Promise((done) => setTimeout(done, POLL_MS).unref());
		}
	}
}
