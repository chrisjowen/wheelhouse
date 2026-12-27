import { taskCrew } from './crewstructure/task';
import { taskDetail } from './detail';
import { featureSettings } from './features';
import {
	currentFleet,
	currentHealth,
	currentInbox,
	fleetNotifyOn,
	getRuntime,
	localNotify
} from './runtime';
import { tvState, tvTaskDetail } from './tv';
import type { TvState, TvTaskDetail } from '../tv';

/** What `/tv` shows now (lib/server/tv.ts), read from the runtime. */
export async function currentTv(): Promise<TvState> {
	const runtime = await getRuntime();
	const [fleet, inbox, health, soundings, notifications, features] = await Promise.all([
		currentFleet(),
		currentInbox(),
		runtime.configured ? currentHealth() : null,
		runtime.configured ? runtime.soundings.chat().catch(() => null) : null,
		(await fleetNotifyOn())
			? localNotify()
					.notify.view()
					.catch(() => null)
			: null,
		featureSettings()
	]);
	return tvState({
		fleet,
		inbox,
		health,
		soundings,
		notifications,
		now: Date.now(),
		grouped: features.taskGrouping
	});
}

/** One task as the TV's Task screen shows it, or null when there is no such task. */
export async function currentTvTask(id: string): Promise<TvTaskDetail | null> {
	const runtime = await getRuntime();
	if (!runtime.configured) return null;
	const state = await currentTv();
	const task = state.tasks.find((t) => t.id === id);
	if (!task) return null;
	const [detail, crew, inbox] = await Promise.all([
		taskDetail(id),
		taskCrew(runtime.collector, runtime.crewStructure, id).catch(() => null),
		currentInbox()
	]);
	if (!detail.ok) return null;
	const call = task.call ? (inbox.cards.find((c) => c.id === task.call) ?? null) : null;
	return tvTaskDetail(
		task,
		detail.detail.task,
		detail.detail,
		crew?.available ? crew.value : null,
		call,
		Date.now()
	);
}
