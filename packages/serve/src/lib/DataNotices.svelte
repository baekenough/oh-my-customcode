<script lang="ts">
	import type { DataGaps } from '#lib/server/calls.js';

	/** What the numbers on a page lack. Shown at its top. */
	export let gaps: DataGaps;

	const box =
		'mb-6 rounded-lg border border-amber-800 bg-amber-950/30 px-4 py-3 text-sm text-amber-300';
</script>

{#if gaps.partial}
	<div class={box}>
		Only the newest 1 MiB of the ledger was read. Older entries are missing, and session counts and start times can be wrong.
	</div>
{/if}

{#if gaps.databaseProblem}
	<div class={box}>
		The evaluation database (~/.omcustom/eval.db) could not be read. Earlier sessions are missing.
		{#if gaps.databaseProblem === 'no-sqlite'}Node 22.13 or later is needed.{/if}
	</div>
{/if}

{#if gaps.matchedByGuess}
	<div class={box}>
		The name of the ledger file does not say which process wrote it. A call in it that equals a call in the evaluation database is taken for the same one, so for each such call the counts can be too low by one.
	</div>
{/if}
