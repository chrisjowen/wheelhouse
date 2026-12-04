import type { Component } from 'svelte';
import type { SectionKey } from '$lib/nav';
import {
	Blocks,
	BookOpen,
	HeartPulse,
	LibraryBig,
	MessageCircleQuestionMark,
	MessagesSquare,
	Sailboat,
	Ship,
	ShipWheel,
	UsersRound
} from '@lucide/svelte';

/** Each main section's icon, in the left-hand menu and a phone's menu drawer. */
export const sectionIcons: Record<SectionKey, Component> = {
	firstmate: MessagesSquare,
	sea: Sailboat,
	crew: UsersRound,
	harbour: Ship,
	decisions: MessageCircleQuestionMark,
	documents: LibraryBig,
	fleet: ShipWheel,
	health: HeartPulse,
	logbook: BookOpen,
	plugins: Blocks
};
