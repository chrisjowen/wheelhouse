import type { Component } from 'svelte';
import type { SectionKey } from '$lib/nav';
import {
	Activity,
	Blocks,
	BookOpen,
	HeartPulse,
	LibraryBig,
	MessageCircleQuestionMark,
	MessagesSquare,
	RadioTower,
	Sailboat,
	Ship,
	ShipWheel,
	Users,
	UsersRound
} from '@lucide/svelte';

/** Each main section's icon, in the left-hand menu and a phone's menu drawer. */
export const sectionIcons: Record<SectionKey, Component> = {
	firstmate: MessagesSquare,
	crew: UsersRound,
	harbour: Ship,
	secondmates: Sailboat,
	decisions: MessageCircleQuestionMark,
	documents: LibraryBig,
	membership: ShipWheel,
	members: Users,
	remote: RadioTower,
	activity: Activity,
	health: HeartPulse,
	logbook: BookOpen,
	plugins: Blocks
};
