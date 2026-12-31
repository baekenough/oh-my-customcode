<script lang="ts">
	import type { PageData } from './$types';
	import { projectLink } from '#lib/project-link.js';

	export let data: PageData;

	// A guide that opens with its README.md or index.md leads to its other files itself.
	$: showFiles =
		data.guide.files.length > 1 && !['README.md', 'index.md'].includes(data.guide.file);
</script>

<div class="p-4 md:p-8 max-w-4xl">
	<!-- Breadcrumb -->
	<div class="text-sm text-zinc-600 mb-6">
		<a href={projectLink('/guides', data.selectedProject)} class="hover:text-zinc-400">Guides</a>
		<span class="mx-2">/</span>
		<span class="text-zinc-300">{data.guide.name}</span>
	</div>

	<!-- Header -->
	<div class="mb-6">
		<h1 class="text-2xl font-bold text-zinc-50 max-md:break-words">{data.guide.name}</h1>
		<div class="text-zinc-600 text-xs mt-1 max-md:break-words">guides/{data.guide.name}/{data.guide.file}</div>
	</div>

	<!-- Files of the guide -->
	{#if showFiles}
		<nav class="mb-6 flex flex-wrap gap-2" aria-label="Files of this guide">
			{#each data.guide.files as file}
				<a
					href={projectLink('', data.selectedProject, { file })}
					aria-current={file === data.guide.file ? 'page' : undefined}
					class="px-2.5 py-1 rounded text-xs font-medium border transition-colors {file === data.guide.file
						? 'bg-zinc-800 text-zinc-50 border-zinc-500'
						: 'border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:border-zinc-500'}"
				>
					{file}
				</a>
			{/each}
		</nav>
	{/if}

	<!-- Body -->
	{#if data.guide.file}
		<div class="border border-zinc-800 rounded-lg p-4 md:p-6 prose">
			{@html data.renderedBody}
		</div>
	{:else}
		<p class="text-zinc-400 text-sm">This guide has no Markdown file to show.</p>
	{/if}
</div>
