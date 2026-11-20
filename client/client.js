// Thin client: keeps one iframe per dashboard in a swipeable strip. A page
// (free-form HTML) is reloaded when its file changes; a layout (widget board)
// is told to re-read its file so it can update in place.

const track = document.getElementById("track");
const dots = document.getElementById("dots");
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
  try {
    localStorage.setItem(CURRENT_KEY, name);
  } catch {
    // Storage can be unavailable (private window); the display still works.
  }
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
  // Moving an iframe in the DOM reloads it, so only re-append when the order changed.
  if (names.join("/") !== order.join("/")) {
    for (const name of names) {
      const entry = entries.get(name);
      track.appendChild(entry.frame);
      dots.appendChild(entry.dot);
    }
    order = names;
  }
  if (pendingShow && entries.has(pendingShow)) {
    current = pendingShow;
    pendingShow = null;
  }
  show(entries.has(current) ? current : names[0], false);
}

function step(offset) {
  const next = order[order.indexOf(current) + offset];
  if (next) show(next, true);
}

track.addEventListener("scroll", () => {
  const name = order[Math.round(track.scrollLeft / track.clientWidth)];
  if (name && name !== current) setCurrent(name);
});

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
// Tap the button, speak, tap again. The recording goes to the server, which
// answers with a stream of JSON lines: what it heard, the reply as it is
// written, and the reply's speech one sentence at a time.

const MAX_LISTEN_MS = 30000;
// A press shorter than this is a tap (tap again to finish); longer is
// push-to-talk (let go to finish).
const HOLD_TO_TALK_MS = 400;
const ANSWER_LINGER_MS = 7000;
const ANSWER_FADE_MS = 500;
const LISTENING_TEXT = "Listening…";
const talkButton = document.getElementById("talk");
const answerCard = document.getElementById("answer");
const answerHeard = document.getElementById("answer-heard");
const answerReply = document.getElementById("answer-reply");
let recorder = null;
let pressStartedAt = 0;
let pressBeganListening = false;
// Set when the finger lifts before the microphone has finished opening.
let stopWhenReady = false;
let listenTimer = null;
let hideTimer = null;
let audioContext = null;
let playingSources = [];
// Speech is decoded and queued in order; this is when the last queued piece ends.
let speechEndsAt = 0;
let speechQueue = Promise.resolve();

function setVoiceState(state) {
  talkButton.dataset.state = state;
}

function showAnswer(heard, reply) {
  clearTimeout(hideTimer);
  answerHeard.textContent = heard;
  // What the person said is shown in quotation marks; status text is not.
  answerHeard.classList.toggle("quoted", Boolean(heard) && heard !== LISTENING_TEXT);
  answerReply.textContent = reply;
  answerCard.classList.remove("leaving");
  answerCard.hidden = false;
}

function hideAnswerSoon() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    answerCard.classList.add("leaving");
    hideTimer = setTimeout(() => (answerCard.hidden = true), ANSWER_FADE_MS);
  }, ANSWER_LINGER_MS);
}

function stopSpeaking() {
  playingSources.forEach((source) => source.stop());
  playingSources = [];
  speechEndsAt = 0;
}

function queueSpeech(base64) {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  speechQueue = speechQueue
    .then(() => audioContext.decodeAudioData(bytes.buffer))
    .then((buffer) => {
      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);
      const startAt = Math.max(audioContext.currentTime, speechEndsAt);
      source.start(startAt);
      speechEndsAt = startAt + buffer.duration;
      playingSources.push(source);
      setVoiceState("speaking");
    })
    .catch(() => {});
}

function handleVoiceEvent(event) {
  if (event.type === "transcript") showAnswer(event.text, "");
  if (event.type === "text") {
    const piece = document.createElement("span");
    piece.textContent = event.delta;
    answerReply.append(piece);
  }
  if (event.type === "audio") queueSpeech(event.data);
  if (event.type === "error") {
    showAnswer(answerHeard.textContent === LISTENING_TEXT ? "" : answerHeard.textContent, event.message);
  }
}

async function finishTurn() {
  await speechQueue;
  const remaining = Math.max(0, speechEndsAt - audioContext.currentTime);
  setTimeout(() => {
    if (talkButton.dataset.state !== "listening") setVoiceState("idle");
    hideAnswerSoon();
  }, remaining * 1000);
}

async function sendRecording(recording) {
  try {
    const response = await fetch(`/api/voice/turn?dashboard=${encodeURIComponent(current ?? "")}`, {
      method: "POST",
      headers: { "Content-Type": recording.type.split(";")[0] || "audio/webm" },
      body: recording,
    });
    if (!response.ok) throw new Error("Voice is not available right now.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop();
      lines.filter(Boolean).forEach((line) => handleVoiceEvent(JSON.parse(line)));
    }
  } catch (error) {
    showAnswer("", error.message);
  }
  finishTurn();
}

// Browsers only let a page play sound once a touch has finished on it, so this
// runs when the finger lifts, well before any reply needs to be spoken.
function unlockAudio() {
  audioContext ??= new AudioContext();
  audioContext.resume();
}

async function startListening() {
  stopSpeaking();
  stopWhenReady = false;
  setVoiceState("listening");
  showAnswer(LISTENING_TEXT, "");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    showAnswer("", "Clank needs permission to use the microphone.");
    setVoiceState("idle");
    hideAnswerSoon();
    return;
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
  recorder.addEventListener("stop", () => {
    stream.getTracks().forEach((track) => track.stop());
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

// The button works two ways: tap to start and tap again to finish, or hold it
// down while speaking and let go. Pointer events are handled directly, and the
// touch itself is cancelled, so a phone never treats a long press on the button
// as its own gesture (selection, callout, press effects).
talkButton.addEventListener("touchstart", (event) => event.preventDefault(), { passive: false });
talkButton.addEventListener("contextmenu", (event) => event.preventDefault());

talkButton.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  talkButton.setPointerCapture(event.pointerId);
  pressStartedAt = performance.now();
  pressBeganListening = talkButton.dataset.state === "idle";
  if (pressBeganListening) startListening();
});

talkButton.addEventListener("pointerup", () => {
  unlockAudio();
  const state = talkButton.dataset.state;
  if (pressBeganListening) {
    if (performance.now() - pressStartedAt >= HOLD_TO_TALK_MS) stopListening();
  } else if (state === "listening") {
    stopListening();
  } else if (state === "speaking") {
    // A tap while Clank is talking cuts the answer short.
    stopSpeaking();
    setVoiceState("idle");
    hideAnswerSoon();
  }
});

talkButton.addEventListener("pointercancel", () => {
  if (pressBeganListening) stopListening();
});

// The microphone needs a secure page (HTTPS or localhost) and the server's voice side on.
if (window.isSecureContext && navigator.mediaDevices && window.MediaRecorder) {
  fetch("/api/voice")
    .then((response) => response.json())
    .then((voice) => (talkButton.hidden = !voice.enabled))
    .catch(() => {});
}

let retryDelay = 500;
let clientVersion = null;

function connect() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/ws`);
  socket.addEventListener("open", () => {
    status.hidden = true;
    retryDelay = 500;
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.type !== "dashboards") return;
    // The client's own files changed on the server: load the new ones.
    if (clientVersion && message.client_version !== clientVersion) return location.reload();
    clientVersion = message.client_version;
    applyDashboards(message.dashboards);
  });
  socket.addEventListener("close", () => {
    status.hidden = false;
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  });
}

connect();
