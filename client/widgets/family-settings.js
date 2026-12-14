"use strict";
// The family calendar's Sleep and Settings tabs (client/widgets/family.js
// keeps what they change). Sleep mode and the photo screensaver belong to
// the display they are set on, as on a wall calendar: the shell around the
// dashboards keeps them and does the sleeping (client/client.js), and these
// widgets ask it what they are and tell it what to change. The calendar's
// own choices (the week's first day, the clock, colors, countdowns) are the
// family's, kept by its calendar widget and the same on every display.
{
  // What the shell last said of this display's sleep mode and screensaver,
  // and the widgets showing it.
  const shell = { rest: null, watchers: new Set() };
  const toShell = (message) => {
    if (window.parent === window) return false;
    window.parent.postMessage(message, location.origin);
    return true;
  };
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.data?.type !== "rest-is") return;
    shell.rest = event.data;
    for (const watcher of [...shell.watchers]) {
      if (watcher.body.isConnected) watcher.draw();
      else shell.watchers.delete(watcher);
    }
  });

  const kitOf = () => window.familyKit;

  registerWidget("family-sleep", {
    accent: "var(--lavender)",
    name: "Family sleep mode",
    description: "Sleep mode for the display it is set on: a dark screen between two times of day, or at once. A touch wakes it.",
    title: "",
    size: [12, 8],
    settings: [],
    styles: `
      .fs { display: flex; flex-direction: column; gap: 0.9rem; max-width: 34rem; height: 100%; margin: 0 auto; overflow-y: auto; scrollbar-width: none; }
      .fs-title { font-size: 1.35rem; font-weight: 600; }
      .fs-times { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.8rem; }
      .fs-times[hidden] { display: none; }
      .fs .button { align-self: flex-start; display: inline-flex; align-items: center; gap: 0.4rem; }
      .fs-section { margin-top: 0.6rem; color: var(--muted); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
      .fs-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0.5rem 1.6rem; align-content: start; height: 100%; overflow-y: auto; scrollbar-width: none; }
      .fs-column { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
      .fs-column .fam-form .text-input { min-height: 2.6rem; }
    `,
    render({ body, refresh, toast }) {
      const { direct, switchOf, line, field, boxed } = kitOf();
      const watcher = { body, draw: () => draw() };
      shell.watchers.add(watcher);

      function draw() {
        const wrap = direct(element("div", "fam fs"));
        wrap.append(element("div", "fs-title", "Sleep"));
        if (!shell.rest) {
          wrap.append(message("Sleep mode belongs to the display it is set on. Open this dashboard on the display itself to set it."));
          return body.replaceChildren(wrap);
        }
        const now = shell.rest.settings;
        let on = now.sleep.on;
        const from = boxed("time", now.sleep.from);
        const to = boxed("time", now.sleep.to);
        const times = element("div", "fs-times");
        times.append(field("From", from.node), field("To", to.node));
        times.hidden = !on;
        const save = actionButton("Save", () => {
          toShell({ type: "rest", settings: { ...now, sleep: { on, from: from.input.value, to: to.input.value } } });
          toast(on ? "Sleep mode is on for this display" : "Sleep mode is off for this display");
        }, "button primary");
        const sleep = actionButton("Enter Sleep Mode Now", () => toShell({ type: "sleep-now" }));
        sleep.prepend(icon("moon"));
        wrap.append(
          line("Sleep Mode Schedule", switchOf(on, (flag) => {
            on = flag;
            times.hidden = !on;
          }, "Sleep Mode Schedule")),
          times,
          save,
          element("div", "fam-rule"),
          sleep,
          element("div", "muted", "Asleep, the screen goes dark. Tap it anywhere to wake it; Clank being spoken to and a ringing alarm wake it too.")
        );
        body.replaceChildren(wrap);
      }

      refresh(3600, () => {
        draw();
        toShell({ type: "rest?" });
      });
    },
  });

  registerWidget("family-settings", {
    accent: "var(--sapphire)",
    name: "Family calendar settings",
    description: "The family calendar's settings in one place: how the calendar looks, the clock, the profiles, and this display's photo screensaver.",
    title: "",
    size: [12, 8],
    settings: [],
    render(context) {
      const { body, refresh, detail, toast } = context;
      const { familyOf, avatar, direct, switchOf, line, roundButton, picker, profileBox } = kitOf();
      const watcher = { body, draw: () => draw() };
      shell.watchers.add(watcher);

      function draw() {
        const fam = familyOf(context);
        const wrap = direct(element("div", "fam"));
        const title = element("div", "fs-title", "Settings");
        const columns = element("div", "fs-columns");
        const column = (name) => {
          const node = element("div", "fs-column");
          node.append(element("div", "fs-section", name));
          columns.append(node);
          return node;
        };
        const flip = (key) => (on) => fam.save({ [key]: on });
        const chosen = (key, otherwise) => (fam.kept[key] === undefined ? otherwise : fam.kept[key]);

        const calendar = column("Calendar");
        if (!context.kept("family-calendar")) calendar.append(message("There is no family calendar on this dashboard"));
        else {
          calendar.append(
            line("Color-code events by profile", switchOf(chosen("colorCode", true), flip("colorCode"), "Color-code")),
            line("Show countdowns", switchOf(chosen("countdowns", true), flip("countdowns"), "Show countdowns")),
            line("Dim past events", switchOf(chosen("dimPast", true), flip("dimPast"), "Dim past events")),
            line("Shade weekends", switchOf(chosen("shadeWeekends", true), flip("shadeWeekends"), "Shade weekends")),
            line("Start week on", picker([["sunday", "Sunday"], ["monday", "Monday"]], fam.kept.monday ? "monday" : "sunday", (day) => fam.save({ monday: day === "monday" })).node),
            line("Days displayed in Schedule view", picker([1, 2, 3, 4, 5, 6, 7].map((count) => [String(count), String(count)]), String(Math.min(7, Math.max(1, Math.round(Number(fam.kept.scheduleDays)) || 7))), (count) => fam.save({ scheduleDays: Number(count) })).node),
            line("Time Format", picker([["12", "12-hour"], ["24", "24-hour"]], fam.kept.clock24 ? "24" : "12", (hours) => fam.save({ clock24: hours === "24" })).node)
          );
        }

        const people = column("Profiles");
        for (const profile of fam.profiles) {
          const name = element("span", "fam-line-profile");
          name.append(avatar(profile), element("span", "", profile.label ? `${profile.name} (a label)` : profile.name));
          people.append(line(name, roundButton("pencil", `Change ${profile.name}`, () => detail(profile.name, profileBox(context, profile, draw)), "small")));
        }
        if (fam.kept.profiles) {
          const add = actionButton("Add a profile", () => detail("New profile", profileBox(context, null, draw)));
          add.prepend(icon("plus"));
          const row = element("div", "button-row");
          row.append(add);
          people.append(row);
        }

        const photos = column("Photos");
        if (!shell.rest) photos.append(element("div", "muted", "The photo screensaver belongs to the display it is set on. Open this dashboard on the display itself to set it."));
        else {
          const now = shell.rest.settings;
          let on = now.saver.on;
          const after = picker([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((minutes) => [String(minutes), String(minutes)]), String(now.saver.after));
          const save = actionButton("Save", () => {
            toShell({ type: "rest", settings: { ...now, saver: { on, after: Number(after.value()) } } });
            toast(on ? "The photo screensaver is on for this display" : "The photo screensaver is off for this display");
          }, "button primary");
          const row = element("div", "button-row");
          row.append(save);
          photos.append(
            line("Photo Screensaver on", switchOf(on, (flag) => (on = flag), "Photo Screensaver on")),
            line("Turn Screensaver on after (in minutes)", after.node),
            row,
            element("div", "muted fam-small", shell.rest.photos ? `${shell.rest.photos} photographs are in the photo folder. They show with the time and the date; a tap on the screen ends them.` : "There are no photographs yet: put pictures in the photos folder on the computer Clank runs on (docs/operations.md), and they show here within a quarter of an hour.")
          );
        }
        wrap.append(title, columns);
        body.replaceChildren(wrap);
      }

      refresh(3600, () => {
        draw();
        toShell({ type: "rest?" });
      });
    },
  });
}
