"""Source providers, keyed by the `type` a source names in the config."""

from desk_display.providers.ais_stream import AIS_STREAM_PROVIDER
from desk_display.providers.bluesky import BLUESKY_PROVIDER
from desk_display.providers.broadcasts import BROADCASTS_PROVIDER
from desk_display.providers.calendar_bridge import CALENDAR_BRIDGE_PROVIDER
from desk_display.providers.calendar_feed import CALENDAR_PROVIDER
from desk_display.providers.combine import COMBINE_PROVIDER
from desk_display.providers.computer import COMPUTER_PROVIDER
from desk_display.providers.garmin import GARMIN_PROVIDER
from desk_display.providers.git_branches import GIT_BRANCHES_PROVIDER
from desk_display.providers.graphs import GRAPHS_PROVIDER
from desk_display.providers.homekit import HOMEKIT_PROVIDER
from desk_display.providers.kiwi import KIWI_PROVIDER
from desk_display.providers.leave_by import LEAVE_BY_PROVIDER
from desk_display.providers.lock_queue import LOCK_QUEUE_PROVIDER
from desk_display.providers.mail_bridge import MAIL_BRIDGE_PROVIDER
from desk_display.providers.mcp_tool import MCP_PROVIDER
from desk_display.providers.news_feed import FEED_PROVIDER
from desk_display.providers.own_time import OWN_TIME_PROVIDER
from desk_display.providers.page import PAGE_PROVIDER
from desk_display.providers.parcels import PARCELS_PROVIDER
from desk_display.providers.spotify import SPOTIFY_PROVIDER
from desk_display.providers.tasks_bridge import TASKS_BRIDGE_PROVIDER
from desk_display.providers.web import JSON_PROVIDER

PROVIDERS = {
    "json": JSON_PROVIDER,
    "ics": CALENDAR_PROVIDER,
    "calendar_bridge": CALENDAR_BRIDGE_PROVIDER,
    "rss": FEED_PROVIDER,
    "git_branches": GIT_BRANCHES_PROVIDER,
    "mcp": MCP_PROVIDER,
    "mail_bridge": MAIL_BRIDGE_PROVIDER,
    "spotify": SPOTIFY_PROVIDER,
    "ais_stream": AIS_STREAM_PROVIDER,
    "computer": COMPUTER_PROVIDER,
    "graphs": GRAPHS_PROVIDER,
    "homekit": HOMEKIT_PROVIDER,
    "page": PAGE_PROVIDER,
    "combine": COMBINE_PROVIDER,
    "bluesky": BLUESKY_PROVIDER,
    "lock_queue": LOCK_QUEUE_PROVIDER,
    "leave_by": LEAVE_BY_PROVIDER,
    "tasks_bridge": TASKS_BRIDGE_PROVIDER,
    "garmin": GARMIN_PROVIDER,
    "parcels": PARCELS_PROVIDER,
    "kiwi_receivers": KIWI_PROVIDER,
    "broadcasts": BROADCASTS_PROVIDER,
    "own_time": OWN_TIME_PROVIDER,
}
