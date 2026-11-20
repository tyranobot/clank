"use strict";
// Agenda from one or more "calendar" sources (.ics feeds). Tap an event for details.
{
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "long", month: "short", day: "numeric" });
  const DAY_MS = 86400000;

  // All-day events arrive as YYYY-MM-DD and mean local midnight, not UTC.
  function parseMoment(text) {
    if (text.length > 10) return new Date(text);
    const [year, month, day] = text.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function dayLabel(day, today) {
    const offset = Math.round((day - today) / DAY_MS);
    if (offset === 0) return "Today";
    if (offset === 1) return "Tomorrow";
    return dayFormat.format(day);
  }

  function timeLabel(event) {
    return event.all_day ? "All day" : timeFormat.format(event.startsAt);
  }

  function eventDetail(event) {
    return (content) => {
      const when = event.all_day
        ? dayFormat.format(event.startsAt)
        : `${dayFormat.format(event.startsAt)}, ${timeFormat.format(event.startsAt)} – ${timeFormat.format(event.endsAt)}`;
      content.append(element("p", "", when));
      if (event.location) content.append(element("p", "", `Where: ${event.location}`));
      content.append(element("p", "muted", event.calendar));
      if (event.description) {
        const description = element("p", "", plainText(event.description));
        description.style.whiteSpace = "pre-wrap";
        content.append(description);
      }
    };
  }

  registerWidget("calendar", {
    accent: "var(--blue)",
    name: "Calendar",
    description: "Upcoming events from your calendars, grouped by day. Tap one for details.",
    title: "Calendar",
    size: [5, 4],
    settings: [
      { key: "calendars", label: "Calendars", type: "sources", kind: "calendar", default: [], hint: "None ticked means all of them" },
      { key: "days", label: "Days ahead", type: "number", default: 7, min: 1, max: 60, step: 1 },
    ],
    styles: `
      .agenda-bar { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 0.5rem; }
      .agenda-bar .button { padding: 0.3rem 0.8rem; font-size: 0.8rem; }
      .agenda .day { margin: 0.7rem 0 0.2rem; color: var(--accent); font-size: 0.8rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
      .agenda .agenda-bar + .day { margin-top: 0; }
      .agenda .list-row { border-top: 0; padding: 0.3rem 0; }
      .agenda .when { flex: none; width: 4.6rem; color: var(--muted); font-size: 0.85rem; }
      .agenda .now .when { color: var(--accent); font-weight: 600; }
      .agenda .past { opacity: 0.45; }
      .agenda .problem { margin-top: 0.7rem; color: var(--muted); font-size: 0.78rem; line-height: 1.35; }
    `,
    render({ body, settings, refresh, expand, sources, load, action, toast }) {
      // Ask the server to fetch the chosen calendars again now, then redraw.
      async function refreshNow(button) {
        button.disabled = true;
        button.textContent = "Refreshing…";
        const available = await sources("calendar");
        const chosen = settings.calendars.length ? available.filter((source) => settings.calendars.includes(source.name)) : available;
        const results = await Promise.allSettled(chosen.map((source) => action(source.name, "refresh")));
        if (results.some((result) => result.status === "rejected")) toast("Some calendars could not be refreshed");
        await draw();
      }

      async function draw() {
        const available = await sources("calendar");
        const chosen = settings.calendars.length ? available.filter((source) => settings.calendars.includes(source.name)) : available;
        const results = await Promise.allSettled(chosen.map((source) => load(source.name)));
        const now = new Date();
        const today = startOfDay(now);
        const horizon = new Date(today.getTime() + settings.days * DAY_MS);
        const events = [];
        const problems = [];
        results.forEach((result, index) => {
          const source = chosen[index];
          if (result.status === "rejected") return problems.push(`${source.label}: ${result.reason.message}`);
          for (const event of result.value.events) {
            const startsAt = parseMoment(event.start);
            const endsAt = parseMoment(event.end);
            // Events already under way are listed under today.
            const day = startOfDay(startsAt < today ? today : startsAt);
            const over = event.all_day ? endsAt <= today && startsAt < today : endsAt <= today;
            if (!over && day < horizon) events.push({ ...event, startsAt, endsAt, day, calendar: source.label });
          }
        });
        events.sort((a, b) => a.day - b.day || b.all_day - a.all_day || a.startsAt - b.startsAt);

        const agenda = element("div", "agenda");
        const bar = element("div", "agenda-bar");
        const refreshButton = actionButton("Refresh", () => refreshNow(refreshButton));
        bar.append(element("span", "summary-note grow", `Next ${settings.days} days`), refreshButton);
        agenda.append(bar);
        let lastDay = null;
        for (const event of events) {
          if (lastDay?.getTime() !== event.day.getTime()) {
            agenda.append(element("div", "day", dayLabel(event.day, today)));
            lastDay = event.day;
          }
          const row = element("button", "list-row");
          row.type = "button";
          if (!event.all_day && event.endsAt <= now) row.classList.add("past");
          if (!event.all_day && event.startsAt <= now && now < event.endsAt) row.classList.add("now");
          row.append(element("span", "when", timeLabel(event)), element("span", "grow clamp", event.title));
          if (event.location) row.append(element("span", "aside", event.location.split(",")[0].slice(0, 24)));
          row.addEventListener("click", () => expand(event.title, eventDetail(event), false));
          agenda.append(row);
        }
        if (!events.length && !problems.length) agenda.append(element("div", "message", `Nothing in the next ${settings.days} days`));
        for (const problem of problems) agenda.append(element("div", "problem", problem));
        body.replaceChildren(agenda);
      }

      refresh(120, draw);
    },
  });
}
