"use strict";
// A board to draw and write on with a finger, like a whiteboard on the fridge.
// It works in its tile; filling the screen gives a bigger board. What is drawn
// is kept as a hidden setting (so in the dashboard's companion file), as lines
// of points on a board 1000 wide and 750 tall, cut to a fixed size as it saves.
{
  const WIDE = 1000;
  const TALL = 750;
  const MAX_MARKS = 400; // lines and words on the board at once
  const MAX_POINTS = 12000; // points across every line together
  const MAX_LINE_POINTS = 800; // points in one line
  const MAX_WORDS = 120; // letters in one piece of typed writing
  const INKS = ["text", "red", "peach", "yellow", "green", "blue", "mauve"];
  const PENS = [
    [4, "Fine pen"],
    [9, "Thick pen"],
  ];
  const ERASER_REACH = 18;

  const iconButton = (name, label, onTap) => {
    const button = actionButton("", onTap, "icon-button sk-tool");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.append(icon(name));
    return button;
  };

  // Keep the board inside its limits: oldest marks go first.
  function trimmed(marks) {
    let kept = marks.slice(-MAX_MARKS);
    let total = kept.reduce((sum, mark) => sum + (mark.p?.length ?? 0) / 2, 0);
    while (total > MAX_POINTS && kept.length) {
      total -= (kept[0].p?.length ?? 0) / 2;
      kept = kept.slice(1);
    }
    return kept;
  }

  registerWidget("sketch-board", {
    accent: "var(--yellow)",
    name: "Drawing board",
    description: "Draw or write on it with a finger, or type words onto it. Kept until wiped.",
    title: "Board",
    size: [4, 4],
    settings: [{ key: "marks", label: "Drawing", type: "hidden", default: [] }],
    styles: `
      .sk { display: flex; flex-direction: column; height: 100%; gap: 0.4rem; }
      .sk-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; padding: 3px; }
      .sk-gap { flex: 1; }
      .sk-tool { font-size: 1.1rem; }
      .sk-tool[aria-pressed="true"] { color: var(--on-accent); background: var(--accent); }
      .sk-ink { width: 2.2rem; height: 2.2rem; padding: 0; border: 2px solid var(--line); border-radius: 50%; cursor: pointer; }
      .sk-ink[aria-pressed="true"] { border: 3px solid var(--accent); box-shadow: inset 0 0 0 3px var(--surface); }
      .sk-stage { position: relative; flex: 1; min-height: 0; display: grid; place-items: center; container-type: size; }
      .sk-paper { position: relative; box-sizing: border-box; width: min(100cqw, calc(100cqh * 4 / 3)); height: min(100cqh, calc(100cqw * 3 / 4)); border: 1px solid var(--line); border-radius: 0.6rem; background: var(--mantle, var(--surface)); overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; }
      .sk-paper canvas { display: block; width: 100%; height: 100%; touch-action: none; }
      .sk-hint { position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted); pointer-events: none; font-size: max(0.9rem, min(6cqh, 4cqw)); }
      .sk-words { position: absolute; z-index: 1; min-width: 8rem; max-width: 70%; font-size: 1.1rem; }
      .sk-sure { color: var(--red); }
      .sk-foot { display: flex; flex-wrap: wrap; gap: 0.6rem 1rem; align-items: center; }
    `,
    render({ body, settings, save, maximized, toast }) {
      let marks = Array.isArray(settings.marks) ? settings.marks : [];
      let ink = "text";
      let pen = PENS[0][0];
      let tool = "pen"; // pen, eraser or words
      let live = null; // the line being drawn
      let sure = false;

      const wrap = element("div", "sk");
      wrap.dataset.noswipe = "";
      const tools = element("div", "sk-tools");
      const stage = element("div", "sk-stage");
      const paper = element("div", "sk-paper");
      // The board answers a finger in its tile too, and keeps its own swipes.
      paper.dataset.direct = "";
      paper.dataset.noswipe = "";
      const canvas = element("canvas");
      const hint = element("div", "sk-hint", "Draw here with a finger");
      paper.append(canvas, hint);
      stage.append(paper);
      wrap.append(tools, stage);

      const keep = (next) => {
        marks = trimmed(next);
        save({ marks });
        draw();
      };

      // Colours come from the palette, read when drawn, so a change of flavour
      // repaints the board in its own colours.
      const colour = (name) => getComputedStyle(body).getPropertyValue(`--${name}`).trim() || getComputedStyle(body).color;

      function draw() {
        const box = paper.getBoundingClientRect();
        const ratio = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(box.width * ratio));
        const height = Math.max(1, Math.round(box.height * ratio));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const pen2d = canvas.getContext("2d");
        const scale = width / WIDE;
        pen2d.clearRect(0, 0, width, height);
        pen2d.lineCap = "round";
        pen2d.lineJoin = "round";
        for (const mark of live ? [...marks, live] : marks) {
          pen2d.strokeStyle = pen2d.fillStyle = colour(INKS.includes(mark.c) ? mark.c : "text");
          if (typeof mark.t === "string") {
            pen2d.font = `${Math.round((mark.s || 34) * scale)}px Inter, system-ui, sans-serif`;
            pen2d.textBaseline = "middle";
            pen2d.fillText(mark.t, mark.x * scale, mark.y * scale);
            continue;
          }
          const points = mark.p || [];
          pen2d.lineWidth = (mark.w || 4) * scale;
          pen2d.beginPath();
          pen2d.moveTo(points[0] * scale, points[1] * scale);
          if (points.length === 2) pen2d.lineTo(points[0] * scale + 0.01, points[1] * scale);
          // Smoothed through the midpoints, so a quick line is not jagged.
          for (let i = 2; i < points.length - 2; i += 2) {
            const midX = (points[i] + points[i + 2]) / 2;
            const midY = (points[i + 1] + points[i + 3]) / 2;
            pen2d.quadraticCurveTo(points[i] * scale, points[i + 1] * scale, midX * scale, midY * scale);
          }
          if (points.length > 2) pen2d.lineTo(points.at(-2) * scale, points.at(-1) * scale);
          pen2d.stroke();
        }
        hint.hidden = marks.length > 0 || live !== null;
      }

      // Where a finger is, on the board's own 1000 by 750.
      const spot = (event) => {
        const box = paper.getBoundingClientRect();
        return [
          Math.round(Math.min(WIDE, Math.max(0, ((event.clientX - box.left) / box.width) * WIDE))),
          Math.round(Math.min(TALL, Math.max(0, ((event.clientY - box.top) / box.height) * TALL))),
        ];
      };

      // Take away every mark the eraser passes over.
      const near = (mark, x, y) => {
        if (typeof mark.t === "string") {
          const size = mark.s || 34;
          return x >= mark.x - ERASER_REACH && x <= mark.x + mark.t.length * size * 0.6 + ERASER_REACH && Math.abs(y - mark.y) <= size / 2 + ERASER_REACH;
        }
        const points = mark.p || [];
        for (let i = 0; i < points.length; i += 2) {
          if (Math.hypot(points[i] - x, points[i + 1] - y) <= ERASER_REACH + (mark.w || 4) / 2) return true;
        }
        return false;
      };
      let erased = false;
      const erase = ([x, y]) => {
        const left = marks.filter((mark) => !near(mark, x, y));
        if (left.length !== marks.length) {
          marks = left;
          erased = true;
          draw();
        }
      };

      // Typing onto the board: a box where the finger landed; Enter or
      // tapping away puts the words there.
      function typeAt(event, [x, y]) {
        const box = paper.getBoundingClientRect();
        const field = element("input", "text-input sk-words");
        field.type = "text";
        field.maxLength = MAX_WORDS;
        field.placeholder = "Type, then Enter";
        field.style.left = `${Math.min(event.clientX - box.left, box.width * 0.3)}px`;
        field.style.top = `${Math.max(0, event.clientY - box.top - 18)}px`;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          const words = field.value.trim().slice(0, MAX_WORDS);
          field.remove();
          if (words) keep([...marks, { t: words, x, y, c: ink, s: pen > 5 ? 48 : 34 }]);
        };
        field.addEventListener("keydown", (key) => {
          if (key.key === "Enter") finish();
          if (key.key === "Escape") {
            done = true;
            field.remove();
          }
        });
        field.addEventListener("blur", finish);
        paper.append(field);
        setTimeout(() => field.focus(), 0);
      }

      paper.addEventListener("pointerdown", (event) => {
        if (!event.isPrimary || event.target !== canvas) return;
        // The finger is the board's: no scrolling, no hold-to-edit, no swipe.
        event.stopPropagation();
        event.preventDefault();
        const at = spot(event);
        if (tool === "words") return typeAt(event, at);
        canvas.setPointerCapture(event.pointerId);
        if (tool === "eraser") {
          erased = false;
          erase(at);
          return;
        }
        live = { c: ink, w: pen, p: at };
        draw();
      });
      paper.addEventListener("pointermove", (event) => {
        if (!event.isPrimary || !canvas.hasPointerCapture(event.pointerId)) return;
        event.preventDefault();
        const at = spot(event);
        if (tool === "eraser") return erase(at);
        if (!live || live.p.length >= MAX_LINE_POINTS * 2) return;
        const [lastX, lastY] = live.p.slice(-2);
        if (Math.hypot(at[0] - lastX, at[1] - lastY) < 3) return;
        live.p.push(...at);
        draw();
      });
      const lift = (event) => {
        if (!event.isPrimary) return;
        if (tool === "eraser") {
          if (erased) keep(marks);
          erased = false;
          return;
        }
        if (!live) return;
        const line = live;
        live = null;
        keep([...marks, line]);
      };
      paper.addEventListener("pointerup", lift);
      paper.addEventListener("pointercancel", lift);
      // A tap on the board must not also count as a tap on the tile.
      paper.addEventListener("click", (event) => event.stopPropagation());

      function drawTools() {
        const inks = INKS.map((name) => {
          const swatch = element("button", "sk-ink");
          swatch.type = "button";
          swatch.dataset.direct = "";
          swatch.style.background = `var(--${name})`;
          swatch.setAttribute("aria-label", name === "text" ? "Plain ink" : `${name} ink`);
          swatch.setAttribute("aria-pressed", String(ink === name && tool !== "eraser"));
          swatch.addEventListener("click", (event) => {
            event.stopPropagation();
            ink = name;
            if (tool === "eraser") tool = "pen";
            drawTools();
          });
          return swatch;
        });
        const choose = (name, label, which) => {
          const button = iconButton(name, label, () => {
            tool = which;
            drawTools();
          });
          button.setAttribute("aria-pressed", String(tool === which));
          return button;
        };
        const thick = iconButton(pen > 5 ? "brush" : "pen-line", pen > 5 ? "Thick pen (tap for fine)" : "Fine pen (tap for thick)", () => {
          pen = pen > 5 ? PENS[0][0] : PENS[1][0];
          drawTools();
        });
        const undo = iconButton("undo-2", "Undo", () => marks.length && keep(marks.slice(0, -1)));
        // Wiping asks twice, in place: one tap arms it, the second wipes.
        const wipe = iconButton("trash-2", sure ? "Tap again to wipe the board" : "Wipe the board", () => {
          if (!marks.length) return;
          if (!sure) {
            sure = true;
            drawTools();
            setTimeout(() => {
              if (!sure || !wipe.isConnected) return;
              sure = false;
              drawTools();
            }, 3000);
            return;
          }
          sure = false;
          keep([]);
          drawTools();
          toast("The board is wiped clean");
        });
        if (sure) wipe.classList.add("sk-sure");
        tools.replaceChildren(
          choose("pencil", "Draw", "pen"),
          choose("type", "Type words onto the board", "words"),
          choose("eraser", "Rub out", "eraser"),
          thick,
          ...inks,
          element("span", "sk-gap"),
          undo,
          wipe
        );
      }

      drawTools();
      if (maximized) {
        const foot = element("div", "sk-foot muted");
        const lines = marks.filter((mark) => typeof mark.t !== "string").length;
        foot.append(
          element(
            "span",
            "",
            `Draw with the pencil, tap the T then the board to type, and rub out with the eraser. ${lines} ${lines === 1 ? "line" : "lines"} and ${marks.length - lines} typed on the board now.`
          )
        );
        wrap.append(foot);
      }
      body.replaceChildren(wrap);
      new ResizeObserver(() => body.isConnected && draw()).observe(paper);
      requestAnimationFrame(draw);
    },
  });
}
