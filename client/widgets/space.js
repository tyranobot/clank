"use strict";
// Space: live ISS position, who is in orbit, upcoming launches.
{
  const SVG = "http://www.w3.org/2000/svg";
  const whole = { maximumFractionDigits: 0 };

  function svgElement(tag, attributes = {}) {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  registerWidget("iss", {
    accent: "var(--mauve)",
    name: "Space station",
    description: "Where the ISS is right now, with its ground track.",
    title: "International Space Station, live",
    size: [8, 8],
    styles: `
      .iss { display: flex; flex-direction: column; height: 100%; }
      .iss-map { flex: 1; width: 100%; min-height: 0; border-radius: 0.6rem; background: var(--inset); }
      .iss-map line { stroke: var(--line); stroke-width: 0.4; }
      .iss-map .equator { stroke: var(--overlay); }
      .iss-map polyline { fill: none; stroke: var(--accent); stroke-width: 0.8; stroke-linecap: round; opacity: 0.5; }
      .iss-map .dot { fill: var(--accent); }
      .iss-map .ring { fill: none; stroke: var(--accent); stroke-width: 0.6; animation: iss-pulse 2.4s ease-out infinite; transform-box: fill-box; transform-origin: center; }
      @keyframes iss-pulse { from { transform: scale(0.4); opacity: 0.8; } to { transform: scale(1.6); opacity: 0; } }
      .iss-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr)); gap: 0.8rem; margin-top: 0.8rem; }
      .iss-stats .value { font-size: 1.4rem; font-weight: 300; }
    `,
    render({ body, refresh, load, number }) {
      const trail = [];
      const wrap = element("div", "iss");
      const map = svgElement("svg", { class: "iss-map", viewBox: "0 0 360 180" });
      for (let x = 0; x <= 360; x += 30) map.append(svgElement("line", { x1: x, y1: 0, x2: x, y2: 180 }));
      for (let y = 0; y <= 180; y += 30) {
        map.append(svgElement("line", { x1: 0, y1: y, x2: 360, y2: y, class: y === 90 ? "equator" : "" }));
      }
      const track = svgElement("g");
      const ring = svgElement("circle", { class: "ring", r: 6, cx: -20, cy: -20 });
      const dot = svgElement("circle", { class: "dot", r: 2.2, cx: -20, cy: -20 });
      map.append(track, ring, dot);
      const stats = element("div", "iss-stats");
      const stat = (unit) => {
        const value = element("div", "value", "–");
        const cell = element("div");
        cell.append(value, element("div", "aside", unit));
        stats.append(cell);
        return value;
      };
      const position = stat("over the ground at");
      const altitude = stat("km up");
      const speed = stat("km/h");
      const light = stat("outside the window");
      wrap.append(map, stats);
      body.append(wrap);

      refresh(10, async () => {
        const station = await load("iss");
        const point = { x: station.longitude + 180, y: 90 - station.latitude };
        trail.push(point);
        if (trail.length > 600) trail.shift();
        // Start a new line whenever the station wraps around the edge of the map.
        const segments = [[]];
        for (const step of trail) {
          const segment = segments[segments.length - 1];
          const last = segment[segment.length - 1];
          if (last && Math.abs(last.x - step.x) > 180) segments.push([step]);
          else segment.push(step);
        }
        track.replaceChildren(
          ...segments.map((segment) => svgElement("polyline", { points: segment.map((step) => `${step.x},${step.y}`).join(" ") }))
        );
        for (const marker of [dot, ring]) {
          marker.setAttribute("cx", point.x);
          marker.setAttribute("cy", point.y);
        }
        const latitude = `${Math.abs(station.latitude).toFixed(1)}°${station.latitude >= 0 ? "N" : "S"}`;
        const longitude = `${Math.abs(station.longitude).toFixed(1)}°${station.longitude >= 0 ? "E" : "W"}`;
        position.textContent = `${latitude} ${longitude}`;
        // The kit's numbers roll as the station climbs, sinks and changes speed.
        altitude.replaceChildren(number("altitude", Math.round(station.altitude), { format: whole }));
        speed.replaceChildren(number("speed", Math.round(station.velocity), { format: whole }));
        light.textContent = station.visibility === "daylight" ? "Day" : "Night";
      });
    },
  });

  registerWidget("crew", {
    accent: "var(--mauve)",
    name: "People in space",
    description: "Everyone in orbit right now, by spacecraft.",
    title: "People in space",
    size: [4, 4],
    styles: `
      .crew { display: flex; flex-wrap: wrap; gap: 0.4rem 0.5rem; }
      .crew .craft { width: 100%; margin-top: 0.3rem; color: var(--accent); font-size: 0.85rem; font-weight: 600; }
      .crew .person { padding: 0.25rem 0.7rem; border: 1px solid var(--line); border-radius: 999px; font-size: 0.85rem; }
    `,
    render({ body, refresh, setTitle, load }) {
      refresh(3600, async () => {
        const crew = await load("people_in_space");
        const list = element("div", "crew");
        for (const [craft, people] of Map.groupBy(crew.people, (person) => person.craft)) {
          const heading = element("div", "craft");
          heading.append(icon(/tiangong|shenzhou/i.test(craft) ? "orbit" : "satellite"), ` ${craft} · ${people.length}`);
          list.append(heading);
          list.append(...people.map((person) => element("span", "person", person.name)));
        }
        setTitle(`${crew.number} people in space`);
        body.replaceChildren(list);
      });
    },
  });

  registerWidget("launches", {
    accent: "var(--mauve)",
    name: "Rocket launches",
    description: "Countdowns to the next launches. Tap one for its launch window.",
    title: "Next launches",
    size: [4, 4],
    settings: [{ key: "count", label: "How many to show", type: "number", default: 5, min: 1, max: 8, step: 1 }],
    render({ body, settings, refresh, every, expand, load }) {
      let upcoming = [];
      let shown = "";
      const draw = () => {
        const next = upcoming.filter((launch) => new Date(launch.net) > Date.now()).slice(0, settings.count);
        if (!upcoming.length) return;
        // Rebuild the rows only when the list changes, so a tap is never lost
        // to a redraw; otherwise just move the countdowns on.
        const ids = next.map((launch) => launch.id).join();
        if (ids === shown) {
          next.forEach((launch, index) => {
            body.children[index].lastElementChild.textContent = `T− ${countdown(new Date(launch.net))}`;
          });
          return;
        }
        shown = ids;
        body.replaceChildren(
          ...next.map((launch) =>
            listRow({
              main: launch.name,
              aside: `T− ${countdown(new Date(launch.net))}`,
              onTap: () =>
                expand(launch.name, (content) => {
                  content.append(
                    element("p", "", `Lift-off: ${new Date(launch.net).toLocaleString()}`),
                    element("p", "", `Window: ${new Date(launch.window_start).toLocaleTimeString()} – ${new Date(launch.window_end).toLocaleTimeString()}`),
                    element("p", "muted", launch.status?.description ?? "")
                  );
                }, false),
            })
          )
        );
      };
      refresh(900, async () => {
        upcoming = (await load("launches")).results;
        draw();
      });
      every(1000, draw);
    },
  });
}
