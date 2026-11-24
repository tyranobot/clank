"use strict";
// Which checked-out branches have fallen behind the base branch, from a
// "git_branches" source. Tap a repository for all of its branches.
{
  function standing(branch) {
    const node = element("span", "standing");
    if (!branch) {
      node.append(element("span", "muted", "detached"));
      return node;
    }
    if (branch.behind) node.append(element("span", "bad", `↓${branch.behind}`));
    if (branch.ahead) node.append(element("span", "good", `↑${branch.ahead}`));
    if (!branch.behind && !branch.ahead) node.append(element("span", "good", "✓"));
    return node;
  }

  function oldestFetch(repos) {
    const times = repos.map((repo) => repo.fetched_at).filter(Boolean);
    return times.length ? Math.min(...times) * 1000 : null;
  }

  registerWidget("branches", {
    accent: "var(--teal)",
    name: "Branches",
    description: "Which branches are behind the base branch. One repo lists its branches; several list each repo's checked-out branch. Fetch from here.",
    title: "Branches",
    size: [5, 4],
    settings: [
      { key: "source", label: "Repositories", type: "source", kind: "git_branches" },
      { key: "show", label: "Show", type: "select", default: "behind", options: [["behind", "Only repos that are behind"], ["feature", "Repos not on the base branch"], ["all", "All repos"]], hint: "Used when there are several repos" },
      { key: "filter", personal: true, label: "Only branches containing", type: "text", default: "", placeholder: "e.g. your username", hint: "Used when there is one repo; blank for all" },
    ],
    styles: `
      .branches { display: flex; flex-direction: column; height: 100%; }
      .branches .summary { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 0.5rem; font-size: 0.85rem; }
      .branches .rows { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .branches .repo { font-weight: 600; }
      .branches .branch { display: block; overflow: hidden; color: var(--muted); font-size: 0.8rem; font-weight: 400; text-overflow: ellipsis; white-space: nowrap; }
      .standing { display: flex; flex: none; gap: 0.5rem; font-size: 0.9rem; font-weight: 600; }
      .branch-current { color: var(--accent); }
      .branch-line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    `,
    render({ body, settings, refresh, expand, sources, action, toast, setTitle, load }) {
      let sourceName = settings.source;

      async function fetchRemotes(button, repo) {
        button.disabled = true;
        button.textContent = "Fetching…";
        try {
          const { results } = await action(sourceName, "fetch", repo ? { repo } : {});
          const failed = results.filter((result) => !result.ok);
          toast(failed.length ? `Fetched ${results.length - failed.length}; ${failed.length} failed (${failed[0].name}: ${failed[0].message})` : `Fetched ${results.length} ${results.length === 1 ? "repo" : "repos"}`);
        } catch (error) {
          toast(error.message);
        }
        await draw();
      }

      function repoDetail(repo, base) {
        return (content, close) => {
          const fetched = repo.fetched_at ? `Last fetched ${timeAgo(repo.fetched_at * 1000)}` : "No successful fetch on record";
          const header = element("div", "field");
          const fetchButton = actionButton("Fetch", async () => {
            await fetchRemotes(fetchButton, repo.path);
            close();
          });
          header.append(element("span", "muted", `${repo.path} · compared with ${repo.base} · ${fetched}`), fetchButton);
          content.append(header);
          const branches = [...repo.branches].sort((a, b) => b.current - a.current || b.behind - a.behind);
          for (const branch of branches) {
            const row = element("div", "list-row");
            const text = element("span", "grow");
            text.append(
              element("div", branch.current ? "branch-current" : "", `${branch.current ? "● " : ""}${branch.name}`),
              element("div", "aside", `${timeAgo(new Date(branch.committed))} · ${branch.subject}`.slice(0, 110))
            );
            row.append(text, standing(branch));
            content.append(row);
          }
        };
      }

      // One repository: list its branches, checked-out one first, then newest work.
      function drawBranches(repo) {
        const wanted = settings.filter.trim().toLowerCase();
        const head = repo.branches.find((branch) => branch.current);
        const branches = repo.branches
          .filter((branch) => branch.current || !wanted || branch.name.toLowerCase().includes(wanted))
          .sort((a, b) => b.current - a.current || new Date(b.committed) - new Date(a.committed));
        const wrap = element("div", "branches");
        const summary = element("div", "summary");
        const fetchButton = actionButton("Fetch", () => fetchRemotes(fetchButton, repo.path));
        let verdict = "Detached HEAD";
        const baseName = repo.base.split("/").pop();
        if (head) verdict = head.behind ? `${head.behind} behind ${baseName}` : `Up to date with ${baseName}`;
        summary.append(
          element("span", head?.behind ? "bad grow" : "good grow", verdict),
          element("span", "summary-note", repo.base_updated_at ? `updated ${timeAgo(repo.base_updated_at * 1000)}` : ""),
          fetchButton
        );
        const rows = element("div", "rows");
        for (const branch of branches) {
          const row = element("button", "list-row");
          row.type = "button";
          const text = element("span", "grow");
          text.append(
            element("span", branch.current ? "repo branch-current" : "repo", branch.name),
            element("span", "branch", `${timeAgo(new Date(branch.committed))} · ${branch.subject}`)
          );
          row.append(text, standing(branch));
          row.addEventListener("click", () =>
            expand(branch.name, (content) => {
              content.append(
                element("p", "", `${branch.behind} behind and ${branch.ahead} ahead of ${repo.base}`),
                element("p", "", `Last commit ${timeAgo(new Date(branch.committed))}: ${branch.subject}`),
                element("p", "muted", branch.upstream ? `Tracks ${branch.upstream}` : "No upstream branch")
              );
            }, false)
          );
          rows.append(row);
        }
        wrap.append(summary, rows);
        body.replaceChildren(wrap);
      }

      async function draw() {
        sourceName ||= (await sources("git_branches"))[0]?.name;
        if (!sourceName) throw new Error("No git sources are configured");
        const { base, repos } = await load(sourceName);
        setTitle(`Branches vs ${base}`);
        if (!repos.length) {
          return body.replaceChildren(message("No repositories found. Add scan_dirs or repos for this source in config.local.toml."));
        }
        if (repos.length === 1) return drawBranches(repos[0]);
        const listed = repos
          .map((repo) => ({ ...repo, head: repo.branches.find((branch) => branch.current) }))
          .filter((repo) => {
            if (settings.show === "behind") return repo.head?.behind > 0;
            if (settings.show === "feature") return repo.head?.name !== base;
            return true;
          })
          .sort((a, b) => (b.head?.behind ?? 0) - (a.head?.behind ?? 0) || a.name.localeCompare(b.name));
        const behind = repos.filter((repo) => repo.branches.find((branch) => branch.current)?.behind > 0).length;

        const wrap = element("div", "branches");
        const summary = element("div", "summary");
        const fetched = oldestFetch(repos);
        const fetchButton = actionButton("Fetch all", () => fetchRemotes(fetchButton));
        summary.append(
          element("span", behind ? "bad" : "good", behind ? `${behind} of ${repos.length} behind` : `All ${repos.length} up to date`),
          element("span", "summary-note grow", fetched ? `oldest fetch ${timeAgo(fetched)}` : ""),
          fetchButton
        );
        const rows = element("div", "rows");
        for (const repo of listed) {
          const row = element("button", "list-row");
          row.type = "button";
          const text = element("span", "grow");
          text.append(element("div", "repo", repo.name), element("span", "branch", repo.head?.name ?? "detached HEAD"));
          row.append(text, standing(repo.head));
          row.addEventListener("click", () => expand(repo.name, repoDetail(repo, base)));
          rows.append(row);
        }
        if (!listed.length) rows.append(message("Nothing behind. Nice."));
        wrap.append(summary, rows);
        body.replaceChildren(wrap);
      }

      refresh(30, draw);
    },
  });
}
