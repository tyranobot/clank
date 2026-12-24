// Shared helpers for dashboard pages and widgets. Load with:
//   <script src="/client/dashboard.js"></script>

// Set when the server is taking a picture of this page for Clank
// (?snapshot=<milliseconds>). The page then holds off "finished loading" for
// that long, by loading something the server is slow to answer, so the picture
// is taken once the widgets have their data.
const snapshotMs = Number(new URLSearchParams(location.search).get("snapshot")) || 0;
if (snapshotMs) {
  const hold = new Image();
  hold.hidden = true;
  hold.src = `/api/wait?ms=${snapshotMs}`;
  document.documentElement.append(hold);
}

// No long-press menu: Android ignores -webkit-touch-callout, and its menu takes
// the touch away from the page, which cancels press-and-hold to edit.
document.addEventListener("contextmenu", (event) => event.preventDefault());

// A script error on a display cannot be seen from the server, so it is sent
// there, where Clank can read it. Capped, so a widget failing on a timer
// cannot flood the log.
let errorsReported = 0;
function reportError(text) {
  if (errorsReported++ >= 10) return;
  fetch("/api/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: `${location.pathname}${location.search}: ${text}` }),
  }).catch(() => {});
}
window.addEventListener("error", (event) => {
  reportError(`${event.message} (${(event.filename || "").split("/").pop().split("?")[0]}:${event.lineno})`);
});
window.addEventListener("unhandledrejection", (event) => {
  reportError(`unhandled: ${event.reason?.message ?? event.reason}`);
});

// ---- Pictures this display cannot fetch ----
//
// A team's badge or a story's picture comes straight from its own site. A
// display that can reach the server but not that site (a tablet whose only
// working route is the tailnet) asks the server to fetch it instead
// (desk_display/relay.py). Each picture is tried that way once, before the
// widget that made it hears that it failed.
function relayedPicture(address) {
  return `/api/picture?u=${encodeURIComponent(address)}`;
}
document.addEventListener(
  "error",
  (event) => {
    const picture = event.target;
    if (!(picture instanceof HTMLImageElement) || picture.dataset.relayed) return;
    if (!picture.src.startsWith("https://") || picture.src.startsWith(`${location.origin}/`)) return;
    picture.dataset.relayed = "1";
    event.stopImmediatePropagation();
    picture.removeAttribute("srcset");
    picture.src = relayedPicture(picture.src);
  },
  true,
);

// ---- How smoothly this dashboard runs here ----
//
// Clank draws his work on the server's computer, which is far quicker than a
// tablet, so a dashboard that is fine in his picture can stutter in the hand.
// Each real display therefore counts its own stalls (stretches where it could
// do nothing else: no scrolling, no answering a touch) while a dashboard is on
// screen, and tells the server once a minute. Clank reads the result in
// server-status.json and with every preview. Counting costs nothing: the
// browser only calls when there has been a stall.
const PACE_EVERY_MS = 60000;
// A minute with no stall this long is not worth a report of its own.
const PACE_WORTH_MS = 80;
if (!snapshotMs && window.PerformanceObserver?.supportedEntryTypes?.includes("longtask")) {
  const dashboard = new URLSearchParams(location.search).get("name") ?? location.pathname.split("/").pop();
  let worst = 0;
  let stalled = 0;
  let wasSlow = false;
  new PerformanceObserver((list) => {
    if (!isOnScreen()) return;
    // Only this dashboard's own stalls: the browser also reports the others'.
    for (const entry of list.getEntries().filter((one) => one.name === "self")) {
      worst = Math.max(worst, entry.duration);
      stalled += entry.duration;
    }
  }).observe({ entryTypes: ["longtask"] });
  setInterval(() => {
    const slow = worst >= PACE_WORTH_MS;
    // Slow minutes are reported, and so is the first quiet one after them.
    if (isOnScreen() && (slow || wasSlow)) {
      fetch("/api/pace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dashboard, worst, stalled, seconds: PACE_EVERY_MS / 1000 }),
      }).catch(() => {});
    }
    wasSlow = slow;
    worst = 0;
    stalled = 0;
  }, PACE_EVERY_MS);
}

