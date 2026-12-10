"""Starts a conversation: checks the site, the kill switch and the global cap, then returns a
single-use URL for the agent. No event types and no AWS clients here; see adapters.py."""

import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Protocol

from start_session.config import Site


@dataclass(frozen=True)
class StartRequest:
    site_key: str
    agent: str
    #: The host page's origin, which the loader gives the frame.
    host_origin: str
    #: The request's `Origin` header: the frame's own origin when a browser sends it.
    origin: str | None
    #: The voice the visitor chose; None for the agent's default.
    voice: str | None = None


@dataclass(frozen=True)
class StartedSession:
    session_id: str
    url: str


class Refused(Exception):
    """A session that is not started. Nothing has been charged."""


class SiteNotAllowed(Refused):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class VoiceNotAllowed(Refused):
    pass


class ServicePaused(Refused):
    pass


class LimitReached(Refused):
    def __init__(self, limit: str, resets_at: datetime) -> None:
        super().__init__(limit)
        self.limit = limit
        self.resets_at = resets_at


class Ledger(Protocol):
    def reserve(self, session_id: str, amount: Decimal, now: datetime, voice: str | None) -> bool:
        """Charges the global monthly counter and writes a reserved session record, with the
        chosen voice, in one transaction; False, with nothing charged, if the charge would
        pass the cap."""
        ...


class KillSwitch(Protocol):
    def is_on(self) -> bool: ...


class UrlSigner(Protocol):
    def presign(self, session_id: str) -> str:
        """A URL that connects to the agent for this runtime session, valid briefly."""
        ...


def next_period_start(now: datetime) -> datetime:
    moment = now.astimezone(UTC)
    if moment.month == 12:
        return datetime(moment.year + 1, 1, 1, tzinfo=UTC)
    return datetime(moment.year, moment.month + 1, 1, tzinfo=UTC)


def _new_session_id() -> str:
    # AgentCore runtime session IDs must be at least 33 characters; a UUID string has 36.
    return str(uuid.uuid4())


class SessionStarter:
    def __init__(
        self,
        *,
        sites: Iterable[Site],
        widget_origin: str,
        chunk_usd: Decimal,
        ledger: Ledger,
        kill_switch: KillSwitch,
        signer: UrlSigner,
        voices: Iterable[str],
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        new_session_id: Callable[[], str] = _new_session_id,
    ) -> None:
        self._sites = {site.site_key: site for site in sites}
        self._widget_origin = widget_origin
        self._chunk_usd = chunk_usd
        self._ledger = ledger
        self._kill_switch = kill_switch
        self._signer = signer
        self._voices = frozenset(voices)
        self._now = now
        self._new_session_id = new_session_id

    def site(self, request: StartRequest) -> Site:
        """The request's site, if it may start this conversation.

        These checks stop casual reuse on other sites. A client outside a browser can send
        any origin, so the caps are what bound determined abuse.
        """
        if request.origin != self._widget_origin:
            raise SiteNotAllowed("origin")
        site = self._sites.get(request.site_key)
        if site is None:
            raise SiteNotAllowed("site_key")
        if request.host_origin not in site.allowed_origins:
            raise SiteNotAllowed("host_origin")
        if request.agent not in site.agents:
            raise SiteNotAllowed("agent")
        return site

    def start(self, request: StartRequest) -> StartedSession:
        self.site(request)
        if request.voice is not None and request.voice not in self._voices:
            raise VoiceNotAllowed(request.voice)
        if self._kill_switch.is_on():
            raise ServicePaused()
        session_id = self._new_session_id()
        # Signed before charging, so a signing failure costs nothing. The URL is useless
        # until the session record exists.
        url = self._signer.presign(session_id)
        now = self._now()
        if not self._ledger.reserve(session_id, self._chunk_usd, now, request.voice):
            raise LimitReached("global_month", next_period_start(now))
        return StartedSession(session_id=session_id, url=url)
