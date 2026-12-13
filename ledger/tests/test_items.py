from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

from usage_ledger import charge_period, counter_charge, expires_at, next_period_start


class TestPeriods:
    def test_monthly_limits_reset_at_the_start_of_next_month_in_utc(self) -> None:
        assert next_period_start(datetime(2026, 12, 31, 23, tzinfo=UTC)) == datetime(
            2027, 1, 1, tzinfo=UTC
        )

    def test_counts_a_charge_toward_the_utc_month(self) -> None:
        evening_in_new_york = datetime(2026, 11, 30, 21, tzinfo=timezone(timedelta(hours=-5)))
        assert charge_period(evening_in_new_york) == "2026-12"

    def test_keeps_items_for_35_days_after_their_month(self) -> None:
        assert expires_at(datetime(2026, 12, 15, tzinfo=UTC)) == int(
            datetime(2027, 2, 5, tzinfo=UTC).timestamp()
        )


class TestCounterCharge:
    now = datetime(2026, 12, 15, tzinfo=UTC)

    def test_allows_the_counter_to_reach_the_cap_exactly(self) -> None:
        item = counter_charge("ledger", Decimal("0.05"), Decimal(3), self.now)
        assert item is not None
        assert item["Update"]["ExpressionAttributeValues"][":limit"] == {"N": "2.95"}

    def test_refuses_a_charge_larger_than_the_cap(self) -> None:
        assert counter_charge("ledger", Decimal("0.05"), Decimal("0.04"), self.now) is None
