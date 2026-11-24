"use strict";
// Clock, countdown, days-since tracker and timer. Each tile is the glance;
// filling the screen shows what lies behind it (the month and other places,
// the stages of a countdown, the marks in a run, other lengths for the
// timer), and each of those answers a tap.
{
  // ---- Clock ----
  //
  // The tile is the time and the date. Filling the screen adds the month,
  // each day of which opens, and the time in other places, each of which
  // opens too.

  const DAY_MS = 86400000;
  const pad = (value) => String(value).padStart(2, "0");
  // A day as "2026-11-22", by the device's own calendar.
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const fullDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const longDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });
  const monthName = new Intl.DateTimeFormat([], { month: "long" });
  const monthAndYear = new Intl.DateTimeFormat([], { month: "long", year: "numeric" });
  const weekdayLetter = new Intl.DateTimeFormat([], { weekday: "short" });
  const shortTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  // "in 4 days", "3 days ago" or "Today", between two days of the calendar.
  function daysAway(from, to) {
    const days = Math.round((new Date(to.getFullYear(), to.getMonth(), to.getDate()) - new Date(from.getFullYear(), from.getMonth(), from.getDate())) / DAY_MS);
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    if (days === -1) return "Yesterday";
    return days > 0 ? `in ${days} days` : `${-days} days ago`;
  }

  // How many minutes ahead of UTC a time zone's clocks are at a moment.
  function zoneOffset(zone, moment) {
    const parts = {};
    const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    for (const { type, value } of format.formatToParts(moment)) parts[type] = Number(value);
    const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return Math.round((shown - Math.floor(moment / 1000) * 1000) / 60000);
  }

  // "Los Angeles" from "America/Los_Angeles".
  const zonePlace = (zone) => zone.split("/").pop().replaceAll("_", " ");

  // "3 hours ahead", "5 h 30 min behind" or "The same time", for a gap in minutes.
  function gapText(minutes) {
    if (!minutes) return "The same time";
    const size = Math.abs(minutes);
    const amount = size % 60 ? `${Math.floor(size / 60)} h ${size % 60} min` : `${size / 60} ${size === 60 ? "hour" : "hours"}`;
    return `${amount} ${minutes > 0 ? "ahead" : "behind"}`;
  }

  // The next time a zone's clocks change within a year, to the minute:
  // { at, by } with `by` the minutes they move, or null if they never do.
  function nextClockChange(zone, from) {
    const start = zoneOffset(zone, from);
    for (let day = 1; day <= 370; day += 1) {
      if (zoneOffset(zone, from + day * DAY_MS) === start) continue;
      let before = from + (day - 1) * DAY_MS;
      let after = from + day * DAY_MS;
      while (after - before > 60000) {
        const middle = Math.floor((before + after) / 2);
        if (zoneOffset(zone, middle) === start) before = middle;
        else after = middle;
      }
      return { at: after, by: zoneOffset(zone, after) - start };
    }
    return null;
  }

  // What people in a place are likely doing at an hour of their day.
  function hourWord(hour) {
    if (hour < 7) return "Asleep";
    if (hour < 9) return "Early morning";
    if (hour < 17) return "Working day";
    if (hour < 22) return "Evening";
    return "Late";
  }

  // One other place in full: what a tap on it opens. The time on it keeps
  // running for as long as the page is open.
  function zonePage(zone, hour12) {
    return (content) => {
      const clock = { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: zone };
      if (hour12 !== undefined) clock.hour12 = hour12;
      const there = new Intl.DateTimeFormat([], clock);
      const thereShort = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit", timeZone: zone });
      const thereHour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone });
      const thereDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric", timeZone: zone });
      const zoneName = new Intl.DateTimeFormat([], { timeZone: zone, timeZoneName: "long" }).formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value;
      const hourOfDay = (hour) => shortTime.format(new Date(2023, 0, 1, hour));
      const now = Date.now();
      const offset = zoneOffset(zone, now);
      const gap = offset + new Date(now).getTimezoneOffset();
      const change = nextClockChange(zone, now);
      const time = element("span", "", there.format(now));
      const timer = setInterval(() => {
        if (!time.isConnected) return clearInterval(timer);
        time.textContent = there.format(Date.now());
      }, 1000);

      // The next day, hour by hour: here beside there, and which of those
      // hours fall inside both working days.
      const table = element("table", "detail-table");
      const head = element("tr");
      head.append(element("th", "", "Here"), element("th", "", `In ${zonePlace(zone)}`), element("th", "", "There it is"));
      table.append(head);
      const firstHour = Math.ceil(now / 3600000) * 3600000;
      const shared = [];
      for (let step = 0; step < 24; step += 1) {
        const moment = firstHour + step * 3600000;
        const hourThere = Number(thereHour.format(moment)) % 24;
        const hourHere = new Date(moment).getHours();
        if (hourThere >= 9 && hourThere < 17 && hourHere >= 9 && hourHere < 17) shared.push(hourHere);
        if (step % 2) continue;
        const row = element("tr");
        row.append(element("td", "", shortTime.format(moment)), element("td", "", thereShort.format(moment)), element("td", "", hourWord(hourThere)));
        table.append(row);
      }
      content.append(
        facts([
          ["The time there", time],
          ["The date there", thereDate.format(now)],
          ["Against here", gapText(gap)],
          ["Against UTC", gapText(offset)],
          ["Its time zone", zoneName],
          ["Both at work", shared.length ? `${hourOfDay(Math.min(...shared))} to ${hourOfDay(Math.max(...shared) + 1)} here` : "No shared hours"],
          ["Clocks next change", change ? `${change.by > 0 ? "Forward" : "Back"} ${gapText(Math.abs(change.by)).replace(" ahead", "")}, ${thereDate.format(change.at)}` : "They do not change"],
        ]),
        element("div", "clock-heading", "The next day, side by side"),
        table
      );
    };
  }

  // The ISO week of the year a day falls in.
  function weekOfYear(date) {
    const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
    return Math.ceil(((day - Date.UTC(day.getUTCFullYear(), 0, 1)) / DAY_MS + 1) / 7);
  }

  // One day of the calendar in full: what a tap on it opens. `events` are
  // the day's entries from the calendar the widget marks days from.
  function calendarDayPage(date, events, ask) {
    return (content) => {
      const year = date.getFullYear();
      const inYear = Math.round((Date.UTC(year, date.getMonth(), date.getDate()) - Date.UTC(year, 0, 1)) / DAY_MS) + 1;
      const yearLength = Math.round((Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS);
      content.append(
        facts([
          ["From today", daysAway(new Date(), date)],
          ["Day of the year", `${inYear} of ${yearLength}`],
          ["Week of the year", String(weekOfYear(date))],
          ["Left in the year", `${yearLength - inYear} days`],
          ["Quarter", `${Math.floor(date.getMonth() / 3) + 1}`],
        ])
      );
      if (events.length) {
        const list = element("div");
        for (const event of events) list.append(listRow({ figure: event.all_day ? "All day" : shortTime.format(new Date(event.start)), main: event.title }));
        content.append(element("div", "clock-heading", "On this day"), list);
      }
      const buttons = element("div", "button-row");
      buttons.append(
        actionButton("What is on this day?", () => ask(`What is on my calendar on ${fullDate.format(date)}?`)),
        actionButton("Add something", () => ask(`I want to add something to my calendar on ${fullDate.format(date)}. Ask me what and when.`))
      );
      content.append(buttons);
    };
  }

  registerWidget("clock", {
    name: "Clock",
    description: "Time and date, sized to fill the widget. Filling the screen adds the month and the time in other places.",
    size: [6, 4],
    settings: [
      { key: "hours", label: "Hour format", type: "select", default: "auto", options: [["auto", "Automatic"], ["12", "12-hour"], ["24", "24-hour"]] },
      { key: "seconds", label: "Show seconds", type: "toggle", default: false },
      { key: "date", label: "Show date", type: "toggle", default: true },
      { key: "zones", personal: true, label: "Other places, when it fills the screen", type: "text", default: "America/Los_Angeles, America/New_York, Europe/London, Europe/Paris, Asia/Tokyo, Australia/Sydney", hint: "Time zones by name, with commas between" },
      { key: "marks", label: "Mark days in the month from", type: "source", kind: "calendar" },
    ],
    styles: `
      .clock-time { font-size: min(52cqh, 21cqw); font-weight: 200; line-height: 1; letter-spacing: -0.03em; white-space: nowrap; background: linear-gradient(180deg, var(--text) 30%, color-mix(in srgb, var(--accent) 55%, var(--text))); -webkit-background-clip: text; background-clip: text; color: transparent; }
      .clock-period { -webkit-text-fill-color: var(--muted); }
      .clock-period { margin-left: 0.15em; color: var(--muted); font-size: 0.22em; font-weight: 400; letter-spacing: 0.04em; }
      .clock-date { margin-top: 5cqh; color: var(--accent); font-size: min(11cqh, 5cqw); }
      .clock-full { display: flex; flex-direction: column; gap: 1.2rem; min-height: 100%; }
      .clock-full .clock-top { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.4rem 1.6rem; }
      .clock-full .clock-time { font-size: min(20cqh, 13cqw); }
      .clock-full .clock-date { margin: 0; font-size: 1.4rem; }
      .clock-columns { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1.4rem 2.6rem; }
      @container (max-width: 44rem) { .clock-columns { grid-template-columns: minmax(0, 1fr); } }
      .clock-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
      .clock-columns .clock-heading { margin-bottom: 0.6rem; }
      .clock-month { display: grid; grid-template-columns: repeat(7, 1fr); gap: 0.25rem; margin-top: 0.8rem; text-align: center; }
      .clock-weekday { color: var(--muted); font-size: 0.8rem; padding-bottom: 0.2rem; }
      .clock-day { position: relative; padding: 0.55rem 0; border: 0; border-radius: 0.7rem; background: none; color: var(--text); font: inherit; font-size: 1.05rem; font-variant-numeric: tabular-nums; cursor: pointer; }
      .clock-day:active { opacity: 0.6; }
      .clock-day.today { background: var(--accent); color: var(--on-accent); font-weight: 600; }
      .clock-day.marked::after { content: ""; position: absolute; left: 50%; bottom: 0.2rem; width: 0.3rem; height: 0.3rem; border-radius: 50%; background: var(--accent); transform: translateX(-50%); }
      .clock-day.today.marked::after { background: var(--on-accent); }
      .clock-zone-time { font-variant-numeric: tabular-nums; }
    `,
    render({ body, settings, every, maximized, detail, load, ask }) {
      const options = { hour: "numeric", minute: "2-digit" };
      if (settings.seconds) options.second = "2-digit";
      const hour12 = settings.hours === "auto" ? undefined : settings.hours === "12";
      if (hour12 !== undefined) options.hour12 = hour12;
      const timeFormat = new Intl.DateTimeFormat([], options);
      const dateFormat = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });
      const time = element("div", "clock-time");
      const digits = element("span");
      const period = element("span", "clock-period");
      const date = element("div", "clock-date");
      time.append(digits, period);
      const showTime = (now) => {
        const parts = timeFormat.formatToParts(now);
        digits.textContent = parts.filter((part) => part.type !== "dayPeriod").map((part) => part.value).join("").trim();
        period.textContent = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
        date.textContent = dateFormat.format(now);
      };
      if (!maximized) {
        const wrap = element("div", "center");
        wrap.append(time);
        if (settings.date) wrap.append(date);
        body.append(wrap);
        return every(1000, () => showTime(new Date()));
      }

      // Filling the screen: the time, the month, and the time elsewhere.
      const top = element("div", "clock-top");
      top.append(time, date);

      // The month. A tap on a month shows it; a tap on a day opens the day.
      let shift = 0; // months from this one
      let marks = new Map(); // day -> the calendar's entries on it
      let drawnDay = "";
      const month = element("div");
      const drawMonth = () => {
        const now = new Date();
        const months = [-1, 0, 1, 2].map((step) => [String(step), monthName.format(new Date(now.getFullYear(), now.getMonth() + step, 1))]);
        const first = new Date(now.getFullYear(), now.getMonth() + shift, 1);
        const picker = choice(months, String(shift), (picked) => {
          shift = Number(picked);
          drawMonth();
        });
        const grid = element("div", "clock-month");
        // The week starts on the day it does where the device is from.
        const locale = new Intl.Locale(navigator.language);
        const weekStart = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7;
        const lead = (first.getDay() - (weekStart % 7) + 7) % 7;
        for (let column = 0; column < 7; column += 1) grid.append(element("div", "clock-weekday", weekdayLetter.format(new Date(2023, 0, 1 + (weekStart % 7) + column))));
        for (let blank = 0; blank < lead; blank += 1) grid.append(element("div"));
        const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
        for (let number = 1; number <= length; number += 1) {
          const day = new Date(first.getFullYear(), first.getMonth(), number);
          const events = marks.get(dayKey(day)) ?? [];
          const button = actionButton(String(number), () => detail(fullDate.format(day), calendarDayPage(day, events, ask)), "clock-day");
          if (dayKey(day) === dayKey(now)) button.classList.add("today");
          if (events.length) button.classList.add("marked");
          grid.append(button);
        }
        month.replaceChildren(element("div", "clock-heading", monthAndYear.format(first)), picker, grid);
      };
      // Days worth marking come from a calendar source; the clock is whole without them.
      Promise.resolve()
        .then(() => load(settings.marks || "holidays"))
        .then((data) => {
          const found = new Map();
          for (const event of data.events ?? []) {
            const key = event.all_day ? String(event.start).slice(0, 10) : dayKey(new Date(event.start));
            found.set(key, [...(found.get(key) ?? []), event]);
          }
          marks = found;
          drawMonth();
        })
        .catch(() => {});

      // Other places: each row keeps its own time, and opens the place.
      const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const places = element("div");
      places.append(element("div", "clock-heading", "Elsewhere"));
      const rows = [];
      for (const zone of new Set(String(settings.zones ?? "").split(",").map((name) => name.trim()).filter(Boolean))) {
        let format;
        try {
          const shape = { hour: "numeric", minute: "2-digit", timeZone: zone };
          if (hour12 !== undefined) shape.hour12 = hour12;
          format = new Intl.DateTimeFormat([], shape);
        } catch {
          continue; // not a time zone this device knows
        }
        if (zone === here) continue;
        const shown = element("span", "clock-zone-time");
        const note = element("span");
        const dayThere = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
        rows.push({ zone, format, shown, note, dayThere });
        places.append(listRow({ figure: shown, main: zonePlace(zone), aside: note, onTap: () => detail(zonePlace(zone), zonePage(zone, hour12)) }));
      }
      if (!rows.length) places.append(message("Name other time zones in this widget's settings"));

      const columns = element("div", "clock-columns");
      columns.append(month, places);
      const full = element("div", "clock-full");
      full.append(top, columns);
      body.append(full);
      every(1000, () => {
        const now = new Date();
        showTime(now);
        if (dayKey(now) !== drawnDay) {
          drawnDay = dayKey(now);
          drawMonth();
        }
        for (const row of rows) {
          row.shown.textContent = row.format.format(now);
          const gap = zoneOffset(row.zone, now.getTime()) + now.getTimezoneOffset();
          const there = row.dayThere.format(now);
          const day = there > dayKey(now) ? "Tomorrow · " : there < dayKey(now) ? "Yesterday · " : "";
          row.note.textContent = `${day}${gapText(gap)}`;
        }
      });
    },
  });

  const shortDate = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });

  // "5 weeks 4 days" from a number of whole days.
  function weeksAndDays(days) {
    const weeks = Math.floor(days / 7);
    const rest = days % 7;
    const part = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
    if (!weeks) return part(rest, "day");
    return rest ? `${part(weeks, "week")} ${part(rest, "day")}` : part(weeks, "week");
  }

  // The stages on the way to a moment: [milliseconds before it, what to call it].
  const COUNTDOWN_STAGES = [
    [365 * DAY_MS, "A year to go"], [100 * DAY_MS, "100 days to go"], [30 * DAY_MS, "30 days to go"],
    [7 * DAY_MS, "A week to go"], [DAY_MS, "A day to go"], [3600000, "An hour to go"],
  ];

  // One stage on the way in full: what a tap on it opens.
  function stagePage(moment, name, label, ask) {
    return (content) => {
      const when = new Date(moment);
      const said = `${fullDate.format(when)} at ${shortTime.format(when)}`;
      const buttons = element("div", "button-row");
      buttons.append(actionButton("Tell me when it comes", () => ask(`Set an alarm for ${said}, named "${name}: ${label}"`)));
      content.append(
        facts([
          ["When", longDate.format(when)],
          ["At", shortTime.format(when)],
          ["From today", daysAway(new Date(), when)],
          ["Which is", `${countdown(when)} away`],
        ]),
        buttons
      );
    };
  }

  registerWidget("countdown", {
    accent: "var(--blue)",
    name: "Countdown",
    description: "Days, hours and minutes until a date you pick.",
    size: [4, 2],
    settings: [
      { key: "label", personal: true, label: "Counting down to", type: "text", default: "New Year" },
      { key: "target", personal: true, label: "Date and time", type: "datetime", default: `${new Date().getFullYear() + 1}-01-01T00:00` },
    ],
    styles: `
      .countdown-big { font-size: min(42cqh, 16cqw); font-weight: 200; line-height: 1; white-space: nowrap; }
      .countdown-label { margin-top: 6cqh; color: var(--accent); font-size: max(0.8rem, min(14cqh, 6cqw)); }
      .countdown-full { display: flex; flex-direction: column; gap: 1.2rem; min-height: 100%; }
      .countdown-full .countdown-big { font-size: min(18cqh, 11cqw); font-variant-numeric: tabular-nums; }
      .countdown-full .countdown-label { margin: 0; font-size: 1.4rem; }
      .countdown-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
    `,
    render({ body, settings, every, maximized, detail, ask }) {
      const big = element("div", "countdown-big");
      const label = element("div", "countdown-label");
      const target = new Date(settings.target);
      if (!maximized) {
        const wrap = element("div", "center");
        wrap.append(big, label);
        body.append(wrap);
        return every(1000, () => {
          const passed = !(target > Date.now());
          big.textContent = passed ? "Now" : countdown(target);
          label.textContent = passed ? `${settings.label} is here` : `until ${settings.label}`;
        });
      }

      // Filling the screen: the count to the second, the figures behind it,
      // and the stages on the way, each of which opens.
      const figures = element("div");
      const stages = element("div");
      const buttons = element("div", "button-row");
      buttons.append(actionButton("Add it to my calendar", () => ask(`Add "${settings.label}" to my calendar on ${fullDate.format(target)} at ${shortTime.format(target)}`)));
      const full = element("div", "countdown-full");
      full.append(big, label, figures, element("div", "countdown-heading", "On the way"), stages, buttons);
      body.append(full);
      // The parts that change slowly are built again only when the minute turns,
      // so that a row is never replaced under a finger.
      let drawnMinute = null;
      every(1000, () => {
        const now = Date.now();
        const left = target - now;
        const passed = !(left > 0);
        const seconds = Math.floor(Math.abs(left) / 1000);
        const days = Math.floor(seconds / 86400);
        big.textContent = passed ? "Now" : `${days ? `${days}d ` : ""}${pad(Math.floor((seconds % 86400) / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
        label.textContent = passed ? `${settings.label} is here` : `until ${settings.label}`;
        const minute = Math.floor(now / 60000);
        if (minute === drawnMinute) return;
        drawnMinute = minute;
        // Working days between now and then, by the calendar.
        let working = 0;
        for (let day = new Date(now), guard = 0; day < target && guard < 4000; day.setDate(day.getDate() + 1), guard += 1) {
          if (day.getDay() % 6) working += 1;
        }
        figures.replaceChildren(
          facts([
            ["When", Number.isNaN(target.getTime()) ? undefined : fullDate.format(target)],
            ["At", Number.isNaN(target.getTime()) ? undefined : shortTime.format(target)],
            [passed ? "That was" : "That is", `${weeksAndDays(days)}${passed ? " ago" : ""}`],
            ["In hours", passed ? undefined : Math.floor(seconds / 3600).toLocaleString()],
            ["Working days", passed ? undefined : working.toLocaleString()],
            ["Nights to sleep", passed ? undefined : daysAway(new Date(now), target).replace(/^in | days$/g, "").replace("Tomorrow", "1").replace("Today", "0")],
          ])
        );
        const ahead = COUNTDOWN_STAGES.map(([before, name]) => [target - before, name]).filter(([moment]) => moment > now);
        stages.replaceChildren(
          ...(ahead.length
            ? ahead.map(([moment, name]) =>
                listRow({ figure: shortDate.format(moment), main: name, aside: daysAway(new Date(now), new Date(moment)), onTap: () => detail(name, stagePage(moment, name, settings.label, ask)) })
              )
            : [message(passed ? "It has come" : "Nearly there")])
        );
      });
    },
  });

  // A datetime-local value for now, in the device's own time zone.
  function localNow() {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // Runs worth marking, in days.
  const RUN_MARKS = [7, 14, 30, 60, 90, 100, 180, 365, 500, 730, 1000];

  // One mark in a run in full: what a tap on it opens.
  function markPage(moment, days, label, ask) {
    return (content) => {
      const when = new Date(moment);
      const reached = moment <= Date.now();
      content.append(
        facts([
          [reached ? "Reached" : "Comes on", fullDate.format(when)],
          ["From today", daysAway(new Date(), when)],
          ["Which is", weeksAndDays(days)],
        ])
      );
      if (reached) return;
      const buttons = element("div", "button-row");
      buttons.append(actionButton("Tell me when it comes", () => ask(`Set an alarm for ${fullDate.format(when)} at 9 AM, named "${days} days without ${label}"`)));
      content.append(buttons);
    };
  }

  // State lives in the widget's settings so every screen shows the same count:
  //   since   when the count last started
  //   record  the longest run so far, in days
  registerWidget("days-since", {
    accent: "var(--green)",
    name: "Days without incident",
    description: "Counts the days since something last happened. Tap Reset when it happens again.",
    size: [4, 3],
    settings: [
      { key: "label", personal: true, label: "Days without", type: "text", default: "incident" },
      { key: "since", personal: true, label: "Counting since", type: "datetime", default: localNow() },
      { key: "record", personal: true, label: "Longest run in days", type: "number", default: 0, min: 0, step: 1 },
    ],
    styles: `
      .days-since-count { font-size: min(44cqh, 22cqw); font-weight: 200; line-height: 1; color: var(--accent); }
      .days-since-label { margin-top: 3cqh; font-size: max(0.8rem, min(11cqh, 5cqw)); }
      .days-since-foot { justify-content: center; align-items: center; gap: 0.8em; margin-top: 5cqh; }
      .days-since-full { display: flex; flex-direction: column; gap: 1.2rem; min-height: 100%; }
      .days-since-top { display: flex; align-items: center; gap: 2rem; }
      .days-since-full .days-since-count { font-size: min(22cqh, 16cqw); }
      .days-since-full .days-since-label { margin: 0; font-size: 1.4rem; }
      .days-since-full .days-since-foot { justify-content: flex-start; margin-top: 0.8rem; }
      .days-since-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
    `,
    render({ body, settings, every, save, number, maximized, detail, ask }) {
      const count = element("div", "days-since-count");
      const label = element("div", "days-since-label");
      const record = element("span", "aside");
      const reset = actionButton("Reset", () => {
        save({ since: localNow(), record: Math.max(settings.record ?? 0, days()) });
        draw();
      });
      const foot = element("div", "button-row days-since-foot");
      foot.append(record, reset);
      // Filling the screen: the figures behind the count, and the marks
      // passed and still to come, each of which opens.
      const figures = element("div");
      const marks = element("div");
      if (maximized) {
        const words = element("div");
        words.append(label, foot);
        const top = element("div", "days-since-top");
        top.append(count, words);
        const full = element("div", "days-since-full");
        full.append(top, figures, element("div", "days-since-heading", "Marks along the way"), marks);
        body.append(full);
      } else {
        const wrap = element("div", "center");
        wrap.append(count, label, foot);
        body.append(wrap);
      }
      function days() {
        return Math.max(0, Math.floor((Date.now() - new Date(settings.since)) / 86400000));
      }
      function draw() {
        const value = days();
        // The kit's number: the count rolls up at midnight and back to nought on a reset.
        count.replaceChildren(number("days", value));
        label.textContent = `${value === 1 ? "day" : "days"} without ${settings.label}`;
        const best = Math.max(settings.record ?? 0, value);
        record.textContent = `Record: ${best} ${best === 1 ? "day" : "days"}`;
        if (!maximized) return;
        const began = new Date(settings.since);
        const known = !Number.isNaN(began.getTime());
        const held = settings.record ?? 0;
        figures.replaceChildren(
          facts([
            ["Since", known ? fullDate.format(began) : undefined],
            ["At", known ? shortTime.format(began) : undefined],
            ["That is", weeksAndDays(value)],
            ["In hours", known ? Math.max(0, Math.floor((Date.now() - began) / 3600000)).toLocaleString() : undefined],
            ["Longest run", `${best} ${best === 1 ? "day" : "days"}`],
            ["Beats the record", !known ? undefined : value >= held ? "Every day now" : `${shortDate.format(began.getTime() + (held + 1) * DAY_MS)}, ${daysAway(new Date(), new Date(began.getTime() + (held + 1) * DAY_MS))}`],
          ])
        );
        if (!known) return marks.replaceChildren(message("Set when the count began in this widget's settings"));
        // The last mark passed, and the next few to come.
        const passed = RUN_MARKS.filter((mark) => mark <= value).slice(-1);
        const coming = RUN_MARKS.filter((mark) => mark > value).slice(0, 5);
        marks.replaceChildren(
          ...[...passed, ...coming].map((mark) => {
            const moment = began.getTime() + mark * DAY_MS;
            return listRow({
              figure: String(mark),
              main: mark <= value ? "days, reached" : "days",
              aside: `${shortDate.format(moment)} · ${daysAway(new Date(), new Date(moment))}`,
              onTap: () => detail(`${mark} days without ${settings.label}`, markPage(moment, mark, settings.label, ask)),
            });
          })
        );
      }
      every(60000, draw);
    },
  });

  function clockText(totalSeconds) {
    const seconds = Math.max(0, Math.ceil(totalSeconds));
    const pad = (value) => String(value).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
    return hours ? `${hours}:${rest}` : rest;
  }

  // State lives in the widget's settings so every screen shows the same timer:
  //   endsAt     timestamp (ms) while running, otherwise null
  //   remaining  seconds left while paused, otherwise null (null + null = reset)
  registerWidget("timer", {
    accent: "var(--pink)",
    name: "Timer",
    description: "Tap to start, pause, add a minute or reset.",
    size: [3, 3],
    settings: [{ key: "minutes", label: "Length in minutes", type: "number", default: 5, min: 1, max: 600, step: 1 }],
    styles: `
      .timer-face { font-size: min(40cqh, 24cqw); font-weight: 200; line-height: 1.1; }
      .timer-face.done { color: var(--accent); animation: timer-pulse 1s ease-in-out infinite; }
      @keyframes timer-pulse { 50% { opacity: 0.35; } }
      .timer-buttons { justify-content: center; margin-top: 6cqh; }
      .timer-more { display: flex; flex-direction: column; align-items: center; gap: 1.2rem; margin-top: 6cqh; }
      .timer-more .facts { display: flex; gap: 3rem; text-align: center; }
      .timer-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
    `,
    render({ body, settings, every, save, maximized }) {
      const face = element("div", "timer-face");
      const buttons = element("div", "button-row timer-buttons");
      const wrap = element("div", "center");
      const secondsLeft = () => {
        if (settings.endsAt) return (settings.endsAt - Date.now()) / 1000;
        return settings.remaining ?? settings.minutes * 60;
      };
      const toggle = actionButton("", () => {
        if (settings.endsAt && secondsLeft() > 0) save({ endsAt: null, remaining: secondsLeft() });
        else if (settings.endsAt) save({ endsAt: null, remaining: null });
        else save({ endsAt: Date.now() + secondsLeft() * 1000, remaining: null });
        draw();
      }, "button primary");
      const addMinute = actionButton("+1 min", () => {
        if (settings.endsAt) save({ endsAt: Math.max(settings.endsAt, Date.now()) + 60000 });
        else save({ remaining: secondsLeft() + 60 });
        draw();
      });
      const reset = actionButton("Reset", () => {
        save({ endsAt: null, remaining: null });
        draw();
      });
      // Filling the screen: when it will ring, and other lengths to start
      // at a tap. The length in the settings is what Reset goes back to.
      const more = element("div", "timer-more");
      const figures = element("div");
      let drawnFigures = "";
      function draw() {
        const left = secondsLeft();
        const done = Boolean(settings.endsAt) && left <= 0;
        face.textContent = done ? "Time!" : clockText(left);
        face.classList.toggle("done", done);
        toggle.textContent = done ? "Dismiss" : settings.endsAt ? "Pause" : "Start";
        if (!maximized) return;
        const rings = settings.endsAt ? shortTime.format(settings.endsAt) : shortTime.format(Date.now() + left * 1000);
        const shown = [
          [settings.endsAt ? (done ? "Rang at" : "Rings at") : "Would ring at", rings],
          ["State", done ? "Finished" : settings.endsAt ? "Running" : settings.remaining != null ? "Paused" : "Ready"],
          ["Usual length", `${settings.minutes} min`],
        ];
        // Built again only when something on it changes, not every tick.
        if (JSON.stringify(shown) === drawnFigures) return;
        drawnFigures = JSON.stringify(shown);
        figures.replaceChildren(facts(shown));
      }
      buttons.append(toggle, addMinute, reset);
      wrap.append(face, buttons);
      if (maximized) {
        const lengths = choice([1, 3, 5, 10, 15, 20, 30, 45, 60].map((minutes) => [minutes, `${minutes} min`]), null, (minutes) => {
          save({ endsAt: Date.now() + minutes * 60000, remaining: null });
          draw();
        });
        more.append(figures, element("div", "timer-heading", "Start another length"), lengths);
        wrap.append(more);
      }
      body.append(wrap);
      every(250, draw);
    },
  });
}
