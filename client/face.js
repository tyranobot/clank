"use strict";
// Clank's head: a frame with a dark visor in it, and lights for eyes. The same
// one is on his button (client.js) and on his own page (widgets/clank-face.js),
// and the app's icon is a still of it (icon.svg). How each face looks, and how
// one becomes the next, is in face.css.
//
//   const head = clankHead()
//   head.node                 the drawing, to put on the page
//   head.wear("listening")    waiting, listening, thinking, speaking, pleased
//                             or asleep
//   head.say(0.6)             how far his mouth is open, 0 to 1; with nothing
//                             given, it moves by itself while he speaks
//   head.blink()              once, if his eyes are open

const HEAD_BLINK_MS = 150;

function clankHead(className = "") {
  const shape = (name, attributes, ...inside) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...inside);
    return node;
  };
  const eyes = [8.4, 15.6].map((x) => shape("rect", { class: "head-eye", x: x - 1.35, y: 13, width: 2.7, height: 4, rx: 1.35 }));
  const smile = shape("path", { class: "head-smile", d: "M6.2 16.2q2.2 -3.7 4.4 0M13.4 16.2q2.2 -3.7 4.4 0" });
  const mouth = shape("rect", { class: "head-mouth", x: 9.2, y: 15.3, width: 5.6, height: 3.4, rx: 1.5 });
  const node = shape("svg", { viewBox: "0 0 24 24", class: `clank-head ${className}`.trim(), "aria-hidden": "true", "data-face": "waiting" },
    shape("path", {
      "fill-rule": "evenodd",
      d: "M5.6 8.4h12.8a3.6 3.6 0 0 1 3.6 3.6v6a3.6 3.6 0 0 1-3.6 3.6H5.6A3.6 3.6 0 0 1 2 18v-6a3.6 3.6 0 0 1 3.6-3.6z M6.1 10.4A2.1 2.1 0 0 0 4 12.5v5a2.1 2.1 0 0 0 2.1 2.1h11.8a2.1 2.1 0 0 0 2.1-2.1v-5a2.1 2.1 0 0 0-2.1-2.1z",
    }),
    shape("rect", { x: 11.3, y: 4.6, width: 1.4, height: 4.2 }),
    shape("circle", { class: "antenna", cx: 12, cy: 3.7, r: 1.7 }),
    shape("g", { class: "head-eyes" }, ...eyes),
    smile,
    mouth,
  );
  let blinking = null;
  return {
    node,
    wear(face) {
      if (node.dataset.face !== face) node.dataset.face = face;
      if (face !== "speaking") this.say(null);
    },
    say(open) {
      node.toggleAttribute("data-heard", open !== null);
      mouth.style.setProperty("--open", (open ?? 0).toFixed(2));
    },
    blink() {
      clearTimeout(blinking);
      node.dataset.blink = "";
      blinking = setTimeout(() => delete node.dataset.blink, HEAD_BLINK_MS);
    },
  };
}

// How loud speech is as it goes, from a WAV file's own bytes: one number, 0 to
// 1, for each `step` of a second. Null for a file of another kind.
function speechLevels(bytes, step = 0.05) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 44 || word(0) !== "RIFF") return null;
  let at = 12;
  let rate = 0;
  let channels = 1;
  while (at + 8 <= bytes.length) {
    const size = view.getUint32(at + 4, true);
    if (word(at) === "fmt ") {
      if (view.getUint16(at + 8, true) !== 1 || view.getUint16(at + 22, true) !== 16) return null;
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
    }
    if (word(at) === "data") break;
    at += 8 + size + (size % 2);
  }
  if (!rate || at + 8 > bytes.length) return null;
  const samples = Math.floor((bytes.length - at - 8) / 2);
  const each = Math.max(1, Math.round(rate * step) * channels);
  const levels = [];
  for (let from = 0; from < samples; from += each) {
    let sum = 0;
    let count = 0;
    // Every fourth sample is enough to tell loud from quiet.
    for (let one = from; one < Math.min(samples, from + each); one += 4, count += 1) sum += (view.getInt16(at + 8 + one * 2, true) / 32768) ** 2;
    levels.push(Math.sqrt(sum / count));
  }
  const loudest = Math.max(0.02, ...levels);
  return levels.map((level) => Math.min(1, (level / loudest) * 1.15));
}
