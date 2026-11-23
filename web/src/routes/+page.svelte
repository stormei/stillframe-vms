<script lang="ts">
  import { onMount } from 'svelte';
  import view from '../view.html?raw';
  import '../style.css';
  import { mountReview } from '../review.js';
  onMount(() => mountReview('/workbench.webm'));
</script>
<svelte:head><title>Stillframe · Recording review</title></svelte:head>
{@html view}
