"use strict";
// Radio: a shortwave receiver's front panel. The sound and the waterfall come
// from a real receiver somebody has put on the internet (a public KiwiSDR),
// by way of this display's own server (desk_display/radio.py); what is here
// is the dial, the mode, the bands, the signal meter and the speaker. It only
// listens: nothing here can transmit.
//
// There is one radio to a page, kept outside any one drawing of it, so that
// it goes on playing while its widget is filled to the screen and put back,
// and while other dashboards are looked at. `radio-receivers` shows the
// receivers on a map and `radio-spots` the amateur stations on the air now;
// tapping one in either tunes the radio. `radio-stations` plays broadcasts
// the person has named in the config (a weather radio station, a fire
// department's channel): sound of another kind, through the same speaker and
// the same volume, one thing at a time.
{
  const TOP = 30000;
  const MAX_ZOOM = 12;
  const STEPS = 1024;
  const MODES = [["am", "AM"], ["usb", "USB"], ["lsb", "LSB"], ["cw", "CW"], ["nbfm", "FM"]];
  // The slice each mode passes, in kHz either side of the dial: drawn on the waterfall.
  const PASSES = { am: [-4.9, 4.9], usb: [0.3, 2.7], lsb: [-2.7, -0.3], cw: [-0.2, 0.2], nbfm: [-6, 6] };
  // Morse is heard as a tone, half a kilohertz from where the receiver is
  // set: the dial shows the station, and the receiver is set just below it.
  const CW_TONE = 0.5;
  const TUNE_STEPS = [[0.1, "100 Hz"], [1, "1 kHz"], [5, "5 kHz"], [10, "10 kHz"]];
  // Places on the dial: [name, kind, from, to, where to land, mode].
  const BANDS = [
    ["160 m", "ham", 1800, 2000, 1900, "lsb"],
    ["80 m", "ham", 3500, 4000, 3800, "lsb"],
    ["40 m", "ham", 7000, 7300, 7200, "lsb"],
    ["30 m", "ham", 10100, 10150, 10120, "cw"],
    ["20 m", "ham", 14000, 14350, 14250, "usb"],
    ["17 m", "ham", 18068, 18168, 18130, "usb"],
    ["15 m", "ham", 21000, 21450, 21300, "usb"],
    ["12 m", "ham", 24890, 24990, 24950, "usb"],
    ["10 m", "ham", 28000, 29700, 28400, "usb"],
    ["AM radio", "broadcast", 530, 1700, 1000, "am"],
    ["49 m", "broadcast", 5900, 6200, 6000, "am"],
    ["31 m", "broadcast", 9400, 9900, 9600, "am"],
    ["25 m", "broadcast", 11600, 12100, 11800, "am"],
    ["19 m", "broadcast", 15100, 15800, 15300, "am"],
    ["Time 5 MHz", "time", 4990, 5010, 5000, "am"],
    ["Time 10 MHz", "time", 9990, 10010, 10000, "am"],
    ["Time 15 MHz", "time", 14990, 15010, 15000, "am"],
    ["CB", "other", 26965, 27405, 27185, "am"],
  ];
  const KINDS = { ham: "amateur band", broadcast: "broadcast band", time: "time signal", other: "band" };
  const LINE = 2;
  const FALL_HEIGHT = 240;
  const BEHIND = 0.12;
  const TOO_FAR_BEHIND = 1.2;
  const QUIET_SHARE = 0.06;
  // Receivers tried one after another when the one chosen does not answer.
  const AUTO_TRIES = 4;
  const kilohertz = new Intl.NumberFormat([], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const plain = new Intl.NumberFormat([], { maximumFractionDigits: 1 });

  // The one radio: where the dial is, the line to the server, the speaker.
  const set = {
    started: false,
    receivers: [],
    receiver: null,
    freq: 10000,
    mode: "am",
    zoom: 8,
    step: 1,
    volume: 0.7,
    state: "off",
    message: "",
    strength: null,
    rate: 12000,
    socket: null,
    audio: null,
    gain: null,
    nextAt: 0,
    quiet: false,
    panels: new Set(),
    others: new Set(),
    sendTimer: null,
    lastTune: null,
    lastThrough: null,
    keep: null,
    tried: new Set(),
  };
  // A broadcast playing in place of the receiver: which, and how it stands
  // ("off", "starting", "playing" or "failed").
  const station = { audio: null, on: null, state: "off", message: "" };
  const stationOn = () => station.state === "starting" || station.state === "playing";

  function stationPlayer() {
    if (station.audio) return station.audio;
    const audio = new Audio();
    audio.preload = "none";
    const stands = (state, message = "") => {
      if (!station.on) return;
      station.state = state;
      station.message = message;
      update("all");
    };
    audio.addEventListener("playing", () => stands("playing"));
    audio.addEventListener("waiting", () => stationOn() && stands("starting"));
    audio.addEventListener("ended", () => stands("failed", "That station has stopped sending."));
    audio.addEventListener("error", () => stationOn() && stands("failed", "That station is not playing just now."));
    station.audio = audio;
    return audio;
  }

  function stationStop() {
    if (station.audio) {
      station.audio.pause();
      station.audio.removeAttribute("src");
      station.audio.load();
    }
    station.on = null;
    station.state = "off";
    station.message = "";
    update("all");
  }

  // Play a station named in the config; the server fetches its sound.
  function stationPlay(source, one) {
    if (playing()) stop();
    const audio = stationPlayer();
    station.on = { ...one, source };
    station.state = "starting";
    station.message = "";
    // A fresh address each time, so that an old, stalled stream is not picked up again.
    audio.src = `/api/broadcast/${encodeURIComponent(source)}/${encodeURIComponent(one.id)}?at=${Date.now()}`;
    loudness();
    audio.play().catch((error) => {
      if (station.on?.id !== one.id || error.name === "AbortError") return;
      station.state = "failed";
      // A browser may refuse to start sound nobody tapped for, or not know the kind of sound.
      station.message = { NotAllowedError: "This browser would not start the sound. Tap play again.", NotSupportedError: "This browser cannot play that station's kind of sound." }[error.name] ?? "That station could not be played.";
      update("all");
    });
    update("all");
  }

  // The waterfall, kept as one picture that every drawing of the radio shows.
  const fall = { canvas: null, ctx: null, zoom: null, left: null, floor: null, colors: null };

  const span = (zoom) => TOP / 2 ** zoom;
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  const playing = () => set.state === "playing" || set.state === "connecting";

  function bandAt(freq) {
    return BANDS.find(([, , from, to]) => freq >= from && freq <= to);
  }

  // The left edge of the waterfall for where the dial is: centered on it,
  // but never off either end of what a receiver covers.
  function leftFor(freq, zoom) {
    const half = span(zoom) / 2;
    return clamp(freq, half, TOP - half) - half;
  }

  function rgbOf(text) {
    const value = text.trim();
    if (value.startsWith("#")) return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16));
    return (value.match(/\d+(\.\d+)?/g) ?? [0, 0, 0]).slice(0, 3).map(Number);
  }

  // The waterfall's colors, quiet to loud, out of the flavor's own palette.
  function colorsNow() {
    const style = getComputedStyle(document.body);
    // On a dark look it climbs from the darkest colour through the bright
    // ones to the text's; on a light one those colours are dark inks, and it
    // runs from the bare surface down to the ink instead.
    const light = getComputedStyle(document.documentElement).colorScheme === "light";
    const names = light ? ["--surface0", "--surface1", "--surface2", "--overlay0", "--subtext0", "--text"] : ["--crust", "--surface0", "--blue", "--mauve", "--peach", "--yellow", "--text"];
    const stops = names.map((name) => rgbOf(style.getPropertyValue(name)));
    const colors = new Uint8ClampedArray(256 * 3);
    for (let at = 0; at < 256; at += 1) {
      const along = (at / 255) * (stops.length - 1);
      const from = stops[Math.floor(along)];
      const to = stops[Math.min(Math.floor(along) + 1, stops.length - 1)];
      for (let part = 0; part < 3; part += 1) colors[at * 3 + part] = from[part] + (to[part] - from[part]) * (along % 1);
    }
    fall.colors = colors;
    fall.ground = `rgb(${stops[0].join(",")})`;
  }

  function fallCanvas() {
    if (!fall.canvas) {
      fall.canvas = document.createElement("canvas");
      fall.canvas.className = "radio-fall";
      fall.canvas.width = STEPS;
      fall.canvas.height = FALL_HEIGHT;
      fall.ctx = fall.canvas.getContext("2d", { willReadFrequently: false });
    }
    return fall.canvas;
  }

  // One more line of waterfall at the top, the rest moved down; and moved
  // sideways first if the dial has moved since the line before.
  function drawLine(zoom, left, levels) {
    const canvas = fallCanvas();
    const ctx = fall.ctx;
    if (!fall.colors) colorsNow();
    ctx.fillStyle = fall.ground;
    if (fall.zoom !== zoom || fall.left === null) {
      ctx.fillRect(0, 0, STEPS, FALL_HEIGHT);
    } else if (fall.left !== left) {
      const across = Math.round(((fall.left - left) / span(zoom)) * STEPS);
      ctx.drawImage(canvas, across, 0);
      if (across > 0) ctx.fillRect(0, 0, Math.min(across, STEPS), FALL_HEIGHT);
      else ctx.fillRect(STEPS + across, 0, -across, FALL_HEIGHT);
    }
    const moved = fall.zoom !== zoom || fall.left !== left;
    fall.zoom = zoom;
    fall.left = left;
    // The noise between stations is the dark end of the scale: found afresh
    // as it changes from band to band and hour to hour.
    const some = [];
    for (let at = 0; at < STEPS; at += 8) some.push(levels[at]);
    some.sort((a, b) => a - b);
    const noise = some[Math.floor(some.length / 4)];
    fall.floor = fall.floor === null || moved ? noise : fall.floor * 0.9 + noise * 0.1;
    ctx.drawImage(canvas, 0, LINE);
    const image = ctx.createImageData(STEPS, 1);
    for (let at = 0; at < STEPS; at += 1) {
      const shade = clamp(Math.round(((levels[at] - fall.floor + 4) / 60) * 255), 0, 255) * 3;
      image.data[at * 4] = fall.colors[shade];
      image.data[at * 4 + 1] = fall.colors[shade + 1];
      image.data[at * 4 + 2] = fall.colors[shade + 2];
      image.data[at * 4 + 3] = 255;
    }
    for (let row = 0; row < LINE; row += 1) ctx.putImageData(image, 0, row);
    if (moved) update("scale");
  }

  function speaker() {
    if (!set.audio) {
      const Context = window.AudioContext || window.webkitAudioContext;
      set.audio = new Context();
      set.gain = set.audio.createGain();
      set.gain.connect(set.audio.destination);
    }
    if (set.audio.state === "suspended") set.audio.resume().catch(() => {});
    loudness();
    return set.audio;
  }

  // As loud as the person set it, and nearly silent while Clank is being
  // spoken to or is speaking, so that he can hear and be heard.
  function loudness() {
    const level = set.volume * set.volume * (set.quiet ? QUIET_SHARE : 1);
    if (station.audio) station.audio.volume = clamp(level, 0, 1);
    if (set.gain) set.gain.gain.setTargetAtTime(level, set.audio.currentTime, 0.08);
  }

  // Sound as it arrives, queued to play one piece straight after another.
  function play(samples) {
    if (!set.audio || set.audio.state !== "running") return;
    const buffer = set.audio.createBuffer(1, samples.length, set.rate);
    const channel = buffer.getChannelData(0);
    for (let at = 0; at < samples.length; at += 1) channel[at] = samples[at] / 32768;
    const now = set.audio.currentTime;
    // Fallen behind (the display was busy) or run dry: start again close to now.
    if (set.nextAt < now + 0.02 || set.nextAt > now + TOO_FAR_BEHIND) set.nextAt = now + BEHIND;
    const source = set.audio.createBufferSource();
    source.buffer = buffer;
    source.connect(set.gain);
    source.start(set.nextAt);
    set.nextAt += buffer.duration;
  }

  let strengthAt = 0;
  function heard(data) {
    const view = new DataView(data);
    if (view.getUint8(0) === 1) {
      set.strength = view.getUint16(1, true) * 0.1 - 127;
      play(new Int16Array(data.slice(3)));
      if (Date.now() - strengthAt > 200) {
        strengthAt = Date.now();
        update("meter");
      }
    } else if (view.getUint8(0) === 2) {
      const levels = new Uint8Array(data, 6, STEPS);
      drawLine(view.getUint8(1), view.getFloat32(2, true), levels);
    }
  }

  function told(message) {
    if (message.type !== "state") return;
    set.state = message.state === "stopped" ? "off" : message.state;
    set.message = message.message || "";
    if (message.rate) set.rate = message.rate;
    if (message.state === "playing" && set.receiver) {
      set.tried.clear();
      set.heard = true;
    }
    if (message.state === "failed" && set.receiver) {
      set.tried.add(set.receiver.id);
      // A receiver that never answered is not worth a tap to get past:
      // the next few are tried for the person.
      const next = candidates()[0];
      if (!set.heard && next && set.tried.size <= AUTO_TRIES) {
        set.receiver = next;
        fall.left = null;
        listen(true);
        return;
      }
    }
    update("all");
  }

  function line() {
    if (set.socket && set.socket.readyState <= 1) return set.socket;
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/radio`);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") told(JSON.parse(event.data));
      else heard(event.data);
    });
    socket.addEventListener("close", () => {
      if (set.socket !== socket) return;
      set.socket = null;
      if (playing()) {
        set.state = "failed";
        set.message = "The line to this display's server dropped.";
        update("all");
      }
    });
    set.socket = socket;
    return socket;
  }

  function say(message) {
    const socket = line();
    const text = JSON.stringify(message);
    if (socket.readyState === 1) socket.send(text);
    else socket.addEventListener("open", () => socket.send(text), { once: true });
  }

  // Tell the receiver where the dial is. Turning the dial asks often, so
  // what is sent is the latest of a short while.
  function tune(now = false) {
    if (!set.receiver) return;
    const send = () => {
      set.sendTimer = null;
      const freq = set.mode === "cw" ? set.freq - CW_TONE : set.freq;
      say({ type: "tune", receiver: set.receiver.id, freq, mode: set.mode, zoom: set.zoom });
    };
    clearTimeout(set.sendTimer);
    if (now) send();
    else set.sendTimer = setTimeout(send, 90);
  }

  function listen(again = false) {
    if (!set.receiver) return;
    // One thing at a time through the speaker.
    if (station.on) stationStop();
    speaker();
    // Whether this receiver has been heard since Listen was pressed.
    if (!again) {
      set.heard = false;
      set.tried.clear();
    }
    set.state = "connecting";
    set.message = "";
    set.nextAt = 0;
    tune(true);
    update("all");
  }

  function stop() {
    clearTimeout(set.sendTimer);
    if (set.socket) say({ type: "stop" });
    set.state = "off";
    set.message = "";
    set.strength = null;
    remember();
    update("all");
  }

  // Keep where the radio is for next time.
  function remember() {
    set.keep?.({ receiver: set.receiver?.id ?? "", freq: set.freq, mode: set.mode, zoom: set.zoom, volume: Math.round(set.volume * 100) });
  }

  function moveTo(freq, { mode, zoom } = {}) {
    set.freq = clamp(Math.round(freq * 100) / 100, 10, TOP - 10);
    if (mode) set.mode = mode;
    if (zoom !== undefined) set.zoom = clamp(zoom, 0, MAX_ZOOM);
    if (playing()) tune();
    update("dial");
  }

  function toBand([, , from, to, home, mode]) {
    // Wide enough to see the whole band, and its neighbors a little.
    const zoom = clamp(Math.floor(Math.log2(TOP / Math.max((to - from) * 1.3, 40))), 0, 9);
    moveTo(home, { mode, zoom });
    update("all");
  }

  function through(receiver) {
    if (!receiver || receiver.id === set.receiver?.id) return;
    set.receiver = receiver;
    fall.left = null;
    if (playing()) listen();
    remember();
    update("all");
  }

  // The receivers worth trying first: room for another listener, and the
  // ones that hear best ahead of the rest.
  function candidates() {
    const roomy = set.receivers.filter((one) => one.room - one.listeners >= 2 && !set.tried.has(one.id));
    const good = roomy.filter((one) => one.quality >= 18);
    return [...(good.length ? good : roomy)].sort((a, b) => (a.miles ?? 0) - (b.miles ?? 0));
  }

  // Bring every drawing of the radio up to date: "all" of it, the "dial"
  // (frequency, band, scale), the "scale" alone, or the "meter" alone.
  function update(what) {
    for (const panel of [...set.panels]) {
      if (!panel.node.isConnected) set.panels.delete(panel);
      else panel.update(what);
    }
    // The map and the list beside the radio mark what it is on.
    if (what !== "all") return;
    for (const other of [...set.others]) {
      if (!other.node.isConnected) set.others.delete(other);
      else other.redraw();
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.data?.type !== "voice-state") return;
    set.quiet = event.data.state !== "idle";
    loudness();
  });

  // S units: S9 is -73 dBm and each unit below it 6 dB; above, dB over S9.
  function strengthWords(level) {
    if (level === null) return "";
    const over = level + 73;
    const units = over >= 0 ? `S9${over >= 5 ? ` +${Math.round(over / 10) * 10}` : ""}` : `S${clamp(Math.round(9 + over / 6), 1, 9)}`;
    return `${units} · ${Math.round(level)} dBm`;
  }

  // How far along the meter a level is: S1 at the left, S9 +40 dB at the right.
  const METER_FROM = -121;
  const METER_TO = -33;
  const along = (level) => clamp((level - METER_FROM) / (METER_TO - METER_FROM), 0, 1);

  // Marks along the top of the waterfall, at round frequencies.
  function drawScale(scale, pass) {
    const zoom = fall.zoom ?? set.zoom;
    const left = fall.left ?? leftFor(set.freq, zoom);
    const wide = span(zoom);
    const every = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((size) => wide / size <= 7) ?? 5000;
    const marks = [];
    for (let at = Math.ceil(left / every) * every; at <= left + wide; at += every) {
      // The unit is written at the left end, so a mark there gives way to it.
      if ((at - left) / wide < 0.07) continue;
      const mark = element("span", "radio-mark", plain.format(at));
      mark.style.left = `${((at - left) / wide) * 100}%`;
      marks.push(mark);
    }
    scale.replaceChildren(element("span", "radio-unit", "kHz"), ...marks);
    const [low, high] = PASSES[set.mode];
    pass.style.left = `${((set.freq + low - left) / wide) * 100}%`;
    pass.style.width = `${Math.max(((high - low) / wide) * 100, 0.4)}%`;
    pass.hidden = set.freq + high < left || set.freq + low > left + wide;
  }

  // A receiver in a few words: its owner's name for it, and how far off.
  function whereOf(one) {
    return one.miles === undefined ? `${one.name}, ${one.place}` : `${one.name} · ${one.miles.toLocaleString()} mi`;
  }

  // Listen through this receiver from now on.
  function switchTo(one, toast) {
    through(one);
    listen();
    toast?.(`Listening through ${one.name}`);
  }

  // A receiver as a row: its name and place, and how far, how full and how
  // well it hears.
  function receiverRow(one, onTap) {
    const main = element("span", "radio-spot-main");
    main.append(element("span", "radio-spot-call", one.name), element("span", "radio-spot-park", one.place));
    const aside = element("span", "radio-spot-aside");
    const full = one.listeners >= one.room;
    aside.append(
      element("span", "", one.miles !== undefined ? `${one.miles.toLocaleString()} mi` : `${one.quality} dB`),
      element("span", "", full ? "Full" : `${one.listeners} of ${one.room} · ${one.quality} dB`),
    );
    const row = listRow({ figure: icon(one.id === set.receiver?.id ? "radio" : "antenna"), main, aside, onTap, clamp: false });
    row.classList.add("radio-spot");
    if (one.id === set.receiver?.id) row.classList.add("picked");
    if (full) row.classList.add("radio-full");
    return row;
  }

  // What the radio is doing, for a page that has taken the radio's place on
  // the screen, with the button that stops or starts it.
  function radioLine() {
    const line = element("div", "radio-line");
    const words = element("span", "radio-note grow");
    const button = key("", () => (stationOn() ? stationStop() : playing() ? stop() : listen()));
    const say = () => {
      const state = { playing: "playing", connecting: "finding the receiver", failed: set.message || "stopped", off: "stopped" }[set.state];
      words.textContent = stationOn()
        ? `Playing ${station.on.name}`
        : `The radio is on ${kilohertz.format(set.freq)} kHz ${MODES.find(([mode]) => mode === set.mode)[1]}: ${state}${set.state === "playing" && set.receiver ? `, through ${set.receiver.name}` : ""}`;
      button.textContent = playing() || stationOn() ? "Stop" : "Listen";
    };
    say();
    line.append(words, button);
    line.say = say;
    return line;
  }

  // A button that works where it is, in a tile as well as filling the screen.
  function key(label, onTap, className = "button") {
    const button = actionButton(label, onTap, className);
    button.dataset.direct = "";
    return button;
  }

  function keys(options, current, onPick) {
    const row = choice(options, current(), (value) => onPick(value));
    row.dataset.noswipe = "";
    for (const button of row.children) button.dataset.direct = "";
    row.refresh = () => [...row.children].forEach((button, at) => button.setAttribute("aria-pressed", String(options[at][0] === current())));
    return row;
  }

  // The front panel. Built once for each drawing and then kept up to date
  // in place, so that a finger on the dial is never pulled off it.
  function panel(context) {
    const { maximized, toast } = context;
    const node = element("div", `radio${maximized ? " full" : ""}`);

    const readout = element("div", "radio-readout");
    const figure = element("span", "radio-freq");
    const band = element("div", "radio-band");
    readout.append(figure, element("small", "", "kHz"));
    const status = element("div", "radio-status");
    const power = key("Listen", () => (stationOn() ? stationStop() : playing() ? stop() : listen()), "button primary");
    const top = element("div", "radio-top");
    const said = element("div", "radio-said");
    said.append(readout, band);
    top.append(said, power);

    const meter = element("div", "radio-meter");
    const fill = element("span", "radio-meter-fill");
    const marks = element("div", "radio-meter-marks");
    for (const [label, level] of [["S1", -121], ["3", -109], ["5", -97], ["7", -85], ["9", -73], ["+20", -53], ["+40", -33]]) {
      const mark = element("span", "", label);
      mark.style.left = `${along(level) * 100}%`;
      marks.append(mark);
    }
    meter.append(fill);
    const strength = element("div", "radio-strength");
    const signal = element("div", "radio-signal");
    const bars = element("div", "radio-bars");
    bars.append(meter, marks);
    signal.append(bars, strength);

    const view = element("div", "radio-view");
    view.dataset.noswipe = "";
    view.dataset.direct = "";
    const scale = element("div", "radio-scale");
    const pass = element("span", "radio-pass");
    const picture = element("div", "radio-picture");
    picture.append(fallCanvas(), pass);
    view.append(scale, picture);
    // A tap on the waterfall goes to what was tapped.
    picture.addEventListener("click", (event) => {
      const box = picture.getBoundingClientRect();
      const zoom = fall.zoom ?? set.zoom;
      const at = (fall.left ?? leftFor(set.freq, zoom)) + ((event.clientX - box.left) / box.width) * span(zoom);
      const to = set.mode === "am" ? 5 : set.step;
      moveTo(Math.round(at / to) * to);
    });

    // The dial: dragged sideways, it tunes.
    const dial = element("div", "radio-dial");
    dial.dataset.noswipe = "";
    dial.dataset.direct = "";
    dial.setAttribute("role", "slider");
    dial.setAttribute("aria-label", "Tuning");
    let held = null;
    dial.addEventListener("pointerdown", (event) => {
      held = { x: event.clientX, freq: set.freq };
      dial.setPointerCapture(event.pointerId);
    });
    dial.addEventListener("pointermove", (event) => {
      if (!held) return;
      // A finger's width is one step of the dial.
      const steps = Math.round((held.x - event.clientX) / 12);
      moveTo(held.freq + steps * set.step);
    });
    for (const end of ["pointerup", "pointercancel"]) dial.addEventListener(end, () => (held = null));

    const down = key("", () => moveTo(set.freq - set.step), "icon-button");
    down.append(icon("chevron-left"));
    down.setAttribute("aria-label", "Down a step");
    const up = key("", () => moveTo(set.freq + set.step), "icon-button");
    up.append(icon("chevron-right"));
    up.setAttribute("aria-label", "Up a step");
    const turning = element("div", "radio-turning");
    turning.append(down, dial, up);

    const modes = keys(MODES, () => set.mode, (value) => {
      set.mode = value;
      if (playing()) tune(true);
      update("all");
    });
    const sizes = keys(TUNE_STEPS, () => set.step, (value) => {
      set.step = value;
      update("all");
    });
    const wider = key("", () => moveTo(set.freq, { zoom: set.zoom - 1 }), "icon-button");
    wider.append(icon("zoom-out"));
    wider.setAttribute("aria-label", "Show more of the band");
    const closer = key("", () => moveTo(set.freq, { zoom: set.zoom + 1 }), "icon-button");
    closer.append(icon("zoom-in"));
    closer.setAttribute("aria-label", "Show less of the band");
    const shows = element("span", "radio-shows");
    const looking = element("div", "radio-looking");
    looking.append(wider, shows, closer);
    const knobs = element("div", "radio-knobs");
    knobs.append(modes, sizes, looking);

    const places = element("div", "radio-places");
    places.dataset.noswipe = "";
    for (const place of BANDS) {
      const button = key(place[0], () => toBand(place), "choice-option");
      button.dataset.kind = place[1];
      places.append(button);
    }

    const loud = element("input", "radio-volume");
    loud.type = "range";
    loud.min = "0";
    loud.max = "100";
    loud.setAttribute("aria-label", "Volume");
    loud.dataset.noswipe = "";
    loud.addEventListener("input", () => {
      set.volume = Number(loud.value) / 100;
      loudness();
    });
    const quieter = icon("volume-1");
    const louder = icon("volume-2");
    const sound = element("div", "radio-sound");
    sound.append(quieter, loud, louder);

    const where = element("div", "radio-where");
    const bottom = element("div", "radio-bottom");
    bottom.append(where, sound);
    const another = key("Try another receiver", () => {
      const next = candidates()[0];
      if (!next) return toast("No other receiver has room just now");
      set.receiver = next;
      fall.left = null;
      listen(true);
    });
    const choose = key("Choose a receiver", () => choosing(context));

    node.append(top, status, signal, view, turning, knobs, places, bottom);
    if (maximized) bottom.append(choose);

    const update = (what) => {
      if (what === "meter" || what === "all") {
        fill.style.width = `${set.strength === null ? 0 : along(set.strength) * 100}%`;
        strength.textContent = playing() ? strengthWords(set.strength) : "";
      }
      if (what === "meter") return;
      if (what === "scale") return drawScale(scale, pass);
      figure.textContent = kilohertz.format(set.freq);
      const here = bandAt(set.freq);
      band.textContent = here ? `${here[0].replace("Time ", "")} ${KINDS[here[1]]}` : "Between bands";
      shows.textContent = `${plain.format(span(set.zoom))} kHz wide`;
      wider.disabled = set.zoom <= 0;
      closer.disabled = set.zoom >= MAX_ZOOM;
      drawScale(scale, pass);
      if (what === "dial") return;
      power.textContent = playing() || stationOn() ? "Stop" : "Listen";
      power.disabled = !set.receiver && !stationOn();
      node.dataset.state = set.state;
      const words = { connecting: set.tried.size ? "That one did not answer. Trying another receiver" : "Finding the receiver", failed: set.message || "The radio stopped", off: set.message };
      const broadcast = { starting: `Finding ${station.on?.name}`, playing: `Playing ${station.on?.name}, not the receiver`, failed: station.message }[station.state];
      status.textContent = broadcast ?? words[set.state] ?? "";
      status.hidden = !status.textContent;
      another.remove();
      if (set.state === "failed") status.after(another);
      modes.refresh();
      sizes.refresh();
      loud.value = String(Math.round(set.volume * 100));
      for (const button of places.children) button.setAttribute("aria-pressed", String(Boolean(here) && button.textContent === here[0]));
      where.textContent = set.receiver ? `Heard through ${whereOf(set.receiver)}` : "No receiver yet";
    };
    const made = { node, update };
    update("all");
    return made;
  }

  // The page for choosing a receiver: the nearest first when the list says
  // how far each is, else the ones that hear best.
  function choosing(context) {
    const { detail } = context;
    detail("Choose a receiver", (content, close) => {
      const far = set.receivers.some((one) => one.miles !== undefined);
      let order = far ? "near" : "best";
      const list = element("div", "radio-list");
      const row = element("div", "");
      const draw = () => {
        const sorted = [...set.receivers].sort((a, b) => (order === "near" ? (a.miles ?? Infinity) - (b.miles ?? Infinity) : b.quality - a.quality));
        list.replaceChildren(
          ...sorted.slice(0, 60).map((one) =>
            receiverRow(one, () => {
              switchTo(one, context.toast);
              close();
            })
          )
        );
        row.replaceChildren(choice(far ? [["near", "Nearest"], ["best", "Hears best"]] : [["best", "Hears best"]], order, (value) => {
          order = value;
          draw();
        }));
      };
      draw();
      content.append(row, element("div", "radio-note", "Each is somebody's own receiver, shared with a few listeners at a time. The dB figure is how far its signals stand above its noise."), list);
    });
  }

  // The receiver to begin with: the nearest that hears well and has room,
  // or where the list gives no distances, simply the one that hears best.
  function firstReceiver() {
    return candidates()[0] ?? set.receivers[0] ?? null;
  }

  registerWidget("radio", {
    name: "Radio",
    description: "A shortwave receiver you tune: a dial, bands and modes, a signal meter and a waterfall, with the sound of a real receiver somewhere in the world. It only listens.",
    accent: "var(--peach)",
    title: "Radio",
    size: [8, 8],
    settings: [
      { key: "source", label: "Receivers from", type: "source", kind: "radio_receivers" },
      { key: "receiver", type: "hidden", default: "" },
      { key: "freq", type: "hidden", default: 10000 },
      { key: "mode", type: "hidden", default: "am" },
      { key: "zoom", type: "hidden", default: 9 },
      { key: "volume", type: "hidden", default: 70 },
    ],
    styles: `
      .radio { display: flex; flex-direction: column; gap: 0.55rem; width: 100%; height: 100%; min-height: 0; }
      .radio > * { flex: none; min-width: 0; }
      .radio-top { display: flex; align-items: center; gap: 1rem; }
      .radio-said { flex: 1 1 0; min-width: 0; }
      .radio-readout { display: flex; align-items: baseline; gap: 0.5rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .radio-freq { font-size: min(13cqh, 9cqw); font-weight: 300; line-height: 1.12; }
      .radio-readout small { color: var(--muted); font-size: 1rem; }
      .radio-band, .radio-where, .radio-strength, .radio-shows, .radio-note { color: var(--muted); font-size: 0.95rem; }
      .radio-band, .radio-where { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .radio[data-state="playing"] .radio-freq { color: var(--accent); }
      .radio-status { color: var(--peach); font-size: 0.95rem; }
      .radio[data-state="connecting"] .radio-status { color: var(--muted); }
      .radio-signal { display: flex; align-items: flex-start; gap: 0.9rem; }
      .radio-bars { flex: 1 1 0; min-width: 0; }
      .radio-meter { height: 0.55rem; border-radius: 999px; background: var(--line); overflow: hidden; }
      .radio-status + .button { align-self: flex-start; }
      .radio-meter-fill { display: block; height: 100%; width: 0; border-radius: 999px; background: linear-gradient(90deg, var(--green) 0 55%, var(--yellow) 70%, var(--red)); background-size: 100cqw 100%; transition: width 0.2s linear; }
      .radio-meter-marks { position: relative; height: 1.3rem; color: var(--muted); font-size: max(0.8rem, 12px); }
      .radio-meter-marks span { position: absolute; top: 0.15rem; transform: translateX(-50%); }
      .radio-meter-marks span:first-child { transform: none; }
      .radio-meter-marks span:last-child { transform: translateX(-100%); }
      .radio-strength { flex: none; min-width: 8.5em; text-align: right; font-variant-numeric: tabular-nums; }
      .radio-view { flex: 1 1 0; display: flex; flex-direction: column; min-height: 5rem; touch-action: none; }
      .radio-scale { position: relative; flex: none; height: 1.5rem; color: var(--muted); font-size: max(0.8rem, 12px); font-variant-numeric: tabular-nums; overflow: hidden; }
      .radio-mark { position: absolute; bottom: 0.1rem; transform: translateX(-50%); padding-bottom: 0.3rem; }
      .radio-mark::after { content: ""; position: absolute; left: 50%; bottom: 0; width: 1px; height: 0.3rem; background: var(--muted); }
      .radio-unit { position: absolute; left: 0; top: 0; padding-right: 0.4rem; background: var(--widget, transparent); z-index: 1; }
      .radio-picture { position: relative; flex: 1 1 0; min-height: 0; border-radius: 0.5rem; overflow: hidden; background: var(--crust); }
      .radio-fall { display: block; width: 100%; height: 100%; }
      .radio-pass { position: absolute; top: 0; bottom: 0; background: color-mix(in srgb, var(--accent) 14%, transparent); border-left: 1px solid var(--accent); border-right: 1px solid var(--accent); pointer-events: none; }
      .radio-turning { display: flex; align-items: center; gap: 0.6rem; }
      .radio-dial { flex: 1 1 0; height: 2.6rem; border: 1px solid var(--line); border-radius: 999px; cursor: ew-resize; touch-action: none; background: repeating-linear-gradient(90deg, var(--muted) 0 1px, transparent 1px 12px), var(--surface); background-size: 12px 40%, auto; background-repeat: repeat-x, no-repeat; background-position: center, center; }
      .radio-knobs { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.9rem; }
      .radio-looking { display: flex; align-items: center; gap: 0.5rem; margin-left: auto; }
      .radio-places { display: flex; gap: 0.3rem; overflow-x: auto; padding-bottom: 0.2rem; touch-action: pan-x; scrollbar-width: none; }
      .radio .choice-option, .radio .button { font-size: max(0.9rem, 12px); }
      .radio-places .choice-option { flex: none; border: 1px solid var(--line); }
      .radio-places [data-kind="broadcast"] { border-color: color-mix(in srgb, var(--blue) 50%, var(--line)); }
      .radio-places [data-kind="time"], .radio-places [data-kind="other"] { border-color: color-mix(in srgb, var(--green) 45%, var(--line)); }
      .radio-bottom { display: flex; align-items: center; gap: 1rem; }
      .radio-where { flex: 1 1 0; }
      .radio-sound { flex: none; display: flex; align-items: center; gap: 0.5rem; color: var(--muted); }
      .radio-volume { width: min(11rem, 26cqw); accent-color: var(--accent); }
      .radio.full .radio-freq { font-size: min(11cqh, 8cqw); }
      .radio-list { margin-top: 0.6rem; }
      .radio-spot { align-items: center; }
      .radio-spot > .figure { flex: none; display: flex; color: var(--muted); }
      .radio-spot > .aside { flex: none; font-size: 0.95rem; color: var(--muted); }
      .radio-spot-main, .radio-spot-aside { display: flex; flex-direction: column; min-width: 0; }
      .radio-spot-aside { align-items: flex-end; }
      .radio-spot-call { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .radio-spot-park { color: var(--muted); font-size: 0.95rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .radio-spot.picked > .figure { color: var(--accent); }
      .radio-full { opacity: 0.55; }
      .radio-line { display: flex; align-items: center; gap: 0.8rem; }
      @container (max-height: 26rem) { .radio:not(.full) .radio-places, .radio:not(.full) .radio-knobs .radio-looking { display: none; } }
      @container (max-height: 19rem) { .radio:not(.full) .radio-knobs, .radio:not(.full) .radio-signal { display: none; } }
    `,
    render(context) {
      const { body, settings, refresh, load, save, picked, toast } = context;
      set.keep = save;
      if (!set.started) {
        set.started = true;
        set.freq = clamp(Number(settings.freq) || 10000, 10, TOP - 10);
        set.mode = PASSES[settings.mode] ? settings.mode : "am";
        set.zoom = clamp(Math.round(Number(settings.zoom) || 9), 0, MAX_ZOOM);
        set.volume = clamp((Number(settings.volume) || 70) / 100, 0, 1);
      }
      colorsNow();
      const made = panel(context);
      set.panels.add(made);
      body.replaceChildren(made.node);
      refresh(900, async () => {
        const data = await load(settings.source || "radio_receivers");
        set.receivers = data.receivers ?? [];
        if (set.receiver) set.receiver = set.receivers.find((one) => one.id === set.receiver.id) ?? set.receiver;
        else set.receiver = set.receivers.find((one) => one.id === settings.receiver) ?? firstReceiver();
        // Something picked elsewhere on the dashboard: a receiver on the
        // map, a station in the list. Each is taken once.
        const receiver = picked("radio-receiver");
        if (receiver && receiver !== set.lastThrough) {
          set.lastThrough = receiver;
          const chosen = set.receivers.find((one) => one.id === receiver);
          if (chosen && chosen.id !== set.receiver?.id) {
            through(chosen);
            listen();
            toast(`Listening through ${chosen.name}`);
          }
        }
        const station = picked("radio-tune");
        if (station && station !== set.lastTune) {
          set.lastTune = station;
          const [freq, mode] = station.split("|");
          if (Number(freq) > 0 && PASSES[mode]) {
            moveTo(Number(freq), { mode, zoom: Math.max(set.zoom, 9) });
            if (!playing()) listen();
          }
        }
        update("all");
      });
    },
  });

  // How well a receiver hears, as a color: its own measure of signal over noise.
  const heardColour = (one) => (one.quality >= 25 ? "green" : one.quality >= 15 ? "yellow" : "overlay0");

  registerWidget("radio-receivers", {
    name: "Radio: receivers",
    description: "The receivers the radio can listen through, on a map of the world, colored by how well each hears. Filling the screen, tap one to listen from there.",
    accent: "var(--peach)",
    title: "Listen from",
    size: [4, 4],
    settings: [{ key: "source", label: "Receivers from", type: "source", kind: "radio_receivers" }],
    styles: `
      .radio-map { display: flex; flex-direction: column; gap: 0.5rem; width: 100%; height: 100%; min-height: 0; }
      .radio-map-box { flex: 1 1 0; min-height: 3rem; border-radius: 0.5rem; overflow: hidden; }
      .radio-map.full .radio-map-box { min-height: 12rem; }
      @container (max-height: 12rem) { .radio-map:not(.full) > .radio-note { display: none; } }
      .radio-map > .radio-note { flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .radio-map.full { flex-direction: row; gap: 1rem; }
      .radio-map.full .radio-map-box { flex: 3 1 0; }
      .radio-map-side { flex: 2 1 0; min-width: 0; display: flex; flex-direction: column; gap: 0.5rem; min-height: 0; }
      .radio-map-side .radio-list { flex: 1 1 0; min-height: 0; overflow-y: auto; margin: 0; }
      @media (orientation: portrait) { .radio-map.full { flex-direction: column; } }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, map, toast } = context;
      const wrap = element("div", `radio-map${maximized ? " full" : ""}`);
      const box = element("div", "radio-map-box");
      const note = element("div", "radio-note");
      const side = element("div", "radio-map-side");
      wrap.append(box, maximized ? side : note);
      let order = "near";
      let receivers = [];
      const redraw = () => {
        if (!body.contains(wrap)) body.replaceChildren(wrap);
        const on = set.receiver?.id;
        const marks = receivers.map((one) => ({
          id: one.id,
          lat: one.lat,
          lon: one.lon,
          shape: one.id === on ? "square" : "dot",
          colour: one.id === on ? "peach" : heardColour(one),
          size: one.id === on ? 1.3 : 0.6,
          label: one.id === on ? "Listening here" : undefined,
          onTap: maximized ? () => switchTo(one, toast) : undefined,
        }));
        const here = receivers.find((one) => one.id === on);
        // A tile shows the part of the world round the receiver in use; the
        // whole world would be too small in it to make anything out.
        const near = here ? [[Math.max(here.lat - 9, -60), here.lon - 45], [Math.min(here.lat + 9, 75), here.lon + 45]] : [[31, -125], [49, -68]];
        const node = map("receivers", { bounds: maximized ? [[-55, -170], [72, 180]] : near, marks, moves: maximized, look: here && maximized ? [here.lat, here.lon, 3] : undefined });
        if (!box.contains(node)) box.append(node);
        const free = receivers.filter((one) => one.room > one.listeners).length;
        note.textContent = `${receivers.length.toLocaleString()} receivers, ${free.toLocaleString()} with room`;
        if (!maximized) return;
        const far = receivers.some((one) => one.miles !== undefined);
        if (!far) order = "best";
        const sorted = [...receivers].sort((a, b) => (order === "near" ? (a.miles ?? Infinity) - (b.miles ?? Infinity) : b.quality - a.quality));
        const list = element("div", "radio-list");
        for (const one of sorted.slice(0, 80)) list.append(receiverRow(one, () => switchTo(one, toast)));
        side.replaceChildren(
          radioLine(),
          choice(far ? [["near", "Nearest"], ["best", "Hears best"]] : [["best", "Hears best"]], order, (value) => {
            order = value;
            redraw();
          }),
          element("div", "radio-note", "Each is somebody's own receiver, shared with a few listeners at a time. The dB figure is how far its signals stand above its noise."),
          list,
        );
      };
      set.others.add({ node: wrap, redraw });
      refresh(900, async () => {
        receivers = (await load(settings.source || "radio_receivers")).receivers ?? [];
        redraw();
      });
    },
  });

  // Which way a station's mode is listened to: voice on the lower bands is
  // on the lower side, and the digital modes are sent as upper side.
  function modeFor(spot, freq) {
    const said = String(spot.mode || "").toUpperCase();
    if (said === "CW") return "cw";
    if (said === "AM") return "am";
    if (said === "FM") return "nbfm";
    if (said === "SSB" || said === "LSB" || said === "PHONE") return said === "LSB" || freq < 10000 ? "lsb" : "usb";
    return "usb";
  }

  registerWidget("radio-spots", {
    name: "Radio: on the air",
    description: "Amateur stations calling right now from parks, each with its frequency. Filling the screen, tap one and the radio tunes to it.",
    accent: "var(--peach)",
    title: "On the air now",
    size: [4, 4],
    settings: [
      { key: "source", label: "Stations from", type: "source", kind: "radio_spots" },
      { key: "count", label: "How many to show", type: "number", default: 8, min: 3, max: 20, step: 1 },
    ],
    styles: `
      .radio-spots { display: flex; flex-direction: column; gap: 0.5rem; width: 100%; height: 100%; min-height: 0; }
      .radio-spots > * { flex: none; }
      .radio-spots > .radio-list { flex: 1 1 0; min-height: 0; margin: 0; overflow: hidden; }
      .radio-spots.full > .radio-list { overflow-y: auto; }
      .radio-spots .radio-spot .figure { min-width: 4.4em; font-variant-numeric: tabular-nums; }
      .radio-spots .radio-spot .figure { color: var(--accent); }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, toast } = context;
      let band = "all";
      let spots = [];
      const wrap = element("div", `radio-spots${maximized ? " full" : ""}`);
      const redraw = () => {
        if (!body.contains(wrap)) body.replaceChildren(wrap);
        const bands = BANDS.filter(([, kind, from, to]) => kind === "ham" && spots.some((spot) => spot.freq >= from && spot.freq <= to));
        if (!bands.some(([name]) => name === band)) band = "all";
        const within = BANDS.find(([name]) => name === band);
        const shown = spots.filter((spot) => !within || (spot.freq >= within[2] && spot.freq <= within[3]));
        const list = element("div", "radio-list");
        for (const spot of shown.slice(0, maximized ? 80 : settings.count)) {
          const mode = modeFor(spot, spot.freq);
          const main = element("span", "radio-spot-main");
          main.append(element("span", "radio-spot-call", [spot.call, spot.mode].filter(Boolean).join(" · ")), element("span", "radio-spot-park", spot.park));
          const aside = element("span", "radio-spot-aside");
          aside.append(element("span", "", spot.where.split(",")[0]), element("span", "", timeAgo(spot.heard)));
          const row = listRow({
            figure: plain.format(spot.freq),
            main,
            aside,
            clamp: false,
            onTap: maximized
              ? () => {
                  moveTo(spot.freq, { mode, zoom: Math.max(set.zoom, 9) });
                  if (!playing()) listen();
                  update("all");
                  toast(`Tuned to ${spot.call} on ${plain.format(spot.freq)} kHz`);
                }
              : undefined,
          });
          row.classList.add("radio-spot");
          if (Math.abs(spot.freq - set.freq) < 0.05) row.classList.add("picked");
          list.append(row);
        }
        if (!shown.length) list.append(message("Nobody is calling from a park just now"));
        const parts = [];
        if (maximized) {
          parts.push(radioLine());
          parts.push(choice([["all", "All bands"], ...bands.map(([name]) => [name, name])], band, (value) => {
            band = value;
            redraw();
          }));
          parts.push(element("div", "radio-note", "Whether one can be heard depends on the receiver the radio is listening through: a station is loudest some hundreds of miles from where it is."));
        }
        wrap.replaceChildren(...parts, list);
      };
      set.others.add({ node: wrap, redraw });
      refresh(120, async () => {
        const data = await load(settings.source || "radio_spots");
        spots = (data.spots ?? [])
          .map((spot) => ({
            call: String(spot.call ?? ""),
            freq: Number(spot.freq),
            mode: String(spot.mode ?? ""),
            park: String(spot.park ?? ""),
            where: String(spot.where ?? ""),
            // A station that has said it is closing down is no longer there to hear.
            gone: /\bQRT\b/i.test(String(spot.note ?? "")),
            heard: new Date(`${spot.at}Z`).getTime(),
          }))
          .filter((spot) => spot.call && spot.freq > 1000 && spot.freq < TOP && !spot.gone && Number.isFinite(spot.heard))
          .sort((a, b) => b.heard - a.heard);
        redraw();
      });
    },
  });

  registerWidget("radio-stations", {
    name: "Radio: broadcasts",
    description: "Stations you have named in the config, such as your area's weather radio or a fire department's channel. Tap one to play it through the radio's speaker.",
    accent: "var(--peach)",
    title: "Broadcasts",
    size: [4, 3],
    settings: [{ key: "source", label: "Stations from", type: "source", kind: "broadcasts" }],
    styles: `
      .radio-stations { display: flex; flex-direction: column; gap: 0.5rem; width: 100%; }
      .radio-stations > * { flex: none; }
      .radio-stations > .radio-list { margin: 0; }
      .radio-stations.full { height: 100%; min-height: 0; }
      .radio-stations.full > .radio-list { flex: 1 1 0; min-height: 0; overflow-y: auto; }
      .radio-station > .figure { color: var(--text); }
      .radio-station.on .radio-spot-call { color: var(--accent); }
      .radio-station .button { white-space: nowrap; font-size: max(0.9rem, 12px); }
      .radio-stations:not(.full) .list-row { padding: 0.3rem 0; }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, open } = context;
      const source = settings.source || "radio_stations";
      let stations = null;
      const wrap = element("div", `radio-stations${maximized ? " full" : ""}`);
      const redraw = () => {
        if (!body.contains(wrap)) body.replaceChildren(wrap);
        if (!stations) return wrap.replaceChildren(message("No stations are set up yet. docs/operations.md says how to name some."));
        const list = element("div", "radio-list");
        for (const one of stations) {
          const on = station.on?.id === one.id && station.on.source === source;
          const main = element("span", "radio-spot-main");
          const said = on ? { starting: "Finding it", playing: "Playing", failed: station.message }[station.state] : "";
          main.append(element("span", "radio-spot-call", one.name), element("span", "radio-spot-park", said || one.about));
          let button;
          if (one.plays) {
            button = key("", () => (on && stationOn() ? stationStop() : stationPlay(source, one)), "icon-button");
            button.append(icon(on && stationOn() ? "square" : "play"));
            button.setAttribute("aria-label", on && stationOn() ? `Stop ${one.name}` : `Play ${one.name}`);
          } else if (one.page) {
            button = key("Open", () => open(one.page));
          }
          const row = listRow({ main, aside: button, clamp: false });
          row.classList.add("radio-spot", "radio-station");
          row.classList.toggle("on", on && stationOn());
          list.append(row);
        }
        if (!stations.length) list.append(message("No stations are named in the config"));
        const parts = [list];
        if (maximized) {
          parts.unshift(radioLine());
          if (stations.some((one) => !one.plays && one.page)) {
            parts.push(element("div", "radio-note", "A station with Open has no stream address here, so it plays on its own site. Some sites give the address only to subscribers; with one set in the config it plays here like the others."));
          }
        }
        wrap.replaceChildren(...parts);
      };
      set.others.add({ node: wrap, redraw });
      redraw();
      refresh(3600, async () => {
        try {
          stations = (await load(source)).stations ?? [];
        } catch {
          stations = null;
        }
        redraw();
      });
    },
  });
}
