"use strict";
// Things you write yourself: a to-do list, a note, and free-form HTML.
{
  registerWidget("todo", {
    accent: "var(--pink)",
    name: "To-do list",
    description: "Tap to tick things off, add new ones, clear the finished.",
    title: "To do",
    size: [4, 4],
    settings: [{ key: "items", label: "Items", type: "hidden", default: [] }],
    styles: `
      .todo { display: flex; flex-direction: column; height: 100%; }
      .todo .rows { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .todo .done .grow { color: var(--muted); text-decoration: line-through; }
      .todo .add { display: flex; gap: 0.5rem; margin-top: 0.5rem; }
      .todo .add input { flex: 1; }
    `,
    render({ body, settings, save }) {
      const wrap = element("div", "todo");
      const rows = element("div", "rows");
      const add = element("form", "add");
      const input = element("input", "text-input");
      input.type = "text";
      input.placeholder = "Add something…";
      const clear = actionButton("Clear done", () => update(settings.items.filter((item) => !item.done)));

      function update(items) {
        save({ items });
        draw();
      }

      function draw() {
        rows.replaceChildren(
          ...settings.items.map((item, index) => {
            const row = listRow({
              figure: item.done ? "✓" : "○",
              main: item.text,
              onTap: () => update(settings.items.map((other, position) => (position === index ? { ...other, done: !other.done } : other))),
            });
            if (item.done) row.classList.add("done");
            // Ticked in place, rather than opening the widget full screen.
            row.dataset.direct = "";
            return row;
          })
        );
        if (!settings.items.length) rows.append(message("Nothing to do"));
        clear.hidden = !settings.items.some((item) => item.done);
      }

      add.addEventListener("submit", (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.value = "";
        update([...settings.items, { text, done: false }]);
      });
      add.append(input, actionButton("Add", () => add.requestSubmit()), clear);
      wrap.append(rows, add);
      body.append(wrap);
      draw();
    },
  });

  registerWidget("note", {
    accent: "var(--yellow)",
    name: "Note",
    description: "A note that stays on screen. Tap to edit it.",
    size: [3, 2],
    settings: [{ key: "text", label: "Text", type: "textarea", default: "Tap to write a note" }],
    styles: `
      .note { width: 100%; height: 100%; padding: 0; border: 0; background: none; font-size: 1.1rem; line-height: 1.4; text-align: left; white-space: pre-wrap; cursor: pointer; }
      .note-editor { box-sizing: border-box; width: 100%; min-height: 12rem; margin-bottom: 0.8rem; }
    `,
    render({ body, settings, save, expand }) {
      const note = element("button", "note", settings.text);
      note.type = "button";
      note.addEventListener("click", () =>
        expand("Edit note", (content, close) => {
          const editor = element("textarea", "text-input note-editor");
          editor.value = settings.text;
          content.append(
            editor,
            actionButton("Save", () => {
              save({ text: editor.value });
              note.textContent = editor.value;
              close();
            }, "button primary")
          );
          editor.focus();
        }, false)
      );
      body.append(note);
    },
  });

  // Anything at all: the HTML runs in a sandboxed frame, so it can use scripts
  // and styles without touching the rest of the board. This is the widget for
  // one-off things Claude draws on request.
  registerWidget("html", {
    name: "Custom HTML",
    description: "Free-form HTML, CSS and JavaScript in its own sandbox.",
    size: [4, 3],
    settings: [
      {
        key: "html",
        label: "HTML",
        type: "textarea",
        default: '<body style="margin:0;display:grid;place-items:center;height:100vh;color:var(--text);font:1.2rem system-ui">Custom HTML goes here</body>',
      },
    ],
    styles: `.custom-frame { width: 100%; height: 100%; border: 0; }`,
    render({ body, settings }) {
      const frame = element("iframe", "custom-frame");
      frame.sandbox = "allow-scripts";
      frame.srcdoc = settings.html;
      body.append(frame);
    },
  });
}
