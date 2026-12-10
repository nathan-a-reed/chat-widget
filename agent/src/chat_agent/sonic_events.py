"""Input events for the Nova Sonic bidirectional stream.

Event shapes follow AWS's Nova 2 Sonic samples (aws-samples/amazon-nova-samples,
speech-to-speech/amazon-nova-2-sonic), which Nova 2.5 Sonic accepts unchanged.
"""

from typing import Any

Event = dict[str, Any]

INPUT_SAMPLE_RATE_HZ = 16_000
OUTPUT_SAMPLE_RATE_HZ = 24_000


def session_start(max_tokens: int = 1024, top_p: float = 0.9, temperature: float = 0.7) -> Event:
    return {
        "event": {
            "sessionStart": {
                "inferenceConfiguration": {
                    "maxTokens": max_tokens,
                    "topP": top_p,
                    "temperature": temperature,
                }
            }
        }
    }


def prompt_start(prompt_name: str, voice_id: str) -> Event:
    return {
        "event": {
            "promptStart": {
                "promptName": prompt_name,
                "textOutputConfiguration": {"mediaType": "text/plain"},
                "audioOutputConfiguration": {
                    "mediaType": "audio/lpcm",
                    "sampleRateHertz": OUTPUT_SAMPLE_RATE_HZ,
                    "sampleSizeBits": 16,
                    "channelCount": 1,
                    "voiceId": voice_id,
                    "encoding": "base64",
                    "audioType": "SPEECH",
                },
            }
        }
    }


def system_prompt_events(prompt_name: str, content_name: str, text: str) -> list[Event]:
    return [
        {
            "event": {
                "contentStart": {
                    "promptName": prompt_name,
                    "contentName": content_name,
                    "type": "TEXT",
                    "interactive": False,
                    "role": "SYSTEM",
                    "textInputConfiguration": {"mediaType": "text/plain"},
                }
            }
        },
        {
            "event": {
                "textInput": {
                    "promptName": prompt_name,
                    "contentName": content_name,
                    "content": text,
                }
            }
        },
        content_end(prompt_name, content_name),
    ]


def audio_content_start(prompt_name: str, content_name: str) -> Event:
    return {
        "event": {
            "contentStart": {
                "promptName": prompt_name,
                "contentName": content_name,
                "type": "AUDIO",
                "interactive": True,
                "role": "USER",
                "audioInputConfiguration": {
                    "mediaType": "audio/lpcm",
                    "sampleRateHertz": INPUT_SAMPLE_RATE_HZ,
                    "sampleSizeBits": 16,
                    "channelCount": 1,
                    "audioType": "SPEECH",
                    "encoding": "base64",
                },
            }
        }
    }


def audio_input(prompt_name: str, content_name: str, base64_pcm: str) -> Event:
    return {
        "event": {
            "audioInput": {
                "promptName": prompt_name,
                "contentName": content_name,
                "content": base64_pcm,
            }
        }
    }


def content_end(prompt_name: str, content_name: str) -> Event:
    return {"event": {"contentEnd": {"promptName": prompt_name, "contentName": content_name}}}


def prompt_end(prompt_name: str) -> Event:
    return {"event": {"promptEnd": {"promptName": prompt_name}}}


def session_end() -> Event:
    return {"event": {"sessionEnd": {}}}
