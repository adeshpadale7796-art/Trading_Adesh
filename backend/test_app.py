import asyncio

import httpx
from fastapi.testclient import TestClient

import app as api
from starlette.requests import Request


client = TestClient(api.app)


def setup_function():
    api.app.dependency_overrides[api.require_firebase_user] = lambda: {"uid": "test-user"}
    api.app.dependency_overrides[api.require_app_check] = lambda: True
    api._rate_limits.clear()


def teardown_function():
    api.app.dependency_overrides.clear()
    api._rate_limits.clear()


def test_gemini_client_uses_the_google_api_and_reads_generated_text(monkeypatch):
    observed_request = {}

    def handle_request(request):
        observed_request["request"] = request
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "BTC market read"}]}}]},
        )

    real_async_client = httpx.AsyncClient
    transport = httpx.MockTransport(handle_request)
    monkeypatch.setattr(
        api.httpx,
        "AsyncClient",
        lambda **kwargs: real_async_client(transport=transport, **kwargs),
    )
    body = api.AssistantRequest(
        message="What is the BTC trend?",
        history=[api.ChatTurn(role="assistant", content="Prior answer")],
    )

    answer = asyncio.run(api.call_gemini(body, "Trading analysis instructions", "test-gemini-key"))

    request = observed_request["request"]
    assert answer == "BTC market read"
    assert request.url.host == "generativelanguage.googleapis.com"
    assert request.url.path.endswith(f"/models/{api.GEMINI_MODEL}:generateContent")
    assert request.url.params["key"] == "test-gemini-key"
    assert b"Trading analysis instructions" in request.content


def test_gemini_returns_agent_response(monkeypatch):
    async def gemini(*_args):
        return "Gemini chart read"

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "call_gemini", gemini)

    response = client.post("/api/assistant", json={"message": "Analyze BTC", "market_context": {}})

    assert response.status_code == 200
    assert response.json() == {"answer": "Gemini chart read", "provider": "Gemini"}


def test_gemini_failure_returns_actionable_error(monkeypatch):
    async def gemini(*_args):
        raise api.ProviderUnavailable("Gemini rejected the request. Check GEMINI_API_KEY and GEMINI_MODEL.")

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "call_gemini", gemini)

    response = client.post("/api/assistant", json={"message": "Analyze BTC", "market_context": {}})

    assert response.status_code == 502
    assert response.json()["detail"] == "Gemini rejected the request. Check GEMINI_API_KEY and GEMINI_MODEL."


def test_gemini_requires_backend_api_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    response = client.post("/api/assistant", json={"message": "Analyze BTC"})

    assert response.status_code == 503
    assert response.json()["detail"] == "GEMINI_API_KEY is not configured on the backend."


def test_chat_api_requires_firebase_auth(monkeypatch):
    api.app.dependency_overrides.clear()
    api.app.dependency_overrides[api.require_app_check] = lambda: True
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "test-project")

    response = client.post("/api/assistant", json={"message": "Analyze BTC"})

    assert response.status_code == 401


def test_chat_api_requires_app_check(monkeypatch):
    api.app.dependency_overrides[api.require_firebase_user] = lambda: {"uid": "test-user"}
    api.app.dependency_overrides.pop(api.require_app_check, None)
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "test-project")
    monkeypatch.setenv("REQUIRE_APP_CHECK", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")

    response = client.post("/api/assistant", json={"message": "Analyze BTC"})

    assert response.status_code == 401


def test_local_development_mode_allows_only_loopback_browser_requests(monkeypatch):
    async def gemini(*_args):
        return "Local Gemini chart read"

    api.app.dependency_overrides.clear()
    monkeypatch.setenv("LOCAL_DEV_MODE", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "call_gemini", gemini)
    local_client = TestClient(api.app, client=("127.0.0.1", 50000))
    remote_client = TestClient(api.app, client=("203.0.113.1", 50000))

    response = local_client.post(
        "/api/assistant",
        headers={"Origin": "http://localhost:8000"},
        json={"message": "Analyze BTC"},
    )
    rejected = remote_client.post(
        "/api/assistant",
        headers={"Origin": "http://localhost:8000"},
        json={"message": "Analyze BTC"},
    )

    assert response.status_code == 200
    assert response.json() == {"answer": "Local Gemini chart read", "provider": "Gemini"}
    assert rejected.status_code == 401


def test_chat_api_verifies_app_check_before_using_gemini(monkeypatch):
    api.app.dependency_overrides[api.require_app_check] = lambda: api.require_app_check(
        Request({"type": "http", "headers": []}),
        "valid-app-check-token",
    )
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "test-project")
    monkeypatch.setenv("REQUIRE_APP_CHECK", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "get_firebase_app", lambda _project: "test-firebase-app")
    monkeypatch.setattr(api.firebase_app_check, "verify_token", lambda token, app: token == "valid-app-check-token" and app == "test-firebase-app")

    async def gemini(*_args):
        return "Verified chart read"

    monkeypatch.setattr(api, "call_gemini", gemini)
    response = client.post("/api/assistant", json={"message": "Analyze BTC"})

    assert response.status_code == 200
    assert response.json()["provider"] == "Gemini"


def test_chat_api_rejects_oversized_market_context(monkeypatch):
    async def gemini(*_args):
        return "Should not run"

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "call_gemini", gemini)

    response = client.post(
        "/api/assistant",
        json={"message": "Analyze BTC", "market_context": {"large": "x" * api.MAX_CONTEXT_BYTES}},
    )

    assert response.status_code == 413


def test_chat_api_rate_limits_authenticated_users(monkeypatch):
    async def gemini(*_args):
        return "Chart read"

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(api, "call_gemini", gemini)

    for _ in range(api.REQUESTS_PER_MINUTE):
        response = client.post("/api/assistant", json={"message": "Analyze BTC"})
        assert response.status_code == 200

    response = client.post("/api/assistant", json={"message": "One more"})

    assert response.status_code == 429
    assert response.headers["retry-after"] == "60"
