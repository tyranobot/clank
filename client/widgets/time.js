"use strict";
// Clock, moon phase, countdown and timer.
{
  registerWidget("clock", {
    name: "Clock",
    description: "Time and date, sized to fill the widget.",
    size: [6, 4],
    settings: [
      { key: "hours", label: "Hour format", type: "select", default: "auto", options: [["auto", "Automatic"], ["12", "12-hour"], ["24", "24-hour"]] },
      { key: "seconds", label: "Show seconds", type: "toggle", default: false },
      { key: "date", label: "Show date", type: "toggle", default: true },
    ],
    styles: `
      .clock-time { font-size: min(52cqh, 21cqw); font-weight: 200; line-height: 1; letter-spacing: -0.03em; white-space: nowrap; background: linear-gradient(180deg, var(--text) 30%, color-mix(in srgb, var(--accent) 55%, var(--text))); -webkit-background-clip: text; background-clip: text; color: transparent; }
      .clock-period { -webkit-text-fill-color: var(--muted); }
      .clock-period { margin-left: 0.15em; color: var(--muted); font-size: 0.22em; font-weight: 400; letter-spacing: 0.04em; }
      .clock-date { margin-top: 5cqh; color: var(--accent); font-size: min(11cqh, 5cqw); }
    `,
    render({ body, settings, every }) {
      const options = { hour: "numeric", minute: "2-digit" };
      if (settings.seconds) options.second = "2-digit";
      if (settings.hours !== "auto") options.hour12 = settings.hours === "12";
      const timeFormat = new Intl.DateTimeFormat([], options);
      const dateFormat = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });
      const wrap = element("div", "center");
      const time = element("div", "clock-time");
      const digits = element("span");
      const period = element("span", "clock-period");
      const date = element("div", "clock-date");
      time.append(digits, period);
      wrap.append(time);
      if (settings.date) wrap.append(date);
      body.append(wrap);
      every(1000, () => {
        const now = new Date();
        const parts = timeFormat.formatToParts(now);
        digits.textContent = parts.filter((part) => part.type !== "dayPeriod").map((part) => part.value).join("").trim();
        period.textContent = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
        date.textContent = dateFormat.format(now);
      });
    },
  });

  const MOON = [
    "New moon", "Waxing crescent", "First quarter", "Waxing gibbous",
    "Full moon", "Waning gibbous", "Last quarter", "Waning crescent",
  ];

  // Path for the sunlit part of the moon's disc at `phase` (0 new, 0.5 full),
  // as seen from the northern hemisphere: lit on the right while waxing.
  function litPath(phase, radius, centre) {
    const waxing = phase < 0.5;
    const bulge = Math.cos(2 * Math.PI * phase); // 1 at new, 0 at the quarters, -1 at full
    const gibbous = bulge < 0;
    const top = `${centre} ${centre - radius}`;
    const bottom = `${centre} ${centre + radius}`;
    const limb = `A ${radius} ${radius} 0 0 ${waxing ? 1 : 0} ${bottom}`;
    const terminator = `A ${Math.abs(bulge) * radius} ${radius} 0 0 ${waxing === gibbous ? 1 : 0} ${top}`;
    return `M ${top} ${limb} ${terminator} Z`;
  }
  const SYNODIC_DAYS = 29.530588853;
  const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);

  registerWidget("moon", {
    accent: "var(--mauve)",
    name: "Moon",
    description: "Tonight's moon phase and days until the next full moon.",
    size: [2, 2],
    styles: `
      .moon-disc { width: min(48cqh, 44cqw); height: min(48cqh, 44cqw); margin-bottom: 5cqh; }
      .moon-disc circle { fill: var(--line); stroke: var(--overlay); stroke-width: 1; }
      .moon-disc path { fill: var(--rosewater); }
      .moon-name { font-size: 0.95rem; font-weight: 500; }
    `,
    render({ body, every }) {
      const svgSpace = "http://www.w3.org/2000/svg";
      const disc = document.createElementNS(svgSpace, "svg");
      disc.setAttribute("viewBox", "0 0 100 100");
      disc.setAttribute("class", "moon-disc");
      const shadow = document.createElementNS(svgSpace, "circle");
      for (const [name, value] of [["cx", 50], ["cy", 50], ["r", 46]]) shadow.setAttribute(name, value);
      const lit = document.createElementNS(svgSpace, "path");
      disc.append(shadow, lit);
      const name = element("div", "moon-name");
      const detail = element("div", "aside");
      const wrap = element("div", "center");
      wrap.append(disc, name, detail);
      body.append(wrap);
      every(3600000, () => {
        const age = ((((Date.now() - KNOWN_NEW_MOON) / 86400000) % SYNODIC_DAYS) + SYNODIC_DAYS) % SYNODIC_DAYS;
        const phase = MOON[Math.round((age / SYNODIC_DAYS) * 8) % 8];
        const toFull = (SYNODIC_DAYS / 2 - age + SYNODIC_DAYS) % SYNODIC_DAYS;
        lit.setAttribute("d", litPath(age / SYNODIC_DAYS, 46, 50));
        name.textContent = phase;
        detail.textContent = toFull < 1 ? "Full tonight" : `Full in ${Math.round(toFull)} days`;
      });
    },
  });

  registerWidget("countdown", {
    accent: "var(--blue)",
    name: "Countdown",
    description: "Days, hours and minutes until a date you pick.",
    size: [4, 2],
    settings: [
      { key: "label", label: "Counting down to", type: "text", default: "New Year" },
      { key: "target", label: "Date and time", type: "datetime", default: `${new Date().getFullYear() + 1}-01-01T00:00` },
    ],
    styles: `
      .countdown-big { font-size: min(42cqh, 16cqw); font-weight: 200; line-height: 1; white-space: nowrap; }
      .countdown-label { margin-top: 6cqh; color: var(--accent); font-size: max(0.8rem, min(14cqh, 6cqw)); }
    `,
    render({ body, settings, every }) {
      const big = element("div", "countdown-big");
      const label = element("div", "countdown-label");
      const wrap = element("div", "center");
      wrap.append(big, label);
      body.append(wrap);
      const target = new Date(settings.target);
      every(1000, () => {
        const passed = !(target > Date.now());
        big.textContent = passed ? "Now" : countdown(target);
        label.textContent = passed ? `${settings.label} is here` : `until ${settings.label}`;
      });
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
    `,
    render({ body, settings, every, save }) {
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
      function draw() {
        const left = secondsLeft();
        const done = Boolean(settings.endsAt) && left <= 0;
        face.textContent = done ? "Time!" : clockText(left);
        face.classList.toggle("done", done);
        toggle.textContent = done ? "Dismiss" : settings.endsAt ? "Pause" : "Start";
      }
      buttons.append(toggle, addMinute, reset);
      wrap.append(face, buttons);
      body.append(wrap);
      every(250, draw);
    },
  });
}