// Where this device is, as { latitude, longitude } rounded to about a
// kilometre: plenty for weather or the planes overhead, and it lets nearby
// devices share one cached answer from a source. Rejects if the device has no
// location to give or will not say; callers then use the place in the config.
// The answer is kept for a while, so widgets that ask together ask once.
const LOCATION_MAX_AGE_MS = 10 * 60 * 1000;
const LOCATION_TIMEOUT_MS = 10000;
let devicePlace = null;

function devicePosition() {
  if (devicePlace && Date.now() - devicePlace.at < LOCATION_MAX_AGE_MS) return devicePlace.found;
  const found = new Promise((resolve, reject) => {
    // A page being photographed by the server has no location to give.
    if (snapshotMs || !navigator.geolocation) return reject(new Error("No location service here"));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude.toFixed(2), longitude: coords.longitude.toFixed(2) }),
      reject,
      { maximumAge: LOCATION_MAX_AGE_MS, timeout: LOCATION_TIMEOUT_MS }
    );
  });
  devicePlace = { at: Date.now(), found };
  // A refusal is not kept: the next call asks again.
  found.catch(() => (devicePlace = null));
  return found;
}

// What a widget with a "place" setting should send with its request: the
// device's position if it is set to use it and the device will say, otherwise
// nothing, which means the place in the config.
async function placeFor(settings) {
  if (settings.place !== "device") return {};
  try {
    return await devicePosition();
  } catch {
    return {};
  }
}

// The setting itself, for a widget's settings list.
const PLACE_SETTING = {
  key: "place",
  label: "Location",
  type: "select",
  default: "device",
  options: [["device", "Wherever this device is"], ["fixed", "The place set in the config"]],
  hint: "Falls back to the config if the device will not say",
};

// Latest data for a source defined under [sources.<name>] in the config.
// `values` overrides config variables the source lets a dashboard set.
async function loadSource(name, values = {}) {
  return (await loadSourceEntry(name, values)).data;
}

// The same, with when the server fetched it: { data, fetched_at } (seconds).
async function loadSourceEntry(name, values = {}) {
  const query = new URLSearchParams(values).toString();
  const response = await fetch(`/api/data/${encodeURIComponent(name)}${query ? `?${query}` : ""}`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `Source ${name} failed`);
  return body;
}

// Whether this dashboard is the one currently swiped into view.
let onScreen = true;
const onScreenListeners = [];

function isOnScreen() {
  return onScreen;
}

// `listener(true)` once the dashboard has arrived in view, `listener(false)`
// once it has gone. Arriving means the swipe has finished, not that the first
// sliver has appeared: work started mid-swipe makes the swipe stutter.
function onScreenChange(listener) {
  onScreenListeners.push(listener);
}

// How much of the dashboard must show for it to count as in front, and how
// long a partly shown one waits before it counts as arrived anyway.
const FRONT_RATIO = 0.98;
// The least of it that must show for it to be on screen at all. One lying just
// past the edge touches the screen, which a browser calls intersecting.
const SHOWING_RATIO = 0.01;
const ARRIVE_ANYWAY_MS = 1500;
let arrived = true;
let arriveTimer = null;

function setArrived(next) {
  clearTimeout(arriveTimer);
  arriveTimer = null;
  if (arrived === next) return;
  arrived = next;
  onScreenListeners.forEach((listener) => listener(arrived));
}

new IntersectionObserver(
  (changes) => {
    const latest = changes[changes.length - 1];
    onScreen = latest.intersectionRatio >= SHOWING_RATIO;
    if (latest.intersectionRatio >= FRONT_RATIO) setArrived(true);
    else if (!onScreen) setArrived(false);
    else if (!arrived) arriveTimer ??= setTimeout(() => setArrived(true), ARRIVE_ANYWAY_MS);
  },
  { threshold: [0, SHOWING_RATIO, FRONT_RATIO] }
).observe(document.documentElement);

// Run `task` now and then every `seconds`. Runs are skipped while the dashboard
// is swiped off screen and caught up when it comes back. A failed run is logged
// and tried again on the next tick.
const refreshTasks = [];

function runRefreshTask(entry) {
  entry.missed = false;
  Promise.resolve()
    .then(entry.task)
    .catch((error) => console.warn(error.message));
}

function refresh(seconds, task) {
  const entry = { task, missed: false };
  refreshTasks.push(entry);
  runRefreshTask(entry);
  setInterval(() => {
    if (onScreen) runRefreshTask(entry);
    else entry.missed = true;
  }, seconds * 1000);
}

