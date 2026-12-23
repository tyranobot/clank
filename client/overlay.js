"use strict";
// The panel Clank's Android app lays over a streaming app (android/.../Hands.java):
// one tab of a dashboard in a frame, standing in for the display's shell in
// the two things that tab needs of it. A widget's request to Clank is sent as
// a typed one, with what he is doing and his reply shown along the top, and
// the frame is loaded again when the dashboard's file changes, which is how
// what Clank fills in appears.
// With &choose=1 it offers every dashboard, and remembers the one chosen:
// what is wanted beside a film or a match is a person's own choice.

const wanted = new URLSearchParams(location.search);
const CHOSEN = "clank-overlay-dashboard";
const choosing = wanted.has("choose");
let dashboard = (choosing && localStorage.getItem(CHOSEN)) || (wanted.get("dashboard") ?? "");
const tab = wanted.get("tab") ?? "";
const CHECK_EVERY_MS = 2000;

// Clank's last reply here, kept on the tablet: shown again when the panel is
// opened again. {asked: the request's start, text, at, done}.
const REPLY = "clank-last-reply";
const REPLY_SHOWN_FOR_MS = 3 * 3600 * 1000;
const keepReply = (asked, text, at, done) => {
  try {
    localStorage.setItem(REPLY, JSON.stringify({ asked: String(asked).slice(0, 60), text, at, done }));
  } catch {
    // Nowhere to keep it: it shows while the panel is open.
  }
};
const said = document.getElementById("said");
const frame = document.getElementById("board");
let busy = false;
let held = "";

function show(text, working) {
  said.textContent = text;
  said.classList.toggle("busy", Boolean(working));
}

const layoutText = () => fetch(`/api/dashboards/${encodeURIComponent(dashboard)}`, { cache: "no-store" }).then((reply) => (reply.ok ? reply.text() : ""));

function loadBoard() {
  frame.src = `/board?${new URLSearchParams({ name: dashboard, tab, c: Date.now() })}`;
}

// Hand Clank a request and show what comes back, a line at a time.
async function ask(text) {
  if (busy) return;
  busy = true;
  show("Asking Clank...", true);
  let reply = "";
  const at = Date.now();
  keepReply(text, "", at, false);
  try {
    const response = await fetch("/api/voice/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: String(text).slice(0, 2000), dashboard, width: window.innerWidth, height: window.innerHeight, quiet: "1" }),
    });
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
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.type === "activity" && !reply) show(`${event.text}...`, true);
        // His reply comes in pieces of a sentence, each in `delta`, to be
        // joined as they are.
        if (event.type === "text" && typeof event.delta === "string") {
          reply += event.delta;
          show(plainReply(reply));
          keepReply(text, plainReply(reply), at, false);
        }
        if (event.type === "error") show(event.message);
      }
    }
    if (!reply) show("Clank had nothing to say.");
  } catch (error) {
    show(error.message);
  }
  keepReply(text, plainReply(reply), at, true);
  busy = false;
}

// A widget's button in the frame asks for Clank, as it would on the display.
window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
  if (event.data?.type === "ask" && typeof event.data.text === "string") ask(event.data.text);
});

document.getElementById("close").addEventListener("click", () => window.ClankOverlay?.close());

// Every dashboard, to choose from, where the panel was opened to offer them:
// a button naming the one showing, which opens a list of them all.
async function offerDashboards() {
  const which = document.getElementById("which");
  const choices = document.getElementById("choices");
  const { dashboards = [] } = await fetch("/api/dashboards", { cache: "no-store" }).then((reply) => reply.json());
  if (!dashboards.some((one) => one.name === dashboard)) dashboard = dashboards[0]?.name ?? "";
  const open = (shown) => {
    choices.hidden = !shown;
    which.setAttribute("aria-expanded", String(shown));
  };
  const name = () => {
    which.textContent = dashboards.find((one) => one.name === dashboard)?.title ?? "Dashboards";
    for (const button of choices.children) button.setAttribute("aria-current", String(button.dataset.name === dashboard));
  };
  for (const one of dashboards) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.name = one.name;
    button.textContent = one.title;
    button.addEventListener("click", async () => {
      dashboard = one.name;
      try {
        localStorage.setItem(CHOSEN, dashboard);
      } catch {
        // Not remembered, then; it still shows.
      }
      name();
      open(false);
      held = await layoutText().catch(() => "");
      loadBoard();
    });
    choices.append(button);
  }
  name();
  which.hidden = false;
  which.addEventListener("click", () => open(choices.hidden));
}

// The last reply, if it is recent, so that closing the panel loses nothing.
function showKept() {
  try {
    const kept = JSON.parse(localStorage.getItem(REPLY) ?? "null");
    if (kept?.done && kept.text && Date.now() - kept.at < REPLY_SHOWN_FOR_MS) show(kept.text);
  } catch {
    // Nothing kept, then.
  }
}

async function begin() {
  showKept();
  if (choosing) await offerDashboards().catch(() => {});
  held = await layoutText().catch(() => "");
  loadBoard();
  setInterval(async () => {
    const now = await layoutText().catch(() => "");
    if (now && now !== held) {
      held = now;
      loadBoard();
    }
  }, CHECK_EVERY_MS);
}

begin();
