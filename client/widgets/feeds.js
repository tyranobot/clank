"use strict";
// Headlines from a "feed" source (any RSS or Atom feed). Tap one for its summary.
{
  registerWidget("headlines", {
    name: "News feed",
    description: "Latest headlines from a news feed, with pictures. Tap one for the summary.",
    accent: "var(--peach)",
    size: [4, 4],
    settings: [
      { key: "source", label: "Feed", type: "source", kind: "feed" },
      { key: "count", label: "How many to show", type: "number", default: 8, min: 1, max: 20, step: 1 },
      { key: "images", label: "Show pictures", type: "toggle", default: true },
    ],
    styles: `
      .headline { align-items: center; }
      .headline img { flex: none; width: 4.2rem; height: 3rem; border-radius: 0.5rem; object-fit: cover; background: var(--line); }
      .maximized .headline img { width: 6.4rem; height: 4.4rem; }
      .headline .when { display: block; margin-top: 0.15rem; color: var(--muted); font-size: 0.75rem; }
      .story-image { display: block; max-width: 100%; max-height: 45vh; margin: 0 auto 1rem; border-radius: 0.6rem; }
      .story-link { color: var(--accent); word-break: break-all; }
    `,
    render({ body, settings, refresh, expand, sources, setTitle, load }) {
      refresh(300, async () => {
        const feeds = await sources("feed");
        const feed = settings.source ? feeds.find((source) => source.name === settings.source) : feeds[0];
        if (!feed) throw new Error(settings.source ? `The feed "${settings.source}" is not loaded. If it was just added, restart the server.` : "No news feeds are configured");
        setTitle(feed.label);
        const { items } = await load(feed.name);
        const rows = items.slice(0, settings.count).map((item) => {
          const row = element("button", "list-row headline");
          row.type = "button";
          if (settings.images && item.image) {
            const image = element("img");
            image.src = item.image;
            image.alt = "";
            image.loading = "lazy";
            row.append(image);
          }
          const text = element("span", "grow");
          text.append(element("span", "clamp", item.title));
          if (item.published) text.append(element("span", "when", timeAgo(item.published * 1000)));
          row.append(text);
          row.addEventListener("click", () =>
            expand(item.title, (content) => {
              if (item.image) {
                const image = element("img", "story-image");
                image.src = item.image;
                image.alt = "";
                content.append(image);
              }
              const when = item.published ? ` · ${new Date(item.published * 1000).toLocaleString()}` : "";
              content.append(element("p", "muted", `${feed.label}${when}`), element("p", "", item.summary || "No summary in the feed."));
              if (item.link.startsWith("https://") || item.link.startsWith("http://")) {
                const link = element("a", "story-link", "Open the full story");
                link.href = item.link;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                content.append(link);
              }
            })
          );
          return row;
        });
        body.replaceChildren(...rows);
        if (!rows.length) body.replaceChildren(message("No stories in this feed right now"));
      });
    },
  });
}
