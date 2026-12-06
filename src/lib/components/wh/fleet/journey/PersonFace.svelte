<script lang="ts">
	import { initials, roleWord, type FleetPerson } from '$lib/fleets';

	/** A person in the fleet as a face: their initials, a dot while they're on, their role. */
	let { person, size = 'md' }: { person: FleetPerson; size?: 'sm' | 'md' } = $props();
</script>

<span
	class={[
		'relative grid shrink-0 place-items-center rounded-full border border-hair bg-gold/12 font-semibold text-gold',
		size === 'sm' ? 'size-9 text-xs' : 'size-11 text-sm'
	]}
	title="{person.name} · {roleWord(person.role)}{person.online ? ' · on now' : ''}"
	aria-hidden="true"
>
	{initials(person.name)}
	<span
		class={[
			'absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-card',
			person.online ? 'bg-success' : 'bg-muted-foreground/50'
		]}
	></span>
</span>
