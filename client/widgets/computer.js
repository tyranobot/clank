"use strict";
// The health of the computer Clank runs on: how busy the processor is, how
// full the memory and disks are, what the network is carrying, which programs
// are using the most, and whether Clank's own parts are up. All of it comes
// from one source of kind "computer", which also keeps the last two hours for
// the charts.
{
  const SOURCE = { key: "source", label: "Computer", type: "source", kind: "computer", default: "computer" };
  const whole = { maximumFractionDigits: 0 };
  const tenth = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  const tenths = new Intl.NumberFormat([], tenth);
  const UNITS = ["B", "KB", "MB", "GB", "TB"];
  // Above these the figure turns peach, then red: worth a look, then a worry.
  const BUSY = 80;
  const FULL = 92;

  // A size in the largest unit that keeps it above one: [figure, unit].
  // Disks and networks are counted in thousands, as their makers and the
  // system's own windows do; memory (step 1024) in the powers of two it comes in.
  function sized(bytes, step = 1000) {
    let value = Math.max(bytes || 0, 0);
    let unit = 0;
    while (value >= 1000 && unit < UNITS.length - 1) {
      value /= step;
      unit += 1;
    }
    return [value, UNITS[unit]];
  }

  const figureOf = (value, unit) => (value >= 100 || unit === "B" || Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : tenths.format(value));

  function size(bytes, step) {
    const [value, unit] = sized(bytes, step);
    return `${figureOf(value, unit)} ${unit}`;
  }

  const memorySize = (bytes) => size(bytes, 1024);
  const rate = (bytes) => `${size(bytes)}/s`;
  const share = (percent) => `${tenths.format(percent)}%`;
  const stateOf = (percent) => (percent >= FULL ? "bad" : percent >= BUSY ? "warm" : "");

  function lasting(seconds) {
    const minutes = Math.max(Math.floor(seconds / 60), 0);
    const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)];
    if (days) return `${days} ${days === 1 ? "day" : "days"}, ${hours} h`;
    if (hours) return `${hours} h ${minutes % 60} min`;
    return `${minutes} min`;
  }

  // A bar filled to a percentage, coloured by how full it is.
  function meter(percent) {
    const bar = element("div", `computer-meter ${stateOf(percent)}`.trim());
    const fill = element("div", "computer-meter-fill");
    fill.style.width = `${Math.max(0, Math.min(percent, 100))}%`;
    bar.append(fill);
    return bar;
  }

  // The page a tap on a program opens.
  function programPage(name, source, load) {
    return async (content) => {
      const data = await load(source);
      const program = data.processes.find((one) => one.name === name);
      if (!program) return content.replaceChildren(message(`${name} is no longer among the busiest or the largest`));
      content.replaceChildren(
        facts([
          ["Of the processor", share(program.cpu)],
          ["Memory", memorySize(program.memory)],
          ["Of all memory", share((100 * program.memory) / data.memory.total)],
          ["Running", program.count === 1 ? "One process" : `${program.count} processes`],
        ]),
        element("p", "muted", `The processor share is of all ${data.cores} cores together, over the last few seconds.`)
      );
    };
  }

  function programRows(data, by, count, onTap) {
    const sorted = [...data.processes].sort((a, b) => b[by] - a[by]).slice(0, count);
    return sorted.map((program) =>
      listRow({
        main: program.count > 1 ? `${program.name} (${program.count})` : program.name,
        aside: by === "cpu" ? `${share(program.cpu)}  ·  ${memorySize(program.memory)}` : `${memorySize(program.memory)}  ·  ${share(program.cpu)}`,
        onTap: onTap ? () => onTap(program) : undefined,
      })
    );
  }

  const STYLES = `
    .computer { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
    .computer-figure { font-size: min(38cqh, 17cqw); font-weight: 300; line-height: 1.05; }
    .computer-figure small { margin-left: 0.15em; color: var(--muted); font-size: 0.4em; font-weight: 400; }
    .computer-figure.warm { color: var(--peach); }
    .computer-figure.bad { color: var(--red); }
    .computer-under { color: var(--muted); font-size: max(0.85rem, min(10cqh, 4.6cqw)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .computer .sparkline { flex: 1; margin-top: 4cqh; }
    .computer .kit-chart { flex: 1; min-height: 9rem; margin-top: 0.9rem; }
    .computer .facts { margin-top: 1rem; }
    .computer h3 { margin: 1.1rem 0 0.4rem; color: var(--muted); font-size: 0.85rem; font-weight: 600; }
    .maximized .computer-figure { font-size: min(15cqh, 10cqw); }
    .maximized .computer-under { font-size: min(4.5cqh, 3.2cqw); }
    .computer-meter { height: 0.5rem; border-radius: 999px; background: var(--overlay); overflow: hidden; }
    .computer-meter-fill { height: 100%; border-radius: inherit; background: var(--accent); }
    .computer-meter.warm .computer-meter-fill { background: var(--peach); }
    .computer-meter.bad .computer-meter-fill { background: var(--red); }
    .computer-cores { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 0.6rem 2rem; }
    .computer-core { display: grid; grid-template-columns: 4.2rem 1fr 3.2rem; align-items: center; gap: 0.6rem; font-size: 0.85rem; }
    .computer-core span:last-child { text-align: right; color: var(--muted); }
  `;

  registerWidget("computer-processor", {
    name: "Processor",
    description: "How busy this computer's processor is, with its last few minutes. Fill the screen for two hours of it, each core and the busiest programs.",
    accent: "var(--blue)",
    title: "Processor",
    size: [4, 3],
    settings: [SOURCE],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, number, chart, detail }) {
      refresh(5, async () => {
        const data = await load(settings.source);
        const { cpu } = data;
        const wrap = element("div", "computer");
        const figure = element("div", `computer-figure ${stateOf(cpu.percent)}`.trim());
        figure.append(number("busy", cpu.percent, { format: whole }), element("small", "", "%"));
        const load1 = cpu.load.length ? `Load ${cpu.load[0].toFixed(2)} on ${data.cores} cores` : `${data.cores} cores`;
        wrap.append(figure, element("div", "computer-under", load1));
        if (!maximized) {
          wrap.append(sparkline(data.recent.cpu));
          return body.replaceChildren(wrap);
        }
        if (data.history.times.length > 1) {
          wrap.append(chart("busy", { x: data.history.times, axes: true, window: "2h", range: [0, 100], series: [{ label: "Processor", unit: "%", values: data.history.cpu, colour: "blue", fill: true }] }));
        } else {
          wrap.append(element("p", "muted", "The chart fills in as the server watches: a point every half minute, two hours in all."));
        }
        wrap.append(
          facts([
            ["Load, 1 minute", cpu.load[0]?.toFixed(2)],
            ["5 minutes", cpu.load[1]?.toFixed(2)],
            ["15 minutes", cpu.load[2]?.toFixed(2)],
            ["Cores", String(data.cores)],
            ["Chip", data.chip],
          ])
        );
        const cores = element("div", "computer-cores");
        cpu.cores.forEach((percent, at) => {
          const row = element("div", "computer-core");
          row.append(element("span", "", `Core ${at + 1}`), meter(percent), element("span", "", `${Math.round(percent)}%`));
          cores.append(row);
        });
        const rows = element("div");
        rows.append(...programRows(data, "cpu", 10, (program) => detail(program.name, programPage(program.name, settings.source, load), { live: true })));
        wrap.append(element("h3", "", "Each core"), cores, element("h3", "", "Busiest programs"), rows);
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("computer-memory", {
    name: "Memory",
    description: "How much of this computer's memory is in use, with its last few minutes. Fill the screen for two hours of it and the largest programs.",
    accent: "var(--mauve)",
    title: "Memory",
    size: [4, 3],
    settings: [SOURCE],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, number, chart, detail }) {
      refresh(5, async () => {
        const data = await load(settings.source);
        const { memory } = data;
        const wrap = element("div", "computer");
        const figure = element("div", `computer-figure ${stateOf(memory.percent)}`.trim());
        figure.append(number("used", memory.percent, { format: whole }), element("small", "", "%"));
        wrap.append(figure, element("div", "computer-under", `${memorySize(memory.used)} of ${memorySize(memory.total)}`));
        if (!maximized) {
          wrap.append(sparkline(data.recent.memory));
          return body.replaceChildren(wrap);
        }
        if (data.history.times.length > 1) {
          wrap.append(chart("used", { x: data.history.times, axes: true, window: "2h", range: [0, 100], series: [{ label: "Memory", unit: "%", values: data.history.memory, colour: "mauve", fill: true }] }));
        }
        wrap.append(
          facts([
            ["In use", memorySize(memory.used)],
            ["Free to use", memorySize(memory.total - memory.used)],
            ["Installed", memorySize(memory.total)],
            ["Swap in use", memory.swap_total ? `${memorySize(memory.swap_used)} of ${memorySize(memory.swap_total)}` : undefined],
          ])
        );
        const rows = element("div");
        rows.append(...programRows(data, "memory", 10, (program) => detail(program.name, programPage(program.name, settings.source, load), { live: true })));
        wrap.append(element("h3", "", "Where it goes"), memoryBar(data), memoryLegend(data), element("h3", "", "Largest programs"), rows);
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("computer-network", {
    name: "Network",
    description: "What this computer is receiving and sending right now. Fill the screen for two hours of it and the totals since it started.",
    accent: "var(--teal)",
    title: "Network",
    size: [8, 2],
    settings: [SOURCE],
    styles: `${STYLES}
      .computer.computer-network { flex-direction: row; align-items: center; gap: 5cqw; }
      .computer-flows { display: flex; flex-direction: column; gap: 4cqh; flex: none; }
      .computer-flow { display: flex; align-items: baseline; gap: 0.45em; font-size: max(1rem, min(26cqh, 5cqw)); font-weight: 300; white-space: nowrap; }
      .computer-flow .icon { align-self: center; color: var(--accent); font-size: 0.8em; }
      .computer-flow.up .icon { color: var(--peach); }
      .computer-flow small { color: var(--muted); font-size: 0.5em; font-weight: 400; }
      .computer.computer-network .sparkline { flex: 1 1 0; width: auto; min-width: 0; height: 80%; margin: 0; }
      .maximized .computer.computer-network { flex-direction: column; align-items: stretch; gap: 0; }
      .maximized .computer-flows { flex-direction: row; gap: 3rem; }
      .maximized .computer-flow { font-size: min(8cqh, 6cqw); }
    `,
    render({ body, settings, refresh, load, maximized, chart }) {
      refresh(5, async () => {
        const data = await load(settings.source);
        const { network } = data;
        const wrap = element("div", "computer computer-network");
        const flows = element("div", "computer-flows");
        for (const [className, name, label, value] of [["down", "arrow-down", "in", network.received_per_second], ["up", "arrow-up", "out", network.sent_per_second]]) {
          const [figure, unit] = sized(value);
          const flow = element("div", `computer-flow ${className}`);
          flow.append(icon(name), element("span", "", figureOf(figure, unit)), element("small", "", `${unit}/s ${label}`));
          flows.append(flow);
        }
        wrap.append(flows);
        if (!maximized) {
          wrap.append(sparkline(data.recent.received));
          return body.replaceChildren(wrap);
        }
        if (data.history.times.length > 1) {
          // In the unit the figures above use: the one the busiest moment
          // of the two hours is written in, so the scale and the facts agree.
          const most = Math.max(...data.history.received, ...data.history.sent, 1);
          const [inUnit, unitName] = sized(most);
          const scaled = (values) => values.map((value) => (value == null ? null : (value * inUnit) / most));
          wrap.append(
            chart("flow", {
              x: data.history.times,
              axes: true,
              window: "2h",
              zero: true,
              series: [
                { label: "In", unit: ` ${unitName}/s`, values: scaled(data.history.received), colour: "teal", fill: true },
                { label: "Out", unit: ` ${unitName}/s`, values: scaled(data.history.sent), colour: "peach" },
              ],
            })
          );
        }
        const peak = (values) => (values.length ? rate(Math.max(...values)) : undefined);
        wrap.append(
          facts([
            ["Coming in", rate(network.received_per_second)],
            ["Going out", rate(network.sent_per_second)],
            ["Most in, last two hours", peak(data.history.received)],
            ["Most out, last two hours", peak(data.history.sent)],
            ["Received since it started", size(network.received)],
            ["Sent since it started", size(network.sent)],
          ])
        );
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("computer-disks", {
    name: "Disk space",
    description: "How full this computer's disks are and how much is free.",
    accent: "var(--yellow)",
    title: "Disk",
    size: [4, 3],
    settings: [SOURCE],
    styles: `${STYLES}
      .computer-disk + .computer-disk { margin-top: 6cqh; }
      .computer-disk .computer-meter { margin: 0.5rem 0 0.35rem; }
    `,
    render({ body, settings, refresh, load, maximized, number }) {
      refresh(60, async () => {
        const data = await load(settings.source);
        if (!data.disks.length) throw new Error("No disk could be read");
        const wrap = element("div", "computer");
        data.disks.forEach((disk, at) => {
          const [free, unit] = sized(disk.free);
          const block = element("div", "computer-disk");
          const figure = element("div", `computer-figure ${stateOf(disk.percent)}`.trim());
          figure.append(number(`free-${at}`, free, { format: free >= 100 ? whole : tenth }), element("small", "", `${unit} free`));
          block.append(figure, meter(disk.percent), element("div", "computer-under", `${size(disk.used)} of ${size(disk.total)} used${data.disks.length > 1 ? `, ${disk.name}` : ""}`));
          if (maximized) {
            block.append(
              facts([
                ["Free", size(disk.free)],
                ["Used", size(disk.used)],
                ["Size", size(disk.total)],
                ["Full", share(disk.percent)],
                ["Where", disk.name],
              ])
            );
          }
          wrap.append(block);
        });
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("computer-programs", {
    name: "Busiest programs",
    description: "The programs using the most processor or memory on this computer. Fill the screen to choose which, and tap one for its figures.",
    accent: "var(--peach)",
    title: "Busiest programs",
    size: [8, 3],
    settings: [
      SOURCE,
      { key: "by", label: "Ordered by", type: "select", default: "cpu", options: [["cpu", "Processor"], ["memory", "Memory"]] },
      { key: "count", label: "How many to show", type: "number", default: 6, min: 1, max: 20, step: 1 },
    ],
    render({ body, settings, refresh, load, maximized, detail, setTitle, toast }) {
      let by = settings.by;
      const draw = async () => {
        const data = await load(settings.source);
        setTitle(by === "cpu" ? "Busiest programs" : "Largest programs");
        const rows = element("div");
        const openProgram = (program) => detail(program.name, programPage(program.name, settings.source, load), { live: true });
        rows.append(...programRows(data, by, maximized ? 20 : settings.count, maximized ? openProgram : undefined));
        if (!maximized) return body.replaceChildren(rows);
        const picker = choice([["cpu", "By processor"], ["memory", "By memory"]], by, (picked) => {
          by = picked;
          draw().catch((error) => toast(error.message));
        });
        picker.style.marginBottom = "0.8rem";
        body.replaceChildren(picker, rows);
      };
      refresh(5, draw);
    },
  });

  // Where the memory in use goes: the served models, the display server (with
  // the models it holds), and everything else, as parts of the whole.
  function memoryParts(data) {
    const served = data.services.filter((one) => one.up && one.memory).reduce((sum, one) => sum + one.memory, 0);
    const server = data.server.memory || 0;
    const rest = Math.max(data.memory.used - served - server, 0);
    return [
      ["models", "Served models", served, "mauve"],
      ["server", "Display server", server, "blue"],
      ["rest", "Everything else", rest, "peach"],
      ["free", "Free", Math.max(data.memory.total - data.memory.used, 0), "overlay"],
    ];
  }

  function memoryBar(data) {
    const bar = element("div", "computer-split");
    for (const [key, , bytes, colour] of memoryParts(data)) {
      const part = element("div", `computer-split-${key}`);
      part.style.width = `${(100 * bytes) / data.memory.total}%`;
      part.style.background = `var(--${colour})`;
      bar.append(part);
    }
    return bar;
  }

  function memoryLegend(data) {
    const legend = element("div", "computer-legend");
    for (const [, label, bytes, colour] of memoryParts(data)) {
      const item = element("span", "");
      const swatch = element("i", "");
      swatch.style.background = `var(--${colour})`;
      item.append(swatch, `${label} ${memorySize(bytes)}`);
      legend.append(item);
    }
    return legend;
  }

  // The short name of a model: what follows its maker's name.
  const modelName = (model) => (model ? model.split("/").pop() : "");

  // The page a tap on a served model opens.
  function modelPage(name, source, load) {
    return async (content) => {
      const data = await load(source);
      const now = Date.now() / 1000;
      if (name === "server") {
        content.replaceChildren(
          facts([
            ["Memory", memorySize(data.server.memory)],
            ["Of all memory", share((100 * data.server.memory) / data.memory.total)],
            ["Up for", lasting(now - data.server.started_at)],
          ]),
          element("h3", "", "Models it holds"),
          ...((data.server.models || []).length ? data.server.models.map((model) => listRow({ main: model })) : [message("None are named in the config")]),
          element("p", "muted", "These run inside the display server, so their memory is counted in its own.")
        );
        return;
      }
      const service = data.services.find((one) => one.name === name);
      if (!service) return content.replaceChildren(message(`${name} is no longer listed`));
      const program = data.processes.find((one) => one.name === name);
      content.replaceChildren(
        facts([
          ["Model", service.model],
          ["State", service.up ? "Running" : "Not answering"],
          ["Memory", service.memory ? memorySize(service.memory) : undefined],
          ["Of all memory", service.memory ? share((100 * service.memory) / data.memory.total) : undefined],
          ["Of the processor", program ? share(program.cpu) : undefined],
          ["Programs", service.processes ? String(service.processes) : undefined],
          ["Up for", service.started_at ? lasting(now - service.started_at) : undefined],
        ]),
        element("p", "muted", service.up && !service.memory ? "Its memory can be measured once the server has restarted with the new reading." : "Memory counts the program serving it and every program that one started.")
      );
    };
  }

  registerWidget("computer-models", {
    name: "Served models",
    description: "The models this computer is serving, whether each is up and how much memory it holds, with where all the memory in use goes.",
    accent: "var(--mauve)",
    title: "Models",
    size: [6, 4],
    settings: [SOURCE],
    styles: `${STYLES}
      .computer-models-head .computer-figure { font-size: min(20cqh, 12cqw); white-space: nowrap; }
      .computer-split { display: flex; height: 0.7rem; margin: 3cqh 0 0.45rem; border-radius: 999px; overflow: hidden; background: var(--overlay); }
      .computer-split > div { height: 100%; }
      .computer-legend { display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; color: var(--muted); font-size: max(0.75rem, min(5cqh, 2.6cqw)); }
      .computer-legend i { display: inline-block; width: 0.6rem; height: 0.6rem; margin-right: 0.35rem; border-radius: 50%; }
      .computer-models-rows { margin-top: 2.5cqh; }
      .computer-models .computer-dot { display: inline-block; width: 0.6rem; height: 0.6rem; margin-right: 0.5rem; border-radius: 50%; background: var(--green); }
      .computer-models .computer-dot.down { background: var(--red); }
      .computer-model-sub { display: block; color: var(--muted); font-size: 0.8em; }
      .maximized .computer-models-head .computer-figure { font-size: min(12cqh, 8cqw); }
      .maximized .computer-split { height: 1.1rem; }
      .maximized .computer-legend { font-size: 0.95rem; }
    `,
    render({ body, settings, refresh, load, maximized, number, detail }) {
      refresh(5, async () => {
        const data = await load(settings.source);
        const serving = data.services;
        const held = serving.filter((one) => one.up && one.memory).reduce((sum, one) => sum + one.memory, 0);
        const wrap = element("div", "computer computer-models");
        const head = element("div", "computer-models-head");
        const figure = element("div", "computer-figure");
        const [value, unit] = sized(held, 1024);
        figure.append(number("held", value, { format: value >= 100 ? whole : tenth }), element("small", "", `${unit} in models`));
        const up = serving.filter((one) => one.up).length;
        const measured = serving.some((one) => one.memory);
        const under = measured ? `${up} of ${serving.length} serving · ${share(data.memory.percent)} of memory in use` : "Measured once the server restarts";
        head.append(figure, element("div", "computer-under", under));
        wrap.append(head, memoryBar(data), memoryLegend(data));
        const open = (name) => (maximized ? () => detail(name === "server" ? "Display server" : name, modelPage(name, settings.source, load), { live: true }) : undefined);
        const rows = element("div", "computer-models-rows");
        for (const service of serving) {
          const main = element("span", "");
          main.append(element("span", service.up ? "computer-dot" : "computer-dot down"), service.name, element("span", "computer-model-sub", modelName(service.model)));
          const aside = !service.up ? "not answering" : service.memory ? `${memorySize(service.memory)} · ${share((100 * service.memory) / data.memory.total)}` : "running";
          rows.append(listRow({ main, aside, onTap: open(service.name) }));
        }
        const main = element("span", "");
        const inside = data.server.models || [];
        main.append(element("span", "computer-dot"), "Display server", element("span", "computer-model-sub", inside.length ? inside.join(" · ") : "Clank himself"));
        rows.append(listRow({ main, aside: `${memorySize(data.server.memory)} · ${share((100 * data.server.memory) / data.memory.total)}`, onTap: open("server") }));
        wrap.append(rows);
        if (maximized) {
          wrap.append(
            facts([
              ["In use", memorySize(data.memory.used)],
              ["Installed", memorySize(data.memory.total)],
              ["Kept by the system", data.memory.wired ? memorySize(data.memory.wired) : undefined],
              ["Swap in use", data.memory.swap_total ? memorySize(data.memory.swap_used) : undefined],
            ])
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("computer-status", {
    name: "This computer",
    description: "What this computer is, how long it has been up, and whether Clank's own parts are running.",
    accent: "var(--green)",
    title: "This computer",
    size: [4, 5],
    settings: [SOURCE],
    styles: `
      .computer-status .list-row { align-items: center; }
      .computer-dot { display: inline-block; width: 0.6rem; height: 0.6rem; margin-right: 0.5rem; border-radius: 50%; background: var(--green); }
      .computer-dot.down { background: var(--red); }
      .computer-state.down { color: var(--red); }
    `,
    render({ body, settings, refresh, load, maximized, setTitle }) {
      refresh(5, async () => {
        const data = await load(settings.source);
        const now = Date.now() / 1000;
        setTitle(data.name || "This computer");
        const running = (name, up, aside) => {
          const main = element("span", "");
          main.append(element("span", up ? "computer-dot" : "computer-dot down"), name);
          return listRow({ main, aside: element("span", up ? "computer-state" : "computer-state down", aside) });
        };
        const rows = [
          running("Display server", true, `up ${lasting(now - data.server.started_at)}`),
          ...data.services.map((service) => running(service.name, service.up, service.up ? "running" : "not answering")),
          listRow({ main: "System", aside: data.system }),
          listRow({ main: "Up for", aside: lasting(now - data.booted_at) }),
          listRow({ main: "Processor", aside: `${Math.round(data.cpu.percent)}% of ${data.cores} cores` }),
          listRow({ main: "Memory", aside: `${memorySize(data.memory.used)} of ${memorySize(data.memory.total)}` }),
          listRow({ main: "Server's memory", aside: memorySize(data.server.memory) }),
        ];
        if (data.battery) rows.push(listRow({ main: "Battery", aside: `${data.battery.percent}%${data.battery.plugged_in ? ", plugged in" : ""}` }));
        const hottest = [...data.temperatures].sort((a, b) => b.celsius - a.celsius);
        for (const reading of maximized ? hottest : hottest.slice(0, 1)) {
          rows.push(listRow({ main: maximized ? reading.name : "Hottest part", aside: `${Math.round(reading.celsius)} °C` }));
        }
        if (maximized) {
          rows.push(listRow({ main: "Chip", aside: data.chip }));
          for (const disk of data.disks) rows.push(listRow({ main: `Disk ${disk.name}`, aside: `${size(disk.free)} free of ${size(disk.total)}` }));
          if (!data.temperatures.length) rows.push(listRow({ main: "Temperatures", aside: "This system does not report them" }));
        }
        const wrap = element("div", "computer-status");
        wrap.append(...rows);
        body.replaceChildren(wrap);
      });
    },
  });
}