onScreenChange((visible) => {
  if (visible) refreshTasks.filter((entry) => entry.missed).forEach(runRefreshTask);
});

// Arrow keys pressed inside a dashboard still move between dashboards.
window.addEventListener("keydown", (event) => {
  if (event.target.closest("input, textarea, select")) return;
  const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (offset && window.parent !== window) {
    window.parent.postMessage({ type: "step", offset }, location.origin);
  }
});

// A tap inside a dashboard lets the shell page start keeping the screen awake;
// it has to be called straight from the touch for a phone to allow it.
for (const type of ["pointerup", "click"]) {
  window.addEventListener(
    type,
    () => {
      if (window.parent === window) return;
      window.parent.keepScreenAwake?.();
      // Also lets the shell start its speaker, which browsers only allow from a touch.
      window.parent.unlockAudio?.();
    },
    true
  );
}

// Text content of an HTML fragment from a source, safe to show with textContent.
function plainText(html) {
  const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
  return text.replace(/\s+/g, " ").trim();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// A picture from somewhere else, shown small: a canvas holding a copy `width`
// pixels wide. A feed's picture is often the original photograph, tens of
// megapixels for a thumbnail, and a browser left to show that itself unpacks
// all of it each time it draws: over a second on the tablet, during which
// nothing moves. Here it is unpacked once, when it first comes into view, and
// only the small copy is kept. Size and crop the canvas in the stylesheet
// (`object-fit` works on it as on a picture).
const SMALL_PICTURES_KEPT = 120;
const SMALL_PICTURES_AT_ONCE = 2;
const smallPictures = new Map(); // "width url" -> a promise of the small copy
const picturesWaiting = [];
let picturesLoading = 0;

function nextPicture() {
  if (picturesLoading >= SMALL_PICTURES_AT_ONCE || !picturesWaiting.length) return;
  picturesLoading += 1;
  picturesWaiting.shift()().finally(() => {
    picturesLoading -= 1;
    nextPicture();
  });
}

async function shrinkPicture(url, width) {
  const small = { resizeWidth: width, resizeQuality: "medium" };
  try {
    // Fetched as data, the picture is unpacked and shrunk off to one side,
    // where it cannot hold up the page. Not every site allows that.
    const reply = await fetch(url, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
    if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
    return await createImageBitmap(await reply.blob(), small);
  } catch {
    const image = new Image();
    image.decoding = "async";
    try {
      image.src = url;
      await image.decode();
    } catch {
      // Not from here at all: the server fetches it for us.
      image.src = relayedPicture(url);
      await image.decode();
    }
    return createImageBitmap(image, small);
  }
}

const pictureWatcher = new IntersectionObserver(
  (changes) => {
    for (const change of changes) {
      if (!change.isIntersecting) continue;
      pictureWatcher.unobserve(change.target);
      change.target.showPicture();
    }
  },
  { rootMargin: "200px" }
);

function smallPicture(url, width, className) {
  const canvas = element("canvas", className);
  canvas.width = width;
  canvas.height = Math.round(width * 0.66);
  const key = `${width} ${url}`;
  canvas.showPicture = () => {
    let made = smallPictures.get(key);
    if (!made) {
      made = new Promise((resolve, reject) => {
        picturesWaiting.push(() => shrinkPicture(url, width).then(resolve, reject));
        nextPicture();
      });
      smallPictures.set(key, made);
      made.catch(() => smallPictures.delete(key));
      if (smallPictures.size > SMALL_PICTURES_KEPT) smallPictures.delete(smallPictures.keys().next().value);
    }
    made
      .then((copy) => {
        canvas.width = copy.width;
        canvas.height = copy.height;
        canvas.getContext("2d").drawImage(copy, 0, 0);
      })
      // A picture that will not load leaves no empty box behind.
      .catch(() => canvas.remove());
  };
  pictureWatcher.observe(canvas);
  return canvas;
}

// "2d 4h", "3h 12m", "4m 10s" until a Date; "now" once it has passed.
function countdown(target) {
  const seconds = Math.floor((target - Date.now()) / 1000);
  if (seconds <= 0) return "now";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds % 60}s`;
}

// "5m ago", "3h ago" since a Date or millisecond timestamp.
function timeAgo(moment) {
  const minutes = Math.max(0, Math.floor((Date.now() - moment) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
