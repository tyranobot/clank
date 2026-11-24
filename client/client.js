// Thin client: keeps one iframe per dashboard in a swipeable strip. A page
// (free-form HTML) is reloaded when its file changes; a layout (widget board)
// is told to re-read its file so it can update in place.

const track = document.getElementById("track");
const dots = document.getElementById("dots");
const dotsLabel = document.getElementById("dots-label");
const status = document.getElementById("status");

const CURRENT_KEY = "desk-display.current";
const entries = new Map(); // name -> { frame, dot, version, kind }
let order = [];
let current = readCurrent();
// A dashboard a board asked to show before the server had announced it.
let pendingShow = null;

function readCurrent() {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}

function setCurrent(name) {
  current = name;
  for (const [entryName, entry] of entries) {
    entry.dot.setAttribute("aria-current", String(entryName === name));
  }
  nameHeld();
  markDots();
  alertsLookedAt();
  earSend({ type: "view", ...currentView() });
  try {
    localStorage.setItem(CURRENT_KEY, name);
  } catch {
    // Storage can be unavailable (private window); the display still works.
  }
}

// Only the dashboard in view and the one on each side of it are kept drawn.
// The rest stay loaded and up to date, but hidden (see "#track iframe.far"),
// so a swipe moves three dashboards and not all of them. A tablet cannot keep
// a dozen drawn and stay smooth.
const NEAR = 1;
let nearest = -1;

function restFarFrames() {
  const index = Math.round(track.scrollLeft / Math.max(track.clientWidth, 1));
  if (index === nearest) return;
  nearest = index;
  order.forEach((name, at) => entries.get(name)?.frame.classList.toggle("far", Math.abs(at - index) > NEAR));
}

function show(name, smooth) {
  const entry = entries.get(name);
  if (!entry) return;
  track.scrollTo({ left: entry.frame.offsetLeft, behavior: smooth ? "smooth" : "instant" });
  setCurrent(name);
}

function createEntry(name) {
  const frame = document.createElement("iframe");
  const dot = document.createElement("button");
  dot.type = "button";
  dot.addEventListener("click", () => show(name, true));
  const entry = { frame, dot, version: null, kind: null };
  entries.set(name, entry);
  return entry;
}

function updateFrame(entry, dashboard) {
  const name = encodeURIComponent(dashboard.name);
  if (dashboard.kind === "layout") {
    if (entry.kind !== "layout") entry.frame.src = `/board?name=${name}`;
    else entry.frame.contentWindow?.postMessage({ type: "layout-changed" }, location.origin);
  } else {
    entry.frame.src = `/dashboards/${name}?v=${dashboard.version}`;
  }
  entry.kind = dashboard.kind;
  entry.version = dashboard.version;
}

function applyDashboards(dashboards) {
  const names = dashboards.map((dashboard) => dashboard.name);
  for (const [name, entry] of entries) {
    if (!names.includes(name)) {
      entry.frame.remove();
      entry.dot.remove();
      entries.delete(name);
    }
  }
  for (const dashboard of dashboards) {
    const entry = entries.get(dashboard.name) ?? createEntry(dashboard.name);
    entry.frame.title = dashboard.title;
    entry.dot.setAttribute("aria-label", dashboard.title);
    if (entry.version !== dashboard.version || entry.kind !== dashboard.kind) {
      updateFrame(entry, dashboard);
    }
  }
  // Moving an iframe in the DOM reloads it, so a frame is added once and
  // never moved: its place along the strip is set in the stylesheet's terms.
  if (names.join("/") !== order.join("/")) {
    names.forEach((name, at) => {
      const entry = entries.get(name);
      if (!entry.frame.isConnected) {
        track.appendChild(entry.frame);
        dots.appendChild(entry.dot);
      }
      entry.frame.style.order = at;
      entry.dot.style.order = at;
    });
    order = names;
  }
  if (pendingShow && entries.has(pendingShow)) {
    current = pendingShow;
    pendingShow = null;
  }
  show(entries.has(current) ? current : names[0], false);
  // The list may have changed without the view moving.
  nearest = -1;
  restFarFrames();
}

function step(offset) {
  const next = order[order.indexOf(current) + offset];
  if (next) show(next, true);
}

track.addEventListener("scroll", () => {
  restFarFrames();
  const name = order[Math.round(track.scrollLeft / track.clientWidth)];
  if (name && name !== current) setCurrent(name);
});

// ---- Sliding along the dots ----
//
// The strip of dots is also a scroll bar. A finger slid along it moves the
// dashboards with it, continuously, as if they were one long page: the length
// of the strip stands for all of them, and the dashboard showing is always
// the one whose dot is under the finger. Letting go settles on whichever
// dashboard is nearest. A tap that does not move is still a tap on a dot.

const SLIDE_SLOP_PX = 6;
const SETTLE_MS = 450;
let slide = null;
let settleTimer = null;

// While a finger is on the strip it stands out (see #dots[data-held] in the
// stylesheet) and the dashboard it has reached is named above it.
function holdDots(held) {
  if (held) dots.dataset.held = "";
  else delete dots.dataset.held;
  dotsLabel.hidden = !held;
  nameHeld();
}

function nameHeld() {
  if (dotsLabel.hidden) return;
  dotsLabel.textContent = entries.get(current)?.frame.title ?? "";
}

dots.addEventListener("pointerdown", (event) => {
  if (order.length < 2) return;
  slide = { pointer: event.pointerId, startX: event.clientX, moved: false };
  holdDots(true);
});

dots.addEventListener("pointermove", (event) => {
  if (slide?.pointer !== event.pointerId) return;
  const distance = event.clientX - slide.startX;
  if (!slide.moved) {
    if (Math.abs(distance) < SLIDE_SLOP_PX) return;
    slide.moved = true;
    clearTimeout(settleTimer);
    // From here the strip keeps the finger, even when it strays off the dots.
    // Not before: a tap must still land on the dot under it.
    dots.setPointerCapture(event.pointerId);
    // The dashboards must follow the finger, not jump from one to the next.
    track.classList.add("sliding");
  }
  // Where the finger is between the first dot and the last is how far along
  // the dashboards are. Measured afresh each time, because the strip grows
  // while it is held and the dot of the dashboard showing is wider than the
  // rest, so the dots are not where they were when the finger came down.
  const first = entries.get(order[0]).dot.getBoundingClientRect();
  const last = entries.get(order.at(-1)).dot.getBoundingClientRect();
  const from = first.left + first.width / 2;
  const to = last.left + last.width / 2;
  const along = Math.min(1, Math.max(0, (event.clientX - from) / Math.max(to - from, 1)));
  track.scrollLeft = along * (track.scrollWidth - track.clientWidth);
});

