"use strict";
// The family's tasks, beside its calendar (client/widgets/family.js, which
// keeps the profiles these are given to). Two kinds: a chore, done at any
// time of day, perhaps due on a date and perhaps repeating; and a routine,
// done every day or on set days of the week, in the morning, afternoon or
// evening. Day view has a column for each profile, and one for chores left
// "up for grabs"; Week view shows one profile's week. A tap on a task's
// circle marks it done; a tap on the task opens its box, to skip, change or
// delete it. Stars earned for chores add up toward the family's rewards.
{
  const TASKS_KEPT = 80;
  const LOG_KEPT = 90;
  const LOG_DAYS = 45;
  const LATE_DAYS = 14;
  const DONE_KEPT_DAYS = 7;
  const PARTS = [["morning", "Morning", "sunrise"], ["afternoon", "Afternoon", "sun"], ["evening", "Evening", "moon"]];
  const ICONS = ["bed", "shirt", "bath", "backpack", "book-open", "graduation-cap", "music", "dumbbell", "dog", "cat", "paw-print", "trash-2", "brush", "sparkles", "washing-machine", "cooking-pot", "utensils", "leaf", "flower-2", "droplets", "pill", "car", "shopping-cart", "heart"];
  const SHOW = { completed: true, skipped: false, late: true, byTime: true };

  let built = null;
  const tasks = () => (built ??= build(window.familyKit));

  function build(kit) {
    const { parseMoment, startOfDay, addDays, sameDay, startOfWeek, isoDay, newId, familyOf, avatar, ring, direct, switchOf, line, field, roundButton, picker, profilePicker, boxed, repeatFields, repeatsOn, repeatWords, filterBox, sortable, weekdayShort, weekdayNarrow, longDate, shortDate, headDate, shortTime } = kit;
    const partNow = () => (new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening");
    const partOf = (key) => PARTS.find(([part]) => part === key);
    const repeating = (task) => task.kind === "routine" || Boolean(task.repeat);

    // What the tasks widget keeps: here, or on the first one on the dashboard.
    function storeOf(context) {
      const keeper = context.kept("chores");
      const kept = keeper?.settings ?? {};
      return { tasks: Array.isArray(kept.tasks) ? kept.tasks : [], stars: kept.stars ?? {}, show: { ...SHOW, ...kept.show }, kept, save: (patch) => keeper?.save(patch) };
    }

    // The record of one asking of a task: done, skipped or taken away. A
    // chore up for grabs has one record whoever did it.
    function entryOf(task, who, due, part = "") {
      return (task.log ?? []).find((entry) => entry.due === due && (entry.part ?? "") === part && (task.who.length ? entry.who === who : true)) ?? null;
    }

    // What a task still asks of a profile on a day ("" for nobody yet, a
    // chore up for grabs): each a due day, the part of the day for a
    // routine, and whether it is late. Only today shows what is late, and
    // only the latest one missed, so a chore left for a week is one line.
    function openOn(task, who, day, today) {
      const iso = isoDay(day);
      const isToday = sameDay(day, today);
      const first = startOfDay(parseMoment(task.date || task.made || iso));
      if (day < first && !isToday) return [];
      if (task.until && iso > task.until) return [];
      if (task.kind === "routine") {
        if (day < first || (task.days?.length && !task.days.includes(day.getDay()))) return [];
        return (task.parts ?? []).filter((part) => !entryOf(task, who, iso, part)).map((part) => ({ due: iso, part, late: false }));
      }
      if (!task.repeat) {
        const due = task.date ?? "";
        if (entryOf(task, who, due)) return [];
        if (!task.date) return isToday ? [{ due, part: "", late: false }] : [];
        if (task.date === iso) return [{ due, part: "", late: false }];
        return isToday && task.date < iso ? [{ due, part: "", late: true }] : [];
      }
      const mine = (task.log ?? []).filter((entry) => (task.who.length ? entry.who === who : true));
      if (task.repeat.mode === "completed") {
        const last = mine.reduce((latest, entry) => (!latest || entry.on > latest.on ? entry : latest), null);
        const next = last ? isoDay(addDays(parseMoment(last.on), Math.max(1, Number(task.repeat.after) || 0))) : isoDay(first);
        return next === iso || (isToday && next < iso) ? [{ due: next, part: "", late: next < iso }] : [];
      }
      const open = [];
      if (day >= first && repeatsOn(task.repeat, first, day) && !entryOf(task, who, iso)) open.push({ due: iso, part: "", late: false });
      if (isToday) {
        const settled = mine.reduce((latest, entry) => (entry.due > latest ? entry.due : latest), "");
        for (let back = 1; back <= LATE_DAYS; back++) {
          const past = addDays(day, -back);
          const due = isoDay(past);
          if (past < first || due <= settled) break;
          if (!repeatsOn(task.repeat, first, past)) continue;
          open.push({ due, part: "", late: true });
          break;
        }
      }
      return open;
    }

    // Everything in a profile's column on a day: what is still asked of
    // them, and what they did or skipped that day.
    function column(store, who, day, today) {
      const iso = isoDay(day);
      const rows = [];
      for (const task of store.tasks) {
        const theirs = who === "" ? !task.who.length : task.who.includes(who);
        if (theirs) for (const open of openOn(task, who, day, today)) rows.push({ task, who, ...open, state: "open" });
        if (who === "") continue;
        for (const entry of task.log ?? []) {
          if (entry.who !== who || entry.on !== iso || entry.state === "removed") continue;
          rows.push({ task, who, due: entry.due, part: entry.part ?? "", late: false, state: entry.state });
        }
      }
      return rows;
    }

    function tally(rows) {
      const counted = rows.filter((row) => row.state !== "skipped");
      return { done: counted.filter((row) => row.state === "done").length, total: counted.length };
    }

    // How far each profile showing is through a day's tasks, for the calendar.
    function progress(context, fam, day) {
      const store = storeOf(context);
      const today = startOfDay(new Date());
      if (!store.tasks.length) return [];
      return fam.peopleShown.map((profile) => ({ profile, ...tally(column(store, profile.id, day, today)) })).filter((one) => one.total > 0);
    }

    // The tasks as they should be saved: records older than a month and a
    // half let go (the latest of each profile's is always kept, since a
    // chore may count from it), and a chore done once and for all dropped a
    // week later.
    function tidy(list) {
      const oldest = isoDay(addDays(new Date(), -LOG_DAYS));
      const gone = isoDay(addDays(new Date(), -DONE_KEPT_DAYS));
      return list
        .map((task) => {
          const log = task.log ?? [];
          const latest = new Map();
          for (const entry of log) if (!latest.has(entry.who) || entry.on >= latest.get(entry.who).on) latest.set(entry.who, entry);
          return { ...task, log: log.filter((entry) => entry.on >= oldest || latest.get(entry.who) === entry).slice(-LOG_KEPT) };
        })
        .filter((task) => {
          if (repeating(task)) return true;
          const asked = task.who.length ? task.who : [""];
          return !asked.every((who) => {
            const entry = entryOf(task, who, task.date ?? "");
            return entry && entry.on < gone;
          });
        })
        .slice(-TASKS_KEPT);
    }

    // Record what became of one asking of a task: done, skipped, taken away,
    // or (null) none of those after all. Stars follow what is done.
    function mark(context, row, state, by = row.who) {
      const store = storeOf(context);
      const stars = { ...store.stars };
      const list = store.tasks.map((task) => {
        if (task.id !== row.task.id) return task;
        const was = entryOf(task, row.who, row.due, row.part);
        if (was?.state === "done" && task.stars) stars[was.who] = Math.max(0, (stars[was.who] ?? 0) - task.stars);
        const log = (task.log ?? []).filter((entry) => entry !== was);
        if (state) log.push({ due: row.due, ...(row.part ? { part: row.part } : {}), who: by, state, on: isoDay(new Date()) });
        if (state === "done" && task.stars) stars[by] = (stars[by] ?? 0) + task.stars;
        return { ...task, log };
      });
      store.save({ tasks: tidy(list), stars });
    }

    // A task's picture, where it was given one.
    function taskIcon(task) {
      if (!ICONS.includes(task.icon)) return "";
      const tile = element("span", "tk-icon");
      tile.append(icon(task.icon));
      return tile;
    }

    function howOften(task) {
      if (task.kind === "routine") {
        const parts = (task.parts ?? []).map((part) => partOf(part)?.[1]).filter(Boolean).join(", ");
        const days = task.days?.length ? task.days.map((day) => weekdayShort.format(new Date(2023, 0, 1 + day))).join(", ") : "Every day";
        return `${days}: ${parts}`;
      }
      if (!task.repeat) return "";
      if (task.repeat.mode === "completed") return Number(task.repeat.after) > 0 ? `Again ${task.repeat.after} days after it is done` : "Again as soon as it is done";
      return repeatWords(task.repeat);
    }

    // ---- The widget ----

    function render(context) {
      const { body, settings, refresh, save, detail, toast } = context;
      const state = { view: settings.view === "week" ? "week" : "day", day: startOfDay(new Date()), who: null, parts: null };
      let fam = null;
      let store = null;

      // Chores from the chart this replaced become chores here: daily and
      // weekly ones repeat, the rest are done once.
      function carryOver() {
        const old = store.kept.chores;
        if (!Array.isArray(old) || !old.length || store.tasks.length) return false;
        if (context.kept("family-calendar") && !fam.kept.profiles?.length) return false;
        const today = isoDay(new Date());
        const named = (name) => fam.profiles.find((profile) => profile.name.toLowerCase() === String(name ?? "").trim().toLowerCase()) ?? fam.profiles[0];
        const list = old.slice(0, TASKS_KEPT).map((chore, index) => ({
          id: `t${index + 1}`,
          kind: "chore",
          title: String(chore.text ?? "").slice(0, 80),
          who: [named(chore.who).id],
          made: today,
          repeat: chore.repeat === "daily" ? { mode: "scheduled", every: 1, unit: "day" } : chore.repeat === "weekly" ? { mode: "scheduled", every: 1, unit: "week", days: [new Date().getDay()] } : null,
          log: chore.done && chore.repeat !== "weekly" ? [{ due: chore.repeat === "daily" ? chore.done : "", who: named(chore.who).id, state: "done", on: chore.repeat === "daily" ? chore.done : today }] : [],
        }));
        store.save({ tasks: list, chores: [], people: "" });
        return true;
      }

      // The box a task is added or changed in. `only` is the profile whose
      // column it was opened from, when it belongs to several.
      const taskForm = (task, only) => (content, close) => {
        const form = element("form", "fam-form");
        let kind = task?.kind ?? "chore";
        const title = element("input", "text-input");
        title.type = "text";
        title.maxLength = 80;
        title.placeholder = "What needs doing?";
        title.value = task?.title ?? "";
        const note = element("input", "text-input");
        note.type = "text";
        note.maxLength = 200;
        note.placeholder = "Description (optional)";
        note.value = task?.note ?? "";
        let chosen = task?.icon ?? "";
        const icons = element("div", "tk-icons");
        for (const name of ICONS) {
          const pick = direct(element("button", "tk-icon-pick"));
          pick.type = "button";
          pick.setAttribute("aria-label", name.replaceAll("-", " "));
          pick.setAttribute("aria-pressed", String(name === chosen));
          pick.append(icon(name));
          pick.addEventListener("click", () => {
            chosen = chosen === name ? "" : name;
            for (const other of icons.children) other.setAttribute("aria-pressed", String(other === pick && chosen === name));
          });
          icons.append(pick);
        }
        const stars = element("input", "text-input fam-every");
        stars.type = "number";
        stars.min = "0";
        stars.max = "20";
        stars.inputMode = "numeric";
        stars.value = String(task?.stars ?? 0);
        const who = profilePicker(fam, task ? task.who : state.who ? [state.who] : [], fam.people);

        // A chore: a date, a time it is due, and how it repeats.
        const date = boxed("date", task?.date ?? isoDay(state.day));
        date.node.hidden = !task?.date;
        const time = boxed("time", task?.time ?? "17:00");
        time.node.hidden = !task?.time;
        const mode = picker([["scheduled", "Scheduled Date"], ["completed", "Completed Date"]], task?.repeat?.mode ?? "scheduled", () => showRepeat());
        const scheduled = repeatFields(() => parseMoment(date.node.hidden ? isoDay(state.day) : date.input.value || isoDay(state.day)), [["day", "Day"], ["week", "Week"], ["month", "Month"]], task?.repeat?.mode === "scheduled" ? task.repeat : null);
        const after = picker([["0", "Immediately"], ["custom", "Custom"]], Number(task?.repeat?.after) > 0 ? "custom" : "0", () => showRepeat());
        const delay = element("input", "text-input fam-every");
        delay.type = "number";
        delay.min = "1";
        delay.max = "365";
        delay.inputMode = "numeric";
        delay.value = String(Number(task?.repeat?.after) > 0 ? task.repeat.after : 7);
        const delayRow = element("div", "fam-repeat-how");
        delayRow.append(element("span", "muted", "After"), after.node, delay, element("span", "muted tk-days", "days"));
        const repeatBox = element("div", "fam-repeat");
        repeatBox.append(mode.node, scheduled.node, delayRow);
        let repeats = Boolean(task?.repeat);
        function showRepeat() {
          repeatBox.hidden = !repeats;
          scheduled.node.hidden = mode.value() !== "scheduled";
          delayRow.hidden = mode.value() !== "completed";
          delay.hidden = after.value() !== "custom";
          delayRow.lastChild.hidden = after.value() !== "custom";
        }
        const chore = element("div", "tk-kind");
        chore.append(
          line("Date", switchOf(Boolean(task?.date), (on) => (date.node.hidden = !on), "Date")),
          date.node,
          line("Due Time", switchOf(Boolean(task?.time), (on) => (time.node.hidden = !on), "Due Time")),
          time.node,
          line("Repeats", switchOf(repeats, (on) => {
            repeats = on;
            showRepeat();
          }, "Repeats")),
          repeatBox
        );
        showRepeat();

        // A routine: every day or on days of the week, at parts of the day.
        let weekly = Boolean(task?.days?.length);
        const parts = new Set(task?.parts ?? [partNow()]);
        const partRow = element("div", "fam-who");
        for (const [part, label, symbol] of PARTS) {
          const pick = direct(element("button", "fam-who-one tk-part"));
          pick.type = "button";
          pick.setAttribute("aria-pressed", String(parts.has(part)));
          pick.append(icon(symbol), element("span", "", label));
          pick.addEventListener("click", () => {
            if (parts.has(part)) parts.delete(part);
            else parts.add(part);
            pick.setAttribute("aria-pressed", String(parts.has(part)));
          });
          partRow.append(pick);
        }
        const days = new Set(task?.days ?? [new Date().getDay()]);
        const dayRow = element("div", "fam-weekdays");
        for (let index = 0; index < 7; index++) {
          const pick = direct(element("button", "fam-weekday-pick", weekdayNarrow.format(new Date(2023, 0, 1 + index))));
          pick.type = "button";
          pick.setAttribute("aria-pressed", String(days.has(index)));
          pick.addEventListener("click", () => {
            if (days.has(index)) days.delete(index);
            else days.add(index);
            pick.setAttribute("aria-pressed", String(days.has(index)));
          });
          dayRow.append(pick);
        }
        dayRow.hidden = !weekly;
        const every = direct(choice([["day", "Day"], ["week", "Week"]], weekly ? "week" : "day", (value) => {
          weekly = value === "week";
          dayRow.hidden = !weekly;
          for (const option of every.children) option.setAttribute("aria-pressed", String((option.textContent === "Week") === weekly));
        }));
        every.dataset.noswipe = "";
        const routine = element("div", "tk-kind");
        routine.append(field("Repeats", every), dayRow, field("Time of day", partRow));

        const grabs = element("div", "muted fam-small", "With nobody picked, a chore is Up for Grabs: whoever does it claims it.");
        const kinds = direct(choice([["chore", "Chore"], ["routine", "Routine"]], kind, (value) => {
          kind = value;
          for (const option of kinds.children) option.setAttribute("aria-pressed", String(option.textContent.toLowerCase() === kind));
          showKind();
        }));
        kinds.dataset.noswipe = "";
        function showKind() {
          chore.hidden = kind !== "chore";
          routine.hidden = kind !== "routine";
          grabs.hidden = kind !== "chore";
        }
        showKind();
        if (!task) form.append(kinds);
        const starRow = element("div", "fam-repeat-how");
        starRow.append(stars, icon("star"), element("span", "muted", "for doing it"));
        form.append(field("Task", title), note, field("Icon", icons), field("Stars", starRow), field("Assign", who.node), grabs, chore, routine);

        // The task as the form now has it, keeping what the form does not
        // show (its record, the day it was made).
        function wanted(ids) {
          const next = { id: task?.id, kind, title: title.value.trim().slice(0, 80), note: note.value.trim().slice(0, 200), icon: chosen, stars: Math.min(20, Math.max(0, Math.round(Number(stars.value)) || 0)), who: ids, made: task?.made ?? isoDay(new Date()), log: task?.log ?? [] };
          if (kind === "routine") {
            next.parts = PARTS.map(([part]) => part).filter((part) => parts.has(part));
            if (weekly) next.days = [...days].sort();
            return next;
          }
          if (!date.node.hidden && date.input.value) next.date = date.input.value;
          if (!time.node.hidden && time.input.value) next.time = time.input.value;
          if (repeats) next.repeat = mode.value() === "scheduled" ? { mode: "scheduled", ...scheduled.value() } : { mode: "completed", after: after.value() === "custom" ? Math.min(365, Math.max(1, Math.round(Number(delay.value)) || 1)) : 0 };
          return next;
        }

        function send(justOne) {
          const ids = who.picked();
          if (!title.value.trim()) return title.focus();
          if (kind === "routine" && !ids.length) return toast("A routine belongs to someone: pick a profile");
          if (kind === "routine" && !parts.size) return toast("Pick a time of day for the routine");
          const list = storeOf(context).tasks;
          let next;
          if (!task) {
            next = [...list, { ...wanted(ids), id: newId("t", list.map((other) => other.id)) }];
          } else if (justOne) {
            // Changed for one profile only: theirs becomes a task of its
            // own, with their record, and the others keep the old one.
            const theirs = { ...wanted([only]), id: newId("t", list.map((other) => other.id)), log: (task.log ?? []).filter((entry) => entry.who === only) };
            next = [...list.map((other) => (other.id === task.id ? { ...other, who: other.who.filter((id) => id !== only), log: (other.log ?? []).filter((entry) => entry.who !== only) } : other)), theirs];
          } else {
            next = list.map((other) => (other.id === task.id ? wanted(ids) : other));
          }
          storeOf(context).save({ tasks: tidy(next) });
          close();
          draw();
        }
        form.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          send(false);
        });
        const buttons = element("div", "button-row");
        const linked = task && only && task.who.length > 1;
        buttons.append(actionButton(linked ? "Save for everyone" : task ? "Save" : "Add", () => send(false), "button primary"));
        if (linked) buttons.append(actionButton(`Save for ${fam.profile(only)?.name ?? "this profile"} only`, () => send(true)));
        content.append(form, buttons);
        if (!task) title.focus();
      };

      // Who did a chore that was up for grabs.
      const claimBox = (row) => (content, close) => {
        content.append(element("div", "muted", "Who did it?"));
        const people = element("div", "fam-who");
        for (const profile of fam.people) {
          const one = direct(element("button", "fam-who-one"));
          one.type = "button";
          one.setAttribute("aria-pressed", "true");
          one.append(avatar(profile), element("span", "", profile.name));
          one.addEventListener("click", () => {
            mark(context, row, "done", profile.id);
            close();
            draw();
          });
          people.append(one);
        }
        content.append(people);
      };

      // A task's own box: what it is, and what can be done about it.
      const taskBox = (row) => (content, close) => {
        const { task } = row;
        const then = (act) => () => {
          act();
          close();
          draw();
        };
        const head = element("div", "fam-box-head");
        const sure = element("div", "fam-sure");
        sure.hidden = true;
        head.append(taskIcon(task), element("div", "fam-box-title", task.title), roundButton("pencil", "Change this task", () => detail("Edit task", taskForm(task, row.who))), roundButton("trash-2", "Delete this task", () => (sure.hidden = !sure.hidden), "danger"));
        content.append(head);
        const about = element("div", "fam-about");
        const fact = (name, words) => {
          if (!words) return;
          const item = element("div", "fam-fact");
          item.append(icon(name), element("span", "", words));
          about.append(item);
        };
        fact("notebook-pen", task.note);
        fact("users", task.who.length ? task.who.map((id) => fam.profile(id)?.name).filter(Boolean).join(", ") : "Up for Grabs");
        fact("repeat", howOften(task));
        fact("calendar-days", task.kind === "chore" && task.date ? `Due ${longDate.format(parseMoment(task.date))}${task.time ? ` at ${shortTime(new Date(`2000-01-01T${task.time}`))}` : ""}` : "");
        fact("star", task.stars ? `${task.stars} ${task.stars === 1 ? "star" : "stars"}` : "");
        if (row.late) fact("hourglass", `Late: it was due ${row.due ? shortDate.format(parseMoment(row.due)) : "earlier"}`);
        content.append(about);

        const buttons = element("div", "button-row");
        if (row.state === "open" && row.who === "") buttons.append(actionButton("Complete", () => detail(task.title, claimBox(row)), "button primary"));
        else if (row.state === "open") buttons.append(actionButton("Mark as Complete", then(() => mark(context, row, "done")), "button primary"));
        if (row.state === "done") buttons.append(actionButton("Mark as Incomplete", then(() => mark(context, row, null)), "button primary"));
        if (repeating(task) && row.state === "open" && row.who !== "") buttons.append(actionButton("Skip", then(() => mark(context, row, "skipped"))));
        if (row.state === "skipped") buttons.append(actionButton("Unskip", then(() => mark(context, row, null))));
        content.append(buttons);

        // Deleting: this one time, from here on, or altogether.
        const drop = (list) => then(() => storeOf(context).save({ tasks: tidy(list()) }));
        const all = () => storeOf(context).tasks;
        const yesterday = isoDay(addDays(state.day, -1));
        const choices = element("div", "button-row");
        if (repeating(task)) {
          if (task.kind === "chore" && row.state === "open" && row.who !== "") choices.append(actionButton("Only this one", then(() => mark(context, row, "removed")), "button danger"));
          choices.append(actionButton("All future tasks", drop(() => all().map((other) => (other.id === task.id ? { ...other, until: yesterday } : other))), "button danger"));
        }
        choices.append(actionButton(repeating(task) ? `All tasks for this ${task.kind}` : "Delete", drop(() => all().filter((other) => other.id !== task.id)), "button danger"));
        sure.append(element("span", "muted grow", "Delete which?"), choices);
        content.append(sure);
      };

      // One task in a column: its icon and name, and a circle to tap.
      function rowNode(row, canMark = true) {
        const { task } = row;
        const node = direct(element("div", `tk-row ${row.state}${row.late ? " late" : ""}`));
        const open = direct(element("button", "tk-open"));
        open.type = "button";
        const words = element("span", "tk-words");
        words.append(element("span", "tk-title", task.title));
        const under = [];
        if (row.late) under.push(row.due ? `Late, due ${shortDate.format(parseMoment(row.due))}` : "Late");
        if (row.state === "skipped") under.push("Skipped");
        if (task.kind === "chore" && task.time && row.state === "open") under.push(shortTime(new Date(`2000-01-01T${task.time}`)));
        if (under.length) words.append(element("span", "tk-under", under.join(" · ")));
        open.append(taskIcon(task), words);
        if (task.stars) {
          const earned = element("span", "tk-stars");
          earned.append(icon("star"), String(task.stars));
          open.append(earned);
        }
        open.addEventListener("click", () => detail("Task", taskBox(row)));
        const tick = direct(element("button", "tk-tick"));
        tick.type = "button";
        tick.disabled = !canMark;
        tick.setAttribute("aria-label", row.state === "done" ? `Mark ${task.title} as not done` : `Mark ${task.title} as done`);
        if (row.state === "done") tick.append(icon("check"));
        if (row.state === "skipped") tick.append(icon("skip-forward"));
        tick.addEventListener("click", () => {
          if (row.state === "open" && row.who === "") return detail(task.title, claimBox(row));
          mark(context, row, row.state === "open" ? "done" : null);
          draw();
        });
        node.append(open, tick);
        node.dataset.task = task.id;
        node.dataset.part = row.part;
        // A routine, held and dragged, changes places with the others of
        // its time of day in the same column.
        if (row.part && row.who) {
          sortable(node, {
            among: () => [...node.parentElement.querySelectorAll(`.tk-row[data-part="${row.part}"]`)],
            done(dropped) {
              if (dropped) {
                const ids = [...node.parentElement.querySelectorAll(`.tk-row[data-part="${row.part}"]`)].map((other) => other.dataset.task);
                const now = storeOf(context);
                const places = now.tasks.map((other, at) => (ids.includes(other.id) ? at : -1)).filter((at) => at >= 0);
                const next = [...now.tasks];
                [...new Set(ids)].forEach((id, at) => (next[places[at]] = now.tasks.find((other) => other.id === id)));
                now.save({ tasks: next });
              }
              draw();
            },
          });
        }
        return node;
      }

      const visible = (rows) => rows.filter((row) => (row.state !== "done" || store.show.completed) && (row.state !== "skipped" || store.show.skipped) && (!row.late || store.show.late));

      // Which parts of the day a column shows: all of them, unless routines
      // are shown by the time of day, when it is the part it is now (or
      // whichever the buttons along the top have picked).
      function partsShown(today) {
        if (state.parts) return state.parts;
        if (!store.show.byTime || !sameDay(state.day, today)) return new Set(PARTS.map(([part]) => part));
        return new Set([partNow()]);
      }

      // A column's rows, routines under their part of the day and chores last.
      function sections(rows, shown, canMark) {
        const nodes = [];
        for (const [part, label, symbol] of PARTS) {
          const mine = rows.filter((row) => row.part === part);
          if (!mine.length || !shown.has(part)) continue;
          const head = element("div", "tk-section");
          head.append(icon(symbol), element("span", "", label));
          nodes.push(head, ...mine.map((row) => rowNode(row, canMark)));
        }
        const chores = rows.filter((row) => !row.part);
        if (chores.length) {
          if (nodes.length) {
            const head = element("div", "tk-section");
            head.append(icon("circle-check"), element("span", "", "Chores"));
            nodes.push(head);
          }
          nodes.push(...chores.map((row) => rowNode(row, canMark)));
        }
        return nodes;
      }

      function dayView(today) {
        const shown = partsShown(today);
        const canMark = state.day <= today;
        const columns = element("div", "tk-columns");
        columns.dataset.noswipe = "";
        const grabs = visible(column(store, "", state.day, today));
        if (grabs.length) {
          const card = element("div", "tk-col");
          const head = element("div", "tk-col-head");
          const hand = element("span", "tk-grab");
          hand.append(icon("hand"));
          head.append(hand, element("span", "tk-name", "Up for Grabs"));
          card.append(head, ...grabs.map((row) => rowNode(row, canMark)));
          columns.append(card);
        }
        for (const profile of fam.peopleShown) {
          const all = column(store, profile.id, state.day, today);
          const { done, total } = tally(all);
          const card = element("div", "tk-col");
          const head = direct(element("div", "tk-col-head"));
          head.append(ring(profile, done, total), element("span", "tk-name", profile.name), element("span", "tk-count", total ? `${done}/${total}` : ""));
          if (store.stars[profile.id]) {
            const stars = element("span", "tk-stars");
            stars.append(icon("star"), String(store.stars[profile.id]));
            head.append(stars);
          }
          const rows = sections(visible(all), shown, canMark);
          card.dataset.profile = profile.id;
          // A column, held by its name and dragged, changes places with the
          // others; the order is the family's, wherever its people are listed.
          sortable(card, {
            handle: head,
            among: () => [...columns.querySelectorAll(".tk-col[data-profile]")],
            axis: "x",
            done(dropped) {
              const order = [...columns.querySelectorAll(".tk-col[data-profile]")].map((other) => other.dataset.profile);
              const kept = fam.kept.profiles;
              if (dropped && kept) {
                const places = kept.map((other, at) => (order.includes(other.id) ? at : -1)).filter((at) => at >= 0);
                const next = [...kept];
                order.forEach((id, at) => (next[places[at]] = kept.find((other) => other.id === id)));
                fam.save({ profiles: next });
              }
              draw();
            },
          });
          card.append(head, ...rows);
          if (!rows.length) card.append(element("div", "muted tk-none", total && done >= total ? "All done" : "Nothing to do"));
          columns.append(card);
        }
        return columns;
      }

      function weekView(today) {
        const profile = fam.profile(state.who) ?? fam.peopleShown[0] ?? fam.people[0] ?? fam.profiles[0];
        state.who = profile.id;
        const wrap = element("div", "tk-week");
        const people = element("div", "fam-who");
        for (const other of fam.peopleShown) {
          const one = direct(element("button", "fam-who-one"));
          one.type = "button";
          one.setAttribute("aria-pressed", String(other.id === profile.id));
          one.append(avatar(other), element("span", "", other.name));
          one.addEventListener("click", () => {
            state.who = other.id;
            draw();
          });
          people.append(one);
        }
        const start = startOfWeek(state.day, fam.firstDay);
        const grid = element("div", "tk-week-grid");
        for (let index = 0; index < 7; index++) {
          const day = addDays(start, index);
          const all = column(store, profile.id, day, today);
          const { done, total } = tally(all);
          const card = element("div", "tk-col");
          if (sameDay(day, today)) card.classList.add("today");
          const head = direct(element("button", "tk-col-head"));
          head.type = "button";
          head.append(element("span", "tk-weekday", weekdayShort.format(day)), element("span", "tk-name", String(day.getDate())), element("span", "tk-count", total ? `${done}/${total}` : ""));
          head.addEventListener("click", () => {
            state.day = day;
            state.view = "day";
            save({ view: "day" });
            draw();
          });
          card.append(head, ...sections(visible(all), new Set(PARTS.map(([part]) => part)), day <= today));
          grid.append(card);
        }
        wrap.append(people, grid);
        return wrap;
      }

      // The filter here: what is done, skipped and late, and whether
      // routines keep to their time of day.
      const extras = (_fam, again) => {
        const show = storeOf(context).show;
        const flip = (key) => (on) => {
          storeOf(context).save({ show: { ...storeOf(context).show, [key]: on } });
          again();
        };
        const rows = [];
        if (state.view === "day") rows.push(line("Completed tasks", switchOf(show.completed, flip("completed"), "Completed tasks")), line("Skipped tasks", switchOf(show.skipped, flip("skipped"), "Skipped tasks")), line("Late chores", switchOf(show.late, flip("late"), "Late chores")));
        rows.push(line("Display routines by time", switchOf(show.byTime, (on) => {
          state.parts = null;
          flip("byTime")(on);
        }, "Display routines by time")));
        return rows;
      };

      function draw() {
        fam = familyOf(context);
        store = storeOf(context);
        if (carryOver()) store = storeOf(context);
        const today = startOfDay(new Date());
        const wrap = direct(element("div", "fam tk"));
        const bar = element("div", "fam-bar");
        const move = (days) => () => {
          state.day = addDays(state.day, days * (state.view === "week" ? 7 : 1));
          draw();
        };
        const titles = element("div", "fam-titles");
        const week = startOfWeek(state.day, fam.firstDay);
        titles.append(element("div", "fam-title", "Tasks"), element("div", "fam-sub", state.view === "week" ? `${shortDate.format(week)} to ${shortDate.format(addDays(week, 6))}` : sameDay(state.day, today) ? `Today, ${headDate.format(state.day)}` : headDate.format(state.day)));
        bar.append(roundButton("chevron-left", "Earlier", move(-1), "fam-nav"), roundButton("chevron-right", "Later", move(1), "fam-nav"), titles);
        if (state.view === "day" && store.tasks.some((task) => task.kind === "routine")) {
          // Morning, afternoon and evening: tap to show or hide each.
          const shown = partsShown(today);
          const times = element("div", "tk-parts");
          for (const [part, label, symbol] of PARTS) {
            const one = roundButton(symbol, label, () => {
              const next = new Set(partsShown(today));
              if (next.has(part)) next.delete(part);
              else next.add(part);
              state.parts = next;
              draw();
            });
            one.setAttribute("aria-pressed", String(shown.has(part)));
            times.append(one);
          }
          bar.append(times);
        }
        const todayButton = direct(actionButton("Today", () => {
          state.day = today;
          state.parts = null;
          draw();
        }));
        const filter = direct(actionButton("Filter", () => detail("Filter", filterBox(context, draw, extras, { people: true }))));
        filter.prepend(icon("list-filter"));
        const views = picker([["day", "Day"], ["week", "Week"]], state.view, (view) => {
          state.view = view;
          save({ view });
          draw();
        });
        const add = direct(actionButton("Add", () => detail("Add task", taskForm(null, null)), "button primary"));
        add.prepend(icon("plus"));
        todayButton.classList.add("fam-today");
        bar.append(todayButton, filter, views.node, add);
        // A tile that shares the screen is today's tasks, whatever view the
        // whole tab was left in: it has no room for a week, nor for the
        // button that would bring the day back.
        const tile = body.clientWidth < 46 * parseFloat(getComputedStyle(document.documentElement).fontSize);
        const view = element("div", "tk-view");
        view.append(state.view === "week" && !tile ? weekView(today) : dayView(today));
        if (!store.tasks.length) view.prepend(element("p", "muted", "No tasks yet. Add a chore (done any time) or a routine (every day, at its time of day)."));
        wrap.append(bar, view);
        body.replaceChildren(wrap);
      }

      // Drawn now and every few minutes, which is also how a new day or a
      // new part of the day comes round.
      let shownDay = new Date().toDateString();
      refresh(300, () => {
        if (new Date().toDateString() !== shownDay) {
          shownDay = new Date().toDateString();
          state.day = startOfDay(new Date());
          state.parts = null;
        }
        draw();
      });
    }

    return { render, progress, storeOf };
  }

  window.familyTasks = { progress: (...given) => tasks().progress(...given), storeOf: (context) => tasks().storeOf(context) };

  registerWidget("chores", {
    accent: "var(--green)",
    name: "Family tasks",
    description: "Chores and daily routines for each person in the house, ticked off by touch, with stars toward rewards. Shares its people with the family calendar.",
    title: "",
    size: [12, 8],
    settings: [
      { key: "tasks", label: "Tasks", type: "hidden", default: [] },
      { key: "stars", label: "Stars each profile holds", type: "hidden", default: {} },
      { key: "show", label: "What the filter shows", type: "hidden", default: {} },
      { key: "view", label: "View", type: "hidden", default: "day" },
      { key: "chores", label: "Chores from the old chart", type: "hidden", default: [] },
      { key: "people", label: "People from the old chart", type: "hidden", default: "" },
    ],
    styles: `
      .tk-view { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .tk-columns { flex: 1; display: flex; align-items: flex-start; gap: 0.6rem; min-height: 0; overflow: auto; overscroll-behavior-x: contain; scrollbar-width: none; }
      .tk-col { flex: 1 0 13rem; display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; max-width: 24rem; padding: 0.6rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--bg); }
      .tk-col.today { border-color: var(--peach); }
      .tk-col-head { display: flex; align-items: center; gap: 0.5rem; min-height: 2.2rem; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; }
      .tk-columns .tk-col-head { cursor: grab; }
      .tk-week-grid .tk-col-head { cursor: pointer; }
      .tk-col-head .fam-ring { width: 2.1rem; height: 2.1rem; }
      .tk-col-head .fam-ring-middle { width: 1.6rem; height: 1.6rem; font-size: 0.85rem; background: var(--bg); }
      .tk-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 1.05rem; font-weight: 600; }
      .tk-weekday { color: var(--muted); font-size: 0.75rem; font-weight: 600; text-transform: uppercase; }
      .today > .tk-col-head .tk-weekday { color: var(--peach); }
      .tk-count { color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      .tk-stars { display: inline-flex; align-items: center; gap: 0.2rem; flex: none; color: var(--yellow); font-size: 0.8rem; font-weight: 600; font-variant-numeric: tabular-nums; }
      .tk-grab { display: grid; place-items: center; width: 2.1rem; height: 2.1rem; border-radius: 50%; background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--muted); }
      .tk-section { display: flex; align-items: center; gap: 0.35rem; margin-top: 0.35rem; color: var(--muted); font-size: 0.72rem; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
      .tk-row { display: flex; align-items: center; gap: 0.3rem; min-height: 2.9rem; border-radius: 0.7rem; background: color-mix(in srgb, var(--text) 6%, transparent); }
      .tk-open { flex: 1; display: flex; align-items: center; gap: 0.55rem; min-width: 0; min-height: 2.9rem; padding: 0.2rem 0 0.2rem 0.7rem; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .tk-icon { display: grid; place-items: center; flex: none; width: 1.9rem; height: 1.9rem; border-radius: 0.55rem; background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
      .tk-words { flex: 1; display: flex; flex-direction: column; min-width: 0; }
      .tk-title { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 0.9rem; line-height: 1.25; }
      .tk-under { color: var(--muted); font-size: 0.72rem; }
      .tk-row.late .tk-under { color: var(--red); }
      .tk-row.done .tk-title, .tk-row.skipped .tk-title { color: var(--muted); text-decoration: line-through; }
      .tk-tick { display: grid; place-items: center; flex: none; width: 2.9rem; height: 2.9rem; padding: 0; border: 0; background: none; color: var(--bg); cursor: pointer; }
      .tk-tick::before { content: ""; grid-area: 1 / 1; width: 1.6rem; height: 1.6rem; border: 2px solid var(--muted); border-radius: 50%; box-sizing: border-box; }
      .tk-tick > .icon { grid-area: 1 / 1; z-index: 1; font-size: 0.95rem; }
      .tk-row.done .tk-tick::before { border-color: var(--green); background: var(--green); }
      .tk-row.skipped .tk-tick::before { border-color: var(--muted); background: var(--muted); }
      .tk-tick:disabled { opacity: 0.4; cursor: default; }
      .tk-none { padding: 0.4rem 0.2rem; font-size: 0.85rem; }
      .tk-parts { display: flex; gap: 0.3rem; }
      .tk-parts .fam-round[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
      .tk-parts .fam-round[aria-pressed="false"] { color: var(--muted); }
      .tk-week { flex: 1; display: flex; flex-direction: column; gap: 0.6rem; min-height: 0; }
      .tk-week-grid { flex: 1; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 0.4rem; min-height: 0; overflow-y: auto; scrollbar-width: none; align-items: start; }
      .tk-week-grid .tk-col { padding: 0.4rem; max-width: none; }
      .tk-week-grid .tk-icon, .tk-week-grid .tk-stars { display: none; }
      .tk-week-grid .tk-open { padding-left: 0.4rem; }
      .tk-week-grid .tk-tick { width: 2.2rem; }
      .tk-week-grid .tk-title { font-size: 0.78rem; }
      .tk-icons { display: flex; flex-wrap: wrap; gap: 0.35rem; }
      .tk-icon-pick { display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border: 1px solid var(--line); border-radius: 0.6rem; background: none; color: var(--muted); cursor: pointer; }
      .tk-icon-pick[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
      .tk-kind { display: flex; flex-direction: column; gap: 0.6rem; }
      .tk-kind[hidden], .tk-days[hidden], .fam-repeat-how[hidden], .fam-form [hidden] { display: none; }
      .fam-who-one.tk-part { padding-left: 0.8rem; }
      /* A tile that shares the screen shows today's tasks and little else. */
      @container (max-width: 46rem) {
        .tk .fam-bar > .fam-today, .tk .fam-bar > .fam-drop, .tk .fam-sub { display: none; }
      }
      @container (max-width: 30rem) {
        .tk-week-grid { grid-template-columns: 1fr; }
        .tk-col { flex-basis: 100%; max-width: none; }
        .tk-columns { flex-direction: column; align-items: stretch; }
      }
    `,
    render: (context) => tasks().render(context),
  });
}
