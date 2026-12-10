from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal

from start_session.config import Site
from start_session.service import SessionStarter

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
WIDGET_ORIGIN = "https://chat.example.com"
SITE = Site(
    name="example",
    siteKey="pk_test_example",
    allowedOrigins=frozenset({"https://www.example.com"}),
    agents=frozenset({"guide"}),
)
CHUNK = Decimal("0.05")
VOICES = frozenset({"matthew", "lupe"})


@dataclass
class FakeLedger:
    """The global monthly counter, refusing a charge that would pass the cap."""

    cap: Decimal = Decimal(3)
    spent: Decimal = Decimal(0)
    reserved: dict[str, Decimal] = field(default_factory=dict)
    voices: dict[str, str | None] = field(default_factory=dict)

    def reserve(self, session_id: str, amount: Decimal, now: datetime, voice: str | None) -> bool:
        if self.spent + amount > self.cap:
            return False
        self.spent += amount
        self.reserved[session_id] = amount
        self.voices[session_id] = voice
        return True


@dataclass
class FakeKillSwitch:
    on: bool = False

    def is_on(self) -> bool:
        return self.on


@dataclass
class FakeSigner:
    signed: list[str] = field(default_factory=list)

    def presign(self, session_id: str) -> str:
        self.signed.append(session_id)
        return f"wss://agent.example.com/ws?session={session_id}"


@dataclass
class Services:
    ledger: FakeLedger = field(default_factory=FakeLedger)
    kill_switch: FakeKillSwitch = field(default_factory=FakeKillSwitch)
    signer: FakeSigner = field(default_factory=FakeSigner)

    def starter(self) -> SessionStarter:
        return SessionStarter(
            sites=[SITE],
            widget_origin=WIDGET_ORIGIN,
            chunk_usd=CHUNK,
            ledger=self.ledger,
            kill_switch=self.kill_switch,
            signer=self.signer,
            voices=VOICES,
            now=lambda: NOW,
            new_session_id=lambda: "session-0000000000000000000000000001",
        )
