"use strict";
// Looking closer at a graph: what every graph that can be zoomed shares. The
// graphs themselves are the kit's charts and maps (kit.js) and the canvases
// and pictures of the Graphs dashboard (widgets/graphs.js).
//
// By hand: two fingers spread or slide it, two quick taps go nearer, and once
// it is near, a strip along its foot slides it and "Show all" puts it back.
// With a mouse, hold Ctrl and turn the wheel (or pinch a trackpad), or press
// twice. By asking: Clank's `zoom_graph` tool, and "zoom in" and "zoom out"
// said plainly, reach a graph through the `zoomer` it hangs on its own node:
//
//   can()         whether it can be zoomed as it stands
//   name()        what it is called
//   state()       { covers, shows }, in words; `shows` only when zoomed
//   act(request)  do it, and say in words what is then shown. Throws an Error
//                 fit to be repeated where it cannot. A request is
//                 { move: "in" | "out" | "whole" | "earlier" | "later" | "to",
//                 start, end, place }, the last three for "to"

const ZOOM_STEP = 2.2;
const ZOOM_GLIDE_MS = 420;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 32;

// Listen on a node for the ways a hand asks to look closer.
//   change({ by, x, y, dx, dy })  nearer by so many times about a point of
//                                 the node, and moved along by so much
//   nearer({ x, y })              two quick taps there
//   slides()                      whether a sideways wheel should slide it
// Returns { pinched }, true from when a second finger lands until all are
// lifted, so that what one finger does can stand aside.
function zoomGestures(node, { change, nearer, slides = () => false }) {
  const fingers = new Map();
  let pinched = false;
  let before = null;
  let down = null;
  let tapped = null;
  const local = (event) => {
    const box = node.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const middle = () => {
    const [one, other] = [...fingers.values()];
    return { x: (one.x + other.x) / 2, y: (one.y + other.y) / 2, apart: Math.max(Math.hypot(one.x - other.x, one.y - other.y), 24) };
  };
  node.addEventListener("pointerdown", (event) => {
    const at = local(event);
    if (event.pointerType !== "mouse") fingers.set(event.pointerId, at);
    down = fingers.size > 1 || event.button > 0 ? null : { ...at, when: Date.now() };
    if (fingers.size === 2) {
      pinched = true;
      tapped = null;
      before = middle();
    }
  });
  node.addEventListener("pointermove", (event) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, local(event));
    if (fingers.size !== 2 || !before) return;
    const now = middle();
    change({ by: now.apart / before.apart, x: now.x, y: now.y, dx: now.x - before.x, dy: now.y - before.y });
    before = now;
  });
  const lift = (event) => {
    fingers.delete(event.pointerId);
    before = fingers.size === 2 ? middle() : null;
    const began = down;
    if (!fingers.size) down = null;
    if (pinched) {
      if (!fingers.size) pinched = false;
      return;
    }
    if (event.type !== "pointerup" || !began) return;
    const at = local(event);
    const now = Date.now();
    if (now - began.when > DOUBLE_TAP_MS || Math.hypot(at.x - began.x, at.y - began.y) > 10) return (tapped = null);
    if (tapped && now - tapped.when < DOUBLE_TAP_MS && Math.hypot(at.x - tapped.x, at.y - tapped.y) < DOUBLE_TAP_PX) {
      tapped = null;
      nearer(at);
    } else tapped = { ...at, when: now };
  };
  for (const kind of ["pointerup", "pointercancel"]) node.addEventListener(kind, lift);
  // With two fingers down the page is not to scroll, which would take them away.
  for (const kind of ["touchstart", "touchmove"]) {
    node.addEventListener(kind, (event) => event.touches.length > 1 && event.cancelable && event.preventDefault(), { passive: false });
  }
  node.addEventListener(
    "wheel",
    (event) => {
      const at = local(event);
      if (event.ctrlKey) change({ by: Math.exp(-between(event.deltaY, -60, 60) * 0.012), ...at, dx: 0, dy: 0 });
      else if (slides() && Math.abs(event.deltaX) > Math.abs(event.deltaY)) change({ by: 1, ...at, dx: -event.deltaX, dy: 0 });
      else return;
      event.preventDefault();
    },
    { passive: false }
  );
  return { pinched: () => pinched };
}

