"use strict";
// Headlines from a "feed" source: any RSS or Atom feed, or a Bluesky feed.
// With several feeds chosen they are shown as one list, a
// headline from each in turn, each saying where it is from, so that no one
// feed crowds out the rest. Filling the screen, each has its summary under it, and a tap
// opens the story: its picture, what the feed says of it, the stories either
// side, and buttons to read it in full or to have Clank read it and say what
// it says.
{
  const storyTime = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  // A feed's link is used only if it is an ordinary web address with no spaces.
  const webLink = (link) => (/^https?:\/\/\S+$/.test(link ?? "") ? link : "");
  const siteOf = (link) => {
    try {
      return new URL(link).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  };

  registerWidget("headlines", {
    name: "News feed",
    description: "Latest headlines from a news feed, with pictures. Tap one for the summary.",
    accent: "var(--peach)",
    size: [4, 4],
    settings: [
      { key: "source", label: "Feed", type: "source", kind: "feed" },
      { key: "sources", label: "Or several, as one list", type: "sources", kind: "feed", default: [] },
      { key: "count", label: "How many to show", type: "number", default: 8, min: 1, max: 20, step: 1 },
      { key: "images", label: "Show pictures", type: "toggle", default: true },
    ],
    styles: `
      .headline { align-items: center; }
      .headline .clamp { overflow-wrap: anywhere; }
      .headline canvas { flex: none; width: 4.2rem; height: 3rem; border-radius: 0.5rem; object-fit: cover; background: var(--line); }
      .maximized .headline canvas { width: 6.4rem; height: 4.4rem; }
      .headline .when { display: block; margin-top: 0.15rem; color: var(--muted); font-size: 0.75rem; }
      .story-image { display: block; max-width: 100%; max-height: 30vh; margin: 0 auto 1rem; border-radius: 0.6rem; }
      .headline .summary { display: none; margin-top: 0.2rem; color: var(--muted); font-size: 0.85rem; font-weight: 400; }
      .maximized .headline .summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
      .story-summary { font-size: 1.15rem; line-height: 1.5; }
      .story-heading { color: var(--muted); font-size: 0.85rem; font-weight: 600; }
    `,
    render({ body, settings, refresh, detail, ask, open, sources, setTitle, load, maximized }) {
      refresh(300, async () => {
        const feeds = await sources("feed");
        const several = (settings.sources ?? []).map((name) => feeds.find((source) => source.name === name)).filter(Boolean);
        let feed = settings.source ? feeds.find((source) => source.name === settings.source) : feeds[0];
        let items;
        if (several.length) {
          // Each feed gives its newest few, so that one that posts all day
          // does not push out one that posts twice. A feed that cannot be
          // read (one waiting for its key, say) is left out, not fatal.
          const each = Math.max(2, Math.ceil((settings.count * 1.5) / several.length));
          const read = await Promise.allSettled(several.map((one) => load(one.name)));
          const lists = read.map((result, at) => (result.status === "fulfilled" ? result.value.items.slice(0, each).map((item) => ({ ...item, from: several[at].label })) : []));
          // Taken in turn, one from each feed, so the top of the list is
          // never all from whichever feed posted last.
          items = [];
          for (let turn = 0; lists.some((list) => list.length > turn); turn += 1) {
            for (const list of lists) if (list[turn]) items.push(list[turn]);
          }
          if (!items.length && read.every((result) => result.status === "rejected")) throw read[0].reason;
          feed = { label: several.length === 1 ? several[0].label : "News" };
        } else {
          if (!feed) throw new Error(settings.source ? `The feed "${settings.source}" is not loaded. If it was just added, restart the server.` : "No news feeds are configured");
          items = (await load(feed.name)).items;
        }
        setTitle(feed.label);
        const shown = items.slice(0, settings.count);
        // Where a headline is from: its feed in a mixed list, and who posted
        // it where the feed is made of many people's posts.
        const fromOf = (item) => [item.from, item.author].filter(Boolean).join(" · ");

        // One story in full, as far as the feed tells it.
        const storyPage = (item) => (content) => {
          if (item.image) {
            content.append(smallPicture(item.image, 960, "story-image"));
          }
          const link = webLink(item.link);
          content.append(
            facts([
              ["From", fromOf(item) || feed.label],
              ["Published", item.published ? `${storyTime.format(new Date(item.published * 1000))} (${timeAgo(item.published * 1000)})` : undefined],
              ["Site", siteOf(link)],
            ]),
            element("p", "story-summary", item.summary || "The feed gives no summary for this one.")
          );
          if (link) {
            const buttons = element("div", "button-row");
            buttons.append(
              actionButton("Read the full story", () => open(link), "button primary"),
              // Only the address goes to Clank, never the feed's own words:
              // a headline is written by a stranger.
              actionButton("Have Clank tell me what it says", () => ask(`Read the news story at ${link} and tell me what it says in a few sentences.`))
            );
            content.append(buttons);
          }
          const place = items.indexOf(item);
          const beside = [items[place - 1], items[place + 1]].filter(Boolean);
          if (beside.length) {
            const list = element("div");
            list.append(...beside.map((other) => listRow({ main: other.title, aside: other.published ? timeAgo(other.published * 1000) : "", onTap: () => detail(other.title, storyPage(other)) })));
            content.append(element("div", "story-heading", several.length > 1 ? "Either side of it in the list" : `More from ${feed.label}`), list);
          }
        };

        const rows = shown.map((item) => {
          const row = element("button", "list-row headline");
          row.type = "button";
          if (settings.images && item.image) {
            row.append(smallPicture(item.image, 240));
          }
          const text = element("span", "grow");
          text.append(element("span", "clamp", item.title));
          const under = [fromOf(item), item.published ? timeAgo(item.published * 1000) : ""].filter(Boolean).join(" · ");
          if (under) text.append(element("span", "when", under));
          // Shown only with the widget filling the screen, where there is room.
          if (maximized && item.summary) text.append(element("span", "summary", item.summary));
          row.append(text);
          row.addEventListener("click", () => detail(item.title, storyPage(item)));
          return row;
        });
        body.replaceChildren(...rows);
        if (!rows.length) body.replaceChildren(message("No stories in this feed right now"));
      });
    },
  });
}
