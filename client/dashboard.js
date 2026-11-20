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

function onScreenChange(listener) {
  onScreenListeners.push(listener);
}

new IntersectionObserver((changes) => {
  onScreen = changes[changes.length - 1].isIntersecting;
  onScreenListeners.forEach((listener) => listener(onScreen));
}).observe(document.documentElement);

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
