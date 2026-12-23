"use strict";
// Clank's free time (desk_display/own_time.py): what he found, what he has
// been up to, what is on his mind, and the line across the top of a
// dashboard he made. What nobody has looked at yet is lit at its edge, and
// the light goes as it is looked at.
{
  const SOURCE = "own_time";
  const LIT_MS = 9000;
  // When each new thing was first seen here, so that its light goes on fading
  // across a redraw and does not begin again.
  const lit = new Map();

  function light(node, entry) {
    if (!entry.seen && !lit.has(entry.id) && isOnScreen()) lit.set(entry.id, Date.now());
    const since = lit.has(entry.id) ? Date.now() - lit.get(entry.id) : entry.seen ? LIT_MS : 0;
    node.classList.toggle("own-lit", since < LIT_MS);
    node.style.setProperty("--since", `${-since}ms`);
  }

  const dayOf = (seconds) => {
    const then = new Date(seconds * 1000);
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86400000);
    if (days < 1) return "Today";
    if (days < 2) return "Yesterday";
    return then.toLocaleDateString("en-US", days < 7 ? { weekday: "long" } : { month: "long", day: "numeric" });
  };

  // A tap on something he left, and what came of it.
  async function tap(context, action, params) {
    try {
      await context.action(SOURCE, action, params);
    } catch (error) {
      context.toast(error.message);
    }
  }

  async function pictureOf(name, load) {
    if (!name) return null;
    try {
      const found = await load("article", { page: name });
      return found?.pages?.[0]?.picture ?? null;
    } catch {
      return null; // A find without its picture is still a find.
    }
  }

  const MODES = [["off", "Off"], ["quiet", "Quiet"], ["lively", "Lively"]];

  // ---- What he found ----

  function verdicts(context, entry) {
    const row = element("div", "own-buttons");
    for (const [verdict, label, sign] of [["more", "More like this", "thumbs-up"], ["less", "Not for me", "thumbs-down"]]) {
      const button = actionButton(label, () => tap(context, "judge", { id: entry.id, verdict }));
      button.prepend(icon(sign));
      button.setAttribute("aria-pressed", String(entry.verdict === verdict));
      row.append(button);
    }
    return row;
  }

  function findSheet(context, entry, whole) {
    const sheet = element("div", whole ? "own-find whole" : "own-find");
    const side = element("div", "own-picture");
    side.hidden = true;
    const told = element("div", "own-told");
    told.append(element("div", "own-when", dayOf(entry.at)), element("h2", "own-title", entry.title));
    for (const part of entry.story ?? []) told.append(element("p", "own-story", part));
    const card = entry.card ?? {};
    if (card.facts?.length) told.append(facts(card.facts));
    if (whole) {
      if (card.bars?.length) {
        const written = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
        told.append(rankBars(card.bars.map(([label, value], at) => ({ label, value, text: `${written.format(value)}${card.unit ? ` ${card.unit}` : ""}`, colour: turn(at) }))));
      }
      if (entry.topic) told.append(element("p", "own-aside", `He went looking because you two had talked about ${entry.topic}.`));
      const more = element("div", "own-buttons");
      for (const link of entry.links ?? []) more.append(actionButton(link.label, () => context.open(link.url)));
      more.append(actionButton("Ask Clank about it", () => context.ask(`Tell me more about what you found in your free time, "${entry.title}"`), "button primary"));
      told.append(more, verdicts(context, entry));
    }
    sheet.append(side, told);
    pictureOf(card.article, context.load).then((url) => {
      if (!url) return;
      side.append(photo(url, { width: whole ? 1100 : 800, icon: "image" }));
      side.hidden = false;
      sheet.classList.add("pictured");
    });
    return sheet;
  }

  registerWidget("own-find", {
    name: "What Clank found",
    description: "The latest thing Clank came across in his free time, with the ones before it.",
    accent: "var(--peach)",
    title: "",
    size: [8, 5],
    settings: [],
    styles: `
      @property --lit { syntax: "<number>"; inherits: true; initial-value: 0; }
      @keyframes own-fade { 0% { --lit: 0; } 12%, 45% { --lit: 1; } 100% { --lit: 0; } }
      .own-lit { position: relative; animation: own-fade ${LIT_MS}ms ease-in-out var(--since, 0ms) both; }
      .own-lit::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
        box-shadow: inset 0 0 0 calc(var(--lit) * 2px) var(--accent), inset 0 0 calc(var(--lit) * 34px) color-mix(in srgb, var(--accent) 45%, transparent); }
      .own-find { display: grid; height: 100%; gap: 1.4rem; min-height: 0; }
      .own-find.pictured { grid-template-columns: 2fr 3fr; }
      .own-picture { min-height: 0; overflow: hidden; border-radius: calc(var(--radius, 16px) * 0.7); }
      .own-picture > * { width: 100%; height: 100%; }
      .own-told { min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 0.7rem; }
      .own-find:not(.whole) .own-told { mask-image: linear-gradient(#000 calc(100% - 3.2rem), transparent); }
      .own-find.whole .own-told { overflow-y: auto; }
      .own-find.whole .own-told > * { flex-shrink: 0; }
      .own-when { color: var(--muted); font-size: 0.9rem; }
      .own-title { margin: 0; font-size: 1.7rem; line-height: 1.15; font-weight: 650; text-wrap: balance; }
      .own-story { margin: 0; font-size: 1.05rem; line-height: 1.5; max-width: 62ch; }
      .own-aside { margin: 0; color: var(--muted); max-width: 62ch; }
      .own-buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
      .own-buttons .button { display: inline-flex; align-items: center; gap: 0.45rem; }
      .own-buttons .button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
      .own-wait { display: flex; flex-direction: column; justify-content: center; gap: 0.7rem; height: 100%; max-width: 46ch; }
      @container (max-width: 560px) { .own-find.pictured { grid-template-columns: 1fr; grid-template-rows: 2fr 3fr; } }
      @media (orientation: portrait) { .own-find.pictured { grid-template-columns: 1fr; grid-template-rows: minmax(0, 2fr) minmax(0, 3fr); } }`,
    render(context) {
      const { body, refresh, load, maximized } = context;
      let at = 0;
      let drawn = "";
      refresh(300, async () => {
        const all = await load(SOURCE);
        const finds = all.entries.filter((entry) => entry.kind === "find" && entry.state !== "gone");
        at = Math.min(at, Math.max(finds.length - 1, 0));
        const show = () => {
          const entry = finds[at];
          drawn = `${entry.id} ${entry.verdict} ${entry.seen === null} ${finds.length}`;
          const sheet = findSheet(context, entry, maximized);
          body.replaceChildren(sheet);
          light(body.closest(".widget") ?? sheet, entry);
          if (maximized && finds.length > 1) {
            const row = element("div", "own-buttons");
            const older = actionButton("Earlier", () => ((at += 1), show()));
            const newer = actionButton("Later", () => ((at -= 1), show()));
            older.disabled = at >= finds.length - 1;
            newer.disabled = at === 0;
            row.append(older, newer);
            sheet.querySelector(".own-told").append(row);
          }
        };
        if (!finds.length) {
          drawn = "";
          const wait = element("div", "own-wait");
          const running = all.running === "find" ? "He is out looking into something now." : all.mode === "off" ? "Clank's free time is off." : "Nothing here yet.";
          wait.append(element("h2", "own-title", running), element("p", "own-aside", all.mode === "off" ? "Switch it on and he goes off by himself now and then, and leaves here what he comes across." : "He goes when it suits him, and leaves here what he comes across."));
          body.replaceChildren(wait);
          return;
        }
        const entry = finds[at];
        if (body.childElementCount && drawn === `${entry.id} ${entry.verdict} ${entry.seen === null} ${finds.length}`) return;
        show();
      });
    },
  });

  // ---- What he has been up to ----

  const SIGNS = { find: "telescope", dashboard: "layout-dashboard", idea: "lightbulb", nothing: "wind" };

  function came(entry) {
    if (entry.kind === "nothing") return "Came back with nothing";
    if (entry.state === "gone") return entry.kind === "idea" ? "Not taken up" : "Taken away";
    if (entry.kind === "dashboard") return entry.state === "kept" ? "You kept it" : "Waiting for you to keep it";
    if (entry.kind === "idea") return entry.state === "kept" ? "Handed to him to build" : "An idea";
    return { more: "You liked it", less: "Not for you" }[entry.verdict] ?? "";
  }

  function entryPage(context, entry) {
    if (entry.kind === "find" && entry.state !== "gone") {
      return context.detail(entry.title, async (content) => {
        const now = (await context.load(SOURCE)).entries.find((one) => one.id === entry.id) ?? entry;
        const sheet = findSheet(context, now, true);
        const away = actionButton("Take it away", async () => (await tap(context, "undo", { id: entry.id }), context.toast("Taken away")));
        sheet.querySelector(".own-buttons:last-of-type")?.append(away);
        content.replaceChildren(sheet);
      }, { live: true });
    }
    context.detail(entry.kind === "idea" ? "An idea" : entry.title, async (content) => {
      const now = (await context.load(SOURCE)).entries.find((one) => one.id === entry.id) ?? entry;
      const page = element("div", "own-told");
      if (now.kind === "idea") page.append(element("h2", "own-title", now.title), element("p", "own-aside", `For the ${now.for} dashboard. Nothing is changed unless you say so.`));
      if (now.why) page.append(element("p", "own-story", now.why));
      if (now.journal) page.append(element("p", "own-story", now.journal));
      page.append(element("p", "own-aside", [dayOf(now.at), came(now)].filter(Boolean).join(", ")));
      const row = element("div", "own-buttons");
      if (now.kind === "idea" && now.state === "new") {
        row.append(
          actionButton("Have him do it", async () => {
            await tap(context, "keep", { id: now.id });
            context.ask(`Please make this one change to the ${now.for} dashboard, and nothing else: ${now.title}`);
          }, "button primary"),
          actionButton("No thanks", () => tap(context, "undo", { id: now.id }))
        );
      }
      if (now.kind === "dashboard" && now.state !== "gone") {
        row.append(actionButton("Go to it", () => context.go(now.dashboard), "button primary"));
        if (now.state === "new") row.append(actionButton("Keep it", () => tap(context, "keep", { id: now.id })));
        row.append(actionButton("Bin it", () => tap(context, "undo", { id: now.id })));
      }
      page.append(row);
      content.replaceChildren(page);
    }, { live: true });
  }

  registerWidget("own-journal", {
    name: "What Clank has been up to",
    description: "Everything he did in his free time, each with a way to take it back.",
    accent: "var(--sky)",
    title: "What he's been up to",
    size: [4, 8],
    settings: [],
    styles: `
      .own-days { display: flex; flex-direction: column; gap: 0.2rem; height: 100%; overflow: hidden; }
      .maximized .own-days { overflow-y: auto; }
      .own-line { display: grid; grid-template-columns: 1.6rem 1fr; gap: 0.7rem; width: 100%; padding: 0.65rem 0.5rem; border: 0; border-radius: 10px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; flex-shrink: 0; }
      .own-line svg { width: 1.25rem; height: 1.25rem; color: var(--accent); margin-top: 0.1rem; }
      .own-line.gone { opacity: 0.5; }
      .own-line-title { font-weight: 600; line-height: 1.3; }
      .own-line-words { color: var(--muted); font-size: 0.92rem; line-height: 1.4; margin-top: 0.15rem; }`,
    render(context) {
      const { body, refresh, load } = context;
      refresh(300, async () => {
        const all = await load(SOURCE);
        if (!all.entries.length) return body.replaceChildren(message(all.running ? "He is out at the moment." : "Nothing yet."));
        const list = element("div", "own-days");
        for (const entry of all.entries) {
          const line = actionButton("", () => entryPage(context, entry), entry.state === "gone" ? "own-line gone" : "own-line");
          const said = element("span", "");
          said.append(element("div", "own-line-title", entry.title), element("div", "own-line-words", entry.journal || came(entry)), element("div", "own-line-words", [dayOf(entry.at), entry.journal ? came(entry) : ""].filter(Boolean).join(", ")));
          line.append(icon(SIGNS[entry.kind] ?? "circle"), said);
          if (entry.kind !== "nothing") light(line, entry);
          list.append(line);
        }
        body.replaceChildren(list);
      });
    },
  });

  // ---- What is on his mind ----

  registerWidget("own-mind", {
    name: "What's on Clank's mind",
    description: "What he is taken with, the subjects he remembers you two talking about, and how lively he may be.",
    accent: "var(--mauve)",
    title: "On his mind",
    size: [8, 3],
    settings: [],
    styles: `
      .own-mind { display: flex; flex-direction: column; gap: 0.7rem; height: 100%; overflow: hidden; }
      .maximized .own-mind { overflow-y: auto; }
      .own-interest { font-size: 1.35rem; font-weight: 600; line-height: 1.25; }
      .own-topics { display: flex; flex-wrap: wrap; gap: 0.5rem; }
      .widget:not(.maximized) .own-topics { max-height: 42px; overflow: hidden; flex-shrink: 0; }
      .own-topic { display: inline-flex; align-items: center; gap: 0.4rem; min-height: 40px; padding: 0 0.6rem 0 0.95rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: inherit; font: inherit; cursor: pointer; }
      .own-topic svg { width: 1rem; height: 1rem; color: var(--muted); }
      .own-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.6rem 1rem; flex-shrink: 0; }`,
    render(context) {
      const { body, refresh, load, maximized } = context;
      refresh(300, async () => {
        const all = await load(SOURCE);
        const wrap = element("div", "own-mind");
        const taken = all.interest?.about;
        const foot = element("div", "own-foot");
        foot.append(element("div", "own-interest", taken ? `${taken[0].toUpperCase()}${taken.slice(1)}` : "Nothing in particular"));
        const topics = element("div", "own-topics");
        for (const topic of [...all.topics].reverse().slice(0, maximized ? 24 : 6)) {
          const chip = actionButton(topic.about, () => tap(context, "forget", { id: topic.id }), "own-topic");
          chip.setAttribute("aria-label", `Forget ${topic.about}`);
          chip.append(icon("x"));
          topics.append(chip);
        }
        const words = element("div", "own-aside", all.topics.length ? "Things you've talked about. Tap one and he drops it for good." : "Subjects from your talks gather here, nothing personal.");
        // In the tile the subjects say enough by themselves.
        wrap.append(foot, ...(maximized || !all.topics.length ? [words] : []), topics);
        const switches = element("div", "own-buttons");
        switches.append(choice(MODES, all.mode, (mode) => tap(context, "set", { mode })));
        if (all.mode !== "off") {
          const go = actionButton(all.running ? "He's out exploring" : "Go explore now", () => tap(context, "explore", { what: "find" }));
          go.disabled = Boolean(all.running);
          switches.append(go);
        }
        foot.append(switches);
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- The line across the top of a dashboard he made ----

  registerWidget("own-note", {
    name: "A note from Clank",
    description: "On a dashboard Clank made by himself: why he did, and whether to keep it.",
    accent: "var(--peach)",
    dress: "bare",
    title: "",
    size: [12, 1],
    settings: [],
    styles: `
      .own-note { display: flex; align-items: center; gap: 1.2rem; height: 100%; padding: 0 0.5rem; border-radius: 14px; }
      .own-note-name { font-size: 1.6rem; font-weight: 650; white-space: nowrap; }
      .own-note-why { flex: 1; min-width: 0; color: var(--muted); line-height: 1.35; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
      @media (orientation: portrait) { .own-note { flex-wrap: wrap; gap: 0.4rem 1rem; align-content: center; } .own-note-why { flex-basis: 100%; order: 3; } .own-note .own-buttons { margin-left: auto; } }`,
    render(context) {
      const { body, refresh, load } = context;
      refresh(300, async () => {
        const all = await load(SOURCE);
        const entry = all.entries.find((one) => one.dashboard === boardName);
        const line = element("div", "own-note");
        line.append(element("div", "own-note-name", entry?.title ?? layout.title));
        line.append(element("div", "own-note-why", entry?.why ?? ""));
        if (entry?.state === "new") {
          const row = element("div", "own-buttons");
          row.append(actionButton("Keep it", () => tap(context, "keep", { id: entry.id }), "button primary"), actionButton("Bin it", () => tap(context, "undo", { id: entry.id })));
          line.append(row);
          light(line, entry);
        }
        body.replaceChildren(line);
      });
    },
  });
}
