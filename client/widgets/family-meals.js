"use strict";
// The family's meals, beside its calendar (client/widgets/family.js): seven
// columns for the next seven days and a row for each kind of meal. A tap on
// a bubble adds something to it, typed in or picked from the recipes kept
// here; a tap on a dish opens it, to read its recipe, send its ingredients
// to the grocery list, change it or take it off. The calendar's Schedule
// view shows the day's meals above its events.
{
  const MENU_KEPT = 300;
  const MENU_DAYS = 21;
  const RECIPES_KEPT = 100;
  const NOTES_LENGTH = 800;
  const KINDS = [{ name: "Breakfast", colour: "yellow" }, { name: "Lunch", colour: "green" }, { name: "Dinner", colour: "peach" }, { name: "Snack", colour: "pink" }];

  let built = null;
  const meals = () => (built ??= build(window.familyKit));

  function build(kit) {
    const { COLOURS, parseMoment, startOfDay, addDays, sameDay, isoDay, newId, familyOf, avatar, direct, switchOf, line, field, roundButton, picker, profilePicker, boxed, repeatFields, repeatsOn, repeatWords, filterBox, holdDrag, weekdayShort, longDate, shortDate } = kit;

    // What the meal plan keeps: here, or on the first one on the dashboard.
    function storeOf(context) {
      const keeper = context.kept("meal-plan");
      const kept = keeper?.settings ?? {};
      const kinds = (Array.isArray(kept.categories) && kept.categories.length ? kept.categories : KINDS).slice(0, 4).map((kind) => ({ on: true, ...kind }));
      return { menu: Array.isArray(kept.menu) ? kept.menu : [], recipes: Array.isArray(kept.recipes) ? kept.recipes : [], kinds, kept, save: (patch) => keeper?.save(patch) };
    }

    const falls = (dish, day) => (dish.repeat ? repeatsOn(dish.repeat, parseMoment(dish.date), day) : dish.date === isoDay(day));

    // What is planned on a day, for the calendar: each kind of meal showing
    // that has anything, with its dishes in a line.
    function on(context, day) {
      const store = storeOf(context);
      return store.kinds
        .filter((kind) => kind.on)
        .map((kind) => ({ category: kind.name, colour: COLOURS.includes(kind.colour) ? kind.colour : "peach", name: store.menu.filter((dish) => dish.category === kind.name && falls(dish, day)).map((dish) => dish.name).join(", ") }))
        .filter((meal) => meal.name);
    }

    // The menu as it should be saved: dishes more than three weeks gone are
    // let go unless they repeat.
    function tidy(menu) {
      const oldest = isoDay(addDays(new Date(), -MENU_DAYS));
      return menu.filter((dish) => dish.repeat || dish.date >= oldest).slice(-MENU_KEPT);
    }

    // The lines of a dish's notes that read as things to buy.
    const ingredients = (dish) => String(dish.notes ?? "").split(/[\n,;]+/).map((text) => text.trim()).filter(Boolean).slice(0, 40);

    function render(context) {
      const { body, refresh, detail, toast } = context;
      const state = { from: startOfDay(new Date()) };
      let fam = null;
      let store = null;

      // What the plan this replaced kept: a dish typed for each meal of a
      // day, and the meals named in a line.
      function carryOver() {
        const old = store.kept.plan;
        if (!old || typeof old !== "object" || !Object.keys(old).length || store.menu.length) return false;
        const named = String(store.kept.meals ?? "").split(",").map((name) => name.trim()).filter(Boolean).slice(0, 4);
        const categories = (named.length ? named : KINDS.map((kind) => kind.name)).map((name, index) => ({ name, colour: KINDS.find((kind) => kind.name === name)?.colour ?? KINDS[index % KINDS.length].colour, on: true }));
        const menu = [];
        for (const [date, day] of Object.entries(old)) {
          for (const [category, name] of Object.entries(day ?? {})) {
            if (name && categories.some((kind) => kind.name === category)) menu.push({ id: `m${menu.length + 1}`, name: String(name).slice(0, 80), date, category, who: [], notes: "" });
          }
        }
        store.save({ menu: tidy(menu), categories, plan: {}, meals: "" });
        return true;
      }

      function toGroceries(dish) {
        const wanted = ingredients(dish);
        const added = window.familyLists?.addGroceries(context, wanted.length ? wanted : [dish.name]);
        toast(added == null ? "There is no grocery list on this dashboard" : `Added ${added} to the Grocery List`);
      }

      // The box a dish is added or changed in.
      const dishForm = (dish, slot) => (content, close) => {
        const recipe = dish ? store.recipes.find((other) => other.name.toLowerCase() === dish.name.toLowerCase()) : null;
        const form = element("form", "fam-form");
        const name = element("input", "text-input");
        name.type = "text";
        name.maxLength = 80;
        name.placeholder = "What Are We Eating?";
        name.value = dish?.name ?? slot?.name ?? "";
        const date = boxed("date", dish?.date ?? slot?.date ?? isoDay(new Date()));
        const kind = picker(store.kinds.map((other) => [other.name, other.name]), dish?.category ?? slot?.category);
        const who = profilePicker(fam, dish?.who ?? [], fam.people);
        const repeat = repeatFields(() => parseMoment(date.input.value || isoDay(new Date())), [["day", "Day"], ["week", "Week"], ["month", "Month"]], dish?.repeat ?? null);
        repeat.node.hidden = !dish?.repeat;
        const notes = element("textarea", "text-input fam-notes");
        notes.maxLength = NOTES_LENGTH;
        notes.placeholder = "Instructions or ingredients";
        notes.value = dish?.notes ?? slot?.notes ?? "";
        let keep = Boolean(recipe);
        const pair = element("div", "fam-form-pair");
        pair.append(field("Date", date.node), field("Category", kind.node));
        form.append(field("Meal", name), pair, field("Assign (optional)", who.node), line("Repeats", switchOf(Boolean(dish?.repeat), (flag) => (repeat.node.hidden = !flag), "Repeats")), repeat.node, notes, line(recipe ? "Update Recipe" : "Save to Recipes", switchOf(keep, (flag) => (keep = flag), "Save to Recipes")));
        form.addEventListener("submit", (submitted) => {
          submitted.preventDefault();
          const called = name.value.trim().slice(0, 80);
          if (!called || !date.input.value) return name.focus();
          const now = storeOf(context);
          const next = { id: dish?.id ?? newId("m", now.menu.map((other) => other.id)), name: called, date: date.input.value, category: kind.value(), who: who.picked(), notes: notes.value.trim().slice(0, NOTES_LENGTH) };
          if (!repeat.node.hidden) next.repeat = repeat.value();
          const patch = { menu: tidy(dish ? now.menu.map((other) => (other.id === dish.id ? next : other)) : [...now.menu, next]) };
          if (keep) {
            const kept = { id: recipe?.id ?? newId("r", now.recipes.map((other) => other.id)), name: called, category: next.category, notes: next.notes };
            patch.recipes = [...now.recipes.filter((other) => other.id !== kept.id && other.name.toLowerCase() !== called.toLowerCase()), kept].slice(-RECIPES_KEPT);
          }
          now.save(patch);
          close();
          draw();
        });
        const buttons = element("div", "button-row");
        buttons.append(actionButton(dish ? "Save" : "Add", () => form.requestSubmit(), "button primary"));
        content.append(form, buttons);
        if (!dish && !slot?.name) name.focus();
      };

      // Adding to a bubble: something new, or one of the recipes.
      const addBox = (slot) => (content, close) => {
        const how = direct(choice([["new", "New Entry"], ["recipes", "From Recipes"]], "recipes", (way) => way === "new" && detail("Add meal", dishForm(null, slot))));
        how.dataset.noswipe = "";
        content.append(how);
        let only = slot.category;
        const list = element("div", "ml-recipes");
        const kinds = element("div", "fam-who");
        const show = () => {
          for (const chip of kinds.children) chip.setAttribute("aria-pressed", String(chip.dataset.kind === only));
          const found = store.recipes.filter((recipe) => !only || recipe.category === only);
          list.replaceChildren();
          if (!found.length) list.append(element("div", "muted", "No recipes here yet. Add a New Entry and switch on Save to Recipes."));
          for (const recipe of found) {
            const row = element("div", "ml-recipe");
            const pick = direct(element("button", "ml-recipe-name", recipe.name));
            pick.type = "button";
            pick.addEventListener("click", () => {
              const now = storeOf(context);
              now.save({ menu: tidy([...now.menu, { id: newId("m", now.menu.map((other) => other.id)), name: recipe.name, date: slot.date, category: slot.category, who: [], notes: recipe.notes ?? "" }]) });
              close();
              draw();
            });
            const buy = direct(actionButton("Add to Grocery List", () => toGroceries(recipe)));
            row.append(pick, buy);
            list.append(row);
          }
        };
        for (const kind of [{ name: "" }, ...store.kinds]) {
          const chip = direct(element("button", "fam-who-one ml-kind", kind.name || "All"));
          chip.type = "button";
          chip.dataset.kind = kind.name;
          chip.addEventListener("click", () => {
            only = kind.name;
            show();
          });
          kinds.append(chip);
        }
        show();
        content.append(kinds, list);
      };

      function openAdd(slot) {
        if (store.recipes.length) detail("Add meal", addBox(slot));
        else detail("Add meal", dishForm(null, slot));
      }

      // A dish's own box.
      const dishBox = (dish) => (content, close) => {
        const head = element("div", "fam-box-head");
        const sure = element("div", "fam-sure");
        sure.hidden = true;
        const marks = element("span", "fam-box-marks");
        for (const id of dish.who ?? []) if (fam.profile(id)) marks.append(avatar(fam.profile(id)));
        head.append(marks, element("div", "fam-box-title", dish.name), roundButton("pencil", "Change this meal", () => detail("Edit meal", dishForm(dish))), roundButton("trash-2", "Delete this meal", () => (sure.hidden = !sure.hidden), "danger"));
        const about = element("div", "fam-about");
        const fact = (name, words) => {
          if (!words) return;
          const item = element("div", "fam-fact");
          item.append(icon(name), element("span", "", words));
          about.append(item);
        };
        fact("utensils", `${dish.category}, ${longDate.format(parseMoment(dish.date))}`);
        fact("repeat", repeatWords(dish.repeat));
        const recipe = element("div", "fam-fact ml-notes");
        recipe.hidden = true;
        recipe.append(icon("book-open"), element("span", "", dish.notes || "No instructions or ingredients were written down."));
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Open Recipe", () => (recipe.hidden = !recipe.hidden), "button primary"), actionButton("Add to List", () => toGroceries(dish)));
        sure.append(
          element("span", "muted grow", dish.repeat ? "This repeats. Every one of them will go." : "Take it off the plan?"),
          actionButton("Delete", () => {
            const now = storeOf(context);
            now.save({ menu: now.menu.filter((other) => other.id !== dish.id) });
            close();
            draw();
          }, "button danger")
        );
        content.append(head, about, recipe, buttons, sure);
      };

      // A kind of meal's own box: its name and colour.
      const kindBox = (kind, redraw) => (content, close) => {
        const name = element("input", "text-input");
        name.type = "text";
        name.maxLength = 20;
        name.value = kind.name;
        let colour = kind.colour;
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
        form.append(field("Title", name), field("Color", swatches));
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Save", () => {
            const called = name.value.trim().slice(0, 20);
            const now = storeOf(context);
            if (!called || now.kinds.some((other) => other.name !== kind.name && other.name.toLowerCase() === called.toLowerCase())) return name.focus();
            // Its dishes and recipes follow it to the new name.
            const renamed = (thing) => (thing.category === kind.name ? { ...thing, category: called } : thing);
            now.save({ categories: now.kinds.map((other) => (other.name === kind.name ? { ...other, name: called, colour } : other)), menu: now.menu.map(renamed), recipes: now.recipes.map(renamed) });
            redraw();
            close();
          }, "button primary")
        );
        content.append(form, buttons);
      };

      // The filter here: which kinds of meal show, each with a pencil.
      const extras = (_fam, again) =>
        storeOf(context).kinds.map((kind) =>
          line(
            kind.name,
            roundButton("pencil", `Change ${kind.name}`, () => detail(kind.name, kindBox(kind, draw)), "small"),
            switchOf(kind.on, (flag) => {
              const now = storeOf(context);
              now.save({ categories: now.kinds.map((other) => (other.name === kind.name ? { ...other, on: flag } : other)) });
              again();
            }, kind.name)
          )
        );

      function draw() {
        fam = familyOf(context);
        store = storeOf(context);
        if (carryOver()) store = storeOf(context);
        const today = startOfDay(new Date());
        const days = Array.from({ length: 7 }, (_, index) => addDays(state.from, index));
        const kinds = store.kinds.filter((kind) => kind.on);
        const wrap = direct(element("div", "fam ml"));
        const bar = element("div", "fam-bar");
        const move = (weeks) => () => {
          state.from = addDays(state.from, 7 * weeks);
          draw();
        };
        const titles = element("div", "fam-titles");
        titles.append(element("div", "fam-title", "Meals"), element("div", "fam-sub", `${shortDate.format(days[0])} to ${shortDate.format(days[6])}`));
        const todayButton = direct(actionButton("Today", () => {
          state.from = today;
          draw();
        }));
        const filter = direct(actionButton("Filter", () => detail("Filter", filterBox(context, draw, extras, { profiles: false }))));
        filter.prepend(icon("list-filter"));
        const add = direct(actionButton("Add", () => openAdd({ date: isoDay(sameDay(state.from, today) ? today : state.from), category: kinds[0]?.name ?? store.kinds[0].name }), "button primary"));
        add.prepend(icon("plus"));
        bar.append(roundButton("chevron-left", "The week before", move(-1), "fam-nav"), roundButton("chevron-right", "The week after", move(1), "fam-nav"), titles, todayButton, filter, add);

        const grid = element("div", "ml-grid");
        grid.style.setProperty("--kinds", String(Math.max(1, kinds.length)));
        grid.append(element("span"));
        for (const day of days) {
          const head = element("div", "ml-day");
          if (sameDay(day, today)) head.classList.add("today");
          head.append(element("span", "ml-weekday", weekdayShort.format(day)), element("span", "ml-date", String(day.getDate())));
          grid.append(head);
        }
        for (const kind of kinds) {
          const colour = `var(--${COLOURS.includes(kind.colour) ? kind.colour : "peach"})`;
          const label = element("div", "ml-kind-name", kind.name);
          label.style.setProperty("--chip", colour);
          grid.append(label);
          for (const day of days) {
            const bubble = direct(element("div", "ml-bubble"));
            bubble.style.setProperty("--chip", colour);
            bubble.dataset.date = isoDay(day);
            bubble.dataset.kind = kind.name;
            if (sameDay(day, today)) bubble.classList.add("today");
            if (day < today) bubble.classList.add("past");
            const dishes = store.menu.filter((dish) => dish.category === kind.name && falls(dish, day));
            for (const dish of dishes) {
              const one = direct(element("button", "ml-dish", dish.name));
              one.type = "button";
              one.addEventListener("click", (tap) => {
                tap.stopPropagation();
                detail("Meal", dishBox(dish));
              });
              // Held and dragged, a dish moves to the bubble it is let go over.
              const under = (x, y) => document.elementFromPoint(x, y)?.closest(".ml-bubble") ?? null;
              const mark = (target) => {
                for (const other of grid.querySelectorAll(".ml-bubble.over")) other.classList.remove("over");
                target?.classList.add("over");
              };
              holdDrag(one, {
                start: () => one.classList.add("fam-dragging"),
                move: (x, y) => mark(under(x, y)),
                end(x, y, dropped) {
                  const target = dropped ? under(x, y) : null;
                  mark(null);
                  one.classList.remove("fam-dragging");
                  if (target && (target.dataset.date !== isoDay(day) || target.dataset.kind !== kind.name)) {
                    const now = storeOf(context);
                    now.save({ menu: tidy(now.menu.map((other) => (other.id === dish.id ? { ...other, date: target.dataset.date, category: target.dataset.kind } : other))) });
                  }
                  draw();
                },
              });
              bubble.append(one);
            }
            const more = direct(element("button", "ml-add"));
            more.type = "button";
            more.setAttribute("aria-label", `Add ${kind.name.toLowerCase()} on ${longDate.format(day)}`);
            more.append(icon("plus"));
            if (dishes.length) more.classList.add("quiet");
            bubble.append(more);
            bubble.addEventListener("click", () => openAdd({ date: isoDay(day), category: kind.name }));
            grid.append(bubble);
          }
        }
        wrap.append(bar, grid);
        if (!kinds.length) wrap.append(message("Every kind of meal is switched off in the filter"));
        body.replaceChildren(wrap);
      }

      // Drawn now and each half hour, which is how tomorrow becomes today.
      let shownDay = new Date().toDateString();
      refresh(1800, () => {
        if (new Date().toDateString() !== shownDay) {
          shownDay = new Date().toDateString();
          state.from = startOfDay(new Date());
        }
        draw();
      });
    }

    return { render, on };
  }

  window.familyMeals = { on: (...given) => meals().on(...given) };

  registerWidget("meal-plan", {
    accent: "var(--peach)",
    name: "Family meals",
    description: "A week of meals: a column for each day, a row for breakfast, lunch, dinner and snacks, with recipes kept and ingredients sent to the grocery list.",
    title: "",
    size: [12, 8],
    settings: [
      { key: "menu", label: "Meals planned", type: "hidden", default: [] },
      { key: "recipes", label: "Recipes", type: "hidden", default: [] },
      { key: "categories", label: "Kinds of meal", type: "hidden", default: [] },
      { key: "plan", label: "The old plan", type: "hidden", default: {} },
      { key: "meals", label: "The old plan's meals", type: "hidden", default: "" },
    ],
    styles: `
      .ml-grid { flex: 1; display: grid; grid-template-columns: 2rem repeat(7, minmax(0, 1fr)); grid-template-rows: auto repeat(var(--kinds), minmax(4.2rem, 1fr)); gap: 0.4rem; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .ml-day { display: flex; align-items: center; justify-content: center; gap: 0.35rem; min-height: 2rem; }
      .ml-weekday { color: var(--muted); font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
      .ml-date { display: grid; place-items: center; min-width: 1.9rem; height: 1.9rem; border-radius: 999px; font-size: 1.1rem; font-weight: 600; }
      .ml-day.today .ml-date { background: var(--peach); color: var(--bg); }
      .ml-day.today .ml-weekday { color: var(--peach); }
      .ml-kind-name { display: grid; place-items: center; writing-mode: vertical-rl; transform: rotate(180deg); border-radius: 0.6rem; background: color-mix(in srgb, var(--chip) 18%, transparent); color: var(--chip); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
      .ml-bubble { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; min-height: 0; padding: 0.35rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); overflow: hidden; cursor: pointer; }
      .ml-bubble.today { border-color: var(--peach); }
      .ml-bubble.over { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, var(--bg)); }
      .ml-bubble.past { opacity: 0.55; }
      .ml-dish { min-width: 0; padding: 0.3rem 0.5rem; border: 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--chip) 82%, var(--bg)); color: var(--bg); font: inherit; font-size: 0.82rem; font-weight: 600; line-height: 1.25; text-align: left; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; cursor: pointer; }
      .ml-add { flex: 1; display: grid; place-items: center; min-height: 1.6rem; border: 0; background: none; color: var(--muted); cursor: pointer; }
      .ml-add.quiet { opacity: 0.35; }
      .ml-recipes { display: flex; flex-direction: column; gap: 0.3rem; }
      .ml-recipe { display: flex; align-items: center; gap: 0.5rem; border-bottom: 1px solid var(--line); }
      .ml-recipe-name { flex: 1; min-width: 0; min-height: 2.9rem; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .fam-who-one.ml-kind { padding-left: 0.9rem; }
      .ml-notes[hidden] { display: none; }
      @container (max-width: 30rem) {
        .ml-grid { grid-template-columns: 1.6rem repeat(7, minmax(6.5rem, 1fr)); overflow-x: auto; overscroll-behavior-x: contain; }
      }
    `,
    render: (context) => meals().render(context),
  });
}
