import type { Component } from 'svelte';
import type { SectionKey } from '$lib/nav';
import {
	Activity,
	BellRing,
	Blocks,
	BookOpen,
	Contact,
	HeartPulse,
	LibraryBig,
	MessageCircle,
	MessagesSquare,
	Sailboat,
	Users,
	UsersRound
} from '@lucide/svelte';

/** Each main section's icon, in the left-hand menu and a phone's menu drawer. */
export const sectionIcons: Record<SectionKey, Component> = {
	firstmate: MessagesSquare,
	crew: UsersRound,
	secondmates: Sailboat,
	documents: LibraryBig,
	fleet: Users,
	chat: MessageCircle,
	people: Contact,
	alerts: BellRing,
	activity: Activity,
	health: HeartPulse,
	logbook: BookOpen,
	plugins: Blocks
};
