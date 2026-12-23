"use strict";
// Clank's head: a frame with a dark visor in it, and lights for eyes. The same
// one is on his button (client.js) and on his own page (widgets/clank-face.js),
// and the app's icon is a picture of it (icon.svg). What his eyes do is in
// face.css. They change once as he goes from one thing to another and are
// otherwise still: what moves is the button round them.
//
//   const head = clankHead()
//   head.node                 the drawing, to put on the page
//   head.wear("listening")    waiting, listening, thinking, speaking or asleep

function clankHead(className = "") {
  const shape = (name, attributes, ...inside) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...inside);
    return node;
  };
  const eyes = [8.4, 15.6].map((x) => shape("rect", { class: "head-eye", x: x - 1.35, y: 13, width: 2.7, height: 4, rx: 1.35 }));
  const node = shape("svg", { viewBox: "0 0 24 24", class: `clank-head ${className}`.trim(), "aria-hidden": "true", "data-face": "waiting" },
    shape("path", {
      "fill-rule": "evenodd",
      d: "M5.6 8.4h12.8a3.6 3.6 0 0 1 3.6 3.6v6a3.6 3.6 0 0 1-3.6 3.6H5.6A3.6 3.6 0 0 1 2 18v-6a3.6 3.6 0 0 1 3.6-3.6z M6.1 10.4A2.1 2.1 0 0 0 4 12.5v5a2.1 2.1 0 0 0 2.1 2.1h11.8a2.1 2.1 0 0 0 2.1-2.1v-5a2.1 2.1 0 0 0-2.1-2.1z",
    }),
    shape("rect", { x: 11.3, y: 4.6, width: 1.4, height: 4.2 }),
    shape("circle", { cx: 12, cy: 3.7, r: 1.7 }),
    shape("g", { class: "head-eyes" }, ...eyes),
  );
  return {
    node,
    wear(face) {
      if (node.dataset.face !== face) node.dataset.face = face;
    },
  };
}
