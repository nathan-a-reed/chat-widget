# AgentCore Runtime runs arm64 containers (the CDK asset builds with --platform linux/arm64) and
# sends WebSocket traffic to port 8080 at /ws.
FROM public.ecr.aws/docker/library/python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PYTHONUNBUFFERED=1 \
    DOCKER_CONTAINER=1

WORKDIR /app
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --locked --no-dev --no-install-project

COPY src ./src
RUN uv sync --locked --no-dev

RUN useradd --create-home --uid 1000 agent
USER agent

EXPOSE 8080
CMD ["/app/.venv/bin/python", "-m", "spike_agent.main"]