function endSlide(event) {
  if (slide?.pointer !== event.pointerId) return;
  const { moved } = slide;
  slide = null;
  holdDots(false);
  if (!moved) return;
  const nearest = order[Math.round(track.scrollLeft / track.clientWidth)] ?? current;
  show(nearest, true);
  // Snapping comes back once the dashboard has settled into place.
  settleTimer = setTimeout(() => track.classList.remove("sliding"), SETTLE_MS);
  // The release must not also count as a tap on whichever dot is under it.
  dots.addEventListener("click", stopClick, true);
  setTimeout(() => dots.removeEventListener("click", stopClick, true), 0);
}

function stopClick(click) {
  click.stopPropagation();
  click.preventDefault();
}

dots.addEventListener("pointerup", endSlide);
dots.addEventListener("pointercancel", endSlide);
// A finger that lifts just off the strip without having slid still lets go.
window.addEventListener("pointerup", endSlide);
window.addEventListener("pointercancel", endSlide);

window.addEventListener("resize", () => show(current, false));

window.addEventListener("keydown", (event) => {
  if (event.key === "ArrowRight") step(1);
  if (event.key === "ArrowLeft") step(-1);
});

// Requests from the dashboards themselves.
window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  const message = event.data ?? {};
  if (message.type === "step") step(message.offset);
  if (message.type === "show") {
    if (entries.has(message.name)) show(message.name, true);
    else pendingShow = message.name;
    // A widget sent the display to another dashboard with something in mind:
    // a widget to fill the screen, a tab, things picked there.
    const { widget, tab, values } = message;
    entries.get(message.name)?.frame.contentWindow?.postMessage({ type: "arrive", widget, tab, values }, location.origin);
  }
  // A widget's button handed Clank a request ("Put this game on").
  if (message.type === "ask" && typeof message.text === "string" && message.text.trim()) {
    if (turnComplete) sendTyped(message.text.trim().slice(0, 2000));
  }
});

// ---- Keep the screen on while the display is open ----
//
// On a secure origin (HTTPS or localhost) the Screen Wake Lock API does this
// properly. Elsewhere the API does not exist, so a tiny silent video is played
// in a loop instead, which phones also treat as a reason to stay awake. The
// video can only start from a touch, so dashboards call keepScreenAwake() on
// the first tap (see dashboard.js).

let wakeLock = null;
const awakeVideo = document.createElement("video");
awakeVideo.src = "/client/keep-awake.mp4";
awakeVideo.loop = true;
awakeVideo.playsInline = true;
awakeVideo.setAttribute("playsinline", "");
awakeVideo.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
document.body.append(awakeVideo);

async function requestWakeLock() {
  if (wakeLock && !wakeLock.released) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    // Refused (page hidden, battery saver); tried again on the next tap or return.
  }
}

function keepScreenAwake() {
  if (document.visibilityState !== "visible") return;
  if ("wakeLock" in navigator) requestWakeLock();
  else if (awakeVideo.paused) awakeVideo.play().catch(() => {});
}

// The lock is dropped whenever the page is hidden, so take it again on return.
document.addEventListener("visibilitychange", keepScreenAwake);
window.addEventListener("pointerup", keepScreenAwake);
keepScreenAwake();

// ---- Tap to talk ----
//
// Tap the button, speak, tap again. The recording goes to the server, which answers with a stream of JSON lines:
// what it heard, the reply as it is written, and the reply's speech one
// sentence at a time. The exchange is shown in a panel that stays put until it
// is closed, so a long answer can be read, scrolled and replied to.

const MAX_LISTEN_MS = 30000;
// How long the panel stays after Clank finishes, unless it is being used.
const PANEL_LINGER_MS = 20000;
const PANEL_FADE_MS = 400;
const LISTENING_TEXT = "Listening…";
const talkButton = document.getElementById("talk");
const panel = document.getElementById("answer");
const panelLog = document.getElementById("answer-log");
let recorder = null;
// Set when the second tap comes before the microphone has finished opening.
let stopWhenReady = false;
let listenTimer = null;
let hideTimer = null;
// The two lines of the exchange in progress: what was said, and the reply.
let heardLine = null;
let replyLine = null;
// True once the person has touched the panel; it then stays until closed.
let panelHeld = false;

// Replies play through one <audio> element, a sentence at a time. An audio
// element follows whatever the device is using for sound (its speaker, wired
// headphones, AirPods) and keeps working when that changes mid-conversation.
const speaker = new Audio();
let speakerUnlocked = false;
let speakerUnlocking = false;
let speechQueue = [];
let speechPlaying = false;
// The browser refused to play without a touch; the next touch starts it.
let speechBlocked = false;
// True once the server has sent everything for the current turn.
let turnComplete = true;
// Lets a tap on the button call off a request that is still being worked on.
let turnAbort = null;
// Set when the client's files changed while Clank was mid-turn; reloading then
// would cut him off, so it waits until he has finished speaking.
let reloadWaiting = false;

// Problems on a phone cannot be seen from the server, so they are sent to its log.
function reportProblem(text) {
  fetch("/api/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: text }),
  }).catch(() => {});
}

function setVoiceState(state) {
  talkButton.dataset.state = state;
}

// ---- The conversation panel ----

function line(className, text) {
  const node = document.createElement("p");
  node.className = className;
  node.textContent = text;
  panelLog.append(node);
  return node;
}

function scrollPanelToEnd() {
  panelLog.scrollTop = panelLog.scrollHeight;
}

function openPanel() {
  clearTimeout(hideTimer);
  panel.classList.remove("leaving");
  panel.hidden = false;
}

