"""_system_proxies:环境变量优先;环境只有 NO_PROXY(没有 http/https)时补上 Windows 注册表系统代理。

背景(2026-12-18 Windows TUN 模式实测):urllib.request.getproxies() =
getproxies_environment() or getproxies_registry()。环境里只有 NO_PROXY 时,
环境结果是{"no": ...}(非空)→ 注册表分支被短路 → requests/urllib 都当
「系统没有代理」→ 直连又被 TUN 虚拟网卡吞掉(每个域 10053)→ 取数全灭。
"""
from __future__ import annotations

import urllib.request

import common

_PROXY_ENVS = (
    "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy",
    "ALL_PROXY", "all_proxy", "FTP_PROXY", "ftp_proxy", "NO_PROXY", "no_proxy",
)


def _clear_proxy_envs(monkeypatch):
    for k in _PROXY_ENVS:
        monkeypatch.delenv(k, raising=False)


def test_env_proxy_wins(monkeypatch):
    _clear_proxy_envs(monkeypatch)
    monkeypatch.setenv("HTTPS_PROXY", "http://env-proxy:1")
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {"https": "http://reg:1"}, raising=False)
    assert common._system_proxies()["https"] == "http://env-proxy:1"


def test_registry_fallback_when_env_has_only_no_proxy(monkeypatch):
    _clear_proxy_envs(monkeypatch)
    monkeypatch.setenv("NO_PROXY", "localhost,.ts.net")
    monkeypatch.setattr(
        urllib.request, "getproxies_registry",
        lambda: {"https": "http://reg:1", "http": "http://reg:1"}, raising=False)
    p = common._system_proxies()
    assert p["https"] == "http://reg:1"
    assert p["http"] == "http://reg:1"


def test_no_proxy_anywhere(monkeypatch):
    _clear_proxy_envs(monkeypatch)
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {}, raising=False)
    assert common._system_proxies() == {}


def test_registry_getter_missing_on_other_platforms(monkeypatch):
    # Linux / spark 没有 getproxies_registry:原样返回(空),行为不变
    _clear_proxy_envs(monkeypatch)
    monkeypatch.setattr(urllib.request, "getproxies_registry", None, raising=False)
    assert common._system_proxies() == {}


def test_registry_read_error_is_not_fatal(monkeypatch):
    def boom():
        raise OSError("registry unreadable")

    _clear_proxy_envs(monkeypatch)
    monkeypatch.setattr(urllib.request, "getproxies_registry", boom, raising=False)
    assert common._system_proxies() == {}


def test_em_get_first_attempt_passes_system_proxies(monkeypatch):
    seen: dict = {}

    class FakeSession:
        trust_env = True

        def get(self, url, **kw):  # noqa: ANN001, ARG002 — 只记录 kwargs
            seen.update(kw)
            return "resp"

    monkeypatch.setattr(common, "_em_session", lambda trust_env: FakeSession())
    monkeypatch.setattr(common, "_em_serial", lambda fn: fn())
    _clear_proxy_envs(monkeypatch)
    monkeypatch.setenv("NO_PROXY", "localhost")
    monkeypatch.setattr(urllib.request, "getproxies_registry", lambda: {"https": "http://reg:1"}, raising=False)
    common.em_get("https://push2delay.eastmoney.com/api/qt/clist/get")
    assert (seen.get("proxies") or {}).get("https") == "http://reg:1", "首段(系统代理)要带上注册表代理"