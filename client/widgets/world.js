"use strict";
// What is going on in the world: Wikipedia's daily feed, Hacker News, earthquakes.
{
  const SKIPPED_PAGES = /^(Main_Page|Special:|Wikipedia:|Portal:|File:)/;
  const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });
  const countField = (fallback) => ({ key: "count", label: "How many to show", type: "number", default: fallback, min: 1, max: 30, step: 1 });

  function popularArticles(feed) {
    return (feed.mostread?.articles ?? []).filter((article) => !SKIPPED_PAGES.test(article.title));
  }

  // Detail view for a Wikipedia page summary.
  function articleView(article) {
    return (content) => {
      if (article.thumbnail?.source) {
        const image = element("img", "article-image");
        image.src = article.thumbnail.source;
        image.alt = "";
        content.append(image);
      }
      if (article.description) content.append(element("p", "muted", article.description));
      content.append(element("p", "", article.extract ?? "No summary available."));
    };
  }

  registerWidget("news", {
    name: "In the news",
    description: "Today's headlines from Wikipedia. Tap one for background.",
    title: "In the news",
    size: [5, 5],
    settings: [countField(5)],
    styles: `
      .news .list-row { font-size: 1.05rem; }
      .article-image { float: right; max-width: 35%; max-height: 14rem; margin: 0 0 0.8rem 1rem; border-radius: 0.6rem; }
      .related { clear: both; }
    `,
    render({ body, settings, refresh, expand, load }) {
      body.classList.add("news");
      refresh(600, async () => {
        const feed = await load("wikipedia");
        const stories = (feed.news ?? []).slice(0, settings.count);
        body.replaceChildren(
          ...stories.map((story) => {
            const text = plainText(story.story);
            return listRow({
              main: text,
              clamp: false,
              onTap: () =>
                expand("In the news", (content) => {
                  content.append(element("p", "", text));
                  for (const link of (story.links ?? []).slice(0, 3)) {
                    const section = element("div", "related");
                    section.append(element("h3", "", link.titles?.normalized ?? link.title));
                    articleView(link)(section);
                    content.append(section);
                  }
                }),
            });
          })
        );
        if (!stories.length) body.replaceChildren(message("No headlines right now"));
      });
    },
  });

  registerWidget("most-read", {
    accent: "var(--red)",
    name: "Most read",
    description: "What everyone is reading on Wikipedia. Tap for a summary.",
    title: "Most read on Wikipedia",
    size: [4, 4],
    settings: [countField(6)],
    render({ body, settings, refresh, expand, load }) {
      refresh(600, async () => {
        const articles = popularArticles(await load("wikipedia")).slice(0, settings.count);
        body.replaceChildren(
          ...articles.map((article, index) =>
            listRow({
              figure: String(index + 1),
              main: article.titles.normalized,
              aside: compact.format(article.views),
              onTap: () => expand(article.titles.normalized, articleView(article)),
            })
          )
        );
      });
    },
  });

  registerWidget("on-this-day", {
    accent: "var(--mauve)",
    name: "On this day",
    description: "Something that happened on today's date. Tap for another.",
    title: "On this day",
    size: [5, 3],
    styles: `
      .history { width: 100%; height: 100%; padding: 0; border: 0; background: none; font-size: 1rem; line-height: 1.4; text-align: left; cursor: pointer; }
    `,
    render({ body, refresh, setTitle, load }) {
      let events = [];
      let index = 0;
      const button = element("button", "history");
      button.type = "button";
      const draw = () => {
        if (!events.length) return;
        const event = events[index % events.length];
        setTitle(`On this day in ${event.year}`);
        button.textContent = event.text;
      };
      button.addEventListener("click", () => {
        index += 1;
        draw();
      });
      refresh(600, async () => {
        events = (await load("wikipedia")).onthisday ?? [];
        if (!button.isConnected) body.replaceChildren(button);
        draw();
      });
    },
  });

  registerWidget("picture", {
    accent: "var(--green)",
    name: "Picture of the day",
    description: "Wikimedia's picture of the day. Tap to see it large.",
    size: [3, 4],
    styles: `
      .picture { display: flex; flex-direction: column; width: 100%; height: 100%; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; }
      .picture img { flex: 1; width: 100%; min-height: 0; border-radius: 0.6rem; object-fit: cover; }
      .picture .caption { margin-top: 0.5rem; color: var(--muted); font-size: 0.8rem; line-height: 1.35; }
      .picture-large { display: block; max-width: 100%; max-height: 60vh; margin: 0 auto 1rem; border-radius: 0.6rem; }
    `,
    render({ body, refresh, expand, load }) {
      refresh(600, async () => {
        const picture = (await load("wikipedia")).image;
        if (!picture?.thumbnail?.source) return body.replaceChildren(message("No picture today"));
        const caption = picture.description?.text ?? "Picture of the day";
        const button = element("button", "picture");
        button.type = "button";
        const image = element("img");
        image.src = picture.thumbnail.source;
        image.alt = caption;
        button.append(image, element("div", "caption clamp", caption));
        button.addEventListener("click", () =>
          expand("Picture of the day", (content) => {
            const large = element("img", "picture-large");
            large.src = picture.thumbnail.source;
            large.alt = caption;
            content.append(large, element("p", "", caption));
            const credit = [picture.artist?.text, picture.license?.type].filter(Boolean).join(" · ");
            if (credit) content.append(element("p", "muted", credit));
          })
        );
        body.replaceChildren(button);
      });
    },
  });

  registerWidget("hacker-news", {
    accent: "var(--peach)",
    name: "Hacker News",
    description: "Front page stories with points. Tap for details.",
    title: "Hacker News",
    size: [4, 4],
    settings: [countField(6)],
    render({ body, settings, refresh, expand, load }) {
      refresh(300, async () => {
        const { hits } = await load("hacker_news");
        body.replaceChildren(
          ...hits.slice(0, settings.count).map((hit) =>
            listRow({
              figure: String(hit.points),
              main: hit.title,
              aside: `${hit.num_comments} comments`,
              onTap: () =>
                expand(hit.title, (content) => {
                  content.append(
                    element("p", "", `${hit.points} points · ${hit.num_comments} comments · posted by ${hit.author} ${timeAgo(new Date(hit.created_at))}`),
                    element("p", "muted", hit.url ?? `news.ycombinator.com/item?id=${hit.objectID}`)
                  );
                }),
            })
          )
        );
      });
    },
  });

  registerWidget("earthquakes", {
    accent: "var(--red)",
    name: "Earthquakes",
    description: "The strongest earthquakes of the past day.",
    title: "Earthquakes, past day",
    size: [3, 4],
    settings: [countField(4)],
    render({ body, settings, refresh, expand, load, notice }) {
      // The strongest earthquake when last drawn, to tell when a stronger one strikes.
      let top = null;
      refresh(300, async () => {
        const { features } = await load("earthquakes");
        const strongest = [...features].sort((a, b) => b.properties.mag - a.properties.mag).slice(0, settings.count);
        // A new earthquake at the head of the list is worth a glance.
        if (top !== null && strongest[0] && strongest[0].id !== top) notice();
        top = strongest[0]?.id ?? top ?? "";
        body.replaceChildren(
          ...strongest.map(({ properties, geometry }) =>
            listRow({
              figure: properties.mag.toFixed(1),
              main: properties.place,
              aside: timeAgo(properties.time),
              onTap: () =>
                expand(properties.title ?? properties.place, (content) => {
                  const [longitude, latitude, depth] = geometry.coordinates;
                  content.append(
                    element("p", "", `Magnitude ${properties.mag.toFixed(1)}, ${Math.round(depth)} km deep`),
                    element("p", "", new Date(properties.time).toLocaleString()),
                    element("p", "muted", `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°${properties.tsunami ? " · Tsunami alert issued" : ""}`)
                  );
                }, false),
            })
          )
        );
        if (!strongest.length) body.replaceChildren(message("No large earthquakes today"));
      });
    },
  });

  // Each feed turns a source's data into [label, text] stories for the ticker.
  const TICKER_FEEDS = {
    news: { label: "Headlines", source: "wikipedia", build: (feed) => (feed.news ?? []).map((item) => ["In the news", plainText(item.story)]) },
    history: { label: "On this day", source: "wikipedia", build: (feed) => (feed.onthisday ?? []).slice(0, 3).map((item) => [`On this day in ${item.year}`, item.text]) },
    popular: {
      label: "Most read",
      source: "wikipedia",
      build: (feed) =>
        popularArticles(feed).slice(0, 3).map((article) => ["Everyone is reading about", [article.titles.normalized, article.description].filter(Boolean).join(" — ")]),
    },
    tech: { label: "Hacker News", source: "hacker_news", build: (result) => result.hits.slice(0, 3).map((hit) => ["Hacker News", hit.title]) },
    quakes: {
      label: "Earthquakes",
      source: "earthquakes",
      build(feed) {
        const strongest = [...feed.features].sort((a, b) => b.properties.mag - a.properties.mag)[0];
        if (!strongest) return [];
        const { mag, place, time } = strongest.properties;
        return [["Strongest earthquake today", `Magnitude ${mag.toFixed(1)}, ${place} (${timeAgo(time)})`]];
      },
    },
    orbit: { label: "People in space", source: "people_in_space", build: (crew) => [["Off the planet right now", `${crew.number} people are in orbit`]] },
    launches: {
      label: "Rocket launches",
      source: "launches",
      build(list) {
        const next = list.results.find((launch) => new Date(launch.net) > Date.now());
        return next ? [["Next rocket launch", `${next.name} lifts off in ${countdown(new Date(next.net))}`]] : [];
      },
    },
  };

  registerWidget("ticker", {
    name: "World ticker",
    description: "Rotates through today's stories from every source. Tap to skip ahead.",
    size: [12, 2],
    settings: [
      { key: "seconds", label: "Seconds per story", type: "number", default: 12, min: 3, max: 120, step: 1 },
      ...Object.entries(TICKER_FEEDS).map(([key, feed]) => ({ key, label: feed.label, type: "toggle", default: true })),
    ],
    styles: `
      .ticker { display: flex; flex-direction: column; justify-content: center; width: 100%; height: 100%; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; transition: opacity 0.5s; }
      .ticker { transition: opacity 0.5s, transform 0.5s; }
      .ticker.fading { opacity: 0; transform: translateY(0.6rem); }
      .ticker-story { margin-top: 0.4rem; font-size: 1.25rem; line-height: 1.35; }
    `,
    render({ body, settings, refresh, load }) {
      let stories = [];
      let index = 0;
      const button = element("button", "ticker");
      button.type = "button";
      const label = element("div", "label", "Around the world");
      const story = element("div", "ticker-story clamp", "Gathering today's stories…");
      button.append(label, story);
      body.append(button);

      const advance = () => {
        if (!stories.length) return;
        const [nextLabel, text] = stories[index % stories.length];
        index += 1;
        button.classList.add("fading");
        setTimeout(() => {
          label.textContent = nextLabel;
          story.textContent = text;
          button.classList.remove("fading");
        }, 500);
      };
      button.addEventListener("click", advance);

      refresh(300, async () => {
        const feeds = Object.entries(TICKER_FEEDS).filter(([key]) => settings[key]).map(([, feed]) => feed);
        const results = await Promise.allSettled(feeds.map((feed) => load(feed.source)));
        const groups = results.map((result, position) => (result.status === "fulfilled" ? feeds[position].build(result.value) : []));
        // Interleave the groups so consecutive stories come from different places.
        const mixed = [];
        for (let round = 0; groups.some((group) => group.length > round); round += 1) {
          for (const group of groups) if (group[round]) mixed.push(group[round]);
        }
        const first = !stories.length;
        if (mixed.length) stories = mixed;
        if (first) advance();
      });
      refresh(settings.seconds, advance);
    },
  });
}
