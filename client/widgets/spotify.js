"use strict";
// Spotify: what is playing on the person's account, the devices it could play
// on, their playlists, what they played lately and a search, with controls. All of it goes through the server
// (the "spotify" sources and their actions; see desk_display/spotify.py),
// which holds the sign-in. Names of songs, playlists and devices are text
// from outside: they are only ever shown.
{
  const PLAYER = "spotify";
  const PLAYLISTS = "spotify_playlists";
  const RECENT = "spotify_recent";
  const LIKED = "spotify_liked";

  // Spotify's kinds of device, as icons.
  const DEVICE_ICONS = {
    computer: "laptop",
    smartphone: "smartphone",
    tablet: "tablet",
    speaker: "speaker",
    tv: "tv",
    avr: "speaker",
    stb: "tv",
    audiodongle: "cast",
    castaudio: "cast",
    castvideo: "cast",
    gameconsole: "gamepad-2",
    automobile: "car",
  };
  const deviceIcon = (device) => icon(DEVICE_ICONS[device.type] ?? "speaker");

  // The server stamps the progress of a song with its own clock. The least
  // gap ever seen between that clock and this device's is the two clocks'
  // difference, near enough, and lets a display count on from the stamp.
  let clockGap = Infinity;
  function progressNow(state) {
    clockGap = Math.min(clockGap, Date.now() - state.at_ms);
    const since = state.playing ? Math.max(0, Date.now() - state.at_ms - clockGap) : 0;
    return Math.min(state.progress_ms + since, state.item?.duration_ms ?? 0);
  }

  function clock(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  // A cover, or a plain tile where there is none.
  function cover(address, className) {
    if (!address) {
      const blank = element("div", `${className} sp-blank`);
      blank.append(icon("music"));
      return blank;
    }
    const image = element("img", className);
    image.alt = "";
    // Spotify's picture server has no need to know where it was asked from.
    image.referrerPolicy = "no-referrer";
    image.src = address;
    return image;
  }

  function control(name, label, onTap, className = "") {
    const button = actionButton("", onTap, `icon-button sp-control ${className}`.trim());
    button.setAttribute("aria-label", label);
    button.append(icon(name));
    return button;
  }

  // Every Spotify widget on this dashboard that shows the player, so that a
  // command sent from one (a device tapped in the list) shows in the others
  // at once rather than at their next refresh.
  const watching = new Set();

  async function command(action, toast, name, params) {
    try {
      await action(PLAYER, name, params);
    } catch (error) {
      toast(error.message);
      return false;
    }
    for (const held of watching) {
      if (held.body.isConnected) held.read().catch(() => {});
      else watching.delete(held);
    }
    return true;
  }

  // What those widgets share: the latest state, and a way to send a command
  // that shows its effect at once and then what Spotify reports.
  function connection({ body, load, action, toast }, draw) {
    const held = { state: null, body };
    watching.add(held);
    held.read = async () => {
      held.state = await load(PLAYER);
      draw();
    };
    held.send = async (name, params = {}, change) => {
      if (change && held.state) {
        change(held.state);
        draw();
      }
      // Refused: put back what Spotify says is so.
      if (!(await command(action, toast, name, params))) await held.read().catch(() => {});
    };
    return held;
  }

  function deviceRows(state, send) {
    // With nothing playing, no device is the one in use, whatever it reports.
    const inUse = (device) => device.active && Boolean(state.item);
    return state.devices
      .filter((device) => device.id && !device.restricted)
      .map((device) => {
        const row = actionButton("", () => send("transfer", { device: device.id, play: true }, (now) => {
          for (const other of now.devices) other.active = other.id === device.id;
        }), `list-row sp-device${inUse(device) ? " active" : ""}`);
        row.dataset.direct = "";
        const name = element("span", "grow clamp");
        name.append(deviceIcon(device), ` ${device.name}`);
        row.append(name, element("span", "aside", inUse(device) ? (state.playing ? "Playing" : "Paused") : "Play here"));
        return row;
      });
  }

  const SHARED_STYLES = `
    .sp-device .icon { margin-right: 0.35em; }
    .sp-device .grow { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    /* In a narrow tile the name matters more than the words beside it; the one in use is still coloured. */
    @container (max-width: 330px) { .sp-device .aside { display: none; } }
    .sp-device.active .grow, .sp-device.active .aside { color: var(--accent); }
    .sp-device.active .grow { font-weight: 600; }
    .sp-blank { display: grid; place-items: center; background: var(--bg); color: var(--muted); }
    .sp-setup { display: flex; flex-direction: column; justify-content: center; gap: 0.6rem; height: 100%; }
    .sp-setup .message { height: auto; }
  `;

  // A row with a cover, a name and who it is by, which plays what it names
  // when tapped: a playlist in the list, or something a search found.
  const ROW_STYLES = `
    .sp-list { display: flex; flex: 1 1 0; align-items: center; gap: 0.8rem; width: 100%; min-height: 2.9rem; max-height: 4.2rem; padding: 0.3rem 0; border: 0; border-top: 1px solid var(--line); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .sp-list:first-child { border-top: 0; }
    .maximized .sp-list { flex: none; height: 4.2rem; }
    .sp-list-art { flex: none; height: min(100%, 3.2rem); aspect-ratio: 1; border-radius: 0.35rem; object-fit: cover; }
    .sp-list-text { flex: 1; min-width: 0; }
    .sp-list-name, .sp-list-by { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .sp-list-name { font-size: 1.02rem; font-weight: 500; }
    .sp-list-by { color: var(--muted); font-size: 0.85rem; }
  `;

  function playRow(thing, action, toast) {
    const row = actionButton("", async () => {
      if (await command(action, toast, "play", { uri: thing.uri })) toast(`Playing ${thing.name}`);
    }, "sp-list");
    row.dataset.direct = "";
    const text = element("div", "sp-list-text");
    text.append(element("div", "sp-list-name", thing.name), element("div", "sp-list-by", thing.by));
    row.append(cover(thing.picture, "sp-list-art"), text);
    return row;
  }

  registerWidget("spotify-player", {
    name: "Spotify player",
    description: "What is playing on your Spotify and where, with play, pause and skip. More controls when it fills the screen.",
    accent: "var(--green)",
    title: "Now playing",
    size: [7, 8],
    styles: `${SHARED_STYLES}
      .sp { display: flex; align-items: center; gap: 5cqw; height: 100%; }
      .sp-art { flex: none; height: min(100%, 42cqw); aspect-ratio: 1; border-radius: 0.8rem; object-fit: cover; font-size: 12cqh; }
      .sp-side { display: flex; flex: 1; flex-direction: column; justify-content: center; gap: 2.4cqh; min-width: 0; }
      .sp-name { font-size: max(1.15rem, min(8cqh, 4.6cqw)); font-weight: 600; line-height: 1.15; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .sp-by { color: var(--accent); font-size: max(0.95rem, min(5cqh, 3cqw)); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .sp-album, .sp-where { color: var(--muted); font-size: max(0.85rem, min(3.8cqh, 2.3cqw)); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .sp-bar { height: 5px; border-radius: 3px; background: var(--line); overflow: hidden; }
      .sp-fill { height: 100%; border-radius: 3px; background: var(--accent); transition: width 1s linear; }
      .sp-times { display: flex; justify-content: space-between; margin-top: 0.3rem; color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      .sp-controls { display: flex; align-items: center; gap: 0.9rem; }
      .sp-control { width: max(2.7rem, 46px); height: max(2.7rem, 46px); font-size: 1.15rem; }
      .sp-control.main { width: max(3.4rem, 58px); height: max(3.4rem, 58px); border-color: var(--accent); background: var(--accent); color: var(--on-accent); font-size: 1.4rem; }
      .sp-control.on { border-color: var(--accent); color: var(--accent); }
      .sp-volume { display: flex; align-items: center; gap: 0.7rem; color: var(--muted); }
      .sp-volume input { flex: 1; min-width: 0; accent-color: var(--accent); }
      @container (max-aspect-ratio: 13/10) {
        .sp { flex-direction: column; justify-content: center; gap: 3cqh; }
        .sp-art { height: auto; width: min(64cqw, 42cqh); font-size: 9cqh; }
        .sp-side { flex: none; width: 100%; text-align: center; gap: 1.8cqh; }
        .sp-name { font-size: max(1.15rem, min(5cqh, 6.5cqw)); }
        .sp-by { font-size: max(0.95rem, min(3.4cqh, 4.6cqw)); }
        .sp-album, .sp-where { font-size: max(0.85rem, min(2.6cqh, 3.6cqw)); }
        .sp-controls { justify-content: center; }
      }
      @container (max-height: 230px) {
        .sp-album, .sp-where { display: none; }
        .sp-side { gap: 0.5rem; }
      }
    `,
    render(context) {
      const { body, refresh, every, maximized } = context;
      // Built once and then changed in place, so the cover does not blink and
      // the bar moves smoothly.
      const wrap = element("div", "sp");
      const side = element("div", "sp-side");
      const name = element("div", "sp-name");
      const by = element("div", "sp-by");
      const album = element("div", "sp-album");
      const fill = element("div", "sp-fill");
      const bar = element("div", "sp-bar");
      bar.append(fill);
      const elapsed = element("span");
      const total = element("span");
      const times = element("div", "sp-times");
      times.append(elapsed, total);
      const progress = element("div");
      progress.append(bar, times);
      const where = element("div", "sp-where");
      const controls = element("div", "sp-controls");
      const volume = element("div", "sp-volume");
      const slider = element("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "100";
      slider.setAttribute("aria-label", "Volume");
      volume.append(icon("volume-1"), slider, icon("volume-2"));
      side.append(name, by, album, progress, controls);
      if (maximized) side.append(volume);
      side.append(where);
      let art = null;
      let shownPicture;

      const spotify = connection(context, draw);
      const { send } = spotify;

      slider.addEventListener("change", () => send("volume", { percent: Number(slider.value) }, (now) => {
        if (now.device) now.device.volume = Number(slider.value);
      }));

      function tick() {
        const state = spotify.state;
        if (!state?.item) return;
        const at = progressNow(state);
        fill.style.width = `${state.item.duration_ms ? (at / state.item.duration_ms) * 100 : 0}%`;
        elapsed.textContent = clock(at);
        total.textContent = clock(state.item.duration_ms);
      }

      function draw() {
        const state = spotify.state;
        if (!state) return;
        if (!state.connected) return body.replaceChildren(message(state.why));
        if (!state.item) {
          // Nothing is playing anywhere: offer the devices that are awake.
          const idle = element("div", "sp-setup");
          const rows = deviceRows(state, send);
          idle.append(message(rows.length ? "Nothing is playing. Choose where to carry on:" : "Nothing is playing. Open Spotify on a device, or ask Clank for some music."), ...rows);
          return body.replaceChildren(idle);
        }
        if (state.item.picture !== shownPicture || !art) {
          shownPicture = state.item.picture;
          const fresh = cover(state.item.picture, "sp-art");
          if (art) art.replaceWith(fresh);
          art = fresh;
        }
        name.textContent = state.item.name;
        by.textContent = state.item.by;
        album.textContent = state.item.album;
        where.replaceChildren();
        if (state.device) where.append(deviceIcon(state.device), ` ${state.device.name}`);
        const buttons = [
          control("skip-back", "Previous song", () => send("previous")),
          state.playing
            ? control("pause", "Pause", () => send("pause", {}, (now) => {
                now.progress_ms = progressNow(now);
                now.at_ms = Date.now() - clockGap;
                now.playing = false;
              }), "main")
            : control("play", "Play", () => send("play", {}, (now) => {
                now.at_ms = Date.now() - clockGap;
                now.playing = true;
              }), "main"),
          control("skip-forward", "Next song", () => send("next")),
        ];
        if (maximized) {
          const next = { off: "context", context: "track", track: "off" }[state.repeat];
          buttons.unshift(control("shuffle", "Shuffle", () => send("shuffle", { on: !state.shuffle }, (now) => (now.shuffle = !now.shuffle)), state.shuffle ? "on" : ""));
          buttons.push(control(state.repeat === "track" ? "repeat-1" : "repeat", "Repeat", () => send("repeat", { mode: next }, (now) => (now.repeat = next)), state.repeat === "off" ? "" : "on"));
        }
        controls.replaceChildren(...buttons);
        volume.hidden = !state.device?.sets_volume || state.device.volume == null;
        if (!volume.hidden && document.activeElement !== slider) slider.value = String(state.device.volume);
        if (art.parentNode !== wrap) wrap.replaceChildren(art, side);
        if (wrap.parentNode !== body) body.replaceChildren(wrap);
        tick();
      }

      refresh(5, spotify.read);
      every(1000, tick);
    },
  });

  registerWidget("spotify-devices", {
    name: "Spotify devices",
    description: "The speakers, phones and screens your Spotify can play on right now. Tap one to move the music there.",
    accent: "var(--green)",
    title: "Play on",
    size: [5, 3],
    styles: `
      .sp-devices { display: flex; flex-direction: column; height: 100%; overflow-y: auto; scrollbar-width: none; }
    `,
    render(context) {
      const { body, refresh } = context;
      const spotify = connection(context, () => {
        const state = spotify.state;
        if (!state.connected) return body.replaceChildren(message(state.why));
        const rows = deviceRows(state, spotify.send);
        if (!rows.length) return body.replaceChildren(message("No device is awake. Open Spotify on the one you want."));
        const list = element("div", "sp-devices");
        list.append(...rows);
        body.replaceChildren(list);
      });
      refresh(5, spotify.read);
    },
  });

  registerWidget("spotify-playlists", {
    name: "Spotify playlists",
    description: "Your playlists, with covers. Tap one to play it.",
    accent: "var(--green)",
    title: "Playlists",
    size: [5, 5],
    settings: [{ key: "count", label: "How many to show", type: "number", default: 6, min: 1, max: 50, step: 1 }],
    styles: `${ROW_STYLES}
      .sp-lists { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
      .maximized .sp-lists { overflow-y: auto; }
    `,
    render({ body, settings, refresh, load, action, toast, maximized }) {
      refresh(900, async () => {
        const data = await load(PLAYLISTS);
        if (!data.connected) return body.replaceChildren(message(data.why));
        if (!data.playlists.length) return body.replaceChildren(message("No playlists yet"));
        const list = element("div", "sp-lists");
        for (const playlist of data.playlists.slice(0, maximized ? MAXIMIZED_COUNT : settings.count)) {
          list.append(playRow(playlist, action, toast));
        }
        body.replaceChildren(list);
      });
    },
  });

  registerWidget("spotify-recent", {
    name: "Spotify recently played",
    description: "The songs you played lately, newest first. Tap one to play it again.",
    accent: "var(--green)",
    title: "Recently played",
    size: [4, 4],
    settings: [{ key: "count", label: "How many to show", type: "number", default: 5, min: 1, max: 50, step: 1 }],
    styles: `${SHARED_STYLES}${ROW_STYLES}
      .sp-lists { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
      .maximized .sp-lists { overflow-y: auto; }
    `,
    render({ body, settings, refresh, load, action, toast, maximized }) {
      refresh(60, async () => {
        const data = await load(RECENT);
        if (!data.connected) return body.replaceChildren(message(data.why));
        if (!data.songs.length) return body.replaceChildren(message("Nothing played lately"));
        const list = element("div", "sp-lists");
        list.append(...data.songs.slice(0, maximized ? MAXIMIZED_COUNT : settings.count).map((song) => playRow(song, action, toast)));
        body.replaceChildren(list);
      });
    },
  });

  registerWidget("spotify-liked", {
    name: "Spotify liked songs",
    description: "The songs you liked most recently, newest first. Tap one to play it.",
    accent: "var(--green)",
    title: "Recently liked",
    size: [4, 4],
    settings: [{ key: "count", label: "How many to show", type: "number", default: 5, min: 1, max: 50, step: 1 }],
    styles: `${SHARED_STYLES}${ROW_STYLES}
      .sp-lists { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
      .maximized .sp-lists { overflow-y: auto; }
    `,
    render({ body, settings, refresh, load, action, toast, maximized }) {
      refresh(120, async () => {
        const data = await load(LIKED);
        if (!data.connected) return body.replaceChildren(message(data.why));
        if (!data.songs.length) return body.replaceChildren(message("No liked songs yet"));
        const list = element("div", "sp-lists");
        list.append(...data.songs.slice(0, maximized ? MAXIMIZED_COUNT : settings.count).map((song) => playRow(song, action, toast)));
        body.replaceChildren(list);
      });
    },
  });

  // What can be searched for, as Spotify names each and as the display does.
  const SEARCH_KINDS = [
    ["track", "Songs"],
    ["album", "Albums"],
    ["artist", "Artists"],
    ["playlist", "Playlists"],
  ];

  registerWidget("spotify-search", {
    name: "Spotify search",
    description: "Look for a song, an album, an artist or a playlist on Spotify. Tap a result to play it.",
    accent: "var(--green)",
    title: "Search",
    size: [5, 4],
    styles: `${SHARED_STYLES}${ROW_STYLES}
      .sp-search { display: flex; flex-direction: column; gap: 0.5rem; height: 100%; }
      .sp-ask { display: flex; gap: 0.5rem; }
      .sp-ask input { flex: 1; }
      .sp-kinds { display: flex; gap: 0.4rem; }
      .sp-kind { flex: 1; min-width: 0; padding: 0.3rem 0.2rem; border: 1px solid var(--line); border-radius: 0.6rem; background: none; color: var(--muted); font-size: 0.85rem; cursor: pointer; }
      .sp-kind.on { border-color: var(--accent); color: var(--accent); }
      .sp-found { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .sp-found .sp-list { flex: none; height: 3.6rem; }
      .sp-found .message { height: 100%; }
    `,
    render({ body, action, toast }) {
      const wrap = element("div", "sp-search");
      const ask = element("form", "sp-ask");
      const input = element("input", "text-input");
      input.type = "search";
      input.placeholder = "Search Spotify";
      input.enterKeyHint = "search";
      input.autocomplete = "off";
      input.setAttribute("aria-label", "Search Spotify");
      const go = actionButton("", () => ask.requestSubmit(), "icon-button");
      go.setAttribute("aria-label", "Search");
      go.append(icon("search"));
      ask.append(input, go);
      const kinds = element("div", "sp-kinds");
      const found = element("div", "sp-found");
      let kind = "track";
      // Only the newest search may fill the list: an answer that arrives
      // after a later one was asked for is dropped.
      let asked = 0;

      function drawKinds() {
        kinds.replaceChildren(
          ...SEARCH_KINDS.map(([value, label]) => {
            const button = actionButton(label, () => {
              kind = value;
              drawKinds();
              search();
            }, `sp-kind${value === kind ? " on" : ""}`);
            button.dataset.direct = "";
            return button;
          })
        );
      }

      async function search() {
        const query = input.value.trim();
        if (!query) return found.replaceChildren(message("Type a name, then tap a result to play it"));
        const mine = ++asked;
        found.replaceChildren(message("Searching"));
        let results;
        try {
          ({ results } = await action(PLAYER, "search", { query, kind }));
        } catch (error) {
          if (mine === asked) found.replaceChildren(message(error.message));
          return;
        }
        if (mine !== asked) return;
        if (!results.length) return found.replaceChildren(message("Nothing found"));
        found.replaceChildren(...results.map((result) => playRow(result, action, toast)));
        found.scrollTop = 0;
      }

      ask.addEventListener("submit", (event) => {
        event.preventDefault();
        // Puts the on-screen keyboard away, so the results can be seen.
        input.blur();
        search();
      });
      drawKinds();
      wrap.append(ask, kinds, found);
      body.append(wrap);
      search();
    },
  });
}
