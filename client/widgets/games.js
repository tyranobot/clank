"use strict";
// Small games to play on the display: 2048, minesweeper, noughts and crosses
// against Clank, a memory match, lights out, a reaction test and an echo of
// lit pads. Each one plays in its tile; filling the screen adds a choice of
// difficulty, the records kept so far and how to play. What a game keeps (the
// game in progress and its records) is a hidden setting of fixed size, so it
// lives in the dashboard's companion file and never grows.
{
  const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
  const shuffle = (list) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  };
  const clock = (ms) => {
    const total = Math.max(0, Math.floor(ms / 1000));
    return total < 60 ? `${total}s` : `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  };
  // A round button with a Lucide icon, for a game's own tools.
  const iconButton = (name, label, onTap) => {
    const button = actionButton("", onTap, "icon-button gm-icon");
    button.setAttribute("aria-label", label);
    button.append(icon(name));
    return button;
  };
  // A timer that does nothing once the widget has been drawn again.
  const laterFor = (body) => (ms, fn) => setTimeout(() => body.isConnected && fn(), ms);

  // The shape every game shares: a line of status with its buttons, the board
  // as large a square as fits, and, filling the screen, more below it. Swipes
  // on a game are the game's own, never a change of difficulty.
  function gameFrame({ status, tools = [], stage, more = [] }) {
    const wrap = element("div", "gm");
    wrap.dataset.noswipe = "";
    const top = element("div", "gm-top");
    const toolbox = element("div", "gm-tools");
    toolbox.append(...tools);
    top.append(status, toolbox);
    const holder = element("div", "gm-stage");
    holder.append(stage);
    wrap.append(top, holder);
    if (more.length) {
      const below = element("div", "gm-more");
      below.append(...more);
      wrap.append(below);
    }
    return wrap;
  }

  const rulesButton = (detail, title, rules, records) =>
    actionButton("How to play", () =>
      detail(title, (content) => {
        content.append(element("p", "gm-rules", rules), facts(records()));
      })
    );

  // A cover over a finished board, with a button to play again.
  function cover(words, again) {
    const over = element("div", "gm-over");
    over.append(element("div", "", words), actionButton("Play again", again, "button primary"));
    return over;
  }

  const SHARED = `
    .gm { display: flex; flex-direction: column; height: 100%; gap: 0.4rem; }
    .gm-top { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-height: 2.4rem; }
    .gm-status { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: max(0.9rem, min(7cqh, 5.5cqw)); font-variant-numeric: tabular-nums; }
    .gm-status .icon { vertical-align: -0.12em; }
    .gm-label { color: var(--muted); }
    .gm-tools { display: flex; flex: none; gap: 0.3rem; }
    .gm-icon { font-size: 1.15rem; }
    .gm-tools .icon-button[aria-pressed="true"] { color: var(--on-accent); background: var(--accent); }
    .gm-stage { flex: 1; min-height: 0; display: grid; place-items: center; container-type: size; }
    .gm-board { position: relative; box-sizing: border-box; width: min(100cqw, 100cqh); height: min(100cqw, 100cqh); display: grid; gap: min(1.4cqw, 1.4cqh); user-select: none; -webkit-user-select: none; touch-action: manipulation; }
    .gm-more { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem 1rem; }
    .gm-more .facts { flex: 1 1 22rem; }
    .gm-over { position: absolute; inset: 0; z-index: 1; display: grid; place-content: center; justify-items: center; gap: 0.7rem; padding: 1rem; border-radius: 0.6rem; background: color-mix(in srgb, var(--bg) 80%, transparent); font-size: max(1rem, min(7cqw, 7cqh)); text-align: center; animation: gm-fade 0.25s ease; }
    .gm-rules { max-width: 42rem; line-height: 1.5; }
    @keyframes gm-pop { from { transform: scale(0.6); } to { transform: scale(1); } }
    @keyframes gm-fade { from { opacity: 0; } to { opacity: 1; } }
  `;

  // ---------------------------------------------------------------- 2048

  const LINES_2048 = {
    left: (k) => [0, 1, 2, 3].map((c) => k * 4 + c),
    right: (k) => [3, 2, 1, 0].map((c) => k * 4 + c),
    up: (k) => [0, 1, 2, 3].map((r) => r * 4 + k),
    down: (k) => [3, 2, 1, 0].map((r) => r * 4 + k),
  };

  // Slide one line towards its start, joining equal neighbours once each.
  function slideLine(values) {
    const tiles = values.filter(Boolean);
    const out = [];
    const joined = [];
    let gained = 0;
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i] === tiles[i + 1]) {
        out.push(tiles[i] * 2);
        gained += tiles[i] * 2;
        joined.push(out.length - 1);
        i++;
      } else out.push(tiles[i]);
    }
    while (out.length < 4) out.push(0);
    return { out, gained, joined };
  }

  function shift(cells, way) {
    const next = cells.slice();
    const popped = new Set();
    let gained = 0;
    for (let k = 0; k < 4; k++) {
      const line = LINES_2048[way](k);
      const result = slideLine(line.map((at) => cells[at]));
      line.forEach((at, place) => (next[at] = result.out[place]));
      result.joined.forEach((place) => popped.add(line[place]));
      gained += result.gained;
    }
    return { next, gained, popped, moved: next.some((value, at) => value !== cells[at]) };
  }

  function spawn(cells) {
    const empty = cells.flatMap((value, at) => (value ? [] : [at]));
    if (!empty.length) return -1;
    const at = pickOne(empty);
    cells[at] = Math.random() < 0.9 ? 2 : 4;
    return at;
  }

  const stuck = (cells) => !Object.keys(LINES_2048).some((way) => shift(cells, way).moved);
  const TILE_COLOURS = { 8: "peach", 16: "maroon", 32: "red", 64: "flamingo", 128: "yellow", 256: "green", 512: "teal", 1024: "sky", 2048: "mauve", 4096: "lavender" };

  registerWidget("game-2048", {
    name: "2048",
    description: "Swipe to slide the tiles; two the same join into one. Reach 2048.",
    accent: "var(--peach)",
    title: "2048",
    size: [4, 5],
    settings: [
      { key: "game", type: "hidden", default: null },
      { key: "best", type: "hidden", default: 0 },
      { key: "record", type: "hidden", default: {} },
    ],
    styles:
      SHARED +
      `
      .g2048-board { grid-template: repeat(4, 1fr) / repeat(4, 1fr); padding: min(1.4cqw, 1.4cqh); border-radius: 0.7rem; background: var(--inset); touch-action: none; }
      .g2048-cell { display: grid; place-items: center; border-radius: 0.45rem; background: var(--surface); font-size: min(9cqw, 9cqh); font-weight: 700; font-variant-numeric: tabular-nums; }
      .g2048-cell.long { font-size: min(6.5cqw, 6.5cqh); }
      .g2048-v2 { background: var(--line); }
      .g2048-v4 { background: var(--overlay); }
      .g2048-hot { color: var(--on-accent); }
      .g2048-born, .g2048-pop { animation: gm-pop 0.14s ease-out; }
    `,
    render({ body, settings, save, maximized, number, detail, notice }) {
      const fresh = () => {
        const cells = Array(16).fill(0);
        spawn(cells);
        spawn(cells);
        return { cells, score: 0, over: false, won: false };
      };
      let game = settings.game?.cells?.length === 16 ? settings.game : fresh();
      let born = -1;
      let popped = new Set();

      const status = element("div", "gm-status");
      const board = element("div", "gm-board g2048-board");
      // Played by swiping, in the tile as well: the board keeps its swipes.
      board.dataset.direct = "";
      board.dataset.noswipe = "";
      let from = null;
      board.addEventListener("pointerdown", (event) => (from = { x: event.clientX, y: event.clientY }));
      board.addEventListener("pointercancel", () => (from = null));
      board.addEventListener("pointerup", (event) => {
        if (!from) return;
        const across = event.clientX - from.x;
        const down = event.clientY - from.y;
        from = null;
        if (Math.max(Math.abs(across), Math.abs(down)) < 24) return;
        move(Math.abs(across) > Math.abs(down) ? (across > 0 ? "right" : "left") : down > 0 ? "down" : "up");
      });
      // Arrow keys too, for a keyboard; the listener lets go once redrawn.
      const keys = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
      const onKey = (event) => {
        if (!board.isConnected) return document.removeEventListener("keydown", onKey);
        if (maximized && keys[event.key]) {
          event.preventDefault();
          move(keys[event.key]);
        }
      };
      document.addEventListener("keydown", onKey);

      const restart = () => {
        game = fresh();
        save({ game });
        draw();
      };

      function move(way) {
        if (game.over) return;
        const result = shift(game.cells, way);
        if (!result.moved) return;
        born = spawn(result.next);
        popped = result.popped;
        const record = { ...settings.record };
        const top = Math.max(...result.next);
        let won = game.won;
        if (top >= 2048 && !won) {
          won = true;
          record.reached = (record.reached || 0) + 1;
          notice();
        }
        record.biggest = Math.max(record.biggest || 0, top);
        const over = stuck(result.next);
        if (over) record.finished = (record.finished || 0) + 1;
        game = { cells: result.next, score: game.score + result.gained, over, won };
        save({ game, best: Math.max(settings.best || 0, game.score), record });
        draw();
      }

      const records = () => [
        ["Best score", String(settings.best || 0)],
        ["Biggest tile", String(settings.record.biggest || Math.max(...game.cells))],
        ["Reached 2048", String(settings.record.reached || 0)],
        ["Games finished", String(settings.record.finished || 0)],
      ];

      function draw() {
        status.replaceChildren(element("span", "gm-label", "Score "), number("score", game.score), element("span", "gm-label", ` · Best ${Math.max(settings.best || 0, game.score)}`));
        board.replaceChildren(
          ...game.cells.map((value, at) => {
            const cell = element("div", "g2048-cell", value ? String(value) : "");
            if (value === 2 || value === 4) cell.classList.add(`g2048-v${value}`);
            const colour = TILE_COLOURS[Math.min(value, 4096)];
            if (colour) {
              cell.classList.add("g2048-hot");
              cell.style.background = `var(--${colour})`;
            }
            if (value >= 1000) cell.classList.add("long");
            if (at === born) cell.classList.add("g2048-born");
            if (popped.has(at)) cell.classList.add("g2048-pop");
            return cell;
          })
        );
        if (game.over) board.append(cover(`No more moves. You scored ${game.score}.`, restart));
        born = -1;
        popped = new Set();
      }

      body.replaceChildren(
        gameFrame({
          status,
          tools: [iconButton("rotate-ccw", "New game", restart)],
          stage: board,
          more: maximized
            ? [
                facts(records()),
                rulesButton(detail, "2048", "Swipe up, down, left or right and every tile slides as far as it can. Two tiles with the same number that meet join into one, worth their sum. A new 2 or 4 appears after each move. Reach the 2048 tile, then keep going for a higher score; the game ends when nothing can move.", records),
              ]
            : [],
        })
      );
      draw();
    },
  });

  // --------------------------------------------------------- Minesweeper

  const MINE_LEVELS = {
    easy: { n: 9, mines: 10, label: "Easy" },
    medium: { n: 12, mines: 24, label: "Medium" },
    hard: { n: 16, mines: 40, label: "Hard" },
  };
  const MINE_NUMBER_COLOURS = ["", "blue", "green", "red", "mauve", "maroon", "teal", "text", "muted"];

  const around = (at, n) => {
    const row = Math.floor(at / n);
    const col = at % n;
    const found = [];
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        const r = row + dr;
        const c = col + dc;
        if ((dr || dc) && r >= 0 && c >= 0 && r < n && c < n) found.push(r * n + c);
      }
    return found;
  };

  registerWidget("game-mines", {
    name: "Minesweeper",
    description: "Open every square without a mine. Numbers say how many mines touch a square.",
    accent: "var(--red)",
    title: "Minesweeper",
    size: [4, 5],
    settings: [
      { key: "game", type: "hidden", default: null },
      { key: "record", type: "hidden", default: {} },
    ],
    styles: `
      .mines-board { grid-template: repeat(var(--n), 1fr) / repeat(var(--n), 1fr); gap: 2px; font-size: calc(min(100cqw, 100cqh) / var(--n) * 0.55); font-weight: 700; }
      .mines-cell { display: grid; place-items: center; border-radius: 3px; background: var(--overlay); cursor: pointer; }
      .mines-open { background: var(--inset); }
      .mines-flag { color: var(--peach); }
      .mines-boom { background: var(--red); color: var(--on-accent); }
      .mines-wrong { color: var(--muted); }
    `,
    render({ body, settings, save, maximized, detail, every, notice }) {
      const fresh = (level = settings.game?.level || "easy") => {
        const size = MINE_LEVELS[level] ?? MINE_LEVELS.easy;
        const blank = "0".repeat(size.n * size.n);
        return { level, mines: [], open: blank, flags: blank, over: null, boom: -1, started: 0, ended: 0 };
      };
      let game = settings.game && MINE_LEVELS[settings.game.level] ? settings.game : fresh();
      let flagging = false;
      const later = laterFor(body);
      const size = () => MINE_LEVELS[game.level];
      const has = (text, at) => text[at] === "1";
      const set = (text, at, on) => text.slice(0, at) + (on ? "1" : "0") + text.slice(at + 1);

      const status = element("div", "gm-status");
      const board = element("div", "gm-board mines-board");
      board.dataset.direct = "";

      const keep = () => save({ game });
      const restart = (level) => {
        game = fresh(level);
        keep();
        draw();
      };

      function finish(result) {
        game.over = result;
        game.ended = Date.now();
        const record = { ...settings.record };
        const mine = { won: 0, lost: 0, best: 0, ...record[game.level] };
        if (result === "won") {
          mine.won++;
          const took = game.ended - game.started;
          if (!mine.best || took < mine.best) mine.best = took;
          notice();
        } else mine.lost++;
        record[game.level] = mine;
        save({ game, record });
      }

      function dig(at) {
        const { n, mines } = size();
        if (!game.mines.length) {
          // The first square dug, and those around it, are always safe.
          const safe = new Set([at, ...around(at, n)]);
          game.mines = shuffle([...Array(n * n).keys()].filter((spot) => !safe.has(spot))).slice(0, mines);
          game.started = Date.now();
        }
        if (has(game.flags, at) || has(game.open, at)) return;
        if (game.mines.includes(at)) {
          game.boom = at;
          return finish("lost");
        }
        const stack = [at];
        while (stack.length) {
          const spot = stack.pop();
          if (has(game.open, spot) || has(game.flags, spot)) continue;
          game.open = set(game.open, spot, true);
          if (!around(spot, n).some((next) => game.mines.includes(next))) stack.push(...around(spot, n));
        }
        if ([...game.open].filter((bit) => bit === "1").length === n * n - mines) finish("won");
      }

      function press(at) {
        if (game.over) return;
        const { n } = size();
        if (has(game.open, at)) {
          // A number with all its mines flagged opens the rest around it.
          const near = around(at, n);
          const count = near.filter((next) => game.mines.includes(next)).length;
          if (count && near.filter((next) => has(game.flags, next)).length === count) near.forEach((next) => !game.over && dig(next));
        } else if (flagging) game.flags = set(game.flags, at, !has(game.flags, at));
        else dig(at);
        keep();
        draw();
      }

      function flag(at) {
        if (game.over || has(game.open, at)) return;
        game.flags = set(game.flags, at, !has(game.flags, at));
        keep();
        draw();
      }

      // A long press flags a square; so does a tap with the flag button on.
      let holdTimer = null;
      let held = false;
      board.addEventListener("pointerdown", (event) => {
        const cell = event.target.closest("[data-at]");
        held = false;
        clearTimeout(holdTimer);
        if (cell)
          holdTimer = later(420, () => {
            held = true;
            flag(Number(cell.dataset.at));
          });
      });
      for (const name of ["pointerup", "pointercancel", "pointerleave"]) board.addEventListener(name, () => clearTimeout(holdTimer));
      board.addEventListener("contextmenu", (event) => event.preventDefault());
      board.addEventListener("click", (event) => {
        const cell = event.target.closest("[data-at]");
        if (held || !cell) return;
        press(Number(cell.dataset.at));
      });

      const flagButton = iconButton("flag", "Flag squares instead of digging", () => {
        flagging = !flagging;
        flagButton.setAttribute("aria-pressed", String(flagging));
      });
      flagButton.setAttribute("aria-pressed", "false");

      function showStatus() {
        const flagged = [...game.flags].filter((bit) => bit === "1").length;
        const took = game.started ? (game.ended || Date.now()) - game.started : 0;
        const said = game.over === "won" ? "Cleared! " : game.over === "lost" ? "Boom. " : "";
        status.replaceChildren(element("span", "", said), icon("bomb"), ` ${size().mines - flagged}`, element("span", "gm-label", ` · ${clock(took)}`));
      }

      function draw() {
        const { n } = size();
        board.style.setProperty("--n", n);
        const cells = [];
        for (let at = 0; at < n * n; at++) {
          const cell = element("div", "mines-cell");
          cell.dataset.at = at;
          const mine = game.mines.includes(at);
          if (has(game.open, at)) {
            cell.classList.add("mines-open");
            const count = around(at, n).filter((next) => game.mines.includes(next)).length;
            if (count) {
              cell.textContent = String(count);
              cell.style.color = `var(--${MINE_NUMBER_COLOURS[count]})`;
            }
          } else if (game.over && mine && !has(game.flags, at)) {
            cell.classList.add("mines-open");
            if (at === game.boom) cell.classList.add("mines-boom");
            cell.append(icon("bomb"));
          } else if (has(game.flags, at)) {
            cell.classList.add(game.over === "lost" && !mine ? "mines-wrong" : "mines-flag");
            cell.append(icon("flag"));
          }
          cells.push(cell);
        }
        board.replaceChildren(...cells);
        if (game.over) {
          const words = game.over === "won" ? `Cleared in ${clock(game.ended - game.started)}.` : "You hit a mine.";
          later(game.over === "won" ? 300 : 1200, () => board.append(cover(words, () => restart())));
        }
        showStatus();
      }

      const records = () =>
        Object.entries(MINE_LEVELS).map(([key, level]) => {
          const mine = settings.record[key];
          return [level.label, mine ? `${mine.won} won, ${mine.lost} lost${mine.best ? `, best ${clock(mine.best)}` : ""}` : "Not played"];
        });

      body.replaceChildren(
        gameFrame({
          status,
          tools: [flagButton, iconButton("rotate-ccw", "New game", () => restart())],
          stage: board,
          more: maximized
            ? [
                choice(Object.entries(MINE_LEVELS).map(([key, level]) => [key, level.label]), game.level, (level) => {
                  restart(level);
                  body.querySelectorAll(".choice-option").forEach((option, at) => option.setAttribute("aria-pressed", String(Object.keys(MINE_LEVELS)[at] === level)));
                }),
                facts(records()),
                rulesButton(detail, "Minesweeper", "Tap a square to dig it. A number tells you how many of the eight squares around it hide a mine. Hold a square, or turn on the flag button, to mark a mine. Tapping a number whose mines are all flagged digs the rest around it. Open every safe square to win; your first dig is always safe.", records),
              ]
            : [],
        })
      );
      draw();
      every(1000, () => game.started && !game.over && showStatus());
    },
  });

  // ------------------------------------------------- Noughts and crosses

  const TRIOS = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  const outcome = (cells) => {
    for (const trio of TRIOS) {
      const [a, b, c] = trio;
      if (cells[a] && cells[a] === cells[b] && cells[a] === cells[c]) return { mark: cells[a], trio };
    }
    return cells.every(Boolean) ? { mark: "draw", trio: [] } : null;
  };
  // The best square for `mark`, looking all the way to the end; a quicker win
  // counts for more.
  function bestMove(cells, mark, depth = 0) {
    const result = outcome(cells);
    if (result) return { score: result.mark === "O" ? 10 - depth : result.mark === "X" ? depth - 10 : 0 };
    let best = null;
    for (let at = 0; at < 9; at++) {
      if (cells[at]) continue;
      cells[at] = mark;
      const score = bestMove(cells, mark === "O" ? "X" : "O", depth + 1).score;
      cells[at] = "";
      if (!best || (mark === "O" ? score > best.score : score < best.score)) best = { score, at };
    }
    return best;
  }
  const TTT_LEVELS = { easy: { label: "Easy", slips: 0.6 }, fair: { label: "Fair", slips: 0.25 }, perfect: { label: "Perfect", slips: 0 } };

  const TTT_MODES = { clank: "Against Clank", two: "Two players" };
  const SVG_NS = "http://www.w3.org/2000/svg";
  const svgNode = (tag, attributes) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  };
  // A cross or a nought drawn as strokes, so a new one can be drawn in as if
  // by pen; marks already on the board appear at once.
  function tttMark(mark, fresh) {
    const svg = svgNode("svg", { viewBox: "0 0 100 100", class: `ttt-mark ${mark === "X" ? "ttt-x" : "ttt-o"}${fresh ? " ttt-fresh" : ""}` });
    if (mark === "X") svg.append(svgNode("path", { d: "M24 24 L76 76", pathLength: "1" }), svgNode("path", { d: "M76 24 L24 76", pathLength: "1", class: "ttt-second" }));
    else svg.append(svgNode("circle", { cx: "50", cy: "50", r: "27", pathLength: "1", transform: "rotate(-90 50 50)" }));
    return svg;
  }
  // The stroke through a winning three, from a little before the first square
  // to a little past the last.
  function tttStrike(trio) {
    const centre = (at) => [(at % 3) * 33.33 + 16.67, Math.floor(at / 3) * 33.33 + 16.67];
    const [ax, ay] = centre(trio[0]);
    const [bx, by] = centre(trio[2]);
    const reach = 0.22;
    const svg = svgNode("svg", { viewBox: "0 0 100 100", class: "ttt-strike", preserveAspectRatio: "none" });
    svg.append(svgNode("path", { d: `M${ax - (bx - ax) * reach} ${ay - (by - ay) * reach} L${bx + (bx - ax) * reach} ${by + (by - ay) * reach}`, pathLength: "1" }));
    return svg;
  }

  registerWidget("game-tictactoe", {
    name: "Noughts and crosses",
    description: "Three in a row against Clank, who can be easy or never lose, or against each other.",
    accent: "var(--blue)",
    title: "Noughts and crosses",
    size: [3, 3],
    settings: [
      { key: "game", type: "hidden", default: null },
      { key: "level", type: "hidden", default: "fair" },
      { key: "mode", type: "hidden", default: "clank" },
      { key: "record", type: "hidden", default: {} },
      { key: "pairRecord", type: "hidden", default: {} },
      { key: "streak", type: "hidden", default: {} },
    ],
    styles: `
      .ttt-board { grid-template: repeat(3, 1fr) / repeat(3, 1fr); gap: 0; }
      .ttt-cell { position: relative; display: grid; place-items: center; cursor: pointer; border-color: var(--line); border-style: solid; border-width: 0; transition: background 0.2s ease; }
      .ttt-cell:nth-child(3n + 1), .ttt-cell:nth-child(3n + 2) { border-right-width: max(3px, 1cqmin); }
      .ttt-cell:nth-child(-n + 6) { border-bottom-width: max(3px, 1cqmin); }
      .ttt-open:hover, .ttt-open:active { background: color-mix(in srgb, var(--surface) 60%, transparent); }
      .ttt-mark { width: 82%; height: 82%; fill: none; stroke-width: 11; stroke-linecap: round; overflow: visible; }
      .ttt-x { stroke: var(--blue); }
      .ttt-o { stroke: var(--peach); }
      .ttt-fresh path, .ttt-fresh circle { stroke-dasharray: 1; stroke-dashoffset: 1; animation: ttt-pen 0.22s ease-out forwards; }
      .ttt-fresh .ttt-second { animation-delay: 0.16s; }
      .ttt-fresh circle { animation-duration: 0.32s; }
      .ttt-done .ttt-cell:not(.ttt-win) .ttt-mark { opacity: 0.3; transition: opacity 0.4s ease 0.3s; }
      .ttt-win { background: color-mix(in srgb, var(--accent) 14%, transparent); }
      .ttt-strike { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; fill: none; stroke: var(--text); stroke-linecap: round; overflow: visible; }
      .ttt-strike path { vector-effect: non-scaling-stroke; stroke-width: max(5px, 1.6cqmin); stroke-dasharray: 1; stroke-dashoffset: 1; animation: ttt-pen 0.4s ease-out 0.15s forwards; }
      .ttt-board .gm-over { background: color-mix(in srgb, var(--bg) 62%, transparent); }
      .ttt-turn { display: inline-flex; align-items: center; gap: 0.4em; }
      .ttt-turn .ttt-mark { width: 1em; height: 1em; stroke-width: 14; }
      .ttt-dots::after { content: ""; animation: ttt-dots 1.2s steps(4) infinite; }
      .ttt-score { display: flex; justify-content: center; align-items: center; gap: 0.9em; flex: none; color: var(--muted); font-size: clamp(0.8rem, min(4.6cqh, 4cqw), 1.4rem); font-variant-numeric: tabular-nums; }
      .ttt-score b { color: var(--text); font-weight: 600; margin-left: 0.3em; }
      .ttt-score .ttt-mark { width: 0.9em; height: 0.9em; stroke-width: 14; vertical-align: -0.1em; }
      .ttt-streak { color: var(--green); }
      @keyframes ttt-pen { to { stroke-dashoffset: 0; } }
      @keyframes ttt-dots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
    `,
    render({ body, settings, save, maximized, detail, notice }) {
      const fresh = (starter = "X") => ({ cells: Array(9).fill(""), starter, last: -1 });
      let game = settings.game?.cells?.length === 9 ? settings.game : fresh();
      const versus = () => (settings.mode === "two" ? "two" : "clank");
      const later = laterFor(body);
      const status = element("div", "gm-status");
      const board = element("div", "gm-board ttt-board");
      board.dataset.direct = "";
      const score = element("div", "ttt-score");
      const turn = () => (game.cells.filter(Boolean).length % 2 === 0 ? game.starter : game.starter === "X" ? "O" : "X");
      const clankTurn = () => versus() === "clank" && turn() === "O";

      // Each game is counted once, in the tally for whoever was playing.
      function settle() {
        const result = outcome(game.cells);
        if (!result) return;
        if (versus() === "two") {
          const pairRecord = { x: 0, o: 0, draw: 0, ...settings.pairRecord };
          pairRecord[result.mark === "X" ? "x" : result.mark === "O" ? "o" : "draw"]++;
          return save({ pairRecord });
        }
        const record = { win: 0, loss: 0, draw: 0, ...settings.record };
        record[result.mark === "X" ? "win" : result.mark === "O" ? "loss" : "draw"]++;
        // Games in a row without losing to Clank, and the best run so far.
        const streak = { now: 0, best: 0, ...settings.streak };
        streak.now = result.mark === "O" ? 0 : streak.now + 1;
        streak.best = Math.max(streak.best, streak.now);
        if (result.mark === "X") notice();
        save({ record, streak });
      }

      function place(at, mark) {
        if (game.cells[at] || outcome(game.cells)) return;
        game = { ...game, cells: game.cells.map((value, spot) => (spot === at ? mark : value)), last: at };
        save({ game });
        settle();
        draw();
      }

      function clankPlays() {
        if (outcome(game.cells) || !clankTurn()) return;
        later(550 + Math.random() * 350, () => {
          if (outcome(game.cells) || !clankTurn()) return;
          const open = game.cells.flatMap((value, at) => (value ? [] : [at]));
          const slips = (TTT_LEVELS[settings.level] ?? TTT_LEVELS.fair).slips;
          place(Math.random() < slips ? pickOne(open) : bestMove(game.cells.slice(), "O").at, "O");
        });
      }

      // Whoever went second last time goes first next time.
      const restart = () => {
        game = fresh(game.starter === "X" ? "O" : "X");
        save({ game });
        draw();
      };

      board.addEventListener("click", (event) => {
        const cell = event.target.closest("[data-at]");
        if (!cell || outcome(game.cells) || clankTurn()) return;
        place(Number(cell.dataset.at), turn());
      });

      const markText = (mark, words, className = "") => {
        const line = element("span", `ttt-turn ${className}`.trim());
        line.append(tttMark(mark, false), element("span", "", words));
        return line;
      };

      function drawScore() {
        if (versus() === "two") {
          const pair = { x: 0, o: 0, draw: 0, ...settings.pairRecord };
          const side = (mark, count) => {
            const part = element("span");
            part.append(tttMark(mark, false), element("b", "", String(count)));
            return part;
          };
          const draws = element("span", "", "Draws");
          draws.append(element("b", "", String(pair.draw)));
          return score.replaceChildren(side("X", pair.x), draws, side("O", pair.o));
        }
        const record = { win: 0, loss: 0, draw: 0, ...settings.record };
        const part = (words, count) => {
          const node = element("span", "", words);
          node.append(element("b", "", String(count)));
          return node;
        };
        const parts = [part("You", record.win), part("Draws", record.draw), part("Clank", record.loss)];
        const run = settings.streak?.now ?? 0;
        if (run >= 3) parts.push(element("span", "ttt-streak", `${run} unbeaten`));
        else if (maximized && settings.streak?.best) parts.push(part("Best run", settings.streak.best));
        score.replaceChildren(...parts);
      }

      function draw() {
        const result = outcome(game.cells);
        board.classList.toggle("ttt-done", Boolean(result));
        board.replaceChildren(
          ...game.cells.map((mark, at) => {
            const cell = element("div", mark || result ? "ttt-cell" : "ttt-cell ttt-open");
            cell.dataset.at = at;
            if (mark) cell.append(tttMark(mark, at === game.last));
            if (result?.trio.includes(at)) cell.classList.add("ttt-win");
            return cell;
          })
        );
        if (result?.trio.length) board.append(tttStrike(result.trio));
        const two = versus() === "two";
        let said;
        if (!result) {
          if (two) status.replaceChildren(markText(turn(), turn() === "X" ? "Crosses to play" : "Noughts to play"));
          else if (turn() === "X") status.replaceChildren(markText("X", "Your turn"));
          else status.replaceChildren(markText("O", "Clank is thinking", "ttt-dots"));
        } else {
          said = result.mark === "draw" ? "A draw" : two ? (result.mark === "X" ? "Crosses win!" : "Noughts win!") : result.mark === "X" ? "You win!" : "Clank wins";
          status.replaceChildren(result.mark === "draw" ? element("span", "", said) : markText(result.mark, said));
          later(result.trio.length ? 1400 : 900, () => board.append(cover(said, restart)));
        }
        drawScore();
        if (!result) clankPlays();
      }

      const records = () => {
        if (versus() === "two") {
          const pair = { x: 0, o: 0, draw: 0, ...settings.pairRecord };
          return [["Crosses won", String(pair.x)], ["Noughts won", String(pair.o)], ["Draws", String(pair.draw)]];
        }
        const record = { win: 0, loss: 0, draw: 0, ...settings.record };
        const streak = { now: 0, best: 0, ...settings.streak };
        return [["You won", String(record.win)], ["Clank won", String(record.loss)], ["Draws", String(record.draw)], ["Best unbeaten run", String(streak.best)]];
      };

      // Changing who is playing starts a fresh game, so no game is counted
      // against the wrong tally.
      const pickMode = (mode) => {
        if (mode === versus()) return;
        game = fresh();
        save({ mode, game });
        mount();
      };

      // The whole tile, built again when who is playing changes.
      function mount() {
        const more = [];
        if (maximized) {
          more.push(choice(Object.entries(TTT_MODES), versus(), pickMode));
          if (versus() === "clank") {
            const levels = choice(Object.entries(TTT_LEVELS).map(([key, level]) => [key, level.label]), settings.level, (level) => {
              save({ level });
              levels.querySelectorAll(".choice-option").forEach((option, at) => option.setAttribute("aria-pressed", String(Object.keys(TTT_LEVELS)[at] === level)));
            });
            more.push(levels);
          }
          more.push(
            rulesButton(
              detail,
              "Noughts and crosses",
              "Take turns to fill a square; three in a row, across, down or corner to corner, wins. Against Clank you are crosses and Clank is noughts; on Perfect Clank never loses, so a draw is a good result, and every game you do not lose adds to your unbeaten run. With two players, pass the display between you. Whoever went second starts the next game.",
              records
            )
          );
        }
        const frame = gameFrame({ status, tools: [iconButton("rotate-ccw", "New game", restart)], stage: board, more });
        frame.querySelector(".gm-stage").after(score);
        body.replaceChildren(frame);
        draw();
      }
      mount();
    },
  });

  // ---------------------------------------------------------- Memory match

  const PICTURES = [
    ["star", "yellow"], ["heart", "red"], ["moon", "lavender"], ["sun", "peach"], ["anchor", "sapphire"], ["bell", "yellow"],
    ["music", "pink"], ["leaf", "green"], ["flame", "peach"], ["key", "rosewater"], ["gift", "mauve"], ["rocket", "sky"],
    ["fish", "teal"], ["apple", "red"], ["crown", "yellow"], ["cloud", "blue"], ["zap", "peach"], ["lightbulb", "green"],
  ];
  const MEMORY_SIZES = { small: { n: 4, label: "4 by 4" }, large: { n: 6, label: "6 by 6" } };

  registerWidget("game-memory", {
    name: "Memory match",
    description: "Turn over two cards at a time and find every pair.",
    accent: "var(--mauve)",
    title: "Memory match",
    size: [4, 5],
    settings: [
      { key: "game", type: "hidden", default: null },
      { key: "record", type: "hidden", default: {} },
    ],
    styles: `
      .mem-board { grid-template: repeat(var(--n), 1fr) / repeat(var(--n), 1fr); font-size: calc(min(100cqw, 100cqh) / var(--n) * 0.5); }
      .mem-card { display: grid; place-items: center; border-radius: 0.5rem; background: var(--overlay); cursor: pointer; }
      .mem-face { background: var(--inset); animation: gm-pop 0.16s ease-out; }
      .mem-found { background: var(--inset); opacity: 0.45; }
    `,
    render({ body, settings, save, maximized, detail, every, notice }) {
      const fresh = (kind = settings.game?.kind || "small") => {
        const { n } = MEMORY_SIZES[kind];
        const pairs = shuffle([...PICTURES.keys()]).slice(0, (n * n) / 2);
        return { kind, deck: shuffle([...pairs, ...pairs]), found: "0".repeat(n * n), turns: 0, first: -1, started: 0, ended: 0 };
      };
      let game = settings.game && MEMORY_SIZES[settings.game.kind] ? settings.game : fresh();
      let peek = null;
      const later = laterFor(body);
      const status = element("div", "gm-status");
      const board = element("div", "gm-board mem-board");
      board.dataset.direct = "";
      const isFound = (at) => game.found[at] === "1";

      const restart = (kind) => {
        game = fresh(kind);
        peek = null;
        save({ game });
        draw();
      };

      function turn(at) {
        if (peek || game.ended || isFound(at) || at === game.first) return;
        if (!game.started) game.started = Date.now();
        if (game.first < 0) {
          game.first = at;
        } else {
          const first = game.first;
          game.first = -1;
          game.turns++;
          if (game.deck[first] === game.deck[at]) {
            game.found = [...game.found].map((bit, spot) => (spot === first || spot === at ? "1" : bit)).join("");
            if (!game.found.includes("0")) {
              game.ended = Date.now();
              const record = { ...settings.record };
              const mine = { games: 0, fewest: 0, fastest: 0, ...record[game.kind] };
              mine.games++;
              if (!mine.fewest || game.turns < mine.fewest) mine.fewest = game.turns;
              const took = game.ended - game.started;
              if (!mine.fastest || took < mine.fastest) mine.fastest = took;
              record[game.kind] = mine;
              save({ record });
              notice();
            }
          } else {
            peek = [first, at];
            later(850, () => {
              peek = null;
              draw();
            });
          }
        }
        save({ game });
        draw();
      }

      board.addEventListener("click", (event) => {
        const card = event.target.closest("[data-at]");
        if (card) turn(Number(card.dataset.at));
      });

      function showStatus() {
        const took = game.started ? (game.ended || Date.now()) - game.started : 0;
        status.replaceChildren(element("span", "", game.ended ? "All found! " : ""), `${game.turns} turns`, element("span", "gm-label", ` · ${clock(took)}`));
      }

      function draw() {
        const { n } = MEMORY_SIZES[game.kind];
        board.style.setProperty("--n", n);
        board.replaceChildren(
          ...game.deck.map((picture, at) => {
            const card = element("div", "mem-card");
            card.dataset.at = at;
            const showing = isFound(at) || at === game.first || peek?.includes(at);
            if (showing) {
              const [name, colour] = PICTURES[picture];
              card.classList.add(isFound(at) && at !== game.first && !peek?.includes(at) ? "mem-found" : "mem-face");
              const face = icon(name);
              face.style.color = `var(--${colour})`;
              card.append(face);
            }
            return card;
          })
        );
        if (game.ended) board.append(cover(`All pairs in ${game.turns} turns.`, () => restart()));
        showStatus();
      }

      const records = () =>
        Object.entries(MEMORY_SIZES).map(([key, size]) => {
          const mine = settings.record[key];
          return [size.label, mine ? `${mine.games} played, best ${mine.fewest} turns, ${clock(mine.fastest)}` : "Not played"];
        });

      body.replaceChildren(
        gameFrame({
          status,
          tools: [iconButton("rotate-ccw", "New game", () => restart())],
          stage: board,
          more: maximized
            ? [
                choice(Object.entries(MEMORY_SIZES).map(([key, size]) => [key, size.label]), game.kind, (kind) => {
                  restart(kind);
                  body.querySelectorAll(".choice-option").forEach((option, at) => option.setAttribute("aria-pressed", String(Object.keys(MEMORY_SIZES)[at] === kind)));
                }),
                facts(records()),
                rulesButton(detail, "Memory match", "Every picture is on two cards. Turn over two at a time: a pair stays face up, anything else turns back over after a moment. Find every pair in as few turns as you can.", records),
              ]
            : [],
        })
      );
      draw();
      every(1000, () => game.started && !game.ended && showStatus());
    },
  });

  // ------------------------------------------------------------ Lights out

  registerWidget("game-lights", {
    name: "Lights out",
    description: "Tap a light to switch it and its neighbors. Turn them all off.",
    accent: "var(--yellow)",
    title: "Lights out",
    size: [3, 3],
    settings: [
      { key: "game", type: "hidden", default: null },
      { key: "record", type: "hidden", default: {} },
    ],
    styles: `
      .lo-board { grid-template: repeat(5, 1fr) / repeat(5, 1fr); }
      .lo-cell { border-radius: 0.4rem; background: var(--surface); cursor: pointer; transition: background 0.15s ease; }
      .lo-on { background: var(--yellow); }
    `,
    render({ body, settings, save, maximized, detail, notice }) {
      const toggle = (lights, at) => {
        const next = [...lights];
        const row = Math.floor(at / 5);
        for (const spot of [at, at - 5, at + 5, at % 5 ? at - 1 : -1, at % 5 < 4 ? at + 1 : -1]) {
          if (spot >= 0 && spot < 25 && (spot === at || Math.floor(spot / 5) === row || spot % 5 === at % 5)) next[spot] = next[spot] === "1" ? "0" : "1";
        }
        return next.join("");
      };
      // Made by pressing squares of a dark board, so it can always be solved
      // in that many presses or fewer.
      const fresh = () => {
        let lights = "0".repeat(25);
        const presses = shuffle([...Array(25).keys()]).slice(0, 5 + Math.floor(Math.random() * 6));
        presses.forEach((at) => (lights = toggle(lights, at)));
        return lights.includes("1") ? { lights, moves: 0, par: presses.length, done: false } : fresh();
      };
      let game = settings.game?.lights?.length === 25 ? settings.game : fresh();
      const status = element("div", "gm-status");
      const board = element("div", "gm-board lo-board");
      board.dataset.direct = "";

      const restart = () => {
        game = fresh();
        save({ game });
        draw();
      };

      board.addEventListener("click", (event) => {
        const cell = event.target.closest("[data-at]");
        if (!cell || game.done) return;
        const lights = toggle(game.lights, Number(cell.dataset.at));
        game = { ...game, lights, moves: game.moves + 1, done: !lights.includes("1") };
        if (game.done) {
          const record = { solved: 0, underPar: 0, ...settings.record };
          record.solved++;
          if (game.moves <= game.par) record.underPar++;
          save({ record });
          notice();
        }
        save({ game });
        draw();
      });

      function draw() {
        board.replaceChildren(
          ...[...game.lights].map((bit, at) => {
            const cell = element("div", bit === "1" ? "lo-cell lo-on" : "lo-cell");
            cell.dataset.at = at;
            return cell;
          })
        );
        const left = [...game.lights].filter((bit) => bit === "1").length;
        status.replaceChildren(`${game.moves} moves`, element("span", "gm-label", ` · par ${game.par} · ${left} lit`));
        if (game.done) board.append(cover(game.moves <= game.par ? `Lights out in ${game.moves}, at or under par.` : `Lights out in ${game.moves} moves.`, restart));
      }

      const records = () => {
        const record = { solved: 0, underPar: 0, ...settings.record };
        return [["Solved", String(record.solved)], ["At or under par", String(record.underPar)], ["This one's par", String(game.par)]];
      };

      body.replaceChildren(
        gameFrame({
          status,
          tools: [iconButton("rotate-ccw", "New puzzle", restart)],
          stage: board,
          more: maximized ? [facts(records()), rulesButton(detail, "Lights out", "Tapping a square switches it and the squares above, below and to each side of it, on to off or off to on. Turn every light off. Par is how many presses made the puzzle, so it can always be solved in that many or fewer.", records)] : [],
        })
      );
      draw();
    },
  });

  // -------------------------------------------------------------- Reaction

  const RECENT_REACTIONS = 5;
  const verdict = (ms) => (ms < 200 ? "Lightning" : ms < 250 ? "Sharp" : ms < 300 ? "Quick" : ms < 400 ? "Steady" : "Sleepy");

  registerWidget("game-reaction", {
    name: "Reaction test",
    description: "Tap the moment the pad turns green. How quick are you?",
    accent: "var(--green)",
    title: "Reaction test",
    size: [3, 3],
    settings: [
      { key: "best", type: "hidden", default: 0 },
      { key: "recent", type: "hidden", default: [] },
    ],
    styles: `
      .rx-pad { box-sizing: border-box; width: 100cqw; height: 100cqh; display: grid; place-content: center; gap: 0.3rem; padding: 0.5rem; border-radius: 0.8rem; background: var(--surface); text-align: center; cursor: pointer; user-select: none; -webkit-user-select: none; touch-action: manipulation; }
      .rx-big { font-size: min(16cqw, 24cqh); font-weight: 600; font-variant-numeric: tabular-nums; }
      .rx-small { font-size: max(0.85rem, min(7cqw, 10cqh)); color: var(--muted); }
      .rx-wait { background: var(--red); }
      .rx-go { background: var(--green); }
      .rx-wait .rx-small, .rx-go .rx-small, .rx-wait .rx-big, .rx-go .rx-big { color: var(--on-accent); }
    `,
    render({ body, settings, save, maximized, detail, notice }) {
      const later = laterFor(body);
      const status = element("div", "gm-status");
      const pad = element("div", "rx-pad");
      pad.dataset.direct = "";
      let phase = "ready";
      let timer = null;
      let goAt = 0;
      let result = 0;

      // Timed from the touch itself, not the lift, so the number is fair.
      pad.addEventListener("pointerdown", () => {
        if (phase === "wait") {
          clearTimeout(timer);
          phase = "early";
        } else if (phase === "go") {
          result = Math.round(performance.now() - goAt);
          phase = "done";
          const best = settings.best && settings.best < result ? settings.best : result;
          if (best === result) notice();
          save({ best, recent: [...settings.recent, result].slice(-RECENT_REACTIONS) });
        } else {
          phase = "wait";
          timer = later(1200 + Math.random() * 2800, () => {
            phase = "go";
            goAt = performance.now();
            draw();
          });
        }
        draw();
      });

      function draw() {
        pad.className = `rx-pad${phase === "wait" ? " rx-wait" : phase === "go" ? " rx-go" : ""}`;
        const [big, small] = {
          ready: ["Tap to start", "then wait for green"],
          wait: ["Wait…", "tap when it turns green"],
          go: ["Tap!", ""],
          early: ["Too soon", "tap to try again"],
          done: [`${result} ms`, `${verdict(result)}. Tap to go again`],
        }[phase];
        pad.replaceChildren(element("div", "rx-big", big), element("div", "rx-small", small));
        const recent = settings.recent;
        const average = recent.length ? Math.round(recent.reduce((sum, value) => sum + value, 0) / recent.length) : 0;
        status.replaceChildren(element("span", "gm-label", "Best "), settings.best ? `${settings.best} ms` : "none yet", average ? element("span", "gm-label", ` · average ${average} ms`) : "");
      }

      const records = () => [
        ["Best", settings.best ? `${settings.best} ms` : "None yet"],
        ["Last few", settings.recent.length ? settings.recent.map((ms) => `${ms}`).join(", ") + " ms" : "None yet"],
        ["Most people", "About 250 ms"],
      ];

      body.replaceChildren(
        gameFrame({
          status,
          stage: pad,
          tools: [],
          more: maximized ? [facts(records()), rulesButton(detail, "Reaction test", "Tap the pad, then wait while it is red. The moment it turns green, tap as fast as you can. Tapping while it is still red is too soon. Most people take about a quarter of a second.", records)] : [],
        })
      );
      draw();
    },
  });

  // ------------------------------------------------------------------ Echo

  const PADS = ["green", "red", "yellow", "blue"];

  registerWidget("game-echo", {
    name: "Echo",
    description: "Watch the pads light up, then tap them back in the same order.",
    accent: "var(--teal)",
    title: "Echo",
    size: [3, 3],
    settings: [
      { key: "best", type: "hidden", default: 0 },
      { key: "played", type: "hidden", default: 0 },
    ],
    styles: `
      .echo-board { grid-template: repeat(2, 1fr) / repeat(2, 1fr); gap: min(3cqw, 3cqh); }
      .echo-pad { border-radius: 1rem; opacity: 0.3; cursor: pointer; transition: opacity 0.12s ease, transform 0.12s ease; }
      .echo-pad.lit { opacity: 1; transform: scale(1.04); }
      .echo-board.showing .echo-pad { cursor: default; }
      .echo-board .gm-over { font-size: max(1rem, min(8cqw, 8cqh)); }
    `,
    render({ body, settings, save, maximized, detail, notice }) {
      const later = laterFor(body);
      const status = element("div", "gm-status");
      const board = element("div", "gm-board echo-board");
      board.dataset.direct = "";
      let sequence = [];
      let step = 0;
      let phase = "idle";

      const pads = PADS.map((colour, at) => {
        const pad = element("div", "echo-pad");
        pad.style.background = `var(--${colour})`;
        pad.dataset.at = at;
        return pad;
      });
      const flash = (at, ms) => {
        pads[at].classList.add("lit");
        later(ms, () => pads[at].classList.remove("lit"));
      };

      function play() {
        phase = "showing";
        board.classList.add("showing");
        drawStatus();
        const on = Math.max(260, 560 - sequence.length * 25);
        sequence.forEach((at, place) => later(500 + place * (on + 160), () => flash(at, on)));
        later(500 + sequence.length * (on + 160), () => {
          phase = "copying";
          step = 0;
          board.classList.remove("showing");
          drawStatus();
        });
      }

      function start() {
        board.querySelector(".gm-over")?.remove();
        sequence = [Math.floor(Math.random() * 4)];
        play();
      }

      board.addEventListener("pointerdown", (event) => {
        const pad = event.target.closest("[data-at]");
        if (!pad || phase !== "copying") return;
        const at = Number(pad.dataset.at);
        flash(at, 180);
        if (at !== sequence[step]) {
          phase = "over";
          const reached = sequence.length - 1;
          if (reached > settings.best) notice();
          save({ best: Math.max(settings.best, reached), played: settings.played + 1 });
          drawStatus();
          later(400, () => board.append(cover(`You echoed ${reached} in a row.`, start)));
          return;
        }
        step++;
        if (step === sequence.length) {
          sequence.push(Math.floor(Math.random() * 4));
          phase = "showing";
          later(350, play);
        }
        drawStatus();
      });

      function drawStatus() {
        const said = { idle: "Ready", showing: "Watch…", copying: "Your turn", over: "Missed" }[phase];
        status.replaceChildren(`${said} `, element("span", "gm-label", `· ${Math.max(sequence.length - (phase === "over" ? 1 : 0), 0)} long · best ${settings.best}`));
      }

      board.append(...pads);
      const begin = element("div", "gm-over");
      begin.append(actionButton("Start", start, "button primary"));
      board.append(begin);

      const records = () => [["Longest echo", String(settings.best)], ["Games played", String(settings.played)]];

      body.replaceChildren(
        gameFrame({
          status,
          stage: board,
          tools: [iconButton("rotate-ccw", "New game", start)],
          more: maximized ? [facts(records()), rulesButton(detail, "Echo", "The pads light up one at a time. When they stop, tap them back in the same order. Each round adds one more to the end, and it gets a little faster. One wrong tap ends the game.", records)] : [],
        })
      );
      drawStatus();
    },
  });
}
