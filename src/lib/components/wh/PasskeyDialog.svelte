<script lang="ts">
	import { KeyRound } from '@lucide/svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { passkeyPrompt } from '$lib/client/passkey.svelte';

	/**
	 * Asks for the captain's passkey before a sensitive change goes through Wheelhouse
	 * Cloud (lib/client/passkey.svelte.ts): what the change is, and Use passkey, whose tap
	 * opens the browser's own passkey prompt. Cancel leaves the change unmade.
	 */
</script>

<Dialog.Root
	open={passkeyPrompt.ask !== null}
	onOpenChange={(o) => {
		if (!o) passkeyPrompt.answer(false);
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title class="flex items-center gap-2 font-display text-lg">
				<KeyRound class="size-5 text-brass" aria-hidden="true" />Approve with your passkey
			</Dialog.Title>
			<Dialog.Description>
				{passkeyPrompt.what}. {passkeyPrompt.ask?.message ?? ''} Through Wheelhouse Cloud, changes like
				this one need the passkey you sign in with.
			</Dialog.Description>
		</Dialog.Header>
		<Dialog.Footer>
			<Button variant="ghost" onclick={() => passkeyPrompt.answer(false)}>Cancel</Button>
			<Button onclick={() => passkeyPrompt.answer(true)}><KeyRound />Use passkey</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
