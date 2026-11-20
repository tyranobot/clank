"""Git sources: how far each local branch is ahead of and behind a base branch.

Options:
  repos       list of repository paths
  scan_dirs   list of directories to search for repositories
  scan_depth  how many levels below each scan dir to look (default 3)
  base        branch to compare against (default "develop")
  remote      remote whose copy of the base branch is preferred (default "origin")

Reading never changes a repository. The "fetch" action runs `git fetch <remote>`,
which only updates remote-tracking refs.
"""

import asyncio
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from desk_display.sources import FetchContext, Provider, Source, SourceError

DEFAULT_SCAN_DEPTH = 3
SKIPPED_DIRECTORIES = {"node_modules", "venv", "__pycache__", "site-packages"}
READ_TIMEOUT_SECONDS = 20
FETCH_TIMEOUT_SECONDS = 90
CONNECT_TIMEOUT_SECONDS = 5
DEFAULT_PORTS = {"https": 443, "http": 80, "ssh": 22, "git": 9418}
SCP_STYLE_REMOTE = re.compile(r"^(?:[^@/]+@)?([^:/]+):(?!/)")
READ_CONCURRENCY = 8
FETCH_CONCURRENCY = 4
TIMED_OUT = 124
# Never wait on a credential prompt, and never take locks for background refreshes.
GIT_ENVIRONMENT = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"}
# Tab-separated fields; the subject comes last because it may contain tabs.
BRANCH_FORMAT = (
    "%(refname:short)\t%(HEAD)\t%(ahead-behind:{base})"
    "\t%(committerdate:iso-strict)\t%(upstream:short)\t%(subject)"
)


def collect_repos(directory: Path, depth: int, found: set[Path]) -> None:
    if (directory / ".git").exists():
        found.add(directory.resolve())
        return
    if depth == 0:
        return
    try:
        children = [
            child
            for child in directory.iterdir()
            if child.is_dir()
            and not child.is_symlink()
            and not child.name.startswith(".")
            and child.name not in SKIPPED_DIRECTORIES
        ]
    except OSError:
        return
    for child in children:
        collect_repos(child, depth - 1, found)


def discover_repos(options: dict) -> list[Path]:
    found = {Path(path).expanduser().resolve() for path in options.get("repos", [])}
    depth = options.get("scan_depth", DEFAULT_SCAN_DEPTH)
    for root in options.get("scan_dirs", []):
        collect_repos(Path(root).expanduser(), depth, found)
    return sorted(found)


async def run_git(repo: Path, *arguments: str, timeout: float) -> tuple[int, str]:
    """Exit code and output of a git command; the output is stderr when it fails."""
    process = await asyncio.create_subprocess_exec(
        "git",
        "-C",
        str(repo),
        *arguments,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=GIT_ENVIRONMENT,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout)
    except TimeoutError:
        process.kill()
        await process.wait()
        return TIMED_OUT, "Timed out"
    output = stdout if process.returncode == 0 else stderr
    return process.returncode, output.decode(errors="replace").strip()


async def find_base_ref(repo: Path, base: str, remote: str) -> str | None:
    candidates = [
        (f"{remote}/{base}", f"refs/remotes/{remote}/{base}"),
        (base, f"refs/heads/{base}"),
    ]
    for short_name, ref in candidates:
        code, _output = await run_git(
            repo, "rev-parse", "--verify", "--quiet", ref, timeout=READ_TIMEOUT_SECONDS
        )
        if code == 0:
            return short_name
    return None


def parse_branch(line: str) -> dict:
    name, head, counts, committed, upstream, subject = line.split("\t", 5)
    ahead, behind = counts.split()
    return {
        "name": name,
        "current": head == "*",
        "ahead": int(ahead),
        "behind": int(behind),
        "committed": committed,
        "upstream": upstream,
        "subject": subject,
    }


async def last_fetch_time(repo: Path) -> float | None:
    """When the repository last fetched successfully, if that can be told."""
    code, output = await run_git(
        repo, "rev-parse", "--git-path", "FETCH_HEAD", timeout=READ_TIMEOUT_SECONDS
    )
    if code != 0:
        return None
    fetch_head = repo / output
    # git empties FETCH_HEAD when a fetch starts, so an empty one means the
    # last attempt failed and tells us nothing about how fresh the refs are.
    if not fetch_head.exists() or fetch_head.stat().st_size == 0:
        return None
    return fetch_head.stat().st_mtime


