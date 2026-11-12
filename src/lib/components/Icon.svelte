<script lang="ts">
  // Stroke icons used across the app chrome. Decorative: the button carries the label.
  let { name, size = 20 }: { name: keyof typeof paths; size?: number } = $props();

  const paths = {
    book: "M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1z M12 6v14",
    contents: "M9 6h11M9 12h11M9 18h11 M4 6h.01M4 12h.01M4 18h.01",
    theme: "M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z M12 4v16",
    folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    spread: "M3 5h18v14H3z M12 5v14",
    prev: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
    close: "M6 6l12 12M18 6L6 18",
    library: "M4 4h4v16H4z M10 4h4v16h-4z M16 5l3.6-1 2.4 15.5-3.6 1z",
    search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M16.2 16.2L21 21",
    grid: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
    list: "M4 6h16M4 12h16M4 18h16",
    sort: "M8 5v14 M4 15l4 4 4-4 M16 19V5 M12 9l4-4 4 4",
    settings: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M9 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4z",
    note: "M5 4h10l4 4v12H5z M15 4v4h4 M8 12h8M8 16h5",
    copy: "M8 8h11v12H8z M5 16V4h11",
    share: "M12 15V4 M8 8l4-4 4 4 M5 12v8h14v-8",
    card: "M3 5h18v14H3z M7 9h6M7 13h10",
    trash: "M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13",
    bookmark: "M6 3h12v18l-6-5-6 5z",
    highlights: "M4 20h6 M14.5 4.5l5 5-9 9H5.5v-5z",
    speak: "M4 9h4l5-4v14l-5-4H4z M16.5 8.5a5 5 0 0 1 0 7 M19 6a8.5 8.5 0 0 1 0 12",
    play: "M7 5l12 7-12 7z",
    pause: "M7 5h3v14H7z M14 5h3v14h-3z",
    rewind: "M11 6l-7 6 7 6z M20 6l-7 6 7 6z",
    forward: "M13 6l7 6-7 6z M4 6l7 6-7 6z",
    rotateRight: "M19 12a7 7 0 1 1-2.05-4.95 M17 3v4h-4",
    more: "M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2z M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2z M19 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2z",
    rotateLeft: "M5 12a7 7 0 1 0 2.05-4.95 M7 3v4h4",
  };
</script>

<svg
  aria-hidden="true"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"><path d={paths[name]} /></svg
>