function closePanel() {
  clearTimeout(hideTimer);
  panel.hidden = true;
  panel.classList.remove("typing");
  compose.hidden = true;
  composeText.blur();
  panelLog.replaceChildren();
  heardLine = null;
  replyLine = null;
  panelHeld = false;
}

// Start the panel's countdown to closing by itself. It does not close while it
// is being used, or while Clank is waiting for an answer to a question.
function lingerThenClose() {
  clearTimeout(hideTimer);
  const waitingForAnswer = replyLine?.textContent.trim().endsWith("?");
  if (panelHeld || waitingForAnswer) return;
  hideTimer = setTimeout(() => {
    panel.classList.add("leaving");
    hideTimer = setTimeout(closePanel, PANEL_FADE_MS);
  }, PANEL_LINGER_MS);
}

function beginExchange() {
  openPanel();
  heardLine = line("heard status", LISTENING_TEXT);
  replyLine = null;
  scrollPanelToEnd();
}

function showHeard(text) {
  // The panel may have been closed while the request was on its way.
  if (!heardLine?.isConnected) {
    openPanel();
    heardLine = line("heard", "");
  }
  heardLine.textContent = text;
  heardLine.className = "heard";
  scrollPanelToEnd();
}

function appendReply(text) {
  if (!replyLine?.isConnected) {
    openPanel();
    replyLine = line("reply", "");
  }
  const piece = document.createElement("span");
  piece.textContent = text;
  replyLine.append(piece);
  scrollPanelToEnd();
}

// A message from the display itself rather than from Clank.
function showNotice(text) {
  openPanel();
  if (heardLine?.classList.contains("status")) heardLine.remove();
  line("notice", text);
  scrollPanelToEnd();
}

panel.addEventListener("pointerdown", () => {
  panelHeld = true;
  clearTimeout(hideTimer);
});
document.getElementById("answer-close").addEventListener("click", closePanel);

// ---- Speaking ----

// Tell the system what the page is doing with sound, where it lets us (iOS).
// While recording it must be "play-and-record"; afterwards "playback" sends
// speech to the normal output at full quality instead of the phone's earpiece.
// With hands-free listening the microphone is open all the time, so the
// session stays "play-and-record": iOS refuses to open a microphone under
// "playback" ("AudioSession category is not compatible with audio capture").
function setAudioSession(type) {
  if (!navigator.audioSession) return;
  navigator.audioSession.type = type === "playback" && (ear || earWanted) ? "play-and-record" : type;
}

// A moment of silence as a WAV file, used to start the speaker from a touch.
function silentClip() {
  const sampleRate = 22050;
  const samples = sampleRate / 10;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

const SILENCE_URL = silentClip();

// Browsers only let a page play sound after a touch on it. Every touch, on the
// shell or inside a dashboard, runs this: the first one starts the speaker on
// silence so it may play by itself later, and one after a refused playback
// starts the speech that was waiting.
function unlockAudio() {
  liftDim();
  touched();
  // The hands-free microphone may be waiting for a touch as well.
  if (ear?.context.state === "suspended") ear.context.resume().catch(() => {});
  // So may an alarm the browser would not sound without a touch.
  soundAlarm();
  if (speechBlocked) {
    speechBlocked = false;
    playNextSpeech();
    return;
  }
  // One touch raises several events; only the first may start the speaker, or
  // each would cut off the one before.
  if (speakerUnlocked || speakerUnlocking || speechPlaying) return;
  speakerUnlocking = true;
  speaker.src = SILENCE_URL;
  speaker
    .play()
    .then(() => (speakerUnlocked = true))
    .catch((error) => reportProblem(`speaker unlock refused: ${error.name}: ${error.message}`))
    .finally(() => (speakerUnlocking = false));
}

for (const type of ["touchend", "pointerup", "click"]) {
  document.addEventListener(type, unlockAudio, true);
}

// ---- His voice, on or off ----
//
// A button in the dock turns Clank's voice off for this display, and on
// again. Off, he still hears and still answers, but in writing only: the
// server is told, so it makes no speech at all. Turning it off while he is
// talking stops him at once, and whatever he is doing carries on. The choice
// is kept on the display.

const QUIET_KEY = "desk-display.quiet";
const voiceButton = document.getElementById("voice");
let quiet = false;
try {
  quiet = localStorage.getItem(QUIET_KEY) === "1";
} catch {
  // Storage can be unavailable (private window); he simply speaks.
}

function showQuiet() {
  voiceButton.setAttribute("aria-pressed", String(!quiet));
  voiceButton.setAttribute("aria-label", quiet ? "Clank's voice is off. Turn it on" : "Clank's voice is on. Turn it off");
}

voiceButton.addEventListener("click", () => {
  quiet = !quiet;
  showQuiet();
  try {
    localStorage.setItem(QUIET_KEY, quiet ? "1" : "");
  } catch {
    // Kept until the page is closed, then.
  }
  // The server learns with the next request; one under way is hushed here.
  earSend({ type: "view", ...currentView() });
  if (quiet && (speechPlaying || speechQueue.length)) {
    stopSpeaking();
    speechFinished();
  }
});
showQuiet();

function stopSpeaking() {
  speechQueue.forEach((url) => URL.revokeObjectURL(url));
  speechQueue = [];
  speechPlaying = false;
  speechBlocked = false;
  // The first tap on the talk button both starts the speaker on silence and
  // starts listening; pausing here would cancel that start before it finishes.
  if (!speakerUnlocking) speaker.pause();
}

function speechFinished() {
  speechPlaying = false;
  if (!turnComplete) {
    // Clank has said what he will do and is now doing it.
    setVoiceState("thinking");
    return;
  }
  if (talkButton.dataset.state !== "listening") setVoiceState("idle");
  lingerThenClose();
  afterReply();
  // A new version of the client arrived mid-conversation; take it now.
  if (reloadWaiting) setTimeout(() => location.reload(), PANEL_LINGER_MS);
}

function playNextSpeech() {
  const url = speechQueue[0];
  if (!url) return speechFinished();
  speakerUnlocked = true;
  speechPlaying = true;
  setVoiceState("speaking");
  speaker.src = url;
  speaker.play().catch((error) => {
    reportProblem(`speech refused: ${error.name}: ${error.message}`);
    if (error.name === "NotAllowedError") {
      // Keep everything queued and wait for a touch.
      speechPlaying = false;
      speechBlocked = true;
      setVoiceState("idle");
      showNotice("Tap anywhere to hear Clank.");
      return;
    }
    // This piece cannot be played; do not leave the rest stuck behind it.
    URL.revokeObjectURL(speechQueue.shift());
    playNextSpeech();
  });
}

speaker.addEventListener("ended", () => {
  if (!speechPlaying) return;
  URL.revokeObjectURL(speechQueue.shift());
  playNextSpeech();
});

function queueSpeech(base64) {
  // His voice was turned off after the request was sent.
  if (quiet) return;
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  speechQueue.push(URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })));
  if (!speechPlaying && !speechBlocked) playNextSpeech();
}

