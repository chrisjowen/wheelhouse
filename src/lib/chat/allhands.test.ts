import { describe, expect, it } from 'vitest';
import { allHands } from './allhands';

describe('allHands', () => {
	it('takes an empty all-hands block out of the words and shows the card', () => {
		expect(allHands('Here is the crew as it stands:\n\n```all-hands\n```')).toEqual({
			words: 'Here is the crew as it stands:',
			shown: true
		});
		expect(allHands('```all-hands\n```\n\nAnyone jumping needs you.')).toEqual({
			words: 'Anyone jumping needs you.',
			shown: true
		});
	});

	it('shows the card for a reply that is only the block', () => {
		expect(allHands('```all-hands\n\n```')).toEqual({ words: '', shown: true });
	});

	it('leaves a block with anything in it, and every other reply, as it is', () => {
		const filled = '```all-hands\nnot a card\n```';
		expect(allHands(filled)).toEqual({ words: filled, shown: false });
		expect(allHands('All hands on deck!')).toEqual({ words: 'All hands on deck!', shown: false });
		expect(allHands('Inline ```all-hands``` is not a block')).toMatchObject({ shown: false });
	});
});
