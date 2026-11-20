from types import SimpleNamespace

import pytest

pytest.importorskip("livekit.agents")

from deepinterview_agent.worker import _trust_api_proxy


@pytest.mark.parametrize(
    "address",
    [
        None,
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://127.0.0.2:8000",
        "http://[::1]:8000",
    ],
)
def test_same_machine_api_bypasses_environment_proxy(address):
    settings = SimpleNamespace(agent_api_url=address, agent_api_port=8000)
    assert _trust_api_proxy(settings) is False


@pytest.mark.parametrize(
    "address",
    [
        "https://api.example.test",
        "http://agent-api:8000",
        "http://localhost.example.test:8000",
        "http://192.168.1.10:8000",
    ],
)
def test_remote_api_preserves_environment_proxy(address):
    settings = SimpleNamespace(agent_api_url=address, agent_api_port=8000)
    assert _trust_api_proxy(settings) is True