// ---- A turn ----

function handleVoiceEvent(event) {
  if (event.type === "transcript") {
    live.heard = event.text;
    showHeard(event.text);
    // From here he is thinking; say so under what was heard.
    showActivity(lastActivity);
  }
  if (event.type === "text") {
    live.reply += event.delta;
    appendReply(event.delta);
    // His words go above the line that says what he is doing.
    if (activityLine?.isConnected) panelLog.append(activityLine);
  }
  if (event.type === "activity") showActivity(event.text);
  if (event.type === "audio") queueSpeech(event.data);
  if (event.type === "error") showNotice(event.message);
}

// ---- Showing that Clank is working ----
//
// From the moment a request is his until his answer is complete, a pill in
// the dock says what he is doing and for how long, whether or not the
// conversation panel is open, and the panel carries the same line under his
// first words. When he finishes a job that took a while, the pill says so for
// a few seconds before it goes.

const workingPill = document.getElementById("working");
const workingText = document.getElementById("working-text");
const workingTime = document.getElementById("working-time");
// A job shorter than this needs no announcement that it is done.
const DONE_WORTH_SAYING_MS = 8000;
const DONE_SHOWN_MS = 7000;
// The exchange in progress, kept so that it can be shown again if the panel
// is closed and reopened before Clank has finished.
let live = { heard: "", reply: "" };
let turnStartedAt = 0;
let workingTimer = null;
let activityLine = null;
let lastActivity = "";

function elapsed(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function showWorking() {
  const time = elapsed(Date.now() - turnStartedAt);
  workingText.textContent = lastActivity;
  workingTime.textContent = time;
  if (activityLine?.isConnected) activityLine.textContent = `${lastActivity} · ${time}`;
}

function showActivity(text) {
  lastActivity = text;
  if (!panel.hidden) {
    if (!activityLine?.isConnected) activityLine = line("activity", "");
    panelLog.append(activityLine);
    scrollPanelToEnd();
  }
  showWorking();
}

function beginTurn() {
  turnComplete = false;
  turnStartedAt = Date.now();
  live = { heard: "", reply: "" };
  lastActivity = "Thinking";
  clearTimeout(workingTimer);
  clearInterval(workingTimer);
  workingPill.hidden = false;
  workingPill.classList.remove("done");
  workingTimer = setInterval(showWorking, 1000);
  showWorking();
}

// `finished` is false when the turn was stopped or came to nothing.
function endWorking(finished) {
  clearInterval(workingTimer);
  activityLine?.remove();
  activityLine = null;
  const took = Date.now() - turnStartedAt;
  if (!finished || !turnStartedAt || took < DONE_WORTH_SAYING_MS) {
    workingPill.hidden = true;
    return;
  }
  workingPill.classList.add("done");
  workingText.textContent = "Done";
  workingTime.textContent = `in ${elapsed(took)}`;
  workingTimer = setTimeout(() => (workingPill.hidden = true), DONE_SHOWN_MS);
}

// The pill opens the conversation, to read what he said and what he is doing.
workingPill.addEventListener("click", () => openConversation());

function finishTurn() {
  if (!turnComplete) endWorking(true);
  turnComplete = true;
  if (!speechPlaying && !speechBlocked) speechFinished();
}

// Which dashboard this device shows and how big, so the server can draw the
// same view for Clank to look at.
function currentView() {
  const view = entries.get(current)?.frame.getBoundingClientRect();
  return {
    dashboard: current ?? "",
    width: Math.round(view?.width ?? window.innerWidth),
    height: Math.round(view?.height ?? window.innerHeight),
    // Whether his voice is off here, so that nothing is spoken.
    quiet: quiet ? "1" : "",
  };
}

// Take a turn's events from the server as they arrive, one JSON line each.
async function readTurn(response) {
  if (!response.ok) throw new Error("Clank is not available right now.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop();
    lines.filter(Boolean).forEach((text) => handleVoiceEvent(JSON.parse(text)));
  }
}

async function sendRecording(recording) {
  beginTurn();
  turnAbort = new AbortController();
  try {
    const query = new URLSearchParams(currentView());
    const response = await fetch(`/api/voice/turn?${query}`, {
      signal: turnAbort.signal,
      method: "POST",
      headers: { "Content-Type": recording.type.split(";")[0] || "audio/webm" },
      body: recording,
    });
    await readTurn(response);
  } catch (error) {
    if (error.name !== "AbortError") reportProblem(`voice turn failed: ${error.name}: ${error.message}`);
    showNotice(error.name === "AbortError" ? "Stopped." : error.message);
  }
  finishTurn();
  // The microphone is allowed now, so hands-free listening can begin.
  openEar();
}

async function startListening() {
  stopSpeaking();
  stopWhenReady = false;
  setAudioSession("play-and-record");
  setVoiceState("listening");
  beginExchange();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    reportProblem(`microphone refused: ${error.name}: ${error.message}`);
    showNotice("Clank needs permission to use the microphone.");
    setAudioSession("playback");
    setVoiceState("idle");
    lingerThenClose();
    return;
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
  recorder.addEventListener("stop", () => {
    stream.getTracks().forEach((track) => track.stop());
    setAudioSession("playback");
    sendRecording(new Blob(chunks, { type: recorder.mimeType }));
  });
  recorder.start();
  listenTimer = setTimeout(stopListening, MAX_LISTEN_MS);
  if (stopWhenReady) stopListening();
}

function stopListening() {
  clearTimeout(listenTimer);
  if (recorder?.state === "recording") {
    recorder.stop();
    setVoiceState("thinking");
  } else {
    stopWhenReady = true;
  }
}

// One tap turns listening on and the next turns it off. A tap while Clank is
// working or talking stops him instead. The touch itself is cancelled and the
// lift of the finger is what counts, so a phone never treats a press on the
// button as a gesture of its own.
talkButton.addEventListener("touchstart", (event) => event.preventDefault(), { passive: false });
talkButton.addEventListener("contextmenu", (event) => event.preventDefault());

talkButton.addEventListener("pointerup", () => {
  const state = talkButton.dataset.state;
  if (state === "idle") {
    if (earOpen()) listenNow();
    else startListening();
  } else if (state === "listening") {
    if (recorder?.state === "recording" || !earOpen()) stopListening();
    else {
      earSend({ type: "stop" });
      setVoiceState("thinking");
    }
  } else {
    // The speech is cut short and the request is dropped, which ends his work
    // on the server.
    stopSpeaking();
    turnAbort?.abort();
    earSend({ type: "cancel" });
    if (!turnComplete) endWorking(false);
    turnComplete = true;
    setVoiceState("idle");
    lingerThenClose();
  }
});

// ---- Typing to Clank ----
//
// For when nobody can speak or be spoken to. The keyboard button opens the
// conversation panel at the top of the screen with a box to type in; what is
// typed goes to Clank as a spoken request would, and his reply is shown and
// not said. The panel stays until it is closed.

const typeButton = document.getElementById("type");
const compose = document.getElementById("compose");
const composeText = document.getElementById("compose-text");

function typing() {
  return panel.classList.contains("typing");
}

// Open the conversation: everything said to Clank and by him since it began,
// whether it was spoken or typed and whether or not the panel was closed in
// between, with the box to type in. The server keeps it for as long as Clank
// himself can continue it, which is half an hour after the last exchange.
async function openConversation() {
  stopSpeaking();
  openPanel();
  panel.classList.add("typing");
  panelHeld = true;
  compose.hidden = false;
  composeText.focus();
  let past = [];
  try {
    past = (await (await fetch("/api/voice/conversation")).json()).exchanges;
  } catch {
    // Out of reach of the server: show what this display has.
  }
  if (!typing()) return;
  panelLog.replaceChildren();
  heardLine = null;
  replyLine = null;
  activityLine = null;
  for (const exchange of past) {
    line("heard past", exchange.heard);
    line("reply past", exchange.reply);
  }
  if (!turnComplete) {
    // A request he is still working on is not in the server's record yet.
    if (live.heard) heardLine = line("heard", live.heard);
    if (live.reply.trim()) replyLine = line("reply", live.reply);
    showActivity(lastActivity);
  } else if (!past.length) {
    line("notice quiet", "Nothing said lately. Type below, or just talk.");
  }
  scrollPanelToEnd();
}

typeButton.addEventListener("click", () => (typing() ? closePanel() : openConversation()));

async function sendTyped(text) {
  beginTurn();
  live.heard = text;
  turnAbort = new AbortController();
  heardLine = line("heard", text);
  replyLine = null;
  showActivity(lastActivity);
  setVoiceState("thinking");
  try {
    const response = await fetch("/api/voice/text", {
      signal: turnAbort.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, ...currentView() }),
    });
    await readTurn(response);
  } catch (error) {
    if (error.name !== "AbortError") reportProblem(`typed turn failed: ${error.name}: ${error.message}`);
    showNotice(error.name === "AbortError" ? "Stopped." : error.message);
  }
  finishTurn();
}

