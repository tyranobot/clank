"""Source providers, keyed by the `type` a source names in the config."""

from desk_display.providers.calendar_bridge import CALENDAR_BRIDGE_PROVIDER
from desk_display.providers.calendar_feed import CALENDAR_PROVIDER
from desk_display.providers.git_branches import GIT_BRANCHES_PROVIDER
from desk_display.providers.news_feed import FEED_PROVIDER
from desk_display.providers.web import JSON_PROVIDER

PROVIDERS = {
    "json": JSON_PROVIDER,
    "ics": CALENDAR_PROVIDER,
    "calendar_bridge": CALENDAR_BRIDGE_PROVIDER,
    "rss": FEED_PROVIDER,
    "git_branches": GIT_BRANCHES_PROVIDER,
}
