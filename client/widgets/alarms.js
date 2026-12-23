"use strict";
// The alarms and timers Clank is keeping (see desk_display/alarms.py). Timers
// count down; alarms show their day and time. Set them by asking Clank.
// Filling the screen, each one opens its own page, with a button to cancel it
// (or to stop or snooze it while it rings), and buttons ask Clank for a new timer.
{
  function remaining(seconds) {
    const whole = Math.max(0, Math.round(seconds));
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const rest = String(whole % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  }

  // What each kind is called on its page and in a request to Clank.
  const KIND = { alarm: "Alarm", timer: "Timer", reminder: "Reminder" };
  const REPEATS = { daily: "Every day", weekdays: "Weekdays", weekends: "Weekends" };

  registerWidget("alarms", {
    name: "Alarms and timers",
    description: "The alarms and timers Clank is keeping. Ask him to set one.",
    accent: "var(--peach)",
    title: "Alarms",
    size: [3, 3],
    settings: [{ key: "count", label: "How many to show", type: "number", default: 4, min: 1, max: 12, step: 1 }],
    styles: `
      .alarms { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .maximized .alarms { overflow-y: auto; }
      .alarm-next { font-size: min(30cqh, 16cqw); font-weight: 300; line-height: 1.1; font-variant-numeric: tabular-nums; }
      .alarm-next.ringing { color: var(--accent); }
      .alarm-next-label { margin-bottom: 0.5rem; color: var(--muted); font-size: max(0.85rem, min(9cqh, 5cqw)); }
      .alarm-time { font-variant-numeric: tabular-nums; }
      .alarm-hero { display: block; width: 100%; padding: 0 0 0.6rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .maximized .alarm-next { font-size: min(18cqh, 14cqw); }
      .maximized .alarm-next-label { font-size: 1.2rem; }
      .alarm-quick { margin-top: 1.2rem; }
      .alarm-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; }
      .alarm-empty .message { flex: none; height: auto; }
      .alarm-page-clock { font-size: 4rem; font-weight: 300; line-height: 1.1; font-variant-numeric: tabular-nums; }
      .alarm-page-clock.ringing { color: var(--accent); }
      .alarm-page-bar { height: 0.5rem; border-radius: 999px; background: var(--line); overflow: hidden; }
      .alarm-page-bar div { height: 100%; border-radius: 999px; background: var(--accent); }
    `,
    render({ body, settings, every, maximized, detail, ask }) {
      let alarms = [];
      let failed = "";
      // The alarm whose page is open, and the parts of it that tick.
      let page = null;

      async function fetchAlarms() {
        try {
          const response = await fetch("/api/alarms");
          alarms = (await response.json()).alarms;
          failed = "";
        } catch {
          failed = "The alarms could not be read";
        }
      }

      const send = (path, method, payload = {}) =>
        fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(() => {});

      async function cancel(alarm) {
        await send(`/api/alarms/${alarm.id}`, "DELETE");
        await fetchAlarms();
        draw();
      }

      // Silence whatever is ringing, to ring again in a while if snoozed.
      async function stop(snoozeMinutes = 0) {
        await send("/api/alarms/stop", "POST", { snooze_minutes: snoozeMinutes });
        await fetchAlarms();
        draw();
      }

      const now = () => Date.now() / 1000;
      const display = (alarm) => (alarm.ringing ? "Now" : alarm.kind === "timer" ? remaining(alarm.at - now()) : alarm.when.replace(/^\S+ /, ""));
      const about = (alarm) => {
        const day = alarm.kind === "timer" ? "Timer" : REPEATS[alarm.repeat] || alarm.when.split(" ")[0];
        return alarm.label ? `${alarm.label} · ${day}` : day;
      };
      const iconFor = (alarm) => (alarm.ringing ? "bell-ring" : alarm.kind === "timer" ? "timer" : alarm.kind === "reminder" ? "bell" : "alarm-clock");
      // An alarm in the words to ask Clank about it with. Its label was said
      // by a person, but keep it to plain words all the same.
      const spoken = (alarm) => {
        const label = alarm.label.replace(/[^\p{L}\p{N} '-]/gu, " ").trim();
        if (alarm.kind === "timer") return label ? `${label} timer` : `timer with ${remaining(alarm.at - now())} left`;
        return `${alarm.when.replace(/^\S+ /, "")} ${label ? `${label} ` : ""}${alarm.kind}`;
      };
      const long = (seconds) => {
        const minutes = Math.round(seconds / 60);
        if (minutes < 1) return `${Math.round(seconds)} seconds`;
        if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
        return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
      };

      // The parts of an open page that change each second.
      function tick() {
        if (!page?.clock.isConnected) return;
        const alarm = alarms.find((other) => other.id === page.id);
        if (!alarm) {
          page.clock.textContent = "Done";
          return;
        }
        page.clock.textContent = display(alarm);
        page.clock.classList.toggle("ringing", Boolean(alarm.ringing));
        if (page.bar) page.bar.style.width = `${Math.min(100, Math.max(0, ((now() - alarm.set_at) / (alarm.at - alarm.set_at)) * 100))}%`;
      }

      // One alarm or timer: when it goes off, how it was set, and what can be
      // done about it.
      const alarmPage = (id) => (content, close) => {
        const alarm = alarms.find((other) => other.id === id);
        if (!alarm) throw new Error("That one has finished or been canceled.");
        const timer = alarm.kind === "timer";
        const at = new Date(alarm.at * 1000);
        page = { id, clock: element("div", "alarm-page-clock"), bar: null };
        content.append(page.clock);
        if (timer) {
          const bar = element("div", "alarm-page-bar");
          page.bar = element("div");
          bar.append(page.bar);
          content.append(bar);
        }
        content.append(
          facts([
            ["What", KIND[alarm.kind]],
            ["For", alarm.label],
            [timer ? "Goes off at" : "Rings", at.toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" })],
            ["Which is in", alarm.ringing || timer ? undefined : long(alarm.at - now())],
            ["Repeats", timer ? undefined : REPEATS[alarm.repeat] || "No, once only"],
            ["Length", timer && alarm.set_at ? long(alarm.at - alarm.set_at) : undefined],
            ["Set", alarm.set_at ? timeAgo(alarm.set_at * 1000) : undefined],
          ])
        );
        const buttons = element("div", "button-row");
        const after = (task) => async () => {
          await task();
          close();
        };
        if (alarm.ringing) {
          buttons.append(actionButton("Stop", after(() => stop()), "button primary"), actionButton("Snooze five minutes", after(() => stop(5))));
        } else {
          if (timer) buttons.append(actionButton("Add five minutes", () => ask(`Add five minutes to my ${spoken(alarm)}.`)));
          else buttons.append(actionButton("Change it", () => ask(`I want to change my ${spoken(alarm)}. Ask me what to change it to.`)));
          buttons.append(actionButton(`Cancel this ${alarm.kind}`, after(() => cancel(alarm)), "button danger"));
        }
        content.append(buttons);
        tick();
      };

      // Buttons that ask Clank for a new timer, shown with the widget filling the screen.
      function quickTimers() {
        const row = element("div", "button-row alarm-quick");
        for (const [label, words] of [["5 minute timer", "five"], ["10 minute timer", "ten"], ["25 minute timer", "twenty-five"]]) {
          row.append(actionButton(label, () => ask(`Set a timer for ${words} minutes.`)));
        }
        row.append(actionButton("Set an alarm", () => ask("I want to set an alarm. Ask me when for.")));
        return row;
      }

      function draw() {
        tick();
        if (failed) return body.replaceChildren(message(failed));
        if (!alarms.length) {
          const empty = message('None set. Say "Hey Clank, set a timer for ten minutes."');
          if (!maximized) return body.replaceChildren(empty);
          // Filling the screen, offer the timers people set most.
          if (body.firstElementChild?.classList.contains("alarm-empty")) return;
          drawn = "";
          const wrap = element("div", "alarm-empty");
          wrap.append(empty, quickTimers());
          return body.replaceChildren(wrap);
        }
        const open = (alarm) => () => detail(about(alarm), alarmPage(alarm.id));
        const [next, ...rest] = alarms;
        const wrap = element("div", "alarms");
        const nextLabel = element("div", "alarm-next-label");
        nextLabel.append(icon(iconFor(next)), ` ${about(next)}`);
        const figure = element("div", `alarm-next${next.ringing ? " ringing" : ""}`, display(next));
        if (!maximized) {
          wrap.append(figure, nextLabel);
        } else {
          // Filling the screen, the next one and every row open their own page.
          const hero = actionButton("", open(next), "alarm-hero");
          hero.append(figure, nextLabel);
          wrap.append(hero);
        }
        for (const alarm of rest.slice(0, (maximized ? MAXIMIZED_COUNT : settings.count) - 1)) {
          const main = element("span");
          main.append(icon(iconFor(alarm)), ` ${about(alarm)}`);
          wrap.append(listRow({ main: maximized ? main : about(alarm), aside: display(alarm), onTap: maximized ? open(alarm) : undefined }));
        }
        if (maximized) wrap.append(quickTimers());
        // Put back only what changed, so a press in progress is not lost to
        // the redraw that comes every second.
        const signature = JSON.stringify([maximized, alarms.map((alarm) => [alarm.id, alarm.ringing, about(alarm)])]);
        if (signature === drawn && body.firstElementChild?.classList.contains("alarms")) {
          const fresh = [...wrap.querySelectorAll(".alarm-next, .list-row .aside")];
          [...body.querySelectorAll(".alarm-next, .list-row .aside")].forEach((node, index) => (node.textContent = fresh[index]?.textContent ?? ""));
          return;
        }
        drawn = signature;
        body.replaceChildren(wrap);
      }

      // Asked for often, since one may be set by voice at any moment; drawn
      // every second so that timers count down.
      let drawn = "";
      let count = 0;
      every(1000, async () => {
        if (count++ % 5 === 0) await fetchAlarms();
        draw();
      });
    },
  });
}