compose.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = composeText.value.trim();
  // One request at a time; the talk button stops the one in progress.
  if (!text || !turnComplete) return;
  composeText.value = "";
  sendTyped(text);
});

// ---- Hands-free ----
//
// With the server's wake phrase on, the microphone stays open and its sound
// goes to the server over a socket of its own. The server listens for the
// phrase ("Hey Clank"), takes what is said next as the request and ends it
// when the speaker stops, then answers over the same socket with the events a
// tapped request gets. A tap still works, and uses the open microphone too.
// The browser only opens a microphone it has been allowed, so the first
// request on a new device is a tapped one; from then on listening starts by
// itself whenever the page opens.

// The server offers hands-free listening.
let earWanted = false;
// The open microphone: { socket, context, stream }.
let ear = null;
let earOpening = false;
let earRetryMs = 1000;

function earOpen() {
  return ear?.socket.readyState === WebSocket.OPEN;
}

function earSend(message) {
  if (earOpen()) ear.socket.send(JSON.stringify(message));
}

function showArmed() {
  talkButton.dataset.armed = String(earOpen() && ear.context.state === "running");
}

// A short rising pair of notes: Clank is listening.
function chime() {
  const context = ear?.context;
  if (context?.state !== "running") return;
  for (const [pitch, start] of [[660, 0], [880, 0.09]]) {
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.0001, context.currentTime + start);
    volume.gain.exponentialRampToValueAtTime(0.2, context.currentTime + start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + start + 0.16);
    tone.connect(volume).connect(context.destination);
    tone.start(context.currentTime + start);
    tone.stop(context.currentTime + start + 0.18);
  }
}

function closeEar() {
  if (!ear) return;
  ear.stream.getTracks().forEach((track) => track.stop());
  ear.context.close().catch(() => {});
  if (ear.socket.readyState <= WebSocket.OPEN) ear.socket.close();
  ear = null;
  showArmed();
}

