"use strict";
// Things you write yourself: a to-do list, a note, and free-form HTML.
// Filling the screen, each thing to do has a page of its own (reword it, move
// it up, ask Clank for a reminder, delete it), and the note opens its editor.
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
      .todo-item { display: flex; align-items: center; gap: 0.4rem; border-bottom: 1px solid var(--line); }
      .todo-item .list-row { flex: 1; min-width: 0; border-bottom: 0; }
      .todo-more { flex: none; display: grid; place-items: center; width: 2.6rem; height: 2.6rem; border: 1px solid var(--line); border-radius: 50%; background: none; color: var(--muted); font-size: 1.1rem; cursor: pointer; }
      .todo-page-text { box-sizing: border-box; width: 100%; }
    `,
    render({ body, settings, save, maximized, detail, ask }) {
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

      // One thing to do: its words to change, where it stands, and what can
      // be done with it. Every button acts and goes back to the list.
      const itemPage = (index) => (content, close) => {
        const item = settings.items[index];
        if (!item) throw new Error("That one is no longer on the list.");
        const text = element("input", "text-input todo-page-text");
        text.type = "text";
        text.value = item.text;
        const others = () => settings.items.filter((_, position) => position !== index);
        const then = (items) => () => {
          update(items());
          close();
        };
        const reworded = () => ({ ...item, text: text.value.trim() || item.text });
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Save", then(() => settings.items.map((other, position) => (position === index ? reworded() : other))), "button primary"),
          actionButton(item.done ? "Not done after all" : "Mark it done", then(() => settings.items.map((other, position) => (position === index ? { ...reworded(), done: !item.done } : other))))
        );
        if (index > 0) buttons.append(actionButton("Move to the top", then(() => [reworded(), ...others()])));
        // The words are the person's own, typed here or said to Clank.
        if (!item.done) buttons.append(actionButton("Remind me about it", () => ask(`Remind me about this from my to-do list: ${item.text.slice(0, 200)}. Ask me when.`)));
        buttons.append(actionButton("Delete", then(others), "button danger"));
        content.append(
          text,
          facts([
            ["State", item.done ? "Done" : "Still to do"],
            ["Place on the list", `${index + 1} of ${settings.items.length}`],
            ["Left to do", String(settings.items.filter((other) => !other.done).length)],
          ]),
          buttons
        );
      };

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
            if (!maximized) return row;
            // Filling the screen, a button beside each row opens its page.
            const more = actionButton("", () => detail(item.text, itemPage(index)), "todo-more");
            more.setAttribute("aria-label", `More about ${item.text}`);
            more.append(icon("chevron-right"));
            const line = element("div", item.done ? "todo-item done" : "todo-item");
            line.append(row, more);
            return line;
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
    description: "A note that stays on screen. Fill the screen and tap it to edit.",
    size: [3, 2],
    settings: [{ key: "text", personal: true, label: "Text", type: "textarea", default: "Tap to write a note" }],
    styles: `
      .note { width: 100%; height: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; font-size: 1.1rem; line-height: 1.4; text-align: left; white-space: pre-wrap; cursor: pointer; }
      .maximized .note { height: auto; min-height: 60%; font-size: 1.6rem; }
      .note-editor { box-sizing: border-box; width: 100%; min-height: 12rem; }
    `,
    render({ body, settings, save, detail, maximized }) {
      const note = element("button", "note", settings.text);
      note.type = "button";
      const write = (text) => {
        save({ text });
        note.textContent = text;
      };
      // The page behind the note: the words to change, how much is there,
      // and a way to wipe it.
      const edit = () =>
        detail("Edit note", (content, close) => {
          const editor = element("textarea", "text-input note-editor");
          editor.value = settings.text;
          const count = element("p", "muted");
          const recount = () => {
            const words = editor.value.trim().split(/\s+/).filter(Boolean).length;
            count.textContent = `${words} ${words === 1 ? "word" : "words"}, ${editor.value.split("\n").length} ${editor.value.includes("\n") ? "lines" : "line"}`;
          };
          editor.addEventListener("input", recount);
          recount();
          const buttons = element("div", "button-row");
          buttons.append(
            actionButton("Save", () => {
              write(editor.value);
              close();
            }, "button primary"),
            actionButton("Wipe it clean", () => {
              write("");
              close();
            }, "button danger")
          );
          content.append(editor, count, buttons);
          editor.focus();
        });
      note.addEventListener("click", edit);
      body.append(note);
      // Filling the screen, say what a tap does.
      if (maximized) {
        const row = element("div", "button-row");
        row.append(actionButton("Edit", edit, "button primary"));
        body.append(row);
      }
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
      { key: "html", personal: true,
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
