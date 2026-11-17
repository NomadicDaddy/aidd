import type {
	ReactElement,
	KeyboardEvent as ReactKeyboardEvent,
	ReactNode,
	RefObject,
} from 'react';

import { Fragment, useEffect, useId, useRef, useState } from 'react';

import { cn } from '../../lib/cn.ts';
import { toneSurfaceFocus, toneSurfaceHover, toneText } from '../../lib/tones.ts';

interface DropdownMenuItemProps {
	className?: string;
	'data-tone'?: 'danger' | 'neutral';
	disabled?: boolean;
	icon?: ReactNode;
	label: ReactNode;
	onSelect: () => void;
}

interface DropdownMenuProps {
	align?: 'end' | 'start';
	className?: string;
	items: DropdownMenuItemProps[];
	trigger: (props: {
		'aria-expanded': boolean;
		'aria-haspopup': 'menu';
		id: string;
		onClick: () => void;
		onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
		// The ref object itself, attached by the trigger: a callback that wrote triggerRef.current
		// was handed to a render prop, which the refs rule cannot see is not called during render.
		ref: RefObject<HTMLButtonElement | null>;
	}) => ReactElement;
}

const toneClass = {
	danger: cn(toneText.red, toneSurfaceFocus.red, toneSurfaceHover.red),
	neutral: 'text-foreground hover:bg-muted focus:bg-muted',
};

/**
 * A destructive item after routine ones starts its own group. Without the rule, Delete sat one
 * row-height under Reload in a flat list, set apart only by its red text, so every menu ending in
 * a destructive action now separates it the same way.
 */
function dangerGroupStarts(items: DropdownMenuItemProps[], index: number): boolean {
	return (
		items[index]?.['data-tone'] === 'danger' &&
		index > 0 &&
		items[index - 1]?.['data-tone'] !== 'danger'
	);
}

export function DropdownMenu({ align = 'end', className, items, trigger }: DropdownMenuProps) {
	const triggerId = useId();
	const menuId = useId();
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const [open, setOpen] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);

	function close(restoreFocus = true): void {
		setOpen(false);
		if (restoreFocus) triggerRef.current?.focus();
	}

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (
				target &&
				!menuRef.current?.contains(target) &&
				!triggerRef.current?.contains(target)
			) {
				setOpen(false);
			}
		};
		document.addEventListener('pointerdown', onPointerDown);
		return () => document.removeEventListener('pointerdown', onPointerDown);
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const target = itemRefs.current[activeIndex];
		target?.focus();
	}, [open, activeIndex]);

	const focusableItems = items
		.map((item, index) => ({ index, item }))
		.filter(({ item }) => !item.disabled);
	const firstEnabledIndex = focusableItems[0]?.index ?? 0;
	const lastEnabledIndex = focusableItems[focusableItems.length - 1]?.index ?? 0;

	function moveActive(direction: -1 | 1): void {
		if (focusableItems.length === 0) return;
		const ordered = direction === 1 ? focusableItems : [...focusableItems].reverse();
		const currentPos = ordered.findIndex(({ index }) => index === activeIndex);
		const nextPos = currentPos === -1 ? 0 : (currentPos + 1) % ordered.length;
		const next = ordered[nextPos];
		if (next) setActiveIndex(next.index);
	}

	function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
		if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			setActiveIndex(firstEnabledIndex);
			setOpen(true);
			return;
		}
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			setActiveIndex(lastEnabledIndex);
			setOpen(true);
		}
	}

	function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
			return;
		}
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			moveActive(1);
			return;
		}
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			moveActive(-1);
			return;
		}
		if (event.key === 'Home') {
			event.preventDefault();
			setActiveIndex(firstEnabledIndex);
			return;
		}
		if (event.key === 'End') {
			event.preventDefault();
			setActiveIndex(lastEnabledIndex);
			return;
		}
		if (event.key === 'Tab') {
			close(false);
		}
	}

	return (
		<div className={cn('relative inline-flex', className)}>
			{trigger({
				'aria-expanded': open,
				'aria-haspopup': 'menu',
				id: triggerId,
				onClick: () => {
					setActiveIndex(firstEnabledIndex);
					setOpen((value) => !value);
				},
				onKeyDown: onTriggerKeyDown,
				ref: triggerRef,
			})}
			{open && (
				<div
					aria-labelledby={triggerId}
					className={cn(
						'absolute top-full z-20 mt-1 w-44 overflow-hidden rounded-md border border-border bg-card py-1 text-card-foreground shadow-lg outline-none',
						align === 'end' ? 'right-0' : 'left-0',
					)}
					id={menuId}
					onKeyDown={onMenuKeyDown}
					ref={menuRef}
					role="menu">
					{items.map((item, index) => {
						const tone = item['data-tone'] ?? 'neutral';
						const isDisabled = item.disabled === true;
						const startsDangerGroup = dangerGroupStarts(items, index);
						return (
							<Fragment key={index}>
								{startsDangerGroup ? (
									<div className="my-1 border-t border-border" role="separator" />
								) : null}
								<button
									className={cn(
										'flex w-full items-center gap-2 px-3 py-2 text-left text-sm outline-none max-sm:min-h-11',
										'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
										toneClass[tone],
										isDisabled && 'cursor-not-allowed opacity-60',
										item.className,
									)}
									disabled={isDisabled}
									onClick={() => {
										if (isDisabled) return;
										close();
										item.onSelect();
									}}
									ref={(node) => {
										itemRefs.current[index] = node;
									}}
									role="menuitem"
									tabIndex={-1}
									type="button">
									{item.icon ? <span aria-hidden="true">{item.icon}</span> : null}
									<span className="flex-1">{item.label}</span>
								</button>
							</Fragment>
						);
					})}
				</div>
			)}
		</div>
	);
}