async function openEar() {
  if (ear || earOpening || !earWanted || !window.AudioWorkletNode) return;
  earOpening = true;
  try {
    // Never the cause of a permission prompt: that belongs to a tap. Inside
    // Clank's Android app the app itself holds the permission, and the page
    // cannot ask the browser about it.
    if (!window.ClankShell) {
      const permission = await navigator.permissions?.query({ name: "microphone" }).catch(() => null);
      if (permission && permission.state !== "granted") return;
    }
    setAudioSession("play-and-record");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    // The browser converts the microphone to the rate the server wants.
    const context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule("/client/ear-worklet.js");
    const pieces = new AudioWorkletNode(context, "ear");
    // Sound only flows through a node that leads somewhere, so it leads to
    // the speaker at no volume.
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(pieces).connect(silent).connect(context.destination);
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}/ws/listen`);
    ear = { socket, context, stream };
    pieces.port.onmessage = (event) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(event.data);
    };
    context.addEventListener("statechange", showArmed);
    socket.addEventListener("open", () => {
      earRetryMs = 1000;
      earSend({ type: "view", ...currentView() });
      showArmed();
    });
    socket.addEventListener("message", (event) => handleEarEvent(JSON.parse(event.data)));
    socket.addEventListener("close", () => {
      if (ear?.socket !== socket) return;
      closeEar();
      // A request that was under way went with the connection.
      if (!turnComplete) finishTurn();
      else if (talkButton.dataset.state === "listening") setVoiceState("idle");
      setTimeout(openEar, earRetryMs);
      earRetryMs = Math.min(earRetryMs * 2, 30000);
    });
  } catch (error) {
    reportProblem(`hands-free listening could not start: ${error.name}: ${error.message}`);
    // Inside Clank's Android app this is usually the page asking before the
    // person has answered Android's own microphone question; ask again.
    if (window.ClankShell) {
      setTimeout(openEar, earRetryMs);
      earRetryMs = Math.min(earRetryMs * 2, 30000);
    }
  } finally {
    earOpening = false;
  }
}

// Take a request now, with no wake phrase: a tap, or an answer to a question.
function listenNow() {
  stopSpeaking();
  earSend({ type: "view", ...currentView() });
  earSend({ type: "listen" });
  chime();
  setVoiceState("listening");
  beginExchange();
}

function handleEarEvent(event) {
  if (event.type === "wake") {
    stopSpeaking();
    earSend({ type: "view", ...currentView() });
    chime();
    setVoiceState("listening");
    beginExchange();
  } else if (event.type === "nothing") {
    // The phrase and then silence, or a false wake.
    if (!turnComplete) endWorking(false);
    turnComplete = true;
    if (heardLine?.classList.contains("status")) heardLine.remove();
    setVoiceState("idle");
    if (panelLog.childElementCount) lingerThenClose();
    else closePanel();
  } else if (event.type === "heard") {
    beginTurn();
    setVoiceState("thinking");
  } else {
    handleVoiceEvent(event);
    if (event.type === "done" || event.type === "error") finishTurn();
  }
}

// Once a reply has been heard out: listen for the answer if Clank asked
// something, otherwise for the wake phrase again.
function afterReply() {
  if (!earOpen()) return;
  // A typed exchange stays silent: an answer to his question is typed too.
  if (replyLine?.textContent.trim().endsWith("?") && !typing()) {
    earSend({ type: "listen" });
    chime();
    setVoiceState("listening");
  } else {
    earSend({ type: "resume" });
  }
}

// A page that was hidden may have had its microphone taken away.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  ear?.context.resume().catch(() => {});
  openEar();
});

// Typing needs only the server's voice side on. The microphone also needs a
// secure page (HTTPS or localhost).
const canListen = window.isSecureContext && navigator.mediaDevices && window.MediaRecorder;
fetch("/api/voice")
  .then((response) => response.json())
  .then((voice) => {
    typeButton.hidden = !voice.enabled;
    if (!canListen) return;
    talkButton.hidden = !voice.enabled;
    voiceButton.hidden = !voice.enabled;
    earWanted = Boolean(voice.wake);
    if (voice.wake_phrase) talkButton.setAttribute("aria-label", `Talk to Clank, or say "${voice.wake_phrase}"`);
    openEar();
  })
  .catch(() => {});

// ---- The tablet's other apps ----
//
// Inside Clank's Android app the page is given window.ClankShell, which can
// list the tablet's apps and open them. The server passes Clank's requests
// here; a display in an ordinary browser has no shell and stays silent, so
// the server learns nothing answered. Where the app's own service is running
// the server asks that instead, and the page is not involved: Android keeps
// the service going while another app is in front, which it does not promise
// this page.

// The answer when the installed app is older than the ability asked for.
const OLD_SHELL = "update";

function answerShell(message) {
  const shell = window.ClankShell;
  if (!shell) return;
  let result = null;
  try {
    if (message.action === "list_apps") result = JSON.parse(shell.listApps());
    if (message.action === "open_app") result = shell.openApp(String(message.package ?? ""));
    if (message.action === "open_link") {
      const url = String(message.url ?? "");
      if (!message.package) result = shell.openLink(url);
      else result = shell.openLinkIn ? shell.openLinkIn(url, String(message.package)) : OLD_SHELL;
    }
    if (message.action === "link_apps") result = shell.linkApps ? JSON.parse(shell.linkApps(String(message.url ?? ""))) : OLD_SHELL;
    if (message.action === "search_app") {
      result = shell.searchApp ? shell.searchApp(String(message.package ?? ""), String(message.query ?? "")) : OLD_SHELL;
    }
  } catch (error) {
    reportProblem(`shell ${message.action} failed: ${error.message}`);
  }
  fetch("/api/shell/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: message.id, result }),
  }).catch(() => {});
}

// ---- Dimming after dark ----
//
// The server says when it is dark where the display is, and how far to dim.
// A veil is laid over the display then, and lifted for a while by a touch, by
// talking to Clank or by an alarm, so it never has to be read through.

const veil = document.getElementById("veil");
const DIM_CHECK_MS = 5 * 60 * 1000;
const DIM_LIFT_MS = 2 * 60 * 1000;
let dimTo = 0;
let liftedUntil = 0;
let liftTimer = null;

function showDim() {
  const busy = talkButton.dataset.state !== "idle" || ringing.length > 0;
  const dimmed = dimTo > 0 && !busy && Date.now() >= liftedUntil;
  veil.hidden = !dimmed;
  veil.style.opacity = dimmed ? String(dimTo) : "";
}

// Any touch, on the shell or inside a dashboard, brings the brightness back.
function liftDim() {
  if (!dimTo) return;
  liftedUntil = Date.now() + DIM_LIFT_MS;
  clearTimeout(liftTimer);
  liftTimer = setTimeout(showDim, DIM_LIFT_MS + 100);
  showDim();
}

async function checkDim() {
  try {
    const ambient = await (await fetch("/api/ambient")).json();
    dimTo = ambient.night ? Number(ambient.dim) || 0 : 0;
  } catch {
    // Out of reach of the server: stay as we are.
  }
  showDim();
}

checkDim();
setInterval(checkDim, DIM_CHECK_MS);

// ---- Alarms and timers ----
//
// The server keeps them and says when one is ringing; this display makes the
// noise and offers Stop and Snooze. Clank can silence one too, so the noise
// pauses whenever he is listening or talking.

const alarmPanel = document.getElementById("alarm");
const alarmSound = new Audio();
alarmSound.loop = true;
let ringing = [];

// Two short notes and a rest, as a WAV file that loops.
function alarmClip() {
  const sampleRate = 22050;
  const samples = sampleRate;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++) {
    const seconds = index / sampleRate;
    const note = seconds < 0.18 ? 880 : seconds >= 0.26 && seconds < 0.44 ? 1175 : 0;
    const within = seconds < 0.18 ? seconds : seconds - 0.26;
    // Each note fades in and out so that it does not click.
    const shape = note ? Math.min(1, within / 0.01, (0.18 - within) / 0.03) : 0;
    view.setInt16(44 + index * 2, Math.sin(2 * Math.PI * note * seconds) * shape * 0.6 * 32767, true);
  }
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

alarmSound.src = alarmClip();

function soundAlarm() {
  const quietFor = ["listening", "thinking", "speaking"].includes(talkButton.dataset.state);
  if (ringing.length && !quietFor) {
    if (alarmSound.paused) alarmSound.play().catch((error) => reportProblem(`alarm sound refused: ${error.name}: ${error.message}`));
  } else {
    alarmSound.pause();
  }
}

function showAlarms(alarms) {
  ringing = alarms.filter((alarm) => alarm.ringing);
  alarmPanel.hidden = !ringing.length;
  showDim();
  if (ringing.length) {
    const first = ringing[0];
    document.getElementById("alarm-kind").textContent = first.kind === "timer" ? "Timer" : `Alarm · ${first.when}`;
    document.getElementById("alarm-label").textContent = first.label || (first.kind === "timer" ? "Time is up" : "Wake up");
  }
  soundAlarm();
}

function stopAlarms(snoozeMinutes) {
  alarmSound.pause();
  alarmPanel.hidden = true;
  fetch("/api/alarms/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snooze_minutes: snoozeMinutes }),
  }).catch(() => {});
}

document.getElementById("alarm-stop").addEventListener("click", () => stopAlarms(0));
document.getElementById("alarm-snooze").addEventListener("click", () => stopAlarms(9));
// The talk button's colour is the sign that Clank is listening or talking.
new MutationObserver(() => {
  soundAlarm();
  // Clank being spoken to, or answering, lifts the night dimming too.
  if (talkButton.dataset.state !== "idle") liftDim();
  showDim();
}).observe(talkButton, { attributes: true, attributeFilter: ["data-state"] });

// ---- Restart button ----
//
// Changes to the server's code or config (by Clank, or by hand) wait until a
// person presses this. The server tries the new version first and refuses to
// restart into one that would not start.

// ---- Alerts ----
//
// A dashboard can ask to be told about: a service going down, a meeting
// coming up (see desk_display/alerts.py). The server watches and says when
// one is raised and how loudly. A mark is a ring on the dashboard's dot until
// somebody looks at it. A banner is a line across the top as well, and a tap
// on it goes there. A switch also brings the dashboard into view, but only
// when nobody is using the display, and gives the place back afterwards
// unless somebody touches it. In use, a switch is only a banner.

const alertBanner = document.getElementById("alert");
const IDLE_AFTER_MS = 2 * 60000;
const BANNER_MS = 20000;
const SWITCH_STAYS_MS = 90000;
let lastTouch = Date.now();
let openAlerts = [];
let bannerFor = null;
let bannerTimer = null;
// Where the display was before an alert took it elsewhere, and the timer
// that takes it back.
let cameFrom = null;
let returnTimer = null;

function inUse() {
  const busy = !turnComplete || talkButton.dataset.state !== "idle" || ringing.length > 0 || !panel.hidden;
  return busy || Date.now() - lastTouch < IDLE_AFTER_MS;
}

function markDots() {
  for (const [name, entry] of entries) {
    const marked = name !== current && openAlerts.some((alert) => alert.dashboard === name);
    if (marked) entry.dot.dataset.alert = "";
    else delete entry.dot.dataset.alert;
  }
}

// Somebody looking at a dashboard has seen what it had to say. The display
// arriving there by itself is not somebody looking.
function alertsLookedAt() {
  const looking = document.visibilityState === "visible" && Date.now() - lastTouch < IDLE_AFTER_MS;
  if (!looking || !openAlerts.some((alert) => alert.dashboard === current)) return;
  openAlerts = openAlerts.filter((alert) => alert.dashboard !== current);
  fetch("/api/alerts/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dashboard: current }),
  }).catch(() => {});
}

function touched() {
  lastTouch = Date.now();
  // A touch after the display switched by itself means it is wanted here.
  clearTimeout(returnTimer);
  cameFrom = null;
  alertsLookedAt();
}

function goToAlert(alert) {
  if (!entries.has(alert.dashboard)) return;
  show(alert.dashboard, true);
  const frame = entries.get(alert.dashboard).frame.contentWindow;
  if (alert.tab || alert.widget) frame?.postMessage({ type: "arrive", tab: alert.tab, widget: alert.widget }, location.origin);
}

function hideBanner() {
  clearTimeout(bannerTimer);
  alertBanner.hidden = true;
  bannerFor = null;
}

function showBanner(alert) {
  bannerFor = alert;
  document.getElementById("alert-where").textContent = alert.dashboard_title;
  document.getElementById("alert-text").textContent = alert.text;
  alertBanner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(hideBanner, BANNER_MS);
}

document.getElementById("alert-go").addEventListener("click", () => {
  const alert = bannerFor;
  hideBanner();
  if (alert) goToAlert(alert);
});
document.getElementById("alert-close").addEventListener("click", hideBanner);

function takeAlerts(message) {
  openAlerts = Array.isArray(message.open) ? message.open : [];
  const alert = message.raised;
  if (alert && alert.do !== "mark" && alert.do !== "off") {
    // One shown as a sample, because somebody asked to see it, shows in full.
    const free = alert.sample || !inUse();
    if (alert.dashboard !== current || !free) showBanner(alert);
    if (alert.do === "switch" && free && alert.dashboard !== current && entries.has(alert.dashboard)) {
      liftDim();
      const from = cameFrom ?? current;
      goToAlert(alert);
      cameFrom = from;
      clearTimeout(returnTimer);
      returnTimer = setTimeout(() => {
        if (cameFrom && entries.has(cameFrom)) show(cameFrom, true);
        // The widget the alert filled the screen with is put back too.
        if (alert.widget) entries.get(alert.dashboard)?.frame.contentWindow?.postMessage({ type: "maximize", id: null }, location.origin);
        cameFrom = null;
      }, SWITCH_STAYS_MS);
    }
  }
  markDots();
  alertsLookedAt();
}

const RESTART_LABEL = "Restart to apply changes";
const restartButton = document.getElementById("restart");

function showRestart(needed) {
  restartButton.hidden = !needed;
  if (needed && !restartButton.disabled) restartButton.textContent = RESTART_LABEL;
}

restartButton.addEventListener("click", async () => {
  restartButton.disabled = true;
  restartButton.textContent = "Checking…";
  try {
    const response = await fetch("/api/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? "The restart was refused.");
    // The connection drops and comes back; the button goes when the new server says so.
    restartButton.textContent = "Restarting…";
    setTimeout(() => (restartButton.disabled = false), 8000);
  } catch (error) {
    restartButton.disabled = false;
    restartButton.textContent = RESTART_LABEL;
    showNotice(`Not restarted. ${error.message}`);
    lingerThenClose();
  }
});

let retryDelay = 500;
let shellVersion = null;
let boardVersion = null;
// Loading a dozen dashboards at the same moment would stall a tablet, so the
// one in view goes first and the rest follow, nearest first, this far apart.
const BOARD_RELOAD_GAP_MS = 400;

function reloadBoards(version) {
  const here = order.indexOf(current);
  const names = [...order].sort((a, b) => Math.abs(order.indexOf(a) - here) - Math.abs(order.indexOf(b) - here));
  names.forEach((name, turn) => {
    setTimeout(() => {
      const entry = entries.get(name);
      if (!entry) return;
      if (entry.kind !== "layout") {
        entry.frame.src = `/dashboards/${encodeURIComponent(name)}?v=${entry.version}&c=${version}`;
        return;
      }
      // Put back as it was: the widget filling the screen and the tab in view.
      const where = entry.frame.contentWindow?.clankBoard?.where() ?? {};
      const query = new URLSearchParams({ name, c: version });
      if (where.widget) query.set("widget", where.widget);
      if (where.tab) query.set("tab", where.tab);
      entry.frame.src = `/board?${query}`;
    }, turn * BOARD_RELOAD_GAP_MS);
  });
}

// When the server we are talking to started; a different value means it restarted.
let serverStarted = null;

// The server sends a beat every few seconds. A connection that has gone quiet
// for this long is dead without having said so (it happens when the server
// restarts behind Tailscale: the tablet once sat on such a connection for
// good, never hearing of new dashboards), so it is dropped and made again.
const QUIET_TOO_LONG_MS = 60000;
let liveSocket = null;
let lastHeard = Date.now();

setInterval(() => {
  if (!liveSocket || Date.now() - lastHeard < QUIET_TOO_LONG_MS) return;
  const dead = liveSocket;
  liveSocket = null;
  dead.close();
  status.hidden = false;
  connect();
}, 10000);

function connect() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/ws`);
  liveSocket = socket;
  lastHeard = Date.now();
  socket.addEventListener("open", () => {
    status.hidden = true;
    retryDelay = 500;
  });
  socket.addEventListener("message", (event) => {
    lastHeard = Date.now();
    const message = JSON.parse(event.data);
    // Clank asked for a dashboard to be brought into view.
    if (message.type === "show") {
      if (entries.has(message.name)) show(message.name, true);
      else pendingShow = message.name;
      // And for one widget to fill the screen, or for none to.
      const frame = entries.get(message.name)?.frame.contentWindow;
      frame?.postMessage({ type: "arrive", tab: message.tab, values: message.values }, location.origin);
      frame?.postMessage({ type: "maximize", id: message.widget ?? null }, location.origin);
      return;
    }
    if (message.type === "alarms") return showAlarms(message.alarms);
    if (message.type === "alerts") return takeAlerts(message);
    // A source has new data: every dashboard that shows it should hear at once.
    if (message.type === "source") {
      for (const entry of entries.values()) entry.frame.contentWindow?.postMessage(message, location.origin);
      return;
    }
    if (message.type === "shell") return answerShell(message);
    if (message.type !== "dashboards") return;
    // The client's own files changed on the server: load the new ones.
    // The shell's own files changed, or the server restarted: the whole
    // display loads again, once Clank has finished speaking.
    const changed =
      (shellVersion && message.shell_version !== shellVersion) ||
      (serverStarted && message.server_started !== serverStarted);
    if (changed) {
      if (turnComplete && talkButton.dataset.state === "idle") return location.reload();
      reloadWaiting = true;
    } else if (boardVersion && message.board_version !== boardVersion) {
      // Only the dashboards' files changed (a widget, the board, the kit):
      // the dashboards load again at once, and nothing else is disturbed, so
      // a change Clank makes is on screen while he is still talking about it.
      reloadBoards(message.board_version);
    }
    shellVersion = message.shell_version;
    boardVersion = message.board_version;
    serverStarted = message.server_started;
    showRestart(message.restart_needed);
    applyDashboards(message.dashboards);
  });
  socket.addEventListener("close", () => {
    // One already given up on has had its place taken.
    if (socket !== liveSocket) return;
    status.hidden = false;
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  });
}

connect();
