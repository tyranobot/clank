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
function setAudioSession(type) {
  if (navigator.audioSession) navigator.audioSession.type = type;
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

function stopSpeaking() {
  speechQueue.forEach((url) => URL.revokeObjectURL(url));
  speechQueue = [];
  speechPlaying = false;
  speechBlocked = false;
  speaker.pause();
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
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  speechQueue.push(URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })));
  if (!speechPlaying && !speechBlocked) playNextSpeech();
}

// ---- A turn ----

function handleVoiceEvent(event) {
  if (event.type === "transcript") showHeard(event.text);
  if (event.type === "text") appendReply(event.delta);
  if (event.type === "audio") queueSpeech(event.data);
  if (event.type === "error") showNotice(event.message);
}

function finishTurn() {
  turnComplete = true;
  if (!speechPlaying && !speechBlocked) speechFinished();
}

async function sendRecording(recording) {
  turnComplete = false;
  turnAbort = new AbortController();
  try {
    // The size of the dashboard on this device goes along, so the server can
    // draw the same view for Clank to look at.
    const view = entries.get(current)?.frame.getBoundingClientRect();
    const query = new URLSearchParams({
      dashboard: current ?? "",
      width: Math.round(view?.width ?? window.innerWidth),
      height: Math.round(view?.height ?? window.innerHeight),
    });
    const response = await fetch(`/api/voice/turn?${query}`, {
      signal: turnAbort.signal,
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
      lines.filter(Boolean).forEach((text) => handleVoiceEvent(JSON.parse(text)));
    }
  } catch (error) {
    if (error.name !== "AbortError") reportProblem(`voice turn failed: ${error.name}: ${error.message}`);
    showNotice(error.name === "AbortError" ? "Stopped." : error.message);
  }
  finishTurn();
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
    startListening();
  } else if (state === "listening") {
    stopListening();
  } else {
    // The speech is cut short and the request is dropped, which ends his work
    // on the server.
    stopSpeaking();
    turnAbort?.abort();
    setVoiceState("idle");
    lingerThenClose();
  }
});

// The microphone needs a secure page (HTTPS or localhost) and the server's voice side on.
if (window.isSecureContext && navigator.mediaDevices && window.MediaRecorder) {
  fetch("/api/voice")
    .then((response) => response.json())
    .then((voice) => (talkButton.hidden = !voice.enabled))
    .catch(() => {});
}

// ---- Restart button ----
//
// Changes to the server's code or config (by Clank, or by hand) wait until a
// person presses this. The server tries the new version first and refuses to
// restart into one that would not start.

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
let clientVersion = null;
// When the server we are talking to started; a different value means it restarted.
let serverStarted = null;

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
    const changed =
      (clientVersion && message.client_version !== clientVersion) ||
      (serverStarted && message.server_started !== serverStarted);
    if (changed) {
      if (turnComplete && talkButton.dataset.state === "idle") return location.reload();
      reloadWaiting = true;
    }
    clientVersion = message.client_version;
    serverStarted = message.server_started;
    showRestart(message.restart_needed);
    applyDashboards(message.dashboards);
  });
  socket.addEventListener("close", () => {
    status.hidden = false;
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  });
}

connect();
