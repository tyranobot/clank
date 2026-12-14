"use strict";
// The family's lists, beside its calendar (client/widgets/family.js): a
// grocery list, things to do, and any others, side by side. Each has a box
// to add an item at its top; a tap on an item's square checks it off, and
// a checked item stays, gray and struck through, until Clear Completed.
// A list has a colour, a kind, and sections if it wants them. The meal
// plan sends ingredients to the one called Grocery List. The person's
// Google Tasks lists, which are what Clank adds to when asked aloud and
// what their phone shows, stand beside these where that source is set up:
// added to and checked off here, they change there.
{
  const LISTS_KEPT = 12;
  const ITEMS_KEPT = 200;
  const SECTIONS_KEPT = 12;
  const TEXT_LENGTH = 120;
  const TYPES = [["todo", "To do"], ["grocery", "Grocery"], ["other", "Other"]];
  const FIRST = [{ id: "l1", title: "Grocery List", type: "grocery", colour: "green", items: [], sections: [] }, { id: "l2", title: "To-Dos", type: "todo", colour: "pink", items: [], sections: [] }];

  let built = null;
  const lists = () => (built ??= build(window.familyKit));

  function build(kit) {
    const { COLOURS, newId, direct, switchOf, line, field, roundButton, picker, filterBox, sortable } = kit;

    // What the lists widget keeps: here, or on the first one on the dashboard.
    function storeOf(context) {
      const keeper = context.kept("family-lists");
      const kept = keeper?.settings ?? {};
      return { lists: Array.isArray(kept.lists) ? kept.lists : [], made: Boolean(kept.made), completed: kept.show?.completed !== false, kept, save: (patch) => keeper?.save(patch) };
    }

    const within = (list) => ({ ...list, items: (list.items ?? []).slice(-ITEMS_KEPT), sections: (list.sections ?? []).slice(0, SECTIONS_KEPT) });

    function change(context, id, alter) {
      const store = storeOf(context);
      store.save({ lists: store.lists.map((list) => (list.id === id ? within(alter(list)) : list)) });
    }

    // Put things on the Grocery List (or, with none of that name, the first
    // grocery list), leaving out what is already waiting on it. Gives how
    // many were added, or null where there is no such list.
    function addGroceries(context, texts) {
      const store = storeOf(context);
      const list = store.lists.find((other) => other.title.trim().toLowerCase() === "grocery list") ?? store.lists.find((other) => other.type === "grocery");
      if (!list) return null;
      const waiting = new Set(list.items.filter((item) => !item.done).map((item) => item.text.toLowerCase()));
      const fresh = [...new Set(texts.map((text) => String(text).trim().slice(0, TEXT_LENGTH)).filter(Boolean))].filter((text) => !waiting.has(text.toLowerCase()));
      const ids = list.items.map((item) => item.id);
      const items = [...list.items];
      for (const text of fresh) {
        const id = newId("i", ids);
        ids.push(id);
        items.push({ id, text, done: false });
      }
      change(context, list.id, (now) => ({ ...now, items }));
      return fresh.length;
    }

    function render(context) {
      const { body, settings, refresh, detail, toast } = context;
      let store = null;
      // The Google Tasks lists as last read: [{ source, id, name, items }].
      let synced = [];

      async function readSynced() {
        const found = [];
        if (settings.google !== false) {
          for (const source of await context.sources("tasks")) {
            const data = await context.load(source.name).catch(() => null);
            for (const list of data?.lists ?? []) found.push({ source: source.name, ...list });
          }
        }
        synced = found;
      }

      // One of the Google Tasks lists. It holds only what is still to do, so
      // a thing checked off leaves it, with a moment to take that back.
      function syncedNode(list) {
        const card = element("div", "ls-list");
        card.style.setProperty("--chip", "var(--sapphire)");
        const act = async (name, params, said, undo) => {
          try {
            await context.action(list.source, name, params);
            if (said) toast(said, undo ? "Undo" : undefined, undo);
          } catch (error) {
            toast(error.message || "Google Tasks could not be reached");
          }
          await readSynced();
          draw();
        };
        const head = element("div", "ls-head");
        const mark = element("span", "ls-synced");
        mark.append(icon("cloud"), "Google Tasks");
        head.append(element("span", "ls-title", list.name), element("span", "ls-count", list.items.length ? String(list.items.length) : ""), mark);
        const add = element("form", "ls-add");
        const input = element("input", "text-input");
        input.type = "text";
        input.maxLength = TEXT_LENGTH;
        input.placeholder = "Add Item";
        input.setAttribute("aria-label", `Add an item to ${list.name}`);
        add.append(input, roundButton("check", "Add it", () => add.requestSubmit(), "small ls-send"));
        add.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          const text = input.value.trim().slice(0, TEXT_LENGTH);
          if (!text) return;
          input.disabled = true;
          act("add", { title: text, list: list.name });
        });
        const rows = element("div", "ls-rows");
        for (const item of list.items) {
          const row = element("div", "ls-item");
          const box = direct(element("button", "ls-box"));
          box.type = "button";
          box.setAttribute("role", "checkbox");
          box.setAttribute("aria-checked", "false");
          box.setAttribute("aria-label", item.title);
          box.addEventListener("click", () => {
            row.classList.add("done");
            box.disabled = true;
            act("done", { list_id: list.id, id: item.id }, `Checked off ${item.title}`, () => act("undo", { list_id: list.id, id: item.id }));
          });
          row.append(box, element("span", "ls-words", item.title));
          rows.append(row);
        }
        if (!list.items.length) rows.append(element("div", "muted ls-none", "Nothing left to do on this list"));
        card.append(head, add, rows);
        return card;
      }

      // A box for a few words: a new item in a section, a section's name.
      const wordsBox = (placeholder, value, onSave, onDelete) => (content, close) => {
        const form = element("form", "fam-form");
        const input = element("input", "text-input");
        input.type = "text";
        input.maxLength = TEXT_LENGTH;
        input.placeholder = placeholder;
        input.value = value;
        form.append(input);
        form.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          const text = input.value.trim().slice(0, TEXT_LENGTH);
          if (!text) return input.focus();
          onSave(text);
          close();
          draw();
        });
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Save", () => form.requestSubmit(), "button primary"));
        if (onDelete) {
          buttons.append(
            actionButton("Delete", () => {
              onDelete();
              close();
              draw();
            }, "button danger")
          );
        }
        content.append(form, buttons);
        input.focus();
      };

      // A list's own box: its title, kind and colour, new or to change.
      const listBox = (list) => (content, close) => {
        const title = element("input", "text-input");
        title.type = "text";
        title.maxLength = 40;
        title.placeholder = "Title";
        title.value = list?.title ?? "";
        const type = picker(TYPES, list?.type ?? "todo");
        let colour = list?.colour ?? COLOURS.find((option) => !store.lists.some((other) => other.colour === option)) ?? COLOURS[0];
        const swatches = element("div", "fam-swatches");
        for (const option of COLOURS) {
          const swatch = direct(element("button", "fam-swatch-pick"));
          swatch.type = "button";
          swatch.setAttribute("aria-label", option);
          swatch.setAttribute("aria-pressed", String(option === colour));
          swatch.style.setProperty("--chip", `var(--${option})`);
          swatch.addEventListener("click", () => {
            colour = option;
            for (const other of swatches.children) other.setAttribute("aria-pressed", String(other === swatch));
          });
          swatches.append(swatch);
        }
        const form = element("div", "fam-form");
        form.append(field("Title", title), field("List type", type.node), field("Color", swatches));
        const sure = element("div", "fam-sure");
        sure.hidden = true;
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton(list ? "Save" : "Add", () => {
            const called = title.value.trim().slice(0, 40);
            if (!called) return title.focus();
            const now = storeOf(context);
            if (list) change(context, list.id, (old) => ({ ...old, title: called, type: type.value(), colour }));
            else now.save({ lists: [...now.lists, { id: newId("l", now.lists.map((other) => other.id)), title: called, type: type.value(), colour, items: [], sections: [] }].slice(0, LISTS_KEPT) });
            close();
            draw();
          }, "button primary")
        );
        if (list) buttons.append(actionButton("Delete", () => (sure.hidden = false), "button danger"));
        sure.append(
          element("span", "muted grow", "The list and everything on it will go."),
          actionButton("Delete", () => {
            const now = storeOf(context);
            now.save({ lists: now.lists.filter((other) => other.id !== list.id) });
            close();
            draw();
          }, "button danger")
        );
        content.append(form, buttons, sure);
        if (!list) title.focus();
      };

      // A list's menu.
      const menuBox = (list) => (content, close) => {
        const row = (name, words, onTap) => {
          const button = direct(element("button", "ls-menu-row"));
          button.type = "button";
          button.append(icon(name), element("span", "", words));
          button.addEventListener("click", onTap);
          content.append(button);
        };
        row("plus", "Add Item", () => detail(`Add to ${list.title}`, wordsBox("Add Item", "", (text) => change(context, list.id, (now) => ({ ...now, items: [...now.items, { id: newId("i", now.items.map((item) => item.id)), text, done: false }] })))));
        if ((list.sections ?? []).length < SECTIONS_KEPT) row("list-todo", "Add Section", () => detail("Add Section", wordsBox("Section name", "", (text) => change(context, list.id, (now) => ({ ...now, sections: [...new Set([...(now.sections ?? []), text.slice(0, 40)])] })))));
        row("trash-2", "Clear Completed", () => {
          change(context, list.id, (now) => ({ ...now, items: now.items.filter((item) => !item.done) }));
          close();
          draw();
        });
        row("pencil", "Edit List", () => detail("Edit List", listBox(list)));
      };

      // An item's own box: its words, its section, and deleting it.
      const itemBox = (list, item) => (content, close) => {
        const form = element("form", "fam-form");
        const input = element("input", "text-input");
        input.type = "text";
        input.maxLength = TEXT_LENGTH;
        input.value = item.text;
        form.append(input);
        const section = picker([["", "No section"], ...(list.sections ?? []).map((name) => [name, name])], item.section ?? "");
        if (list.sections?.length) form.append(field("Section", section.node));
        const save = () => {
          change(context, list.id, (now) => ({ ...now, items: now.items.map((other) => (other.id === item.id ? { ...other, text: input.value.trim().slice(0, TEXT_LENGTH) || other.text, section: section.value() || undefined } : other)) }));
          close();
          draw();
        };
        form.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          save();
        });
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Save", save, "button primary"),
          actionButton("Delete", () => {
            change(context, list.id, (now) => ({ ...now, items: now.items.filter((other) => other.id !== item.id) }));
            close();
            draw();
          }, "button danger")
        );
        content.append(form, buttons);
      };

      function itemNode(list, item) {
        const row = element("div", item.done ? "ls-item done" : "ls-item");
        const box = direct(element("button", "ls-box"));
        box.type = "button";
        box.setAttribute("role", "checkbox");
        box.setAttribute("aria-checked", String(Boolean(item.done)));
        box.setAttribute("aria-label", item.text);
        if (item.done) box.append(icon("check"));
        box.addEventListener("click", () => {
          change(context, list.id, (now) => ({ ...now, items: now.items.map((other) => (other.id === item.id ? { ...other, done: !other.done } : other)) }));
          draw();
        });
        const words = direct(element("button", "ls-words", item.text));
        words.type = "button";
        words.addEventListener("click", () => detail(item.text, itemBox(list, item)));
        row.append(box, words);
        row.dataset.item = item.id;
        // Held and dragged, it moves up and down its list, into another
        // section if it is let go there.
        sortable(row, {
          among: () => [...row.parentElement.querySelectorAll(".ls-item")],
          done(dropped) {
            if (dropped) {
              const order = [];
              let section;
              for (const node of row.parentElement.children) {
                if (node.dataset.section !== undefined) section = node.dataset.section;
                if (node.dataset.item !== undefined) order.push([node.dataset.item, section]);
              }
              change(context, list.id, (now) => {
                const moved = order.map(([id, under]) => [now.items.find((other) => other.id === id), under]).filter(([found]) => found).map(([found, under]) => ({ ...found, section: under }));
                return { ...now, items: [...moved, ...now.items.filter((other) => !order.some(([id]) => id === other.id))] };
              });
            }
            draw();
          },
        });
        return row;
      }

      function listNode(list) {
        const card = element("div", "ls-list");
        card.style.setProperty("--chip", `var(--${COLOURS.includes(list.colour) ? list.colour : "blue"})`);
        const head = element("div", "ls-head");
        const title = direct(element("button", "ls-title", list.title));
        title.type = "button";
        title.addEventListener("click", () => detail("Edit List", listBox(list)));
        const left = list.items.filter((item) => !item.done).length;
        head.append(title, element("span", "ls-count", left ? String(left) : ""), roundButton("ellipsis", `Menu for ${list.title}`, () => detail(list.title, menuBox(list)), "small"));
        const add = element("form", "ls-add");
        const input = element("input", "text-input");
        input.type = "text";
        input.maxLength = TEXT_LENGTH;
        input.placeholder = "Add Item";
        input.setAttribute("aria-label", `Add an item to ${list.title}`);
        const send = roundButton("check", "Add it", () => add.requestSubmit(), "small ls-send");
        add.append(input, send);
        add.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          const text = input.value.trim().slice(0, TEXT_LENGTH);
          if (!text) return;
          change(context, list.id, (now) => ({ ...now, items: [...now.items, { id: newId("i", now.items.map((item) => item.id)), text, done: false }] }));
          draw(list.id);
        });
        const rows = element("div", "ls-rows");
        const shown = list.items.filter((item) => store.completed || !item.done);
        const sections = list.sections ?? [];
        for (const item of shown.filter((other) => !sections.includes(other.section))) rows.append(itemNode(list, item));
        for (const name of sections) {
          const section = element("div", "ls-section");
          section.dataset.section = name;
          const rename = direct(element("button", "ls-section-name", name));
          rename.type = "button";
          rename.addEventListener("click", () =>
            detail(
              name,
              wordsBox(
                "Section name",
                name,
                (text) => change(context, list.id, (now) => ({ ...now, sections: now.sections.map((other) => (other === name ? text.slice(0, 40) : other)), items: now.items.map((item) => (item.section === name ? { ...item, section: text.slice(0, 40) } : item)) })),
                () => change(context, list.id, (now) => ({ ...now, sections: now.sections.filter((other) => other !== name), items: now.items.map((item) => (item.section === name ? { ...item, section: undefined } : item)) }))
              )
            )
          );
          section.append(rename, roundButton("plus", `Add to ${name}`, () => detail(`Add to ${name}`, wordsBox("Add Item", "", (text) => change(context, list.id, (now) => ({ ...now, items: [...now.items, { id: newId("i", now.items.map((item) => item.id)), text, done: false, section: name }] })))), "small"));
          rows.append(section);
          for (const item of shown.filter((other) => other.section === name)) rows.append(itemNode(list, item));
        }
        if (!shown.length && !sections.length) rows.append(element("div", "muted ls-none", list.items.length ? "Everything is checked off" : "Nothing on this list yet"));
        card.append(head, add, rows);
        card.dataset.list = list.id;
        return card;
      }

      // `typing` is the list whose Add Item box keeps the keyboard, so one
      // thing after another can be typed.
      function draw(typing = null) {
        store = storeOf(context);
        // The first time: a grocery list and a list of things to do.
        if (!store.lists.length && !store.made && context.kept("family-lists")) {
          store.save({ lists: FIRST, made: true });
          store = storeOf(context);
        }
        const wrap = direct(element("div", "fam ls"));
        const bar = element("div", "fam-bar");
        const titles = element("div", "fam-titles");
        titles.append(element("div", "fam-title", "Lists"));
        const completed = (_fam, again) => [
          line("Completed", switchOf(store.completed, (on) => {
            storeOf(context).save({ show: { completed: on } });
            again();
          }, "Completed")),
        ];
        const filter = direct(actionButton("Filter", () => detail("Filter", filterBox(context, () => draw(), completed, { profiles: false }))));
        filter.prepend(icon("list-filter"));
        const add = direct(actionButton("Add", () => detail("Add List", listBox(null)), "button primary"));
        add.prepend(icon("plus"));
        bar.append(titles, filter);
        if (store.lists.length < LISTS_KEPT) bar.append(add);
        const columns = element("div", "ls-columns");
        columns.dataset.noswipe = "";
        const place = body.querySelector(".ls-columns")?.scrollLeft ?? 0;
        for (const list of store.lists) columns.append(listNode(list));
        for (const list of synced) columns.append(syncedNode(list));
        if (!store.lists.length && !synced.length) columns.append(message("No lists yet"));
        wrap.append(bar, columns);
        body.replaceChildren(wrap);
        columns.scrollLeft = place;
        if (typing) columns.querySelector(`[data-list="${typing}"] .ls-add input`)?.focus();
      }

      refresh(300, async () => {
        await readSynced();
        draw();
      });
    }

    return { render, addGroceries };
  }

  window.familyLists = { addGroceries: (...given) => lists().addGroceries(...given) };

  registerWidget("family-lists", {
    accent: "var(--pink)",
    name: "Family lists",
    description: "The grocery list, things to do and any other lists, side by side: add to each from its top, check things off, clear what is done.",
    title: "",
    size: [12, 8],
    settings: [
      { key: "google", label: "Show the Google Tasks lists too", type: "toggle", default: true, hint: "What Clank adds to when asked aloud, and what the phone's Tasks app shows" },
      { key: "lists", label: "Lists", type: "hidden", default: [] },
      { key: "made", label: "The first lists were made", type: "hidden", default: false },
      { key: "show", label: "What the filter shows", type: "hidden", default: {} },
    ],
    styles: `
      .ls-columns { flex: 1; display: flex; gap: 0.7rem; min-height: 0; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scroll-snap-type: x proximity; scrollbar-width: none; }
      .ls-list { flex: 1 0 15rem; display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; max-width: 26rem; min-height: 0; padding: 0.7rem; border: 1px solid var(--line); border-top: 0.35rem solid var(--chip); border-radius: 0.9rem; background: var(--bg); scroll-snap-align: start; }
      .ls-head { display: flex; align-items: center; gap: 0.5rem; }
      .ls-title { flex: 1; min-width: 0; padding: 0; border: 0; background: none; color: var(--text); font: inherit; font-size: 1.1rem; font-weight: 600; text-align: left; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; }
      .ls-count { display: grid; place-items: center; min-width: 1.5rem; height: 1.5rem; padding: 0 0.3rem; border-radius: 999px; background: color-mix(in srgb, var(--chip) 22%, transparent); color: var(--chip); font-size: 0.78rem; font-weight: 700; font-variant-numeric: tabular-nums; }
      .ls-count:empty { display: none; }
      .ls-synced { display: inline-flex; align-items: center; gap: 0.3rem; flex: none; color: var(--muted); font-size: 0.72rem; white-space: nowrap; }
      span.ls-title { cursor: default; }
      span.ls-words { display: flex; align-items: center; cursor: default; }
      .ls-add { display: flex; align-items: center; gap: 0.4rem; }
      .ls-add .text-input { flex: 1; min-width: 0; min-height: 2.6rem; }
      .fam-round.ls-send { width: 2.4rem; height: 2.4rem; border-color: var(--green); color: var(--green); }
      .ls-rows { flex: 1; display: flex; flex-direction: column; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .ls-item { display: flex; flex: none; align-items: center; min-height: 2.7rem; border-bottom: 1px solid var(--line); }
      .ls-box { display: grid; place-items: center; flex: none; width: 2.7rem; height: 2.7rem; padding: 0; border: 0; background: none; color: var(--bg); cursor: pointer; }
      .ls-box::before { content: ""; grid-area: 1 / 1; width: 1.4rem; height: 1.4rem; border: 2px solid var(--muted); border-radius: 0.35rem; box-sizing: border-box; }
      .ls-box > .icon { grid-area: 1 / 1; z-index: 1; font-size: 0.9rem; }
      .ls-item.done .ls-box::before { border-color: var(--chip); background: var(--chip); }
      .ls-words { flex: 1; min-width: 0; min-height: 2.7rem; padding: 0.3rem 0.2rem; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .ls-item.done .ls-words { color: var(--muted); text-decoration: line-through; }
      .ls-section { display: flex; flex: none; align-items: center; gap: 0.4rem; margin-top: 0.6rem; }
      .ls-section-name { flex: 1; min-width: 0; padding: 0; border: 0; background: none; color: var(--chip); font: inherit; font-size: 0.78rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; text-align: left; cursor: pointer; }
      .ls-none { padding: 0.6rem 0.2rem; font-size: 0.85rem; }
      .ls-menu-row { display: flex; align-items: center; gap: 0.8rem; width: 100%; min-height: 3rem; padding: 0 0.4rem; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .ls-menu-row .icon { color: var(--muted); }
      @container (max-width: 30rem) {
        .ls-list { flex-basis: 85%; }
      }
    `,
    render: (context) => lists().render(context),
  });
}
