"use strict";
// Song charts from a source of kind "song_chart" (Apple Music's public chart
// feed): the number one song, and the chart as a list with album art.
{
  const SOURCE_SETTING = { key: "source", label: "Chart", type: "source", kind: "song_chart" };

  async function chartSongs(load, settings) {
    const songs = (await load(settings.source || "top_songs")).feed?.results;
    if (!songs?.length) throw new Error("The chart is empty right now");
    return songs;
  }

  // Apple's artwork addresses carry their size; ask for a larger one.
  const artwork = (song, size) => song.artworkUrl100?.replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`);

  const genreOf = (song) => song.genres?.find((genre) => genre.name !== "Music")?.name;

  registerWidget("number-one-song", {
    name: "Number one song",
    description: "The song at the top of the chart, with its cover.",
    accent: "var(--pink)",
    title: "Number one",
    size: [5, 8],
    settings: [SOURCE_SETTING],
    styles: `
      .song-top { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.8rem; height: 100%; text-align: center; }
      .song-top img { width: min(100%, 62cqh); aspect-ratio: 1; border-radius: 0.8rem; object-fit: cover; }
      .song-top-name { font-size: max(1.1rem, min(7cqh, 8cqw)); font-weight: 500; line-height: 1.15; }
      .song-top-artist { color: var(--accent); font-size: max(0.95rem, min(4.5cqh, 5.5cqw)); }
      .song-top-genre { color: var(--muted); font-size: max(0.85rem, min(3.5cqh, 4cqw)); }
    `,
    render({ body, settings, refresh, load }) {
      refresh(3600, async () => {
        const [song] = await chartSongs(load, settings);
        const wrap = element("div", "song-top");
        if (song.artworkUrl100) {
          const image = element("img");
          image.src = artwork(song, 600);
          image.alt = "";
          wrap.append(image);
        }
        wrap.append(element("div", "song-top-name", song.name), element("div", "song-top-artist", song.artistName));
        const genre = genreOf(song);
        if (genre) wrap.append(element("div", "song-top-genre", genre));
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("top-songs", {
    name: "Top songs",
    description: "The song chart, with covers. Tap for all fifty.",
    accent: "var(--pink)",
    title: "Top songs in the US",
    size: [7, 8],
    settings: [
      SOURCE_SETTING,
      { key: "count", label: "How many to show", type: "number", default: 10, min: 1, max: 50, step: 1 },
      { key: "skipFirst", label: "Start after number one", type: "toggle", default: false, hint: "For when a number one widget sits beside it" },
    ],
    styles: `
      .songs { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
      .song-row { display: flex; align-items: center; gap: 0.8rem; flex: 1 1 0; min-height: 0; max-height: 4.5rem; padding: 0.25rem 0; border-bottom: 1px solid var(--line); }
      .song-row:last-child { border-bottom: 0; }
      .song-rank { flex: none; width: 1.8em; color: var(--accent); font-size: 1.05rem; font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
      .song-row img { flex: none; height: min(100%, 3.4rem); aspect-ratio: 1; border-radius: 0.35rem; object-fit: cover; }
      .song-text { flex: 1; min-width: 0; }
      .song-name, .song-artist { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .song-name { font-size: 1.05rem; font-weight: 500; }
      .song-artist { color: var(--muted); font-size: 0.9rem; }
      .songs-all { overflow-y: auto; }
      .songs-all .song-row { flex: none; height: 4rem; }
    `,
    render({ body, settings, refresh, load, maximized }) {
      refresh(3600, async () => {
        const songs = await chartSongs(load, settings);
        const start = settings.skipFirst && !maximized ? 1 : 0;
        const shown = maximized ? songs : songs.slice(start, start + settings.count);
        const list = element("div", maximized ? "songs songs-all" : "songs");
        shown.forEach((song) => {
          const row = element("div", "song-row");
          row.append(element("span", "song-rank", String(songs.indexOf(song) + 1)));
          if (song.artworkUrl100) {
            const image = element("img");
            image.src = artwork(song, 120);
            image.alt = "";
            row.append(image);
          }
          const text = element("div", "song-text");
          text.append(element("div", "song-name", song.name), element("div", "song-artist", song.artistName));
          row.append(text);
          list.append(row);
        });
        body.replaceChildren(list);
      });
    },
  });
}
