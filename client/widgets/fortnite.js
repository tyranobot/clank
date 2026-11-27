"use strict";
// Fortnite: how many are playing, how Battle Royale is doing, whether Epic's
// servers are up, the news, the item shop, the latest update and the map.
// Player counts come from Epic's Fortnite Data API in ten-minute and hourly
// buckets; the rest from fortnite-api.com. See the fortnite sources in config.toml.
{
  const compact = { notation: "compact", maximumFractionDigits: 1 };
  const compactFormat = new Intl.NumberFormat([], compact);
  const wholeFormat = new Intl.NumberFormat([]);
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  // The newest bucket that has a value; Epic leaves the bucket still filling empty.
  function latest(series) {
    for (let i = (series?.length ?? 0) - 1; i >= 0; i--) {
      if (series[i].value != null) return series[i];
    }
    return null;
  }
  const seconds = (series) => series.map((point) => Date.parse(point.timestamp) / 1000);
  const values = (series) => series.map((point) => point.value);
  const total = (series) => (series ?? []).reduce((sum, point) => sum + (point.value ?? 0), 0);
  const highest = (series) => (series ?? []).reduce((best, point) => (point.value != null && (!best || point.value > best.value) ? point : best), null);

  function ago(when) {
    const minutes = Math.max(0, Math.round((Date.now() - when) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    return `${hours} hr ago`;
  }

  function until(when) {
    const left = Math.max(0, when - Date.now());
    const hours = Math.floor(left / 3600000);
    const minutes = Math.floor((left % 3600000) / 60000);
    const secs = Math.floor((left % 60000) / 1000);
    return hours ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${minutes}m ${String(secs).padStart(2, "0")}s`;
  }

  // Item rarity as a palette colour, so the shop reads like the game's own.
  const RARITY = {
    common: "var(--overlay0)", uncommon: "var(--green)", rare: "var(--blue)", epic: "var(--mauve)",
    legendary: "var(--peach)", mythic: "var(--yellow)", icon: "var(--teal)", marvel: "var(--red)",
    dc: "var(--sapphire)", starwars: "var(--lavender)", gaminglegends: "var(--pink)", dark: "var(--pink)",
    frozen: "var(--sky)", lava: "var(--maroon)", shadow: "var(--subtext0)", slurp: "var(--teal)",
  };

  registerWidget("fortnite-players", {
    name: "Fortnite players",
    description: "How many people are in Fortnite right now, with the last day as a line.",
    accent: "var(--blue)",
    title: "Playing Fortnite",
    size: [4, 3],
    settings: [
      { key: "source", label: "Last hour from", type: "source", kind: "fortnite_ccu", default: "fortnite_players" },
      { key: "daySource", label: "Last day from", type: "source", kind: "fortnite_ccu", default: "fortnite_players_day" },
    ],
    styles: `
      .fnp { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .fnp-figure { font-size: min(32cqh, 17cqw); font-weight: 300; line-height: 1.05; }
      .fnp-line { display: flex; flex-wrap: wrap; align-items: center; column-gap: 0.6em; font-size: max(0.85rem, min(10cqh, 4.6cqw)); color: var(--muted); }
      .fnp-line strong { color: var(--text); font-weight: 500; }
      .fnp-line .up { color: var(--green); } .fnp-line .down { color: var(--red); }
      .fnp .sparkline { flex: 1; min-height: 0; margin-top: 3cqh; color: var(--blue); }
      .fnp .kit-chart { flex: 1; margin-top: 1rem; min-height: 50vh; }
      .maximized .fnp-figure { font-size: min(14cqh, 10cqw); }
      .maximized .fnp-line { font-size: min(4cqh, 2.6cqw); }
    `,
    render({ body, settings, refresh, every, load, number, chart, maximized }) {
      refresh(120, async () => {
        const [hour, day] = await Promise.all([load(settings.source || "fortnite_players"), load(settings.daySource || "fortnite_players_day")]);
        const now = latest(hour.inClientPeakCCU);
        if (!now) throw new Error("Epic has no player count yet");
        const inMatch = latest(hour.inMatchPeakCCU);
        const points = hour.inClientPeakCCU.filter((point) => point.value != null);
        const before = points.length > 1 ? points[points.length - 2].value : now.value;
        const change = now.value - before;
        const dayPeak = highest(day.inClientPeakCCU);

        const wrap = element("div", "fnp");
        const figure = element("div", "fnp-figure");
        figure.append(number("online", now.value, { format: compact, flash: true }));
        const line = element("div", "fnp-line");
        line.append(element("span", change >= 0 ? "up" : "down", `${change >= 0 ? "+" : "−"}${compactFormat.format(Math.abs(change))} in 10 min`));
        if (inMatch) {
          const match = element("span");
          match.append(element("strong", "", compactFormat.format(inMatch.value)), " in a match");
          line.append(match);
        }
        const fresh = element("span", "", "");
        line.append(fresh);
        const peakLine = element("div", "fnp-line");
        if (dayPeak) {
          const peak = element("span");
          peak.append("Day's peak ", element("strong", "", compactFormat.format(dayPeak.value)), ` at ${timeFormat.format(new Date(dayPeak.timestamp))}`);
          peakLine.append(peak);
        }
        wrap.append(figure, line, peakLine);
        const daySeries = day.inClientPeakCCU.filter((point) => point.value != null);
        if (maximized) {
          const matchSeries = day.inMatchPeakCCU.filter((point) => point.value != null);
          wrap.append(chart("day", {
            x: seconds(daySeries),
            axes: true,
            measure: "Players",
            series: [
              { label: "In game", values: values(daySeries), colour: "blue", fill: true },
              { label: "In a match", values: daySeries.map((point) => matchSeries.find((m) => m.timestamp === point.timestamp)?.value ?? null), colour: "mauve" },
            ],
          }));
        } else {
          wrap.append(sparkline(values(daySeries)));
        }
        body.replaceChildren(wrap);
        // The count is for a ten-minute window; say how long ago that window closed.
        const closed = Date.parse(now.timestamp) + 600000;
        every(30000, () => { fresh.textContent = ago(closed); });
      });
    },
  });

  registerWidget("fortnite-br", {
    name: "Fortnite Battle Royale",
    description: "Battle Royale itself over the last day: players, matches, hours played.",
    accent: "var(--mauve)",
    title: "Battle Royale, last 24 hours",
    size: [5, 3],
    settings: [{ key: "source", label: "Figures from", type: "source", kind: "fortnite_island", default: "fortnite_br" }],
    styles: `
      .fnbr { display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: 1fr 1fr; gap: 0.4rem 0.8rem; width: 100%; height: 100%; }
      .fnbr-tile { display: flex; flex-direction: column; justify-content: center; min-width: 0; }
      .fnbr-value { font-size: max(1rem, min(17cqh, 8cqw)); font-weight: 300; line-height: 1.1; white-space: nowrap; }
      .fnbr-label { color: var(--muted); font-size: max(0.7rem, min(7cqh, 3.2cqw)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fnbr-tile.lead .fnbr-value { color: var(--mauve); }
      .fnbr-wrap { display: flex; flex-direction: column; width: 100%; height: 100%; gap: 1rem; }
      .fnbr-wrap .kit-chart { flex: 1; min-height: 45vh; }
      .maximized .fnbr-value { font-size: min(8cqh, 5cqw); }
      .maximized .fnbr-label { font-size: min(3cqh, 2cqw); }
    `,
    render({ body, settings, refresh, load, number, chart, maximized }) {
      refresh(900, async () => {
        const data = await load(settings.source || "fortnite_br");
        const peak = latest(data.peakCCU);
        if (!peak) throw new Error("No Battle Royale figures yet");
        const dayPeak = highest(data.peakCCU);
        const avg = latest(data.averageMinutesPerPlayer);
        const players = highest(data.uniquePlayers);
        const tiles = [
          ["now", "Peak this hour", peak.value, compact, true],
          ["peak", "Day's peak", dayPeak.value, compact],
          ["plays", "Matches started", total(data.plays), compact],
          ["hours", "Hours played", total(data.minutesPlayed) / 60, compact],
          ["unique", "Busiest hour, players", players?.value ?? 0, compact],
          ["avg", "Minutes per player", avg?.value ?? 0, { maximumFractionDigits: 1 }],
        ];
        const grid = element("div", "fnbr");
        for (const [key, label, value, format, lead] of tiles) {
          const tile = element("div", lead ? "fnbr-tile lead" : "fnbr-tile");
          const figure = element("div", "fnbr-value");
          figure.append(number(key, value, { format, flash: key === "now" }));
          tile.append(figure, element("div", "fnbr-label", label));
          grid.append(tile);
        }
        if (!maximized) return body.replaceChildren(grid);
        const peaks = data.peakCCU.filter((point) => point.value != null);
        const wrap = element("div", "fnbr-wrap");
        wrap.append(grid, chart("br", { x: seconds(peaks), axes: true, measure: "Players", series: [{ label: "Peak players", values: values(peaks), colour: "mauve", fill: true }] }));
        body.replaceChildren(wrap);
      });
    },
  });

  const STATUS = {
    operational: ["Up", "var(--green)"],
    degraded_performance: ["Slow", "var(--peach)"],
    partial_outage: ["Partly down", "var(--peach)"],
    major_outage: ["Down", "var(--red)"],
    under_maintenance: ["Maintenance", "var(--blue)"],
  };

  registerWidget("fortnite-status", {
    name: "Fortnite servers",
    description: "Whether Fortnite's servers, logins and matchmaking are up, from Epic's status page.",
    accent: "var(--green)",
    title: "Servers",
    size: [3, 3],
    settings: [{ key: "source", label: "Status from", type: "source", kind: "statuspage", default: "epic_status" }],
    styles: `
      .fns { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .fns-head { display: flex; align-items: center; gap: 0.4em; font-size: max(0.95rem, min(13cqh, 8cqw)); font-weight: 500; }
      .fns-list { flex: 1; min-height: 0; overflow: hidden; display: grid; grid-auto-rows: min-content; margin-top: 0.3rem; }
      .fns-row { display: flex; align-items: center; gap: 0.5em; font-size: max(0.72rem, min(7.5cqh, 5.2cqw)); line-height: 1.45; }
      .fns-dot { flex: none; width: 0.55em; height: 0.55em; border-radius: 50%; }
      .fns-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fns-word { color: var(--muted); }
      .fns-incident { color: var(--peach); font-size: max(0.75rem, min(7cqh, 4.6cqw)); margin-top: 0.3rem; }
    `,
    render({ body, settings, refresh, load, notice }) {
      let lastBad = null;
      refresh(300, async () => {
        const data = await load(settings.source || "epic_status");
        const group = data.components?.find((c) => c.group && c.name === "Fortnite");
        if (!group) throw new Error("Epic's status page has no Fortnite section");
        const parts = data.components.filter((c) => c.group_id === group.id).sort((a, b) => a.position - b.position);
        const bad = parts.filter((c) => c.status !== "operational");
        const wrap = element("div", "fns");
        const head = element("div", "fns-head");
        head.style.color = bad.length ? (bad.some((c) => c.status === "major_outage") ? "var(--red)" : "var(--peach)") : "var(--green)";
        head.append(icon(bad.length ? "triangle-alert" : "circle-check"), element("span", "", bad.length ? `${bad.length} with trouble` : "All systems up"));
        const list = element("div", "fns-list");
        for (const part of parts) {
          const [word, colour] = STATUS[part.status] ?? [part.status, "var(--muted)"];
          const row = element("div", "fns-row");
          const dot = element("span", "fns-dot");
          dot.style.background = colour;
          row.append(dot, element("span", "fns-name", part.name), element("span", "fns-word", word));
          list.append(row);
        }
        wrap.append(head, list);
        for (const incident of data.incidents ?? []) {
          if ((incident.components ?? []).some((c) => c.group_id === group.id) || /fortnite/i.test(incident.name)) {
            wrap.append(element("div", "fns-incident clamp", incident.name));
          }
        }
        body.replaceChildren(wrap);
        const key = bad.map((c) => c.id + c.status).join();
        if (lastBad !== null && key !== lastBad && bad.length) notice();
        lastBad = key;
      });
    },
  });

  registerWidget("fortnite-news", {
    name: "Fortnite news",
    description: "What the game's own news screen says right now. Tap one to read it.",
    accent: "var(--sky)",
    title: "In the game now",
    size: [3, 5],
    settings: [{ key: "source", label: "News from", type: "source", kind: "fortnite_news", default: "fortnite_news" }],
    styles: `
      .fnn { display: flex; flex-direction: column; gap: 0.6rem; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .fnn-item { display: block; text-align: left; background: none; border: 0; padding: 0; color: inherit; font: inherit; }
      .fnn-item img { display: block; width: 100%; aspect-ratio: 9 / 5; object-fit: cover; border-radius: 0.5rem; background: var(--line); }
      .fnn-title { font-weight: 500; margin-top: 0.3rem; font-size: max(0.85rem, min(5cqh, 7cqw)); }
      .fnn-body { color: var(--muted); font-size: max(0.75rem, min(4cqh, 5.5cqw)); }
      .fnn-rest .fnn-item { display: flex; gap: 0.6rem; align-items: center; }
      .fnn-rest .fnn-item img { width: 38%; flex: none; }
      .fnn-rest .fnn-title { margin-top: 0; }
      .fnn-rest { display: flex; flex-direction: column; gap: 0.5rem; }
      .maximized .fnn { overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr)); align-content: start; }
      .fnn-large { display: block; width: 100%; border-radius: 0.6rem; margin-bottom: 1rem; }
    `,
    render({ body, settings, refresh, load, expand, maximized }) {
      refresh(1800, async () => {
        const data = await load(settings.source || "fortnite_news");
        const items = (data.data?.motds ?? []).filter((m) => !m.hidden).sort((a, b) => b.sortingPriority - a.sortingPriority);
        if (!items.length) return body.replaceChildren(message("No news in the game right now"));
        const open = (item) => () => expand(item.title, (content) => {
          const image = element("img", "fnn-large");
          image.src = item.image;
          image.alt = "";
          content.append(image, element("p", "", item.body));
        });
        const card = (item, withBody) => {
          const button = element("button", "fnn-item");
          button.type = "button";
          button.addEventListener("click", open(item));
          const image = element("img");
          image.src = item.tileImage || item.image;
          image.alt = "";
          image.loading = "lazy";
          const text = element("div");
          text.append(element("div", "fnn-title clamp", item.title));
          if (withBody) text.append(element("div", "fnn-body clamp", item.body));
          button.append(image, text);
          return button;
        };
        const wrap = element("div", "fnn");
        if (maximized) {
          for (const item of items) wrap.append(card(item, true));
        } else {
          const rest = element("div", "fnn-rest");
          for (const item of items.slice(1)) rest.append(card(item, false));
          wrap.append(card(items[0], true), rest);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  // One shop offer as a name, what it is, its rarity and its price.
  function offer(entry) {
    const item = entry.brItems?.[0];
    const track = entry.tracks?.[0];
    const other = entry.instruments?.[0] ?? entry.cars?.[0] ?? entry.legoKits?.[0];
    const name = entry.bundle?.name ?? item?.name ?? track?.title ?? other?.name ?? "Offer";
    const kind = entry.bundle ? "Bundle" : item?.type?.displayValue ?? (track ? "Jam Track" : other?.type?.displayValue ?? "");
    const rarity = item?.rarity?.value ?? other?.rarity?.value ?? "common";
    const image = entry.bundle?.image ?? entry.newDisplayAsset?.renderImages?.[0]?.image ?? item?.images?.smallIcon ?? track?.albumArt ?? other?.images?.small;
    return { name, kind, rarity, image, price: entry.finalPrice, regular: entry.regularPrice, out: Date.parse(entry.outDate), section: entry.layout?.name ?? "" };
  }

  registerWidget("fortnite-shop", {
    name: "Fortnite item shop",
    description: "Today's item shop: what is in it, what it costs, what is on sale and when it changes.",
    accent: "var(--yellow)",
    title: "Item shop",
    size: [4, 5],
    settings: [
      { key: "source", label: "Shop from", type: "source", kind: "fortnite_shop", default: "fortnite_shop" },
      { key: "order", label: "Show first", type: "select", default: "sale", options: [["sale", "On sale, then dearest"], ["dearest", "Dearest"], ["leaving", "Leaving soonest"]] },
    ],
    styles: `
      .fnshop { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .fnshop-head { display: flex; flex-wrap: wrap; column-gap: 0.8em; color: var(--muted); font-size: max(0.75rem, min(4cqh, 5cqw)); margin-bottom: 0.4rem; }
      .fnshop-head strong { color: var(--text); font-weight: 500; }
      .fnshop-head .fnshop-reset strong { color: var(--yellow); font-variant-numeric: tabular-nums; }
      .fnshop-list { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 0.35rem; }
      .maximized .fnshop-list { overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); align-content: start; }
      .fnshop-row { display: flex; align-items: center; gap: 0.55rem; min-width: 0; }
      .fnshop-row img { flex: none; width: max(2.2rem, min(9cqh, 13cqw)); aspect-ratio: 1; object-fit: cover; border-radius: 0.4rem; border-bottom: 3px solid var(--rarity); background: var(--surface0); }
      .fnshop-main { flex: 1; min-width: 0; }
      .fnshop-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: max(0.8rem, min(4.2cqh, 5.6cqw)); }
      .fnshop-kind { color: var(--rarity); font-size: max(0.7rem, min(3.4cqh, 4.4cqw)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fnshop-price { text-align: right; font-variant-numeric: tabular-nums; font-size: max(0.8rem, min(4.2cqh, 5.6cqw)); white-space: nowrap; }
      .fnshop-price s { display: block; color: var(--muted); font-size: 0.8em; }
      .fnshop-price.sale { color: var(--green); }
    `,
    render({ body, settings, refresh, every, load, number, maximized }) {
      refresh(3600, async () => {
        const data = await load(settings.source || "fortnite_shop");
        const entries = (data.data?.entries ?? []).map(offer);
        if (!entries.length) throw new Error("The shop is empty right now");
        const order = {
          sale: (a, b) => (b.regular - b.price) - (a.regular - a.price) || b.price - a.price,
          dearest: (a, b) => b.price - a.price,
          leaving: (a, b) => a.out - b.out || b.price - a.price,
        }[settings.order] ?? ((a, b) => b.price - a.price);
        const sorted = [...entries].sort(order);
        const onSale = entries.filter((e) => e.price < e.regular).length;
        const value = entries.reduce((sum, e) => sum + e.price, 0);
        const sections = new Set(entries.map((e) => e.section)).size;

        const wrap = element("div", "fnshop");
        const head = element("div", "fnshop-head");
        const count = element("span");
        count.append(number("offers", entries.length), " offers");
        const sale = element("span");
        sale.append(element("strong", "", String(onSale)), " on sale");
        const all = element("span");
        all.append(element("strong", "", compactFormat.format(value)), " V-Bucks for everything");
        const reset = element("span", "fnshop-reset");
        const left = element("strong", "", "");
        reset.append("Resets in ", left);
        head.append(count, sale, reset);
        if (maximized) head.append(all, element("span", "", `${sections} sections`));
        const list = element("div", "fnshop-list");
        for (const entry of sorted.slice(0, maximized ? 120 : 14)) {
          const row = element("div", "fnshop-row");
          row.style.setProperty("--rarity", RARITY[entry.rarity] ?? "var(--overlay0)");
          const image = element("img");
          if (entry.image) image.src = entry.image;
          image.alt = "";
          image.loading = "lazy";
          const main = element("div", "fnshop-main");
          main.append(element("div", "fnshop-name", entry.name), element("div", "fnshop-kind", [entry.kind, entry.section].filter(Boolean).join(" · ")));
          const price = element("div", entry.price < entry.regular ? "fnshop-price sale" : "fnshop-price", `${wholeFormat.format(entry.price)} V`);
          if (entry.price < entry.regular) price.append(element("s", "", wholeFormat.format(entry.regular)));
          row.append(image, main, price);
          list.append(row);
        }
        wrap.append(head, list);
        body.replaceChildren(wrap);
        // The shop turns over at midnight UTC; count down to it between fetches.
        every(1000, () => {
          const next = new Date();
          next.setUTCHours(24, 0, 0, 0);
          left.textContent = until(next.getTime());
        });
      });
    },
  });

  registerWidget("fortnite-update", {
    name: "Fortnite update",
    description: "The game's current version and season, and what the latest update added.",
    accent: "var(--peach)",
    title: "This update",
    size: [3, 2],
    settings: [{ key: "source", label: "Cosmetics from", type: "source", kind: "fortnite_cosmetics", default: "fortnite_new" }],
    styles: `
      .fnup { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .fnup-version { font-size: max(1.1rem, min(26cqh, 14cqw)); font-weight: 300; line-height: 1.1; }
      .fnup-season { color: var(--peach); font-size: max(0.8rem, min(11cqh, 6.5cqw)); }
      .fnup-counts { display: flex; flex-wrap: wrap; column-gap: 0.7em; color: var(--muted); font-size: max(0.72rem, min(9.5cqh, 5.5cqw)); margin-top: auto; }
      .fnup-counts strong { color: var(--text); font-weight: 500; }
      .fnup-items { display: grid; grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr)); gap: 0.6rem; margin-top: 1rem; overflow: auto; }
      .fnup-item { display: flex; flex-direction: column; align-items: center; text-align: center; font-size: 0.8rem; }
      .fnup-item img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 0.5rem; border-bottom: 3px solid var(--rarity); background: var(--surface0); }
      .maximized .fnup-version { font-size: min(10cqh, 7cqw); }
      .maximized .fnup-season, .maximized .fnup-counts { font-size: min(3.5cqh, 2.4cqw); }
    `,
    render({ body, settings, refresh, load, maximized }) {
      refresh(3600, async () => {
        const data = (await load(settings.source || "fortnite_new")).data;
        if (!data) throw new Error("No update information");
        const version = data.build?.match(/Release-([\d.]+)/)?.[1] ?? "";
        const intro = data.items?.br?.find((item) => item.introduction)?.introduction;
        const wrap = element("div", "fnup");
        wrap.append(element("div", "fnup-version", version ? `Version ${version}` : "Latest update"));
        if (intro) wrap.append(element("div", "fnup-season", `Chapter ${intro.chapter}, Season ${intro.season}`));
        const counts = element("div", "fnup-counts");
        const names = { br: "new cosmetics", tracks: "Jam Tracks", cars: "car parts", instruments: "instruments", lego: "LEGO styles" };
        for (const [key, label] of Object.entries(names)) {
          const n = data.items?.[key]?.length;
          if (!n) continue;
          const span = element("span");
          span.append(element("strong", "", String(n)), ` ${label}`);
          counts.append(span);
        }
        wrap.append(counts);
        if (maximized) {
          const grid = element("div", "fnup-items");
          for (const item of data.items?.br ?? []) {
            const cell = element("div", "fnup-item");
            cell.style.setProperty("--rarity", RARITY[item.rarity?.value] ?? "var(--overlay0)");
            const image = element("img");
            image.src = item.images?.smallIcon ?? item.images?.icon;
            image.alt = "";
            image.loading = "lazy";
            cell.append(image, element("div", "", item.name), element("div", "fnup-season", item.type?.displayValue ?? ""));
            grid.append(cell);
          }
          wrap.append(grid);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("fortnite-map", {
    name: "Fortnite map",
    description: "The current Battle Royale island with its named places.",
    accent: "var(--teal)",
    title: "The island",
    size: [3, 5],
    settings: [{ key: "source", label: "Map from", type: "source", kind: "fortnite_map", default: "fortnite_map" }],
    styles: `
      .fnmap { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .fnmap img { flex: 1; min-height: 0; width: 100%; object-fit: contain; }
      .fnmap-count { color: var(--muted); font-size: max(0.75rem, min(4cqh, 5.5cqw)); text-align: center; }
      .maximized .fnmap { flex-direction: row; gap: 1.5rem; }
      .fnmap-list { columns: 2; font-size: 0.9rem; line-height: 1.6; color: var(--muted); align-self: center; }
    `,
    render({ body, settings, refresh, load, maximized }) {
      refresh(21600, async () => {
        const data = (await load(settings.source || "fortnite_map")).data;
        if (!data?.images) throw new Error("No map right now");
        const wrap = element("div", "fnmap");
        const image = element("img");
        image.src = data.images.pois || data.images.blank;
        image.alt = "The Fortnite island";
        const named = (data.pois ?? []).filter((poi) => poi.id.includes(".POI."));
        wrap.append(image);
        if (maximized) {
          const list = element("div", "fnmap-list");
          for (const poi of [...data.pois].sort((a, b) => a.name.localeCompare(b.name))) list.append(element("div", "", poi.name));
          wrap.append(list);
        } else {
          wrap.append(element("div", "fnmap-count", `${named.length} named places, ${(data.pois?.length ?? 0) - named.length} landmarks`));
        }
        body.replaceChildren(wrap);
      });
    },
  });
}
