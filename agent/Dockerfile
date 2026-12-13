# Built from the repository root (`docker build -f agent/Dockerfile .`) so the image keeps
# protocol/ beside agent/, where the agent reads the message schema. AgentCore Runtime runs
# arm64 containers and sends WebSocket traffic to port 8080 at /ws.
FROM public.ecr.aws/docker/library/python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/agent/.venv \
    PYTHONUNBUFFERED=1 \
    DOCKER_CONTAINER=1

# The shared ledger is an editable path dependency (../ledger), so its source stays in the image.
COPY ledger/pyproject.toml /app/ledger/
COPY ledger/src /app/ledger/src

WORKDIR /app/agent
COPY agent/pyproject.toml agent/uv.lock agent/.python-version ./
RUN uv sync --locked --no-dev --no-install-project

COPY protocol/conversation.schema.json /app/protocol/
COPY agent/src ./src
RUN uv sync --locked --no-dev

RUN useradd --create-home --uid 1000 agent
USER agent

EXPOSE 8080
CMD ["/app/agent/.venv/bin/python", "-m", "chat_agent.main"]