async def base_update_time(repo: Path, base_ref: str) -> float | None:
    """When the base ref last moved in this repository (by a fetch, pull or push)."""
    code, output = await run_git(
        repo, "reflog", "show", "-1", "--format=%ct", base_ref, timeout=READ_TIMEOUT_SECONDS
    )
    return float(output) if code == 0 and output.isdigit() else None


async def describe_repo(
    repo: Path, base: str, remote: str, limiter: asyncio.Semaphore
) -> dict | None:
    """Branch standing for one repository, or None if it has no base branch."""
    async with limiter:
        base_ref = await find_base_ref(repo, base, remote)
        if base_ref is None:
            return None
        code, output = await run_git(
            repo,
            "for-each-ref",
            f"--format={BRANCH_FORMAT.format(base=base_ref)}",
            "refs/heads",
            timeout=READ_TIMEOUT_SECONDS,
        )
        if code != 0:
            return None
        return {
            "name": repo.name,
            "path": str(repo),
            "base": base_ref,
            "branches": [parse_branch(line) for line in output.splitlines() if line],
            "fetched_at": await last_fetch_time(repo),
            "base_updated_at": await base_update_time(repo, base_ref),
        }


async def fetch_branches(source: Source, context: FetchContext, key: str) -> dict:
    options = source.options
    base = options.get("base", "develop")
    remote = options.get("remote", "origin")
    repos = await asyncio.to_thread(discover_repos, options)
    limiter = asyncio.Semaphore(READ_CONCURRENCY)
    described = await asyncio.gather(
        *(describe_repo(repo, base, remote, limiter) for repo in repos)
    )
    return {"base": base, "repos": [repo for repo in described if repo is not None]}


def remote_endpoint(url: str) -> tuple[str, int] | None:
    """Host and port a remote URL connects to, or None for a local path."""
    parts = urlsplit(url)
    if parts.scheme in DEFAULT_PORTS and parts.hostname:
        return parts.hostname, parts.port or DEFAULT_PORTS[parts.scheme]
    match = SCP_STYLE_REMOTE.match(url)
    return (match.group(1), DEFAULT_PORTS["ssh"]) if match else None


async def unreachable_reason(repo: Path, remote: str) -> str | None:
    """Why the remote cannot be fetched from right now, or None if it answers.

    Checked before fetching so a server that is off the network (no VPN, say)
    is reported in seconds instead of after a long timeout.
    """
    code, url = await run_git(repo, "remote", "get-url", remote, timeout=READ_TIMEOUT_SECONDS)
    if code != 0:
        return f"No remote named {remote}"
    endpoint = remote_endpoint(url)
    if endpoint is None:
        return None
    host, port = endpoint
    try:
        _reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port), CONNECT_TIMEOUT_SECONDS
        )
    except (OSError, TimeoutError):
        return f"Cannot reach {host} from this network. Is the VPN on?"
    writer.close()
    return None


async def fetch_one_remote(repo: Path, remote: str, limiter: asyncio.Semaphore) -> dict:
    async with limiter:
        message = await unreachable_reason(repo, remote)
        if message is None:
            code, output = await run_git(repo, "fetch", remote, timeout=FETCH_TIMEOUT_SECONDS)
            message = "" if code == 0 else (output.splitlines() or ["git fetch failed"])[-1]
    return {"repo": str(repo), "name": repo.name, "ok": not message, "message": message}


async def fetch_remotes(source: Source, context: FetchContext, params: dict) -> dict:
    """Action: `git fetch` one repository (params["repo"] = its path) or all of them."""
    repos = await asyncio.to_thread(discover_repos, source.options)
    wanted = params.get("repo")
    if wanted is not None:
        repos = [repo for repo in repos if str(repo) == wanted]
        if not repos:
            raise SourceError("That repository is not part of this source")
    remote = source.options.get("remote", "origin")
    limiter = asyncio.Semaphore(FETCH_CONCURRENCY)
    results = await asyncio.gather(*(fetch_one_remote(repo, remote, limiter) for repo in repos))
    return {"results": list(results)}


def constant_key(source: Source, context: FetchContext, client_values: dict) -> str:
    return ""


GIT_BRANCHES_PROVIDER = Provider(
    key=constant_key, fetch=fetch_branches, actions={"fetch": fetch_remotes}
)
