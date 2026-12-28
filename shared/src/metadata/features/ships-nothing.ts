/** The fields the rule reads, on a parsed feature or on a record's raw JSON. */
interface ShippingFields {
	shippedVersion?: unknown;
	shipsNothing?: unknown;
	status?: unknown;
}

/**
 * Why a record can't state that it shipped nothing, or undefined. `shipsNothing` holds the reason a
 * completed record has no version: only checks, tests or development tooling changed, which users
 * never receive.
 */
export function shipsNothingIssue(record: ShippingFields): string | undefined {
	if (record.shipsNothing === undefined) return undefined;
	if (typeof record.shipsNothing !== 'string' || record.shipsNothing.trim() === '') {
		return 'shipsNothing must say in a few words why nothing shipped';
	}
	if (record.shippedVersion !== undefined) {
		return 'a record carries either shippedVersion or shipsNothing, not both';
	}
	if (record.status !== 'completed') return 'only a completed record can carry shipsNothing';
	return undefined;
}

/**
 * The record without its statement unless it is completed: reopening ends it, as it ends
 * completedAt, and the next completion states it again. A write without a status keeps it.
 */
export function withoutStaleStatement<T extends ShippingFields>(record: T): T {
	if (record.status === undefined || record.status === 'completed') return record;
	if (record.shipsNothing === undefined) return record;
	const { shipsNothing: _shipsNothing, ...rest } = record;
	return rest as T;
}