// What a graph wears while it is near: "Show all", and a strip that shows
// which part of the whole is in view and slides it.
//   onWhole()      "Show all" was pressed
//   onSlide(from)  slide to where the view begins at this share of the whole
// show({ left, top, width, from, share }) puts the strip along the graph's
// foot; without a width there is only the button. hide() takes both away.
function zoomControls(holder, { onWhole, onSlide }) {
  const whole = actionButton("Show all", onWhole, "button kit-zoom-whole");
  whole.prepend(icon("zoom-out"));
  const strip = element("div", "kit-zoom-strip");
  strip.dataset.direct = "";
  strip.setAttribute("aria-hidden", "true");
  const thumb = element("i");
  strip.append(thumb);
  let [from, share] = [0, 1];
  let held = null;
  const shareAt = (event) => {
    const box = strip.getBoundingClientRect();
    return (event.clientX - box.left) / (box.width || 1);
  };
  strip.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    strip.setPointerCapture(event.pointerId);
    const at = shareAt(event);
    // Taken hold of where it is; pressed elsewhere, it comes there.
    held = at >= from - 0.03 && at <= from + share + 0.03 ? at - from : share / 2;
    onSlide(between(at - held, 0, 1 - share));
  });
  strip.addEventListener("pointermove", (event) => held !== null && onSlide(between(shareAt(event) - held, 0, 1 - share)));
  for (const kind of ["pointerup", "pointercancel"]) strip.addEventListener(kind, () => (held = null));
  const hide = () => {
    whole.remove();
    strip.remove();
  };
  const show = (at) => {
    if (!whole.isConnected) holder.append(whole);
    if (!at.width) return strip.remove();
    if (!strip.isConnected) holder.append(strip);
    [from, share] = [at.from, at.share];
    Object.assign(strip.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px` });
    Object.assign(thumb.style, { left: `${from * 100}%`, width: `${share * 100}%` });
  };
  return { show, hide };
}

// Go from one set of numbers to another, quickly at first. Returns what stops
// it. Where movement is not wanted it is there at once.
function glide(from, to, draw) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !isOnScreen()) {
    draw(to);
    return () => {};
  }
  const began = performance.now();
  let frame = 0;
  const step = (now) => {
    const share = between((now - began) / ZOOM_GLIDE_MS, 0, 1);
    const gone = 1 - (1 - share) ** 3;
    if (share < 1) frame = requestAnimationFrame(step);
    draw(share < 1 ? from.map((value, at) => value + (to[at] - value) * gone) : to);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

// A moment as Clank writes it ("1998", "2026-12", "2026-12-20",
// "2026-12-20 14:00"), in seconds. The end of a stretch named by a year, a
// month or a day is the end of that year, month or day.
function zoomMoment(text, ends = false) {
  const said = String(text ?? "").trim();
  const [, year, month, day, hour, minute] = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?)?)?)?$/.exec(said) ?? [];
  if (!year) return null;
  const parts = [year, month ?? 1, day ?? 1, hour ?? 0, minute ?? 0].map(Number);
  parts[1] -= 1;
  if (ends && hour === undefined) parts[day ? 2 : month ? 1 : 0] += 1;
  return new Date(...parts).getTime() / 1000;
}

// A stretch of time in words, as fully as its length needs.
function stretchText(from, to) {
  const span = to - from;
  const options =
    span <= 2 * 86400
      ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
      : span <= 400 * 86400
        ? { month: "short", day: "numeric", year: "numeric" }
        : { month: "short", year: "numeric" };
  const say = new Intl.DateTimeFormat("en-US", options);
  return `${say.format(from * 1000)} to ${say.format(to * 1000)}`;
}
