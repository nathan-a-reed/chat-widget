import struct

import pytest

from spike_agent.metrics import TurnLatencyTracker, UsageTracker, latency_stats, pcm16_rms


def pcm(*samples: int) -> bytes:
    return struct.pack(f"<{len(samples)}h", *samples)


def test_rms_of_silence_is_zero() -> None:
    assert pcm16_rms(pcm(0, 0, 0, 0)) == 0.0


def test_rms_of_full_scale_square_wave_is_one() -> None:
    assert pcm16_rms(pcm(-32768, -32768)) == pytest.approx(1.0)


def test_rms_ignores_a_trailing_odd_byte() -> None:
    assert pcm16_rms(pcm(16384, 16384) + b"\x01") == pytest.approx(0.5)


def test_latency_runs_from_last_voiced_audio_to_first_reply_audio() -> None:
    tracker = TurnLatencyTracker()
    tracker.on_user_audio(10.0, voiced=True)
    tracker.on_user_audio(11.0, voiced=True)
    tracker.on_user_audio(11.5, voiced=False)

    assert tracker.on_assistant_audio(12.25) == pytest.approx(1.25)


def test_latency_counts_only_the_first_reply_chunk_of_a_turn() -> None:
    tracker = TurnLatencyTracker()
    tracker.on_user_audio(1.0, voiced=True)
    tracker.on_assistant_audio(2.0)

    assert tracker.on_assistant_audio(2.1) is None
    assert tracker.latencies_seconds == [pytest.approx(1.0)]


def test_agent_speech_without_visitor_speech_records_no_latency() -> None:
    tracker = TurnLatencyTracker()
    tracker.on_user_audio(1.0, voiced=False)

    assert tracker.on_assistant_audio(2.0) is None


def test_usage_keeps_the_latest_totals_and_event_timing() -> None:
    usage = UsageTracker(started_at=100.0)
    usage.on_usage_event(
        {"details": {"total": {"input": {"speechTokens": 10}, "output": {"textTokens": 2}}}},
        now=105.0,
    )
    totals = usage.on_usage_event(
        {
            "details": {
                "total": {
                    "input": {"speechTokens": 30, "textTokens": 400},
                    "output": {"speechTokens": 20, "textTokens": 5},
                }
            }
        },
        now=115.0,
    )

    assert totals.as_dict() == {
        "inputSpeech": 30,
        "inputText": 400,
        "outputSpeech": 20,
        "outputText": 5,
    }
    assert usage.interval_stats() == {
        "firstEventAfterSeconds": 5.0,
        "medianGapSeconds": 10.0,
        "maxGapSeconds": 10.0,
    }


def test_latency_stats_report_median_p90_and_max() -> None:
    stats = latency_stats([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0])

    assert stats == {"count": 10, "medianSeconds": 5.5, "p90Seconds": 9.0, "maxSeconds": 10.0}


def test_latency_stats_of_no_turns_are_empty() -> None:
    assert latency_stats([])["count"] == 0
