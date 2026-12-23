"""What Clank does in his free time, as a source: his page reads it, and so
does he when asked what he has been up to. A person's taps on what he left are
its actions. The keeping and the going off are in own_time.py."""

from desk_display import own_time
from desk_display.sources import FetchContext, Provider, Source, SourceError


def keeper() -> "own_time.OwnTime":
    if own_time.KEEPER is None:
        raise SourceError("Clank's free time is not running")
    return own_time.KEEPER


def key_of(source: Source, context: FetchContext, client_values: dict) -> str:
    return f"own_time {keeper().revision}"


async def everything(source: Source, context: FetchContext, key: str) -> dict:
    return keeper().describe()


def tap(method: str, *names: str):
    """An action that hands what a tap sent to one of the keeper's methods."""

    async def act(source: Source, context: FetchContext, params: dict) -> dict:
        kept = keeper()
        try:
            await getattr(kept, method)(*(params.get(name) for name in names))
        except own_time.OwnTimeProblem as error:
            raise SourceError(str(error)) from None
        return kept.message(kept.locked())

    return act


OWN_TIME_PROVIDER = Provider(
    key=key_of,
    fetch=everything,
    actions={
        "set": tap("set", "mode", "push"),
        "explore": tap("go", "what"),
        "seen": tap("seen", "dashboard"),
        "judge": tap("judge", "id", "verdict"),
        "keep": tap("keep", "id"),
        "undo": tap("undo", "id"),
        "forget": tap("forget_topic", "id"),
    },
)
