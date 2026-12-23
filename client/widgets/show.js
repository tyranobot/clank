"use strict";
// Ready-made widgets that show anything. Each reads any source (or a list
// written in the layout) and is told which field goes where, so a new
// dashboard needs data and a layout and no new code. docs/dashboard-design.md
// has every setting with examples.
//
// What they have in common:
//   source, values   the source to read, and values to send it
//   rows             the way to the list in its data ("events", "data.0.items")
//   items            instead of a source: the things themselves, written out
//   any text         may hold fields of the thing: "{name}", "{size.km|1} km"
//   page             what a tap on a thing opens (see thingPage)
{
  // ---- Fields: "{a.b.0|format}" filled from a thing ----

  const FIELD = /\{([^{}]+)\}/g;

  function follow(value, path) {
    if (!path || path === ".") return value;
    let at = value;
    for (const step of path.split(".")) {
      if (at === null || at === undefined) return undefined;
      at = at[step];
    }
    return at;
  }

  // A moment in any of the ways sources write one: words, seconds or
  // milliseconds since 1970. A bare date is that day here, not in Greenwich.
  function momentOf(value) {
    if (typeof value === "number" || /^\d{9,13}$/.test(value)) return new Date(Number(value) > 1e11 ? Number(value) : Number(value) * 1000);
    const text = String(value ?? "");
    return new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T12:00` : text);
  }

  const say = (options) => {
    const format = new Intl.DateTimeFormat([], options);
    return (value) => {
      const moment = momentOf(value);
      return Number.isNaN(moment.getTime()) ? "" : format.format(moment);
    };
  };
  const plain = (options) => {
    const format = new Intl.NumberFormat([], options);
    return (value) => (value === "" || !Number.isFinite(Number(value)) ? "" : format.format(Number(value)));
  };

  const FORMATS = {
    number: plain({ maximumFractionDigits: 1 }),
    compact: plain({ notation: "compact", maximumFractionDigits: 1 }),
    money: plain({ style: "currency", currency: "USD", maximumFractionDigits: 2 }),
    percent: (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : ""),
    share: (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 100)}%` : ""),
    date: say({ month: "short", day: "numeric" }),
    fulldate: say({ weekday: "long", month: "long", day: "numeric", year: "numeric" }),
    day: say({ weekday: "short" }),
    year: say({ year: "numeric" }),
    time: say({ hour: "numeric", minute: "2-digit" }),
    datetime: say({ weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
    ago: (value) => (Number.isNaN(momentOf(value).getTime()) ? "" : timeAgo(momentOf(value).getTime())),
    until: (value) => (Number.isNaN(momentOf(value).getTime()) ? "" : countdown(momentOf(value))),
    upper: (value) => String(value).toUpperCase(),
    lower: (value) => String(value).toLowerCase(),
    title: (value) => String(value).toLowerCase().replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase()),
    plain: (value) => plainText(String(value)),
    count: (value) => String(Array.isArray(value) ? value.length : 0),
    list: (value) => (Array.isArray(value) ? value.join(", ") : String(value)),
  };

  // One "|format", some of which take an argument after a colon.
  function formatted(value, format) {
    const [name, ...rest] = format.split(":");
    const given = rest.join(":");
    if (/^\d$/.test(name)) return plain({ minimumFractionDigits: Number(name), maximumFractionDigits: Number(name) })(value);
    if (name === "times") return Number(value) * Number(given);
    if (name === "plus") return Number(value) + Number(given);
    if (name === "short") return String(value).length > Number(given) ? `${String(value).slice(0, Number(given)).trimEnd()}…` : String(value);
    // map:Go=green,Hold=yellow,*=muted
    if (name === "map") {
      const pairs = given.split(",").map((pair) => pair.split("=").map((part) => part.trim()));
      return (pairs.find(([from]) => from === String(value)) ?? pairs.find(([from]) => from === "*"))?.[1] ?? "";
    }
    // steps:3=green,5=yellow,*=red  (up to 3, up to 5, anything more)
    if (name === "steps") {
      const pairs = given.split(",").map((pair) => pair.split("=").map((part) => part.trim()));
      return pairs.find(([top]) => top === "*" || Number(value) <= Number(top))?.[1] ?? "";
    }
    return FORMATS[name] ? FORMATS[name](value) : value;
  }

  // The value a "{field|format|format}" stands for in a thing.
  function valueIn(thing, inside) {
    const [path, ...formats] = inside.split("|").map((part) => part.trim());
    let value = follow(thing, path);
    if (value === null || value === undefined) return "";
    for (const format of formats) value = formatted(value, format);
    return value;
  }

  // Words with their fields filled in. A line whose every field came back
  // empty is empty, so " · 3 miles" is never left with nothing before it.
  function words(template, thing) {
    if (template === undefined || template === null) return "";
    const text = String(template);
    let asked = 0;
    let found = 0;
    const filled = text.replace(FIELD, (whole, inside) => {
      asked += 1;
      const value = valueIn(thing, inside);
      if (value === "" || (typeof value === "object" && value !== null)) return "";
      found += 1;
      return String(value);
    });
    if (asked && !found) return "";
    return filled.replace(/\s+·\s*$|^\s*·\s+/g, "").trim();
  }

  // A number out of a thing: "{size}", "size" or "{size|times:2}".
  function amount(template, thing) {
    if (typeof template === "number") return template;
    if (!template) return NaN;
    const [, inside] = /^\{([^{}]+)\}$/.exec(template) ?? [null, template];
    const value = valueIn(thing, inside);
    return value === "" || value === null ? NaN : Number(value);
  }

  function colourFor(settings, thing, index, fallback) {
    if (settings.colour === "each") return turn(index);
    return words(settings.colour, thing) || fallback;
  }

  // ---- Reading ----

  async function thingsOf(settings, load) {
    if (Array.isArray(settings.items) && settings.items.length) return settings.items.map((item) => (typeof item === "string" ? { text: item } : item));
    if (!settings.source) throw new Error("Choose a source in this widget's settings");
    const data = await load(settings.source, settings.values);
    const at = follow(data, settings.rows ?? "");
    // One thing alone, such as a picture of the day, is a list of one.
    const found = settings.single && at && typeof at === "object" && !Array.isArray(at) ? [at] : at;
    let things = Array.isArray(found) ? found : found && typeof found === "object" ? Object.entries(found).map(([key, value]) => (value && typeof value === "object" && !Array.isArray(value) ? { key, ...value } : { key, value })) : null;
    if (!things) throw new Error(`There is no list at "${settings.rows ?? ""}" in ${settings.source}`);
    things = things.filter((thing) => thing !== null && thing !== undefined).map((thing) => (typeof thing === "object" ? thing : { value: thing }));
    if (settings.sort) {
      const down = settings.sort.startsWith("-");
      const path = settings.sort.replace(/^-/, "");
      const key = (thing) => follow(thing, path) ?? "";
      const both = (one, other) => (typeof one === "number" && typeof other === "number" ? one - other : String(one).localeCompare(String(other), undefined, { numeric: true }));
      things.sort((one, other) => both(key(one), key(other)) * (down ? -1 : 1));
    }
    return things;
  }

  // The article about a thing, by its name: a picture, a few sentences and
  // where to read on. Null when there is none, which is no failure.
  const ARTICLES = "article";

  // Articles found so far, by the name asked for, so that a picture on a tile
  // and the page behind it are one question. Kept while the page is open.
  const articles = new Map();
  const KEPT_ARTICLES = 300;
  const AT_ONCE = 20;

  // How a name is said, in marks few can read, is left out.
  const readable = (text) => text.replace(/\s*\((?=[^()]*[[ˈˌː])[^()]*\)/g, "");

  async function askArticles(names, load) {
    const found = await load(ARTICLES, { page: names.join("|") });
    const renamed = new Map((found?.renamed ?? []).map(({ from, to }) => [from, to]));
    const pages = new Map((found?.pages ?? []).map((page) => [page.title, page]));
    for (const name of names) {
      // A name may be put right and then lead on to another article.
      let title = name;
      for (let step = 0; step < 3 && renamed.has(title); step += 1) title = renamed.get(title);
      const page = pages.get(title);
      articles.set(name, page?.text ? { ...page, text: readable(page.text) } : null);
    }
    while (articles.size > KEPT_ARTICLES) articles.delete(articles.keys().next().value);
  }

  let missed = 0;
  const [AGAIN_MS, MOST_AGAIN] = [75_000, 3];

  // refresh() for a widget with pictures. Wikipedia turns people away for a
  // minute when asked too often, so one drawn without its pictures is drawn
  // again soon, and not at its next refresh, which may be hours off.
  function lookingAgain({ refresh, body }) {
    return (seconds, task) => {
      let tries = 0;
      const draw = async () => {
        const before = missed;
        await task();
        if (missed === before) tries = 0;
        else if (tries < MOST_AGAIN) {
          tries += 1;
          setTimeout(() => body.isConnected && draw().catch(() => {}), AGAIN_MS);
        }
      };
      refresh(seconds, draw);
    };
  }

  async function findArticles(names, load) {
    const wanted = [...new Set(names)].filter((name) => name && !articles.has(name));
    for (let at = 0; at < wanted.length; at += AT_ONCE) {
      try {
        await askArticles(wanted.slice(at, at + AT_ONCE), load);
      } catch {
        missed += 1; // Not reached just now: see lookingAgain.
        return;
      }
    }
  }

  // What an article is asked for by. "|" would divide it into two.
  const articleName = (settings, thing) => words(settings.article, thing).replaceAll("|", " ").trim().slice(0, 70);

  async function articleOf(name, load) {
    await findArticles([name], load);
    return articles.get(name) ?? null;
  }

  const PICTURED = 24;

  // Each thing's own picture, or the one at the head of its article.
  async function withPictures(settings, things, load) {
    const wanted = things.slice(0, PICTURED);
    const own = (thing) => words(settings.picture, thing);
    const nameOf = (thing) => articleName(settings, thing);
    await findArticles(wanted.filter((thing) => !own(thing)).map(nameOf), load);
    return new Map(wanted.map((thing) => [thing, own(thing) || articles.get(nameOf(thing))?.picture || null]));
  }

  // ---- The page a tap on a thing opens ----
  //
  // Its picture, its figures (`facts`: [["Distance", "{km|compact} km"]]), its
  // words (`more`), what its article says (`article`: the name to look up),
  // and buttons: `link` to read it in full, `ask` to hand Clank a request.

  function thingPage(context, thing, title) {
    context.detail(title || "More", (content) => fillPage(context, content, thing, title));
  }

  async function fillPage(context, content, thing, title) {
    const { settings, load, open, ask } = context;
    const article = await articleOf(articleName(settings, thing), load);
    const url = words(settings.largePicture, thing) || words(settings.picture, thing) || article?.picture;
    const page = element("div", "show-page");
    if (url) page.append(photo(url, { width: 1100, className: "show-page-picture", icon: words(settings.icon, thing) || "image" }));
    const side = element("div", "show-page-words");
    const pairs = (settings.facts ?? []).map(([label, template]) => [label, words(template, thing)]);
    if (pairs.some(([, value]) => value)) side.append(facts(pairs));
    for (const text of [words(settings.more ?? settings.text, thing), article?.text]) {
      if (text) side.append(element("p", "show-page-text", text));
    }
    const buttons = element("div", "show-page-buttons");
    const link = words(settings.link, thing);
    if (/^https?:\/\//.test(link)) buttons.append(actionButton(settings.linkLabel ?? "Read more", () => open(link), "button primary"));
    if (article?.link) buttons.append(actionButton("Wikipedia", () => open(article.link)));
    const request = words(settings.ask, thing) || `Tell me something interesting about ${title}`;
    buttons.append(actionButton(settings.askLabel ?? "Ask Clank", () => ask(request)));
    side.append(buttons);
    page.append(side);
    content.replaceChildren(page);
  }

  const titleOf = (settings, thing) => words(settings.name ?? "{name}", thing) || words("{title}", thing) || words("{text}", thing) || words("{key}", thing);

  // Things written out in the layout use these names for their own parts, so
  // that a widget of them need not be told which is which.
  const WRITTEN = { text: "{text}", tag: "{tag}", icon: "{icon}", colour: "{colour}", picture: "{picture}", link: "{link}", article: "{article}", figure: "{figure}", more: "{more}" };

  function withDefaults(settings) {
    if (!Array.isArray(settings.items)) return settings;
    const some = Object.entries(WRITTEN).filter(([key]) => settings.items.some((item) => item?.[key] !== undefined) && settings[key] === undefined);
    return { ...Object.fromEntries(some), ...settings };
  }

  // What every widget here takes; the rest is written in the layout.
  const SOURCE = { key: "source", label: "Source", type: "source", hint: "Not needed when the things are written in the layout" };
  const COUNT = (number) => ({ key: "count", label: "How many on the tile", type: "number", default: number });
  const EVERY = 600;

  // A widget of things: reads them, keeps the first few on a tile, and draws.
  // A tile shows only what it can show whole; the rest is there when it fills
  // the screen. The first line of things always stays, however short the tile.
  function fitWhole(body) {
    const list = body.querySelector(".g-cards, .g-bars, .g-timeline, .show-rows");
    if (!list) return;
    const parts = [...list.children];
    for (const part of parts) part.hidden = false;
    // Spread out to fill the tile, they would all seem to reach its end.
    list.classList.add("show-measured");
    const end = body.getBoundingClientRect().bottom + 2;
    const first = parts[0]?.getBoundingClientRect().top;
    const over = parts.filter((part) => {
      const at = part.getBoundingClientRect();
      return at.top > first + 2 && at.bottom - (parseFloat(getComputedStyle(part).paddingBottom) || 0) > end;
    });
    // Nothing after the first that does not fit: an order with a gap misleads.
    const from = parts.indexOf(over[0]);
    if (from > 0) for (const part of parts.slice(from)) part.hidden = true;
    list.classList.remove("show-measured");
  }

  function showThings(type, definition, draw) {
    registerWidget(type, {
      size: [4, 4],
      ...definition,
      settings: [SOURCE, ...(definition.settings ?? [])],
      render(given) {
        const context = { ...given, settings: withDefaults(given.settings), refresh: lookingAgain(given) };
        const { body, settings, refresh, maximized, load } = context;
        if (!maximized) new ResizeObserver(() => fitWhole(body)).observe(body);
        refresh(settings.seconds ?? EVERY, async () => {
          const all = await thingsOf(settings, load);
          if (!all.length) return body.replaceChildren(message(settings.empty ?? "Nothing to show right now"));
          const things = settings.count && !maximized ? all.slice(0, settings.count) : all.slice(0, 200);
          const node = await draw({ ...context, things, all, tap: (thing) => () => thingPage(context, thing, titleOf(settings, thing)) });
          if (node) body.replaceChildren(...[node].flat());
          if (!maximized) fitWhole(body);
        });
      },
    });
  }

  // ---- One number ----

  function drawFigure(context, data) {
    const { settings, number, maximized } = context;
    const value = amount(settings.value, data);
    const options = { flash: settings.flash === true, format: { maximumFractionDigits: settings.digits ?? 1, ...(settings.compact ? { notation: "compact" } : {}) } };
    const figure = element("span");
    if (Number.isFinite(value)) figure.append(number("value", value, options));
    else figure.append(words(settings.value, data) || "–");
    // Inside a dial there is room beside the number for a sign, not a word:
    // a longer unit begins the line under it.
    const dial = ["gauge", "ring"].includes(settings.shape) && Number.isFinite(value);
    const below = dial && String(settings.unit ?? "").trim().length > 2;
    if (settings.unit && !below) figure.append(element("small", "", ` ${settings.unit}`));
    const caption = [below ? settings.unit : "", words(settings.caption, data)].filter(Boolean).join(" ");
    const colour = words(settings.colour, data) || "accent";
    if (dial) {
      const [low, high] = [Number(settings.min ?? 0), amount(settings.max ?? 100, data)];
      const drawn = settings.shape === "ring"
        ? ring((value - low) / (high - low || 1), { figure, label: caption, colour, icon: settings.icon })
        : gauge(value, { min: low, max: high, figure, label: caption, colour, bands: settings.bands });
      // In a short, wide tile the words stand beside the dial, not in it.
      const pair = element("div", "show-dial");
      pair.append(drawn);
      if (caption) pair.append(element("div", "show-dial-words", caption));
      return pair;
    }
    const wrap = element("div", `show-figure-wrap${maximized ? " large" : ""}`);
    const line = element("div", "show-figure");
    line.append(figure);
    const name = words(settings.icon, data);
    // Its icon stands beside it, where it costs a short tile no height.
    const head = element("div", "show-figure-head");
    if (name) head.append(badge(name, colour));
    head.append(line);
    wrap.append(head);
    if (caption) wrap.append(element("div", "show-caption", caption));
    const trail = follow(data, settings.trail);
    if (Array.isArray(trail) && !maximized) wrap.append(sparkline(trail.map(Number)));
    return wrap;
  }

  const byMoment = (one, other) => one.at - other.at;

  // Lines or bars over time out of a list of things.
  function drawTrend(context, things, options = {}) {
    const { settings, chart, maximized } = context;
    const points = things.map((thing) => ({ at: momentOf(valueIn(thing, String(settings.time ?? "time").replace(/[{}]/g, ""))).getTime() / 1000, thing })).filter((point) => Number.isFinite(point.at)).sort(byMoment);
    const lines = settings.lines ?? [{ value: settings.value, label: settings.label ?? "Value", unit: settings.unit, bars: settings.bars, colour: settings.colour }];
    const to = points.at(-1)?.at ?? 0;
    const shown = options.days ? points.filter((point) => point.at >= to - options.days * 86400) : points;
    const graph = chart("trend", {
      x: shown.map((point) => point.at),
      axes: maximized || settings.scales === true,
      every: settings.every,
      measure: settings.measure,
      range: settings.range,
      zero: settings.zero,
      series: lines.map((line, index) => ({
        fill: lines.length === 1,
        ...line,
        colour: line.colour ?? (index || lines.length > 1 ? turn(index) : settings.accent || "accent"),
        values: shown.map(({ thing }) => {
          const value = amount(line.value, thing);
          return Number.isFinite(value) ? value : null;
        }),
      })),
    });
    graph.classList.add("show-chart");
    return graph;
  }

  registerWidget("show-figure", {
    name: "A number",
    description: "One number from any source: plain, on a dial or as a ring, with its history behind it.",
    size: [3, 3],
    settings: [
      SOURCE,
      { key: "unit", label: "Unit", type: "text" },
      { key: "shape", label: "Shape", type: "select", default: "plain", options: [["plain", "A large number"], ["gauge", "A dial"], ["ring", "A ring"]] },
    ],
    styles: `
      .show-figure-wrap { display: flex; flex-direction: column; justify-content: center; gap: min(0.5rem, 3cqh); height: 100%; }
      .show-figure-wrap.large { height: auto; }
      .show-dial { display: flex; align-items: center; gap: 0.8rem; height: 100%; min-height: 0; }
      .show-dial-words { display: none; flex: 1; min-width: 0; color: var(--muted); font-size: 0.95rem; line-height: 1.3; }
      @container (max-height: 9rem) and (min-aspect-ratio: 1.5) {
        .show-dial > .g-dial { --g-label: none; --g-figure: 24cqmin; flex: none; width: auto; aspect-ratio: 1.1; }
        .show-dial-words { display: block; }
      }
      .show-figure-head { display: flex; flex: none; align-items: center; gap: 0.7rem; min-width: 0; }
      .show-figure-head .g-badge { width: min(2.6rem, 32cqh); height: min(2.6rem, 32cqh); font-size: min(1.4rem, 18cqh); }
      .show-figure { min-width: 0; overflow: hidden; font-size: min(36cqh, 21cqw); font-weight: 600; line-height: 1.05; white-space: nowrap; }
      .show-figure-wrap.large .show-figure { font-size: min(16cqh, 14cqw); }
      .show-figure small { color: var(--muted); font-size: max(0.75rem, 0.42em); font-weight: 500; }
      .show-caption { display: -webkit-box; flex: none; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; color: var(--muted); font-size: max(0.85rem, min(9cqh, 5cqw)); line-height: 1.3; }
      .show-figure-wrap .sparkline { flex: 1 1 0; max-height: 34cqh; }
      @container (max-height: 7rem) { .show-caption { -webkit-line-clamp: 1; } .show-figure-wrap .sparkline { display: none; } }
      .show-study { display: flex; flex-direction: column; gap: 1.2rem; height: 100%; }
      .show-study > .show-dial-box { flex: 1 1 0; min-height: 0; }
      .show-study > .show-chart-box { display: flex; flex: 1.4 1 0; flex-direction: column; min-height: 14rem; }
      .show-study > .show-buttons { flex: none; }
      .show-buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, ask } = context;
      let last;
      refresh(settings.seconds ?? EVERY, async () => {
        const data = settings.source ? follow(await load(settings.source, settings.values), settings.at ?? "") : settings.data ?? {};
        const node = drawFigure(context, data);
        const value = amount(settings.value, data);
        // A goal reached while someone is looking is worth a cheer.
        const goal = settings.goal === undefined ? NaN : amount(settings.goal, data);
        if (last !== undefined && last < goal && value >= goal) celebrate(body.closest(".widget"));
        last = value;
        if (!maximized) return body.replaceChildren(node);
        const study = element("div", "show-study");
        if (node.classList.contains("g-dial")) {
          const box = element("div", "show-dial-box");
          box.append(node);
          study.append(box);
        } else study.append(node);
        if (settings.facts) study.append(facts(settings.facts.map(([label, template]) => [label, words(template, data)])));
        const past = settings.history;
        if (past) {
          const things = await thingsOf(past, load);
          const box = element("div", "show-chart-box");
          box.append(drawTrend({ ...context, settings: { label: settings.title ?? "Value", unit: settings.unit ? ` ${settings.unit}` : undefined, measure: settings.unit ? undefined : settings.title ?? "Value", ...past } }, things));
          study.append(box);
        }
        const buttons = element("div", "show-buttons");
        buttons.append(actionButton("Ask Clank", () => ask(words(settings.ask, data) || `Tell me about ${settings.title ?? "this number"}: it is ${words(settings.value, data) || value} ${settings.unit ?? ""}`)));
        study.append(buttons);
        body.replaceChildren(study);
      });
    },
  });

  // ---- Over time ----

  registerWidget("show-trend", {
    name: "A chart over time",
    description: "Lines or bars over time from any source, with a choice of ranges.",
    size: [6, 3],
    settings: [SOURCE],
    styles: `
      .show-chart-wrap { display: flex; flex-direction: column; gap: 0.6rem; height: 100%; }
      .show-chart-wrap .choice { flex: none; align-self: flex-start; }
      .show-chart-wrap > .kit-chart { flex: 1; min-height: 0; }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized } = context;
      // How many days back may be looked at; 0 is all there is.
      const ranges = settings.ranges ?? [];
      let days = settings.days ?? 0;
      const wrap = element("div", "show-chart-wrap");
      const redraw = async () => {
        const graph = drawTrend(context, await thingsOf(settings, load), { days });
        const row = maximized && ranges.length ? [choice(ranges.map((range) => [range, range ? (range >= 360 ? `${Math.round(range / 365)} yr` : `${range} days`) : "All"]), days, (picked) => ((days = picked), redraw()))] : [];
        wrap.replaceChildren(...row, graph);
        if (!wrap.isConnected) body.replaceChildren(wrap);
      };
      refresh(settings.seconds ?? EVERY, redraw);
    },
  });

  // ---- Many things ----

  showThings("show-bars", { name: "Ranked bars", description: "Things from any source in order of size, each with a bar.", settings: [COUNT(6)], styles: ".maximized .show-bars-wrap { padding-bottom: 1rem; }" }, async ({ settings, things, all, tap, load }) => {
    const pictures = settings.picture || settings.pictures ? await withPictures(settings, things, load) : new Map();
    const values = all.map((thing) => Math.abs(amount(settings.value, thing)) || 0);
    return rankBars(
      things.map((thing, index) => ({
        label: titleOf(settings, thing),
        note: words(settings.text, thing),
        value: amount(settings.value, thing),
        text: words(settings.figure ?? `{${String(settings.value).replace(/[{}]/g, "")}|number}`, thing) + (settings.unit ? ` ${settings.unit}` : ""),
        colour: colourFor(settings, thing, index),
        icon: words(settings.icon, thing),
        picture: pictures.get(thing),
        onTap: tap(thing),
      })),
      { max: settings.max ?? Math.max(...values, 0) }
    );
  });

  showThings("show-columns", { name: "Columns", description: "A column for each of a few things, side by side.", size: [6, 3], settings: [COUNT(10)] }, ({ settings, things, tap }) =>
    columns(
      things.map((thing, index) => ({
        label: titleOf(settings, thing),
        value: amount(settings.value, thing),
        text: words(settings.figure ?? `{${String(settings.value).replace(/[{}]/g, "")}|compact}`, thing),
        colour: colourFor(settings, thing, index),
        onTap: tap(thing),
      }))
    )
  );

  showThings("show-parts", { name: "Parts of a whole", description: "A ring divided among a few things.", settings: [COUNT(6)] }, ({ settings, things, all, tap }) => {
    const parts = things.map((thing, index) => ({
      label: titleOf(settings, thing),
      value: amount(settings.value, thing),
      text: settings.figure ? words(settings.figure, thing) : undefined,
      colour: words(settings.colour === "each" ? "" : settings.colour, thing) || turn(index),
      onTap: tap(thing),
    }));
    const rest = all.slice(things.length).reduce((sum, thing) => sum + (amount(settings.value, thing) || 0), 0);
    if (rest > 0) parts.push({ label: "Everything else", value: rest, colour: "overlay" });
    return partsRing(parts, { figure: settings.total ?? "", label: settings.totalLabel });
  });

  showThings(
    "show-list",
    {
      name: "A list",
      description: "Things from any source as rows, with an icon or a picture, a figure and a tag.",
      settings: [COUNT(12)],
      styles: `
        .show-row { display: flex; flex: none; align-items: center; gap: 0.75rem; width: 100%; padding: 0.45rem 0; border: 0; background: none; text-align: left; }
        .show-row:active { opacity: 0.65; }
        .show-row-picture.g-photo { flex: none; width: 2.9rem; height: 2.9rem; border-radius: 0.6rem; }
        .show-row-words { flex: 1; min-width: 0; }
        .show-row-name { overflow: hidden; font-weight: 550; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
        .show-row-text { overflow: hidden; color: var(--muted); font-size: 0.83rem; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
        .show-row-end { display: flex; flex: none; flex-direction: column; align-items: flex-end; gap: 0.2rem; font-weight: 600; }
        .maximized .show-row { padding: 0.7rem 0; font-size: 1.1rem; }
        .maximized .show-row-picture.g-photo { width: 4rem; height: 4rem; }
      `,
    },
    async ({ settings, things, tap, load }) => {
      const pictured = settings.picture || settings.pictures;
      const pictures = pictured ? await withPictures(settings, things, load) : new Map();
      const list = element("div", "show-rows");
      things.forEach((thing, index) => {
        const colour = colourFor(settings, thing, index, settings.accent || "accent");
        const row = actionButton("", tap(thing), "show-row");
        const name = words(settings.icon, thing);
        if (pictured) row.append(photo(pictures.get(thing), { width: 160, className: "show-row-picture", icon: name || "image", colour }));
        else if (name) row.append(badge(name, colour));
        const middle = element("div", "show-row-words");
        middle.append(element("div", "show-row-name", titleOf(settings, thing)));
        const text = words(settings.text, thing);
        if (text) middle.append(element("div", "show-row-text", text));
        row.append(middle);
        const end = element("div", "show-row-end");
        const figure = words(settings.figure, thing);
        if (figure) end.append(element("span", "", figure));
        const label = words(settings.tag, thing);
        if (label) end.append(tag(label, words(settings.tagColour, thing) || colour));
        if (end.childElementCount) row.append(end);
        list.append(row);
      });
      return list;
    }
  );

  showThings("show-cards", { name: "Picture cards", description: "Things from any source as cards, each with its picture.", size: [6, 4], settings: [COUNT(8)] }, async ({ settings, things, tap, load }) => {
    const pictures = await withPictures(settings, things, load);
    return cards(
      things.map((thing, index) => ({
        picture: pictures.get(thing),
        title: titleOf(settings, thing),
        text: words(settings.text, thing),
        tag: words(settings.tag, thing),
        icon: words(settings.icon, thing) || "image",
        colour: colourFor(settings, thing, index, turn(index)),
        onTap: tap(thing),
      }))
    );
  });

  showThings("show-timeline", { name: "A timeline", description: "Things from any source in the order they happen, with what is next marked out.", settings: [COUNT(8)] }, ({ settings, things, all, maximized, tap }) => {
    const path = String(settings.time ?? "time").replace(/[{}]/g, "");
    const at = (thing) => momentOf(valueIn(thing, path)).getTime();
    const now = Date.now();
    const next = settings.history ? null : all.find((thing) => at(thing) >= now);
    // On a tile, what is already over makes way for what is to come.
    const from = maximized || !next ? 0 : Math.max(all.indexOf(next) - (settings.before ?? 0), 0);
    const shown = maximized ? things : all.slice(from, from + things.length);
    return timeline(
      shown.map((thing, index) => ({
        when: words(settings.when ?? `{${path}|datetime}`, thing),
        title: titleOf(settings, thing),
        text: words(settings.text, thing),
        icon: words(settings.icon, thing),
        colour: colourFor(settings, thing, index, settings.accent || "accent"),
        state: settings.history || !Number.isFinite(at(thing)) ? "" : thing === next ? "next" : at(thing) < now ? "done" : "",
        onTap: tap(thing),
      }))
    );
  });

  showThings(
    "show-days",
    {
      name: "A calendar of days",
      description: "A square for each day, fuller for more: a year or a season at a glance.",
      size: [6, 2],
      styles: ".maximized .show-days-box { height: 60%; }",
    },
    ({ settings, all, things, maximized, tap }) => {
      const box = element("div", "show-days-box");
      const path = String(settings.time ?? "date").replace(/[{}]/g, "");
      const days = (maximized ? all : things).slice(-(settings.last ?? 371)).map((thing) => {
        const moment = momentOf(valueIn(thing, path));
        const two = (part) => String(part).padStart(2, "0");
        return { date: Number.isNaN(moment.getTime()) ? "" : `${moment.getFullYear()}-${two(moment.getMonth() + 1)}-${two(moment.getDate())}`, value: amount(settings.value, thing), onTap: tap(thing) };
      });
      const grid = dayGrid(days, { max: settings.max, colour: settings.colour });
      if (!maximized) return grid;
      box.append(grid);
      return box;
    }
  );

  showThings("show-map", { name: "Things on a map", description: "Things from any source where they are, on a real map.", size: [6, 5] }, ({ settings, things, map, maximized, tap }) =>
    map("places", {
      moves: maximized,
      ...(settings.center ? { center: settings.center, zoom: settings.zoom } : {}),
      marks: things.map((thing, index) => ({
        id: index,
        lat: amount(settings.lat ?? "lat", thing),
        lon: amount(settings.lon ?? "lon", thing),
        shape: settings.mark ?? "dot",
        colour: colourFor(settings, thing, index, settings.accent || "accent"),
        size: settings.size ? between(amount(settings.size, thing) || 1, 0.6, 3) : 1,
        label: maximized || things.length <= 12 ? titleOf(settings, thing) : "",
        onTap: maximized ? tap(thing) : undefined,
      })),
    })
  );

  // ---- Pictures ----

  registerWidget("show-pictures", {
    name: "A large picture",
    description: "Pictures from any source filling the tile, one after another; all of them side by side when it fills the screen.",
    size: [6, 5],
    dress: "edge",
    settings: [SOURCE, { key: "turn", label: "Seconds each is shown", type: "number", default: 20 }],
    styles: `
      .show-stage { position: relative; height: 100%; }
      .show-stage > .g-photo { position: absolute; inset: 0; }
      .show-stage > .g-photo.fresh { animation: show-in 0.9s ease; }
      @keyframes show-in { from { opacity: 0; } }
    `,
    render(given) {
      const context = { ...given, settings: withDefaults(given.settings), refresh: lookingAgain(given) };
      const { body, settings, refresh, every, load, maximized } = context;
      let things = [];
      let pictures = new Map();
      let at = 0;
      const dress = (thing, index) => ({ title: settings.words === false ? "" : titleOf(settings, thing), text: settings.words === false ? "" : words(settings.text, thing), tag: words(settings.tag, thing), icon: words(settings.icon, thing) || "image", colour: colourFor(settings, thing, index, settings.accent || "accent") });
      const stage = element("div", "show-stage");
      const show = (fresh) => {
        const thing = things[at % things.length];
        const picture = photo(pictures.get(thing), { ...dress(thing, at), width: 1200, className: fresh ? "fresh" : "" });
        // The one before stays underneath while this one comes in over it.
        while (stage.childElementCount > 1) stage.firstElementChild.remove();
        stage.append(picture);
        setTimeout(() => {
          while (stage.lastElementChild !== picture && stage.childElementCount > 1 && picture.isConnected) stage.firstElementChild.remove();
        }, 1500);
      };
      refresh(settings.seconds ?? EVERY, async () => {
        things = (await thingsOf(settings, load)).slice(0, PICTURED);
        if (!things.length) return body.replaceChildren(message(settings.empty ?? "No pictures right now"));
        pictures = await withPictures(settings, things, load);
        // One picture needs no wall of cards: it opens on its own page.
        if (maximized && things.length === 1) return fillPage(context, body, things[0], titleOf(settings, things[0]));
        if (maximized) {
          return body.replaceChildren(
            cards(things.map((thing, index) => ({ ...dress(thing, index), title: titleOf(settings, thing), text: words(settings.text, thing), picture: pictures.get(thing), onTap: () => thingPage(context, thing, titleOf(settings, thing)) })))
          );
        }
        stage.replaceChildren();
        show(false);
        body.replaceChildren(stage);
      });
      if (!maximized && settings.turn > 0) {
        every(Math.max(settings.turn, 6) * 1000, () => {
          if (things.length < 2 || !isOnScreen() || !stage.isConnected) return;
          at += 1;
          show(true);
        });
      }
    },
  });

  // ---- Words worth reading, one at a time ----

  registerWidget("show-facts", {
    name: "Did you know",
    description: "Short facts or quotes in large type, one after another.",
    size: [4, 2],
    settings: [SOURCE, { key: "turn", label: "Seconds each is shown", type: "number", default: 30 }],
    styles: `
      .show-fact { display: flex; flex-direction: column; justify-content: center; gap: 0.5rem; height: 100%; }
      .show-fact-text { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 5; font-size: clamp(0.95rem, min(12cqh, 5.2cqw), 1.7rem); font-weight: 550; line-height: 1.32; }
      .show-fact-by { color: var(--muted); font-size: 0.85rem; }
      .show-fact.fresh { animation: show-in 0.7s ease; }
    `,
    render(context) {
      const { body, settings, refresh, every, load, maximized } = context;
      let things = [];
      // A different one to begin with each day.
      let at = Math.floor(Date.now() / 86400000);
      const show = (fresh) => {
        const thing = things[at % things.length];
        const node = element("div", `show-fact${fresh ? " fresh" : ""}`);
        node.append(element("div", "show-fact-text", words(settings.name ?? "{text}", thing)));
        const by = words(settings.by ?? "{by}", thing);
        if (by) node.append(element("div", "show-fact-by", by));
        body.replaceChildren(node);
      };
      refresh(settings.seconds ?? 3600, async () => {
        things = await thingsOf(settings, load);
        if (!things.length) return body.replaceChildren(message(settings.empty ?? "Nothing to show right now"));
        if (!maximized) return show(false);
        const list = element("div", "");
        list.append(...things.map((thing) => listRow({ main: words(settings.name ?? "{text}", thing), aside: words(settings.by ?? "{by}", thing) || undefined, clamp: false, onTap: () => thingPage({ ...context, settings: { ...settings, text: settings.name ?? "{text}" } }, thing, settings.title ?? "Did you know") })));
        body.replaceChildren(list);
      });
      if (!maximized && settings.turn > 0) {
        every(Math.max(settings.turn, 8) * 1000, () => {
          if (things.length < 2 || !isOnScreen()) return;
          at += 1;
          show(true);
        });
      }
    },
  });

  // ---- A heading for the page ----

  registerWidget("show-heading", {
    name: "A heading",
    description: "The subject of the page in large type, with an icon and a line that can say something live.",
    size: [12, 1],
    dress: "bare",
    settings: [SOURCE, { key: "heading", label: "Heading", type: "text" }, { key: "icon", label: "Icon", type: "text" }],
    styles: `
      .show-heading { display: flex; align-items: center; gap: 0.9rem; height: 100%; }
      .show-heading .g-badge { width: min(80cqh, 3.4rem); height: min(80cqh, 3.4rem); font-size: min(44cqh, 1.8rem); }
      .show-heading-words { flex: 1; min-width: 0; }
      .show-heading-name { overflow: hidden; font-size: clamp(1.1rem, 42cqh, 2.2rem); font-weight: 700; line-height: 1.15; text-overflow: ellipsis; white-space: nowrap; }
      .show-heading-text { overflow: hidden; color: var(--muted); font-size: clamp(0.8rem, 24cqh, 1.05rem); line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
    `,
    render(context) {
      const { body, settings, refresh, load, ask, maximized } = context;
      refresh(settings.seconds ?? EVERY, async () => {
        const data = settings.source ? follow(await load(settings.source, settings.values), settings.at ?? "") : {};
        const node = element("div", "show-heading");
        if (settings.icon) node.append(badge(settings.icon));
        const text = element("div", "show-heading-words");
        text.append(element("div", "show-heading-name", words(settings.heading, data)));
        const line = words(settings.text, data);
        if (line) text.append(element("div", "show-heading-text", line));
        node.append(text);
        if (maximized) node.append(actionButton("Ask Clank", () => ask(`Tell me what is new about ${settings.heading}`)));
        body.replaceChildren(node);
      });
    },
  });

  // ---- A quiz, played on the tile ----

  // A long question is written smaller, down to what can still be read, and
  // the line at the foot gives way last, so that every answer is on the tile.
  function fitQuestion(body) {
    const wrap = body.querySelector(".show-quiz");
    if (!wrap || !body.clientHeight) return;
    const over = () => body.scrollHeight > body.clientHeight + 1;
    const question = wrap.querySelector(".show-quiz-question");
    const foot = wrap.querySelector(".show-quiz-foot");
    question.style.fontSize = "";
    foot.hidden = false;
    wrap.classList.remove("tight");
    for (let size = 1.1; over() && size >= 0.85; size -= 0.05) question.style.fontSize = `${size}rem`;
    if (over()) wrap.classList.add("tight");
    if (over() && !foot.querySelector("button")) foot.hidden = true;
  }

  registerWidget("show-quiz", {
    name: "A quiz",
    description: "Questions with a few answers to tap, one after another, keeping score while the page is open.",
    size: [4, 4],
    settings: [SOURCE],
    styles: `
      .show-quiz { display: flex; flex-direction: column; gap: min(0.6rem, 3cqh); height: 100%; }
      .show-quiz-question { flex: none; font-size: clamp(1rem, min(8cqh, 5.4cqw), 1.6rem); font-weight: 600; line-height: 1.25; }
      .show-quiz-choices { display: grid; flex: 0 1 9.5rem; align-content: stretch; min-height: fit-content; grid-template-columns: repeat(auto-fit, minmax(max(5.5rem, 42%), 1fr)); gap: 0.5rem; }
      .show-quiz .show-quiz-choice.button { min-height: min(2.6rem, 21cqh); padding: 0.25rem 0.5rem; font-size: clamp(0.78rem, 5.5cqw, 0.95rem); overflow-wrap: anywhere; line-height: 1.2; white-space: normal; }
      .show-quiz .show-quiz-choice.right { background: var(--green); color: var(--bg); }
      .show-quiz .show-quiz-choice.wrong { background: var(--red); color: var(--bg); }
      .show-quiz-foot { display: flex; align-items: center; gap: 0.7rem; margin-top: auto; color: var(--muted); font-size: 0.88rem; line-height: 1.35; }
      .show-quiz-foot[hidden] { display: none; }
      .show-quiz.tight { gap: 0.3rem; }
      .show-quiz.tight .show-quiz-choices { flex-basis: auto; gap: 0.3rem; }
      .show-quiz.tight .show-quiz-choice.button { min-height: 1.7rem; padding: 0.1rem 0.3rem; font-size: 0.75rem; line-height: 1.1; }
      .show-quiz-why { flex: 1; min-width: 0; }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized } = context;
      let things = [];
      let order = [];
      let at = 0;
      let right = 0;
      let asked = 0;
      const shuffled = (list) => list.map((item) => [Math.random(), item]).sort((one, other) => one[0] - other[0]).map(([, item]) => item);
      const show = () => {
        const thing = things[order[at % order.length]];
        const answer = words(settings.answer ?? "{answer}", thing);
        const given = follow(thing, settings.choices ?? "choices");
        const wrap = element("div", "show-quiz");
        const foot = element("div", "show-quiz-foot");
        const score = element("span", "", asked ? `${right} of ${asked} right` : "Tap an answer");
        foot.append(score);
        const row = element("div", "show-quiz-choices");
        const options = shuffled([...new Set([...(Array.isArray(given) ? given : []), answer].map((option) => plainText(String(option))))]);
        const buttons = options.map((option) =>
          actionButton(option, () => {
            if (row.dataset.done) return;
            row.dataset.done = "1";
            asked += 1;
            const good = option === plainText(answer);
            if (good) right += 1;
            for (const button of buttons) if (button.textContent === plainText(answer)) button.classList.add("right");
            if (!good) buttons[options.indexOf(option)].classList.add("wrong");
            else celebrate(body.closest(".widget"));
            const next = actionButton("Next", () => ((at += 1), show()), "button primary");
            foot.replaceChildren(element("span", "show-quiz-why", words(settings.why ?? "{why}", thing) || `${right} of ${asked} right`), next);
            if (!maximized) fitQuestion(body);
          }, "button show-quiz-choice")
        );
        row.append(...buttons);
        wrap.append(element("div", "show-quiz-question", plainText(words(settings.name ?? "{question}", thing))), row, foot);
        body.replaceChildren(wrap);
        if (!maximized) fitQuestion(body);
      };
      if (!maximized) new ResizeObserver(() => fitQuestion(body)).observe(body);
      refresh(settings.seconds ?? 86400, async () => {
        const fresh = await thingsOf(settings, load);
        // A question being answered is not taken away by a refresh.
        if (things.length && fresh.length === things.length) return;
        things = fresh;
        if (!things.length) return body.replaceChildren(message("No questions yet"));
        order = shuffled(things.map((thing, index) => index));
        show();
      });
    },
  });

  document.head.append(
    element(
      "style",
      "",
      `
      .show-page { display: flex; flex-wrap: wrap; gap: 1.4rem; }
      .show-page-picture.g-photo { flex: 1 1 18rem; height: auto; min-height: 16rem; max-height: 60vh; aspect-ratio: 4 / 3; }
      .show-page-words { flex: 1.2 1 18rem; min-width: 0; }
      .show-page-text { margin: 0.9rem 0; font-size: 1.05rem; line-height: 1.5; }
      .show-page-buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; margin-top: 1rem; }
    `
    )
  );
}
