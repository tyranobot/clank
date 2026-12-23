"use strict";
// What is running, at the foot of every screen: timers counting down, the
// stopwatch, and a reminder that is nearly due. It is a small button in the
// strip, there only while something runs; a tap opens a card with all of it,
// where a timer is given another minute or canceled and the stopwatch is
// worked by hand. The server keeps them (desk_display/alarms.py), so every
// display shows the same. What happens when one rings is in client.js.

const Clocks = (() => {
  const button = document.getElementById("clocks");
  const card = document.getElementById("clocks-card");
  // A reminder shows in the strip once it is this near.
  const SOON_SECONDS = 3600;
  let alarms = [];
  let stopwatch = null;
  // How far this display's own clock is from the server's.
  let ahead = 0;
  // The parts of the open card that change as time passes.
  let ticking = [];
  let timer = 0;

  const now = () => Date.now() / 1000 - ahead;
  const reading = () => (stopwatch ? stopwatch.before + (stopwatch.started ? Math.max(0, now() - stopwatch.started) : 0) : 0);

  function piece(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function clockOf(seconds, tenths = false) {
    const all = tenths ? Math.floor(seconds * 10) / 10 : Math.max(0, Math.ceil(seconds));
    const hours = Math.floor(all / 3600);
    const minutes = Math.floor((all % 3600) / 60);
    const rest = Math.floor(all % 60);
    const two = (value) => String(value).padStart(2, "0");
    const start = hours ? `${hours}:${two(minutes)}` : String(minutes);
    return `${start}:${two(rest)}${tenths && !hours ? `.${Math.floor((all * 10) % 10)}` : ""}`;
  }

  const send = (path, method, body) =>
    fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});

  function press(label, className, action) {
    const made = piece("button", className, label);
    made.type = "button";
    made.addEventListener("click", action);
    return made;
  }

  const timers = () => alarms.filter((one) => one.kind === "timer" && !one.ringing);
  const soon = () => alarms.find((one) => one.kind === "reminder" && !one.ringing && one.at - now() < SOON_SECONDS);

  // What the strip says: the name of the thing and the time on it.
  function inStrip() {
    const running = timers();
    if (running.length) return { name: running[0].label, time: clockOf(running[0].at - now()), more: running.length - 1 + (stopwatch ? 1 : 0), close: running[0].at - now() < 11 };
    if (stopwatch) return { name: "", time: clockOf(Math.floor(reading())), more: 0, still: !stopwatch.started };
    const next = soon();
    return next ? { name: next.label || "Reminder", time: next.when.replace(/^\S+ /, ""), more: 0 } : null;
  }

  function tick() {
    const shown = inStrip();
    button.hidden = !shown;
    if (shown) {
      button.querySelector(".clocks-name").textContent = shown.name;
      button.querySelector(".clocks-time").textContent = shown.time;
      button.querySelector(".clocks-more").textContent = shown.more > 0 ? `+${shown.more}` : "";
      button.classList.toggle("close", Boolean(shown.close));
      button.classList.toggle("still", Boolean(shown.still));
    } else {
      close();
    }
    for (const change of ticking) change();
    clearTimeout(timer);
    // Tenths only while the stopwatch runs where it can be seen.
    if (shown) timer = setTimeout(tick, !card.hidden && stopwatch?.started ? 100 : 1000 - ((now() * 1000) % 1000) + 5);
  }

  function timerRow(one) {
    const row = piece("div", "clock-row");
    const time = piece("div", "clock-time");
    const bar = piece("div", "clock-bar");
    const done = piece("i");
    bar.append(done);
    const whole = Math.max(1, one.at - one.set_at);
    ticking.push(() => {
      const left = Math.max(0, one.at - now());
      time.textContent = clockOf(left);
      done.style.transform = `scaleX(${Math.min(1, left / whole)})`;
    });
    const buttons = piece("div", "clock-buttons");
    buttons.append(
      press("+1 min", "", () => send(`/api/alarms/${one.id}`, "PATCH", { add_seconds: 60 })),
      press("Cancel", "", () => send(`/api/alarms/${one.id}`, "DELETE", {}))
    );
    row.append(piece("div", "clock-name", one.label || "Timer"), time, buttons, bar);
    return row;
  }

  function stopwatchRow() {
    const row = piece("div", "clock-row");
    const time = piece("div", "clock-time");
    ticking.push(() => (time.textContent = clockOf(reading(), true)));
    const work = (what) => () => send("/api/stopwatch", "POST", { do: what });
    const buttons = piece("div", "clock-buttons");
    if (stopwatch.started) buttons.append(press("Lap", "", work("lap")), press("Stop", "", work("stop")));
    else buttons.append(press("Go on", "", work("start")), press("Clear", "", work("reset")));
    row.append(piece("div", "clock-name", "Stopwatch"), time, buttons);
    if (stopwatch.laps.length) {
      const laps = piece("ol", "clock-laps");
      const each = stopwatch.laps.map((at, index) => at - (stopwatch.laps[index - 1] ?? 0));
      const best = Math.min(...each);
      [...each.entries()].reverse().forEach(([index, seconds]) => {
        const lap = piece("li", each.length > 1 && seconds === best ? "best" : "");
        lap.append(piece("span", "", `Lap ${index + 1}`), piece("span", "", clockOf(seconds, true)));
        laps.append(lap);
      });
      row.append(laps);
    }
    return row;
  }

  function laterRow(one) {
    const row = piece("div", "clock-row later");
    const day = new Date(one.at * 1000).toDateString() === new Date().toDateString() ? "" : `${one.when.split(" ")[0]} `;
    row.append(
      piece("div", "clock-name", one.label || (one.kind === "reminder" ? "Reminder" : "Alarm")),
      piece("div", "clock-when", `${day}${one.when.replace(/^\S+ /, "")}`),
    );
    const buttons = piece("div", "clock-buttons");
    buttons.append(press("Cancel", "", () => send(`/api/alarms/${one.id}`, "DELETE", {})));
    row.append(buttons);
    return row;
  }

  function draw() {
    ticking = [];
    if (card.hidden) return;
    const rows = timers().map(timerRow);
    if (stopwatch) rows.push(stopwatchRow());
    rows.push(...alarms.filter((one) => one.kind !== "timer" && !one.ringing).slice(0, 5).map(laterRow));
    card.replaceChildren(...rows);
  }

  function close() {
    card.hidden = true;
    ticking = [];
    button.setAttribute("aria-expanded", "false");
  }

  button.addEventListener("click", () => {
    if (!card.hidden) return close();
    card.hidden = false;
    button.setAttribute("aria-expanded", "true");
    draw();
    tick();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!card.hidden && !card.contains(event.target) && !button.contains(event.target)) close();
  });
  // A touch on a dashboard is made in its own frame, and takes the focus there.
  window.addEventListener("blur", () => card.hidden || close());

  return {
    // What the server says is set, each time anything about it changes.
    show(message) {
      ahead = message.now ? Date.now() / 1000 - message.now : 0;
      alarms = message.alarms;
      stopwatch = message.stopwatch ?? null;
      draw();
      tick();
    },
  };
})();
