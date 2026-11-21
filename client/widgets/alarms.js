"use strict";
// The alarms and timers Clank is keeping (see desk_display/alarms.py). Timers
// count down; alarms show their day and time. Set them by asking Clank.
{
  function remaining(seconds) {
    const whole = Math.max(0, Math.round(seconds));
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const rest = String(whole % 60).padStart(2, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  }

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
    `,
    render({ body, settings, every, maximized }) {
      let alarms = [];
      let failed = "";

      async function fetchAlarms() {
        try {
          const response = await fetch("/api/alarms");
          alarms = (await response.json()).alarms;
          failed = "";
        } catch {
          failed = "The alarms could not be read";
        }
      }

      async function cancel(alarm) {
        await fetch(`/api/alarms/${alarm.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
        await fetchAlarms();
        draw();
      }

      function draw() {
        if (failed) return body.replaceChildren(message(failed));
        if (!alarms.length) return body.replaceChildren(message('None set. Say "Hey Clank, set a timer for ten minutes."'));
        const now = Date.now() / 1000;
        const display = (alarm) => (alarm.ringing ? "Now" : alarm.kind === "timer" ? remaining(alarm.at - now) : alarm.when.replace(/^\S+ /, ""));
        const about = (alarm) => {
          const day = alarm.kind === "timer" ? "Timer" : REPEATS[alarm.repeat] || alarm.when.split(" ")[0];
          return alarm.label ? `${alarm.label} · ${day}` : day;
        };
        const [next, ...rest] = alarms;
        const wrap = element("div", "alarms");
        const nextLabel = element("div", "alarm-next-label");
        nextLabel.append(icon(next.ringing ? "bell-ring" : next.kind === "timer" ? "timer" : "alarm-clock"), ` ${about(next)}`);
        wrap.append(element("div", `alarm-next${next.ringing ? " ringing" : ""}`, display(next)), nextLabel);
        for (const alarm of rest.slice(0, (maximized ? MAXIMIZED_COUNT : settings.count) - 1)) {
          wrap.append(listRow({ main: about(alarm), aside: display(alarm) }));
        }
        if (maximized) {
          for (const alarm of alarms) wrap.append(actionButton(`Cancel ${about(alarm)} (${display(alarm)})`, () => cancel(alarm)));
        }
        body.replaceChildren(wrap);
      }

      // Asked for often, since one may be set by voice at any moment; drawn
      // every second so that timers count down.
      let tick = 0;
      every(1000, async () => {
        if (tick++ % 5 === 0) await fetchAlarms();
        draw();
      });
    },
  });
}
