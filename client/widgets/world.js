"use strict";
// What is going on, one story at a time: a ticker that rotates through news
// of software, AI and the Army, Wikipedia's daily feed, earthquakes and space.
{
  const SKIPPED_PAGES = /^(Main_Page|Special:|Wikipedia:|Portal:|File:)/;

  function popularArticles(feed) {
    return (feed.mostread?.articles ?? []).filter((article) => !SKIPPED_PAGES.test(article.title));
  }

  // The newest few headlines of a news feed, under the subject they belong to.
  const PER_FEED = 3;
  const headlines = (subject) => (feed) => (feed.items ?? []).slice(0, PER_FEED).map((item) => [`${subject} news`, item.title]);

  // Each feed turns a source's data into [label, text] stories for the ticker.
  // A feed with several sources is built from each of them.
  const TICKER_FEEDS = {
    news: { label: "Headlines", source: "wikipedia", build: (feed) => (feed.news ?? []).map((item) => ["In the news", plainText(item.story)]) },
    history: { label: "On this day", source: "wikipedia", build: (feed) => (feed.onthisday ?? []).slice(0, 3).map((item) => [`On this day in ${item.year}`, item.text]) },
    popular: {
      label: "Most read",
      source: "wikipedia",
      build: (feed) =>
        popularArticles(feed).slice(0, 3).map((article) => ["Everyone is reading about", [article.titles.normalized, article.description].filter(Boolean).join(" — ")]),
    },
    software: { label: "Software news", source: ["news_new_stack", "news_infoq"], build: headlines("Software") },
    ai: { label: "AI news", source: ["news_ars_ai", "news_technology_review_ai"], build: headlines("AI") },
    army: { label: "Army news", source: ["news_army_times", "news_task_and_purpose"], build: headlines("Army") },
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
    orbit: {
      label: "People in space",
      source: "astronauts",
      build(crew) {
        // The list has a few who are not people (a mannequin in a car, a dog).
        const people = (crew.results ?? []).filter((person) => person.type?.name !== "Non-Human");
        return people.length ? [["Off the planet right now", `${people.length} people are in orbit`]] : [];
      },
    },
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
    name: "News ticker",
    description: "Rotates through today's stories: software, AI and Army news, and what is going on in the world. Tap to skip ahead.",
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
      const label = element("div", "label", "Today");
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
        const feeds = Object.entries(TICKER_FEEDS)
          .filter(([key]) => settings[key])
          .flatMap(([, feed]) => [feed.source].flat().map((source) => ({ source, build: feed.build })));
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
