"use strict";
// A family wall calendar, in the manner of the ones that hang in a kitchen:
// a month, a week, a day or a list of what is coming, each calendar in its
// own colour, worked by touch straight from the tile. A day opens its own
// page with a way to add an event; an event opens a page with ways to change
// or delete it. All three go straight to the calendar through its source's
// actions, which takes a second; nothing waits on a conversation with Clank. Beside it, a chore chart
// that starts afresh each day or week, and a meal plan for the week.
{
  const DAY_MS = 86400000;
  const COLOURS = ["blue", "peach", "green", "mauve", "pink", "teal", "yellow", "sapphire"];
  const monthTitle = new Intl.DateTimeFormat([], { month: "long", year: "numeric" });
  const weekdayShort = new Intl.DateTimeFormat([], { weekday: "short" });
  const weekdayLong = new Intl.DateTimeFormat([], { weekday: "long" });
  const longDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });
  const shortDate = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  // All-day events arrive as YYYY-MM-DD and mean local midnight, not UTC.
  function parseMoment(text) {
    if (text.length > 10) return new Date(text);
    const [year, month, day] = text.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  // The first day of the week a date is in; weeks start on Sunday or Monday.
  function startOfWeek(date, firstDay) {
    const day = startOfDay(date);
    return addDays(day, -((day.getDay() - firstDay + 7) % 7));
  }

  // "2026-11-24", the form a date input takes, in local time.
  function isoDay(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function shortTime(date) {
    // "3 PM" rather than "3:00 PM", to save room in a small cell.
    return timeFormat.format(date).replace(":00", "");
  }

  // Every event from the chosen calendars, each knowing its colour and the
  // days it covers.
  async function gather(settings, sources, load) {
    const available = await sources("calendar");
    const chosen = settings.calendars?.length ? available.filter((source) => settings.calendars.includes(source.name)) : available;
    const results = await Promise.allSettled(chosen.map((source) => load(source.name)));
    const calendars = [];
    const events = [];
    const problems = [];
    results.forEach((result, index) => {
      const source = chosen[index];
      const colour = COLOURS[index % COLOURS.length];
      calendars.push({ name: source.name, label: source.label, colour });
      // Only the live Google calendar can be changed; an .ics feed is read-only.
      const editable = source.type === "calendar_bridge";
      if (result.status === "rejected") return problems.push(`${source.label}: ${result.reason.message}`);
      for (const event of result.value.events ?? []) {
        const startsAt = parseMoment(event.start);
        let endsAt = parseMoment(event.end);
        if (endsAt < startsAt) endsAt = startsAt;
        // The last day an event touches; an all-day end date is not included.
        const lastDay = event.all_day ? addDays(startOfDay(endsAt), -1) : startOfDay(new Date(endsAt.getTime() - 1));
        events.push({ ...event, startsAt, endsAt, firstDay: startOfDay(startsAt), lastDay: lastDay < startOfDay(startsAt) ? startOfDay(startsAt) : lastDay, calendar: source.label, source: source.name, colour, editable });
      }
    });
    events.sort((a, b) => b.all_day - a.all_day || a.startsAt - b.startsAt || a.title.localeCompare(b.title));
    return { calendars, events, problems };
  }

  function eventsOn(events, day, hidden) {
    return events.filter((event) => !hidden.has(event.source) && event.firstDay <= day && day <= event.lastDay);
  }

  function whenText(event) {
    if (event.all_day) {
      const days = Math.round((event.lastDay - event.firstDay) / DAY_MS) + 1;
      return days > 1 ? `All day, ${shortDate.format(event.firstDay)} to ${shortDate.format(event.lastDay)}` : `All day, ${longDate.format(event.firstDay)}`;
    }
    const sameDate = sameDay(event.startsAt, event.endsAt) || event.endsAt - event.startsAt <= DAY_MS / 2;
    return sameDate
      ? `${longDate.format(event.startsAt)}, ${timeFormat.format(event.startsAt)} to ${timeFormat.format(event.endsAt)}`
      : `${longDate.format(event.startsAt)} ${timeFormat.format(event.startsAt)} to ${longDate.format(event.endsAt)} ${timeFormat.format(event.endsAt)}`;
  }

  // A small coloured mark for one event: a filled bar when it lasts all day,
  // a dot, a time and its name otherwise.
  function chip(event, onTap, withTime = true) {
    const node = element("button", `fam-chip ${event.all_day ? "all-day" : "timed"}`);
    node.type = "button";
    node.dataset.direct = "";
    node.style.setProperty("--chip", `var(--${event.colour})`);
    if (!event.all_day) node.append(element("span", "fam-dot"));
    if (!event.all_day && withTime) node.append(element("span", "fam-chip-time", shortTime(event.startsAt)));
    node.append(element("span", "fam-chip-title", event.title));
    node.addEventListener("click", (tap) => {
      tap.stopPropagation();
      onTap(event);
    });
    return node;
  }

  // The calendar a new event goes on: the first of the chosen ones that can
  // be written to (the live Google calendar; an .ics feed is read-only).
  async function writable(state) {
    const available = await state.sources("calendar");
    const chosen = state.settings.calendars?.length ? available.filter((source) => state.settings.calendars.includes(source.name)) : available;
    return chosen.find((source) => source.type === "calendar_bridge")?.name ?? null;
  }

  // One event in full, with what can be done about it. Changing and deleting
  // are done here and now, straight to the calendar; deleting takes a second
  // tap, since it cannot be taken back.
  function eventPage(event, state) {
    return (content, close) => {
      const head = element("div", "fam-event-head");
      head.style.setProperty("--chip", `var(--${event.colour})`);
      head.append(element("span", "fam-swatch"), element("div", "fam-event-title", event.title));
      content.append(head);
      content.append(facts([["When", whenText(event)], ["Where", event.location], ["Calendar", event.calendar]]));
      if (event.description) {
        const text = element("p", "fam-description", plainText(event.description));
        content.append(text);
      }
      const said = `"${event.title.slice(0, 120)}" (${whenText(event)})`;
      const canChange = event.editable && event.id;
      const buttons = element("div", "button-row");
      const sure = element("div", "button-row");
      sure.hidden = true;
      if (canChange) buttons.append(actionButton("Change it", () => state.detail(`Change ${event.title}`, formPage(event.firstDay, state, event)), "button primary"));
      buttons.append(actionButton("Remind me", () => state.ask(`Set a reminder before ${said}. Ask me how long before.`)));
      if (canChange) {
        buttons.append(
          actionButton("Delete it", () => {
            buttons.hidden = true;
            sure.hidden = false;
          }, "button danger")
        );
        const really = actionButton(event.recurring ? "Delete every one" : "Yes, delete it", async () => {
          really.disabled = true;
          really.textContent = "Deleting…";
          try {
            await state.action(event.source, "delete", { id: event.id });
            state.toast(`Deleted ${event.title}`);
            close();
            state.draw();
          } catch (error) {
            state.toast(error.message || "The calendar could not be reached");
            really.disabled = false;
            really.textContent = "Yes, delete it";
          }
        }, "button danger");
        sure.append(
          element("span", "muted grow", event.recurring ? "This repeats. Every one of them will go." : "This cannot be taken back."),
          really,
          actionButton("Keep it", () => {
            sure.hidden = true;
            buttons.hidden = false;
          })
        );
      }
      content.append(buttons, sure);
    };
  }

  // A form for an event: a new one on `day`, or `event` to change. It goes
  // straight to the calendar and shows here as soon as the calendar answers.
  function formPage(day, state, event = null) {
    return (content, close) => {
      const clock = (date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
      const form = element("form", "fam-form");
      const title = element("input", "text-input");
      title.type = "text";
      title.placeholder = "What is it?";
      title.value = event?.title ?? "";
      const date = element("input", "text-input");
      date.type = "date";
      date.value = isoDay(event ? event.firstDay : day);
      // The day it ends: the same day unless it runs over several. For a
      // timed event this is the day of its end time.
      const until = element("input", "text-input");
      until.type = "date";
      until.value = event ? isoDay(event.all_day ? event.lastDay : startOfDay(event.endsAt)) : date.value;
      let span = Math.max(0, Math.round((parseMoment(until.value) - parseMoment(date.value)) / DAY_MS));
      date.addEventListener("input", () => {
        if (!date.value) return;
        until.value = isoDay(addDays(parseMoment(date.value), span));
      });
      until.addEventListener("input", () => {
        if (!date.value || !until.value) return;
        if (until.value < date.value) until.value = date.value;
        span = Math.round((parseMoment(until.value) - parseMoment(date.value)) / DAY_MS);
      });
      const allDay = element("input");
      allDay.type = "checkbox";
      allDay.checked = Boolean(event?.all_day);
      const start = element("input", "text-input");
      start.type = "time";
      start.value = event && !event.all_day ? clock(event.startsAt) : "17:00";
      const end = element("input", "text-input");
      end.type = "time";
      end.value = event && !event.all_day ? clock(event.endsAt) : "18:00";
      const where = element("input", "text-input");
      where.type = "text";
      where.placeholder = "Where (if anywhere)";
      where.value = event?.location ?? "";
      // The end follows the start, keeping the event as long as it was (an
      // hour, for a new one), until it is set by hand.
      const minutesOf = (value) => value.split(":").reduce((hours, minutes) => Number(hours) * 60 + Number(minutes));
      let length = minutesOf(end.value) - minutesOf(start.value);
      if (length <= 0) length += 1440;
      end.addEventListener("input", () => {
        if (!start.value || !end.value) return;
        length = minutesOf(end.value) - minutesOf(start.value);
        if (length <= 0) length += 1440;
      });
      start.addEventListener("input", () => {
        if (!start.value) return;
        const ends = (minutesOf(start.value) + length) % 1440;
        end.value = `${String(Math.floor(ends / 60)).padStart(2, "0")}:${String(ends % 60).padStart(2, "0")}`;
      });
      // Date and time boxes keep their own pickers, with a chevron drawn
      // well inside the edge in place of the browser's arrow.
      const dropdown = (input) => {
        const wrap = element("span", "fam-pick");
        wrap.append(input, icon("chevron-down"));
        return wrap;
      };
      const times = element("div", "fam-form-times");
      times.append(dropdown(start), element("span", "muted", "to"), dropdown(end));
      times.hidden = allDay.checked;
      allDay.addEventListener("change", () => (times.hidden = allDay.checked));
      const allDayLabel = element("label", "fam-check");
      allDayLabel.append(allDay, element("span", "", "All day"));
      const label = (text, field) => {
        const wrap = element("label", "fam-field");
        wrap.append(element("span", "fam-field-label", text), field);
        return wrap;
      };
      const words = (value) => {
        const [hours, minutes] = value.split(":").map(Number);
        return timeFormat.format(new Date(2000, 0, 1, hours, minutes));
      };
      // The calendar cannot turn a timed event into an all-day one or back,
      // so an event being changed keeps the kind it has.
      const days = element("div", "fam-form-pair");
      days.append(label("Starts", dropdown(date)), label("Ends", dropdown(until)));
      form.append(label("Event", title), days);
      if (!event) form.append(allDayLabel);
      form.append(times, label("Where", where));
      if (event?.recurring) form.append(element("div", "muted", "This repeats. Every one of them will change."));
      const doing = event ? ["Save the change", "Saving…"] : ["Add to the calendar", "Adding…"];
      const send = actionButton(doing[0], () => form.requestSubmit(), "button primary");

      // What to send: an all-day event runs from the first day to the last,
      // the calendar's end date being the day after. A timed one ends at the
      // end time on the end day, or the next day if that would come first.
      function wanted() {
        const first = parseMoment(date.value);
        const last = until.value && until.value > date.value ? parseMoment(until.value) : first;
        const fields = { title: title.value.trim(), location: where.value.trim(), all_day: allDay.checked };
        if (allDay.checked) {
          fields.start = date.value;
          if (last > first) fields.end = isoDay(addDays(last, 1));
        } else {
          const begins = new Date(first.getFullYear(), first.getMonth(), first.getDate(), 0, minutesOf(start.value));
          let ends = new Date(last.getFullYear(), last.getMonth(), last.getDate(), 0, minutesOf(end.value));
          if (ends <= begins) ends = new Date(begins.getTime() + length * 60000);
          fields.start = begins.toISOString();
          fields.end = ends.toISOString();
        }
        return fields;
      }

      form.addEventListener("submit", async (submitted) => {
        submitted.preventDefault();
        const name = title.value.trim();
        if (!name || !date.value) return title.focus();
        if (!allDay.checked && (!start.value || !end.value)) return start.focus();
        const source = event ? event.source : await writable(state);
        if (!source) {
          // No calendar here can be written to directly; Clank may know a way.
          const several = until.value && until.value > date.value;
          const when = several ? `${longDate.format(parseMoment(date.value))} to ${longDate.format(parseMoment(until.value))}` : longDate.format(parseMoment(date.value));
          const time = allDay.checked ? "all day" : `from ${words(start.value)} to ${words(end.value)}`;
          state.ask(`Add "${name.slice(0, 120)}" to my calendar on ${when}, ${time}${where.value.trim() ? ` at ${where.value.trim().slice(0, 120)}` : ""}.`);
          return close();
        }
        send.disabled = true;
        send.textContent = doing[1];
        try {
          await state.action(source, event ? "update" : "create", event ? { id: event.id, ...wanted() } : wanted());
          state.toast(event ? `Changed ${name}` : `Added ${name}`);
          close();
          state.draw();
        } catch (error) {
          state.toast(error.message || "The calendar could not be reached");
          send.disabled = false;
          send.textContent = doing[0];
        }
      });
      const row = element("div", "button-row");
      row.append(send);
      content.append(form, row);
      if (!event) title.focus();
    };
  }

  // A day's page: everything on it, and a way to add to it.
  function dayPage(day, state) {
    return async (content) => {
      const { events } = await gather(state.settings, state.sources, state.load);
      const list = eventsOn(events, day, state.hidden);
      if (!list.length) content.append(message("Nothing on this day yet"));
      for (const event of list) {
        const row = listRow({ figure: event.all_day ? "All day" : timeFormat.format(event.startsAt), main: event.title, aside: event.location?.split(",")[0].slice(0, 28), onTap: () => state.detail(event.title, eventPage(event, state)) });
        row.style.setProperty("--chip", `var(--${event.colour})`);
        row.classList.add("fam-row");
        content.append(row);
      }
      const buttons = element("div", "button-row");
      buttons.append(actionButton("Add an event", () => state.detail(`New event, ${shortDate.format(day)}`, formPage(day, state)), "button primary"));
      content.append(buttons);
    };
  }

  function openDay(day, state) {
    state.detail(longDate.format(day), dayPage(day, state), { live: true });
  }

  function openEvent(event, state) {
    state.detail(event.title, eventPage(event, state));
  }

  function direct(node) {
    node.dataset.direct = "";
    return node;
  }

  function monthView(data, state) {
    const today = startOfDay(new Date());
    const first = new Date(state.anchor.getFullYear(), state.anchor.getMonth(), 1);
    const gridStart = startOfWeek(first, state.firstDay);
    const weeks = Math.ceil(((first - gridStart) / DAY_MS + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    const grid = element("div", "fam-month");
    grid.style.setProperty("--weeks", weeks);
    for (let index = 0; index < 7; index++) grid.append(element("div", "fam-weekday", weekdayShort.format(addDays(gridStart, index))));
    const room = state.maximized ? 4 : 2;
    for (let index = 0; index < weeks * 7; index++) {
      const day = addDays(gridStart, index);
      const cell = direct(element("button", "fam-cell"));
      cell.type = "button";
      if (day.getMonth() !== first.getMonth()) cell.classList.add("other");
      if (day < today) cell.classList.add("past");
      if (sameDay(day, today)) cell.classList.add("today");
      cell.append(element("span", "fam-date", String(day.getDate())));
      const list = eventsOn(data.events, day, state.hidden);
      for (const event of list.slice(0, room)) cell.append(chip(event, (picked) => openEvent(picked, state), state.maximized));
      if (list.length > room) cell.append(element("span", "fam-more", `+${list.length - room} more`));
      cell.addEventListener("click", () => openDay(day, state));
      grid.append(cell);
    }
    return grid;
  }

  function weekView(data, state) {
    const today = startOfDay(new Date());
    const start = startOfWeek(state.anchor, state.firstDay);
    const grid = element("div", "fam-week");
    for (let index = 0; index < 7; index++) {
      const day = addDays(start, index);
      const column = direct(element("div", "fam-column"));
      if (sameDay(day, today)) column.classList.add("today");
      if (day < today) column.classList.add("past");
      const head = element("button", "fam-column-head");
      head.type = "button";
      head.append(element("span", "fam-column-day", weekdayShort.format(day)), element("span", "fam-column-date", String(day.getDate())));
      head.addEventListener("click", () => openDay(day, state));
      column.append(head);
      const list = eventsOn(data.events, day, state.hidden);
      const stack = element("div", "fam-stack");
      for (const event of list) stack.append(chip(event, (picked) => openEvent(picked, state)));
      if (!list.length) stack.append(element("span", "fam-free", "Free"));
      const add = element("button", "fam-add-here");
      add.type = "button";
      add.append(icon("plus"));
      add.setAttribute("aria-label", `Add an event on ${longDate.format(day)}`);
      add.addEventListener("click", () => state.detail(`New event, ${shortDate.format(day)}`, formPage(day, state)));
      column.append(stack, add);
      grid.append(column);
    }
    return grid;
  }

  function dayView(data, state) {
    const day = startOfDay(state.anchor);
    const wrap = element("div", "fam-day");
    const list = eventsOn(data.events, day, state.hidden);
    if (!list.length) wrap.append(message(sameDay(day, new Date()) ? "Nothing on today" : "Nothing on this day"));
    const now = new Date();
    for (const event of list) {
      const row = direct(listRow({ figure: event.all_day ? "All day" : `${timeFormat.format(event.startsAt)}`, main: event.title, aside: event.all_day ? "" : `to ${timeFormat.format(event.endsAt)}`, onTap: () => openEvent(event, state) }));
      row.classList.add("fam-row");
      if (!event.all_day && event.endsAt <= now) row.classList.add("past");
      if (!event.all_day && event.startsAt <= now && now < event.endsAt) row.classList.add("now");
      row.style.setProperty("--chip", `var(--${event.colour})`);
      wrap.append(row);
    }
    return wrap;
  }

  // What is coming over the next two weeks, day by day, leaving out empty days.
  function listView(data, state) {
    const wrap = element("div", "fam-day");
    const today = startOfDay(new Date());
    let any = false;
    for (let index = 0; index < 14; index++) {
      const day = addDays(today, index);
      const list = eventsOn(data.events, day, state.hidden).filter((event) => event.all_day || event.endsAt > new Date());
      if (!list.length) continue;
      any = true;
      const head = direct(element("button", "fam-list-day", index === 0 ? "Today" : index === 1 ? "Tomorrow" : longDate.format(day)));
      head.type = "button";
      head.addEventListener("click", () => openDay(day, state));
      wrap.append(head);
      for (const event of list) {
        const row = direct(listRow({ figure: event.all_day ? "All day" : timeFormat.format(event.startsAt), main: event.title, onTap: () => openEvent(event, state) }));
        row.classList.add("fam-row");
        row.style.setProperty("--chip", `var(--${event.colour})`);
        wrap.append(row);
      }
    }
    if (!any) wrap.append(message("Nothing in the next two weeks"));
    return wrap;
  }

  function heading(state) {
    if (state.view === "month") return monthTitle.format(state.anchor);
    if (state.view === "week") {
      const start = startOfWeek(state.anchor, state.firstDay);
      const end = addDays(start, 6);
      return start.getMonth() === end.getMonth() ? `${shortDate.format(start)} to ${end.getDate()}` : `${shortDate.format(start)} to ${shortDate.format(end)}`;
    }
    if (state.view === "day") return sameDay(state.anchor, new Date()) ? `Today, ${longDate.format(state.anchor)}` : longDate.format(state.anchor);
    return "Coming up";
  }

  function step(state, direction) {
    const anchor = state.anchor;
    if (state.view === "month") state.anchor = new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
    else if (state.view === "week") state.anchor = addDays(anchor, 7 * direction);
    else state.anchor = addDays(anchor, direction);
  }

  registerWidget("family-calendar", {
    accent: "var(--blue)",
    name: "Family calendar",
    description: "A wall calendar: month, week, day or list, each calendar in its own color. Tap a day to see it or add to it.",
    title: "",
    size: [9, 8],
    settings: [
      { key: "calendars", label: "Calendars", type: "sources", kind: "calendar", default: [], hint: "None ticked means all of them" },
      { key: "view", label: "Opens on", type: "select", default: "month", options: [["month", "Month"], ["week", "Week"], ["day", "Day"], ["list", "List"]] },
      { key: "monday", label: "Weeks start on Monday", type: "toggle", default: false },
    ],
    styles: `
      .fam { display: flex; flex-direction: column; height: 100%; gap: 0.5rem; }
      .fam-bar { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
      .fam-title { flex: 1; min-width: 8rem; font-size: max(1.1rem, min(6cqh, 3.2cqw)); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fam-nav { display: grid; place-items: center; width: 2.6rem; height: 2.6rem; border: 1px solid var(--line); border-radius: 50%; background: none; color: var(--text); cursor: pointer; }
      .maximized .fam > .fam-bar:first-child { padding-right: 3.2rem; }
      .fam-bar .button { padding: 0.45rem 0.9rem; }
      .fam-bar .choice { margin: 0; }
      .fam-legend { flex: 1; display: flex; gap: 0.4rem; flex-wrap: wrap; }
      .fam-key { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2rem; padding: 0.2rem 0.7rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--text); font: inherit; font-size: 0.8rem; cursor: pointer; }
      .fam-key .fam-swatch { width: 0.7rem; height: 0.7rem; }
      .fam-key.off { color: var(--muted); }
      .fam-key.off .fam-swatch { background: none; border: 2px solid var(--chip); }
      .fam-swatch { display: inline-block; width: 1rem; height: 1rem; border-radius: 50%; background: var(--chip); flex: none; }
      .fam-view { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .fam-month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); grid-template-rows: auto repeat(var(--weeks), minmax(3.6rem, 1fr)); gap: 0.3rem; height: 100%; }
      .fam-weekday { color: var(--muted); font-size: 0.75rem; font-weight: 600; text-align: center; text-transform: uppercase; letter-spacing: 0.05em; }
      .fam-cell { display: flex; flex-direction: column; align-items: stretch; gap: 0.15rem; min-width: 0; min-height: 0; overflow: hidden; padding: 0.3rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--bg); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .fam-cell.other { opacity: 0.45; }
      .fam-cell.past .fam-date { color: var(--muted); }
      .fam-date { align-self: flex-start; display: grid; place-items: center; min-width: 1.6rem; height: 1.6rem; border-radius: 999px; font-size: 0.85rem; font-weight: 600; font-variant-numeric: tabular-nums; }
      .fam-cell.today { border-color: var(--accent); }
      .fam-cell.today .fam-date { background: var(--accent); color: var(--bg); }
      .fam-chip { display: flex; align-items: center; gap: 0.3rem; width: 100%; min-width: 0; min-height: 1.35rem; padding: 0.1rem 0.35rem; border: 0; border-radius: 0.35rem; background: color-mix(in srgb, var(--chip) 16%, transparent); color: var(--text); font: inherit; font-size: 0.74rem; line-height: 1.2; text-align: left; cursor: pointer; }
      .fam-chip.all-day { background: var(--chip); color: var(--bg); font-weight: 600; }
      .fam-dot { flex: none; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: var(--chip); }
      .fam-chip-time { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
      .fam-chip-title { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .fam-more { color: var(--muted); font-size: 0.7rem; padding-left: 0.3rem; }
      .fam-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 0.4rem; height: 100%; }
      .fam-column { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; min-height: 0; padding: 0.4rem; border: 1px solid var(--line); border-radius: 0.7rem; background: var(--bg); }
      .fam-column.today { border-color: var(--accent); }
      .fam-column.past { opacity: 0.6; }
      .fam-column-head { display: flex; flex-direction: column; align-items: center; padding: 0.2rem; border: 0; background: none; color: var(--text); font: inherit; cursor: pointer; }
      .fam-column-day { color: var(--muted); font-size: 0.75rem; font-weight: 600; text-transform: uppercase; }
      .fam-column-date { display: grid; place-items: center; min-width: 2.2rem; height: 2.2rem; border-radius: 999px; font-size: 1.3rem; font-weight: 600; }
      .fam-column.today .fam-column-date { background: var(--accent); color: var(--bg); }
      .fam-stack { flex: 1; display: flex; flex-direction: column; gap: 0.25rem; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .fam-stack .fam-chip { flex-wrap: wrap; min-height: 2.2rem; padding: 0.3rem 0.45rem; font-size: 0.8rem; }
      .fam-stack .fam-chip-title { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
      .fam-free { color: var(--muted); font-size: 0.75rem; text-align: center; }
      .fam-add-here { display: grid; place-items: center; height: 2.2rem; border: 1px dashed var(--line); border-radius: 0.5rem; background: none; color: var(--muted); cursor: pointer; }
      .fam-day { display: flex; flex-direction: column; }
      .fam-row { border-left: 4px solid var(--chip); padding-left: 0.6rem; }
      .fam-row .figure { width: 5.5rem; color: var(--muted); font-size: 0.85rem; }
      .fam-row.past { opacity: 0.45; }
      .fam-row.now .figure { color: var(--accent); font-weight: 600; }
      .fam-list-day { margin: 0.7rem 0 0.25rem; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 0.8rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; text-align: left; cursor: pointer; }
      .fam-problem { color: var(--muted); font-size: 0.78rem; }
      .fam-event-head { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 0.6rem; }
      .fam-event-title { font-size: 1.4rem; font-weight: 600; }
      .fam-description { white-space: pre-wrap; }
      .fam-form { display: flex; flex-direction: column; gap: 0.8rem; width: 100%; max-width: 34rem; box-sizing: border-box; }
      .fam-form .text-input { box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; min-height: 2.8rem; margin: 0; }
      .fam-form + .button-row { margin-top: 1.4rem; }
      .fam-pick { position: relative; display: block; min-width: 0; }
      .fam-pick .text-input { -webkit-appearance: none; appearance: none; padding-right: 3rem; text-align: left; }
      .fam-pick input::-webkit-calendar-picker-indicator { position: absolute; inset: 0; width: auto; height: auto; margin: 0; padding: 0; opacity: 0; cursor: pointer; }
      .fam-pick > .icon { position: absolute; right: 1rem; top: 50%; width: 1.2rem; height: 1.2rem; transform: translateY(-50%); color: var(--muted); pointer-events: none; }
      .fam-field { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
      .fam-field-label { color: var(--muted); font-size: 0.85rem; }
      .fam-form-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.8rem; }
      .fam-check { display: flex; align-items: center; gap: 0.6rem; min-height: 2.6rem; }
      .fam-check input { flex: none; width: 1.4rem; height: 1.4rem; margin: 0; }
      .fam-form-times { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 0.6rem; }
      .fam-form-times[hidden] { display: none; }
      @container (max-width: 34rem) {
        .fam-chip-time { display: none; }
        .fam-week { grid-template-columns: 1fr; height: auto; }
        .fam-column { flex-direction: row; align-items: flex-start; }
        .fam-column-head { width: 3rem; }
      }
    `,
    render({ body, settings, refresh, detail, ask, sources, load, maximized, every, action, toast }) {
      // Which view, which day it is anchored on, and which calendars are
      // hidden: kept while the widget is open, not saved.
      const state = {
        view: settings.view,
        anchor: startOfDay(new Date()),
        hidden: new Set(),
        firstDay: settings.monday ? 1 : 0,
        settings,
        sources,
        load,
        detail,
        ask,
        action,
        toast,
        maximized,
        draw: () => draw(),
      };

      async function draw() {
        const data = await gather(settings, sources, load);
        const wrap = element("div", "fam");
        const bar = element("div", "fam-bar");
        const back = direct(element("button", "fam-nav"));
        back.type = "button";
        back.setAttribute("aria-label", "Earlier");
        back.append(icon("chevron-left"));
        back.addEventListener("click", () => {
          step(state, -1);
          draw();
        });
        const next = direct(element("button", "fam-nav"));
        next.type = "button";
        next.setAttribute("aria-label", "Later");
        next.append(icon("chevron-right"));
        next.addEventListener("click", () => {
          step(state, 1);
          draw();
        });
        const today = actionButton("Today", () => {
          state.anchor = startOfDay(new Date());
          draw();
        });
        const views = direct(
          choice([["month", "Month"], ["week", "Week"], ["day", "Day"], ["list", "List"]], state.view, (view) => {
            state.view = view;
            draw();
          })
        );
        // A new event starts on the day being looked at, or today.
        const add = actionButton("Add", () => detail("New event", formPage(state.view === "day" ? state.anchor : startOfDay(new Date()), state)), "button primary");
        add.prepend(icon("plus"));
        if (state.view === "list") bar.append(element("div", "fam-title", heading(state)), add);
        else bar.append(back, element("div", "fam-title", heading(state)), next, today, add);

        const legend = element("div", "fam-legend");
        for (const calendar of data.calendars) {
          const key = direct(element("button", state.hidden.has(calendar.name) ? "fam-key off" : "fam-key"));
          key.type = "button";
          key.style.setProperty("--chip", `var(--${calendar.colour})`);
          key.append(element("span", "fam-swatch"), element("span", "", calendar.label));
          key.addEventListener("click", () => {
            if (state.hidden.has(calendar.name)) state.hidden.delete(calendar.name);
            else state.hidden.add(calendar.name);
            draw();
          });
          legend.append(key);
        }
        const second = element("div", "fam-bar fam-second");
        legend.classList.add("grow");
        second.append(legend, views);

        const view = element("div", "fam-view");
        const build = { month: monthView, week: weekView, day: dayView, list: listView }[state.view] ?? monthView;
        view.append(build(data, state));
        wrap.append(bar, second, view);
        for (const problem of data.problems) wrap.append(element("div", "fam-problem", problem));
        body.replaceChildren(wrap);
      }

      refresh(120, draw);
      // Past midnight, today moves on by itself.
      let shownDay = new Date().toDateString();
      every(60000, () => {
        if (new Date().toDateString() === shownDay) return;
        shownDay = new Date().toDateString();
        state.anchor = startOfDay(new Date());
        draw();
      });
    },
  });

  // ---- A chore chart ----

  // The day a chore was last ticked counts for that day only (daily ones), or
  // for the week it is in (weekly ones). "Once" stays ticked until cleared.
  function periodKey(repeat, date, firstDay) {
    if (repeat === "weekly") return `w${isoDay(startOfWeek(date, firstDay))}`;
    if (repeat === "once") return "once";
    return isoDay(date);
  }

  function isDone(chore, firstDay) {
    return chore.done === periodKey(chore.repeat, new Date(), firstDay);
  }

  const CHORES_KEPT = 60;
  const REPEATS = [["daily", "Every day"], ["weekly", "Every week"], ["once", "Just once"]];

  // A drop-down of our own, in the display's style. A button shows what is
  // picked; a tap opens a short list under it (or over it, near the bottom);
  // a tap on a choice picks it, and a tap anywhere else, or on the button
  // again, closes it with nothing changed. `value()` says which is picked.
  function picker(options, current) {
    let value = options.some(([option]) => option === current) ? current : options[0]?.[0];
    const labelOf = (option) => options.find(([key]) => key === option)?.[1] ?? "";
    const wrap = element("div", "fam-drop");
    const button = element("button", "fam-drop-button");
    button.type = "button";
    button.dataset.direct = "";
    const shown = element("span", "fam-drop-value", labelOf(value));
    button.append(shown, icon("chevron-down"));
    const menu = element("div", "fam-drop-menu");
    menu.hidden = true;

    const outside = (event) => {
      if (!wrap.contains(event.target)) close();
    };
    const escape = (event) => {
      if (event.key === "Escape") close();
    };
    function close() {
      menu.hidden = true;
      wrap.classList.remove("open");
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    }
    function open() {
      menu.replaceChildren(
        ...options.map(([option, label]) => {
          const item = element("button", option === value ? "fam-drop-item picked" : "fam-drop-item");
          item.type = "button";
          item.dataset.direct = "";
          item.append(element("span", "grow", label));
          if (option === value) item.append(icon("check"));
          item.addEventListener("click", () => {
            value = option;
            shown.textContent = label;
            close();
          });
          return item;
        })
      );
      menu.hidden = false;
      wrap.classList.add("open");
      // Open upwards when the list would run past the bottom of the widget.
      const room = (wrap.closest(".widget-body, .detail-content") ?? document.body).getBoundingClientRect();
      wrap.classList.toggle("up", wrap.getBoundingClientRect().bottom + menu.offsetHeight + 8 > room.bottom);
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape);
    }
    button.addEventListener("click", () => (menu.hidden ? open() : close()));
    wrap.append(button, menu);
    return { node: wrap, value: () => value };
  }

  registerWidget("chores", {
    accent: "var(--green)",
    name: "Chore chart",
    description: "Chores for each person, ticked off by touch. Daily ones start afresh each morning, weekly ones each week.",
    title: "Chores",
    size: [6, 6],
    settings: [
      { key: "people", personal: true, label: "People", type: "text", default: "Everyone", placeholder: "e.g. Sam, Alex, Jo", hint: "Names, separated by commas" },
      { key: "chores", label: "Chores", type: "hidden", default: [] },
    ],
    styles: `
      .chores { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.6rem; }
      .chores-person { display: flex; flex-direction: column; gap: 0.2rem; padding: 0.6rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); }
      .chores-head { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.2rem; }
      .chores-name { flex: 1; font-weight: 600; font-size: 1.05rem; }
      .chores-count { color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      .chores-bar { height: 0.35rem; border-radius: 999px; background: var(--line); overflow: hidden; margin-bottom: 0.3rem; }
      .chores-bar span { display: block; height: 100%; background: var(--green); transition: width 0.3s ease; }
      .chores-item { display: flex; align-items: center; gap: 0.55rem; width: 100%; min-height: 2.5rem; padding: 0.25rem 0.2rem; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .chores-item:last-of-type { border-bottom: 0; }
      .chores-tick { display: grid; place-items: center; flex: none; width: 1.5rem; height: 1.5rem; border: 2px solid var(--muted); border-radius: 50%; color: var(--bg); }
      .chores-item.done .chores-tick { border-color: var(--green); background: var(--green); }
      .chores-item.done .chores-text { color: var(--muted); text-decoration: line-through; }
      .chores-text { flex: 1; min-width: 0; }
      .chores-repeat { color: var(--muted); font-size: 0.72rem; }
      .chores-all-done { color: var(--green); font-weight: 600; font-size: 0.85rem; padding: 0.3rem 0; }
      .chores-add { display: flex; flex-direction: column; gap: 0.5rem; margin-top: 0.7rem; }
      .chores-add-line { display: flex; gap: 0.5rem; }
      .chores-add-line input { flex: 1; min-width: 8rem; }
      .chores-add-options { display: flex; flex-wrap: wrap; gap: 0.5rem; }
      .fam-drop { position: relative; }
      .fam-drop-button { display: flex; align-items: center; gap: 0.6rem; min-width: 9rem; min-height: 2.75rem; padding: 0 0.9rem; border: 1px solid var(--line); border-radius: 0.7rem; background: var(--bg); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .fam-drop-value { flex: 1; }
      .fam-drop-button svg { color: var(--muted); transition: transform 0.15s ease; }
      .fam-drop.open .fam-drop-button { border-color: var(--accent); }
      .fam-drop.open .fam-drop-button svg { transform: rotate(180deg); }
      .fam-drop-menu { position: absolute; z-index: 5; top: calc(100% + 0.3rem); left: 0; min-width: 100%; padding: 0.3rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--surface); box-shadow: 0 0.6rem 1.6rem color-mix(in srgb, var(--crust) 55%, transparent); }
      .fam-drop.up .fam-drop-menu { top: auto; bottom: calc(100% + 0.3rem); }
      .fam-drop-item { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 2.75rem; padding: 0 0.8rem; border: 0; border-radius: 0.55rem; background: none; color: var(--text); font: inherit; text-align: left; white-space: nowrap; cursor: pointer; }
      .fam-drop-item:active { background: var(--overlay); }
      .fam-drop-item.picked { color: var(--accent); font-weight: 600; }
      .chores-page { display: flex; flex-direction: column; gap: 0.9rem; max-width: 34rem; }
    `,
    render({ body, settings, save, detail, every }) {
      const people = () => settings.people.split(",").map((name) => name.trim()).filter(Boolean).slice(0, 8);
      const firstDay = 0;
      const lastPick = { who: null, repeat: "daily" };

      function update(chores) {
        save({ chores: chores.slice(0, CHORES_KEPT) });
        draw();
      }

      // One chore's page: its words, whose it is, how often, and deleting it.
      const chorePage = (index) => (content, close) => {
        const chore = settings.chores[index];
        if (!chore) throw new Error("That chore is no longer on the chart.");
        const text = element("input", "text-input");
        text.type = "text";
        text.value = chore.text;
        const who = picker(people().map((name) => [name, name]), chore.who);
        const repeat = picker(REPEATS, chore.repeat);
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Save", () => {
            update(settings.chores.map((other, position) => (position === index ? { ...chore, text: text.value.trim() || chore.text, who: who.value(), repeat: repeat.value() } : other)));
            close();
          }, "button primary"),
          actionButton("Delete", () => {
            update(settings.chores.filter((_, position) => position !== index));
            close();
          }, "button danger")
        );
        const label = (words, node) => {
          const field = element("div", "fam-field");
          field.append(element("span", "fam-field-label", words), node);
          return field;
        };
        const form = element("div", "chores-page");
        form.append(label("Chore", text), label("Whose", who.node), label("How often", repeat.node), buttons);
        content.append(form);
      };

      function draw() {
        const names = people();
        const grid = element("div", "chores");
        for (const name of names) {
          const mine = settings.chores.map((chore, index) => ({ chore, index })).filter(({ chore }) => (names.includes(chore.who) ? chore.who : names[0]) === name);
          const done = mine.filter(({ chore }) => isDone(chore, firstDay)).length;
          const card = element("div", "chores-person");
          const head = element("div", "chores-head");
          head.append(element("span", "chores-name", name), element("span", "chores-count", mine.length ? `${done} of ${mine.length}` : ""));
          card.append(head);
          const bar = element("div", "chores-bar");
          const fill = element("span");
          fill.style.width = mine.length ? `${(done / mine.length) * 100}%` : "0";
          bar.append(fill);
          card.append(bar);
          for (const { chore, index } of mine) {
            const finished = isDone(chore, firstDay);
            const item = element("button", finished ? "chores-item done" : "chores-item");
            item.type = "button";
            item.dataset.direct = "";
            const tick = element("span", "chores-tick");
            if (finished) tick.append(icon("check"));
            item.append(tick, element("span", "chores-text", chore.text), element("span", "chores-repeat", chore.repeat === "weekly" ? "weekly" : chore.repeat === "once" ? "once" : ""));
            item.addEventListener("click", () => update(settings.chores.map((other, position) => (position === index ? { ...other, done: finished ? null : periodKey(other.repeat, new Date(), firstDay) } : other))));
            // A long press opens the chore's own page.
            let timer = null;
            item.addEventListener("pointerdown", () => (timer = setTimeout(() => detail(chore.text, chorePage(index)), 600)));
            for (const end of ["pointerup", "pointerleave", "pointercancel"]) item.addEventListener(end, () => clearTimeout(timer));
            card.append(item);
          }
          if (mine.length && done === mine.length) card.append(element("div", "chores-all-done", "All done"));
          if (!mine.length) card.append(element("div", "muted", "No chores yet"));
          grid.append(card);
        }

        const form = element("form", "chores-add");
        const input = element("input", "text-input");
        input.type = "text";
        input.placeholder = "Add a chore…";
        // The last person and how often picked stay picked for the next chore.
        const who = picker(names.map((name) => [name, name]), lastPick.who);
        const repeat = picker(REPEATS, lastPick.repeat);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const text = input.value.trim();
          if (!text) return;
          lastPick.who = who.value();
          lastPick.repeat = repeat.value();
          update([...settings.chores, { text: text.slice(0, 80), who: who.value(), repeat: repeat.value(), done: null }]);
        });
        const line = element("div", "chores-add-line");
        line.append(input, actionButton("Add", () => form.requestSubmit(), "button primary"));
        const options = element("div", "chores-add-options");
        options.append(who.node, repeat.node);
        form.append(line, options);
        const wrap = element("div");
        wrap.append(grid, form, element("p", "muted", "Tap a chore to tick it. Hold one to change or delete it."));
        body.replaceChildren(wrap);
      }
      // Drawn now, and again past midnight, when daily chores come back unticked.
      let shownDay = null;
      every(60000, () => {
        if (new Date().toDateString() === shownDay) return;
        shownDay = new Date().toDateString();
        draw();
      });
    },
  });

  // ---- A meal plan for the week ----

  const MEALS_KEPT_DAYS = 21;

  registerWidget("meal-plan", {
    accent: "var(--peach)",
    name: "Meal plan",
    description: "What is for dinner (and any other meal) each day this week. Tap a day to plan it.",
    title: "Meals",
    size: [6, 6],
    settings: [
      { key: "meals", label: "Meals planned", type: "text", default: "Dinner", hint: "Which meals, separated by commas: Breakfast, Lunch, Dinner" },
      { key: "monday", label: "Weeks start on Monday", type: "toggle", default: false },
      { key: "plan", label: "Plan", type: "hidden", default: {} },
    ],
    styles: `
      .meals-bar { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.5rem; }
      .meals-bar .fam-title { flex: 1; font-weight: 600; }
      .meals { display: flex; flex-direction: column; gap: 0.35rem; }
      .meals-head, .meals-day { display: grid; grid-template-columns: 5rem repeat(var(--meal-kinds, 1), minmax(0, 1fr)); gap: 0.8rem; align-items: center; }
      .meals-head { padding: 0 0.8rem 0.1rem; }
      .meals-day { min-height: 2.9rem; padding: 0.4rem 0.8rem; border: 1px solid var(--line); border-radius: 0.7rem; background: var(--bg); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .meals-day.today { border-color: var(--accent); }
      .meals-day.past { opacity: 0.5; }
      .meals-name { display: flex; align-items: baseline; gap: 0.35rem; }
      .meals-weekday { color: var(--muted); font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
      .meals-date { font-size: 1.15rem; font-weight: 300; }
      .meals-day.today .meals-weekday, .meals-day.today .meals-date { color: var(--accent); }
      .meals-meal { display: flex; flex-direction: column; min-width: 0; }
      .meals-kind { color: var(--peach); font-size: 0.7rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
      .meals-kind-inline { display: none; }
      .meals-dish { font-size: 0.9rem; line-height: 1.25; }
      .meals-empty { color: var(--muted); font-size: 0.85rem; font-style: italic; }
      /* Narrow, each day stacks its meals under its name instead. */
      @container (max-width: 34rem) {
        .meals-head { display: none; }
        .meals-day { grid-template-columns: 1fr; gap: 0.25rem; }
        .meals-kind-inline { display: block; }
        .meals-empty:empty { display: none; }
      }
      .meals-form { display: flex; flex-direction: column; gap: 0.7rem; max-width: 30rem; }
    `,
    render({ body, settings, save, detail, ask }) {
      let weekOffset = 0;
      const kinds = () => settings.meals.split(",").map((meal) => meal.trim()).filter(Boolean).slice(0, 5);

      // Writes one day's plan, and lets go of days more than three weeks gone.
      function write(day, entry) {
        const oldest = isoDay(addDays(new Date(), -MEALS_KEPT_DAYS));
        const plan = Object.fromEntries(Object.entries({ ...settings.plan, [day]: entry }).filter(([key, value]) => key >= oldest && Object.values(value).some(Boolean)));
        save({ plan });
        draw();
      }

      const dayPlan = (day) => (content, close) => {
        const key = isoDay(day);
        const entry = settings.plan[key] ?? {};
        const form = element("form", "meals-form");
        const fields = {};
        for (const kind of kinds()) {
          const label = element("label", "fam-field");
          const input = element("input", "text-input");
          input.type = "text";
          input.value = entry[kind] ?? "";
          input.placeholder = `${kind}?`;
          fields[kind] = input;
          label.append(element("span", "fam-field-label", kind), input);
          form.append(label);
        }
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          write(key, Object.fromEntries(Object.entries(fields).map(([kind, input]) => [kind, input.value.trim().slice(0, 80)])));
          close();
        });
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Save", () => form.requestSubmit(), "button primary"));
        const planned = Object.values(entry).filter(Boolean);
        if (planned.length) buttons.append(actionButton("What do I need?", () => ask(`What ingredients would I need for ${planned.join(" and ").slice(0, 200)}? Keep it short.`)));
        buttons.append(actionButton("Clear the day", () => {
          write(key, {});
          close();
        }, "button danger"));
        content.append(form, buttons);
        Object.values(fields)[0]?.focus();
      };

      function draw() {
        const firstDay = settings.monday ? 1 : 0;
        const today = startOfDay(new Date());
        const start = addDays(startOfWeek(today, firstDay), weekOffset * 7);
        const bar = element("div", "meals-bar");
        const back = direct(element("button", "fam-nav"));
        back.type = "button";
        back.setAttribute("aria-label", "Week before");
        back.append(icon("chevron-left"));
        back.addEventListener("click", () => {
          weekOffset = Math.max(-2, weekOffset - 1);
          draw();
        });
        const next = direct(element("button", "fam-nav"));
        next.type = "button";
        next.setAttribute("aria-label", "Week after");
        next.append(icon("chevron-right"));
        next.addEventListener("click", () => {
          weekOffset = Math.min(4, weekOffset + 1);
          draw();
        });
        const label = weekOffset === 0 ? "This week" : weekOffset === 1 ? "Next week" : `Week of ${shortDate.format(start)}`;
        bar.append(back, element("div", "fam-title", label), next);
        // The week as a table: a row for each day, a column for each meal,
        // with the meals named once along the top.
        const grid = element("div", "meals");
        grid.style.setProperty("--meal-kinds", String(kinds().length));
        const head = element("div", "meals-head");
        head.append(element("span"), ...kinds().map((kind) => element("span", "meals-kind", kind)));
        grid.append(head);
        for (let index = 0; index < 7; index++) {
          const day = addDays(start, index);
          const row = direct(element("button", "meals-day"));
          row.type = "button";
          if (sameDay(day, today)) row.classList.add("today");
          if (day < today) row.classList.add("past");
          const name = element("span", "meals-name");
          name.append(element("span", "meals-weekday", sameDay(day, today) ? "Today" : weekdayShort.format(day)), element("span", "meals-date", String(day.getDate())));
          row.append(name);
          const entry = settings.plan[isoDay(day)] ?? {};
          const planned = kinds().some((kind) => entry[kind]);
          kinds().forEach((kind, at) => {
            const meal = element("span", "meals-meal");
            if (planned) meal.append(element("span", "meals-kind meals-kind-inline", kind));
            // A day with nothing planned says so once, in its first column.
            meal.append(entry[kind] ? element("span", "meals-dish", entry[kind]) : element("span", "meals-empty", planned || at > 0 ? "" : "Plan it"));
            row.append(meal);
          });
          row.addEventListener("click", () => detail(longDate.format(day), dayPlan(day)));
          grid.append(row);
        }
        const wrap = element("div");
        wrap.append(bar, grid);
        body.replaceChildren(wrap);
      }
      draw();
    },
  });
}
