"""CLI 层的重放入口(Task 3)—— 拒绝路径给 JSON 结论,持久化 + 离线重放走真实子进程。

重放的纪律:
- 只接受 run_id;多一个键(比如 codes)都不能覆盖冻结参数;
- 没有 VRA_DATA_ROOT(账户数据目录)就说清楚"没落盘就找不到",不猜路径;
- 重放全程离线:取数层被换成会炸的桩,照样跑出与原运行一致的指标。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

_RUN_REQ = {"codes": ["600519.SH"], "start": "2021-01-01", "end": "2025-12-31",
            "style": "long", "strategy": "buy_and_hold", "params": {}}


def _cli_subprocess(payload, root=None, fetch_boom=False):
    """真实子进程跑 cli.main():fetch_boom 时把取数层换成会炸的桩,证明重放不碰网络。"""
    code = f'''
import json, sys
import pandas as pd
from unittest.mock import patch
from backtest.loader import VibeLoader, SymbolProvenance

boom = {fetch_boom!r}
def fetch_one(self, code, start, end):
    if boom:
        raise AssertionError("重放碰了取数层")
    # 🔴 与真实 _fetch_one 同契约:索引钉死 datetime64[ns](loader._to_ns_index)——
    #    pandas 3 保留原始分辨率,不钉死会让引擎的信号对齐错位,跑出一份"0 交易的正常报告"。
    idx = pd.date_range("2021-01-04", periods=600, freq="B").astype("datetime64[ns]")
    frame = pd.DataFrame({{"open": 10., "high": 10., "low": 10., "close": 10., "volume": 1.}}, index=idx)
    return frame, SymbolProvenance(code=code, market="a_share", endpoint="synthetic", rows=len(frame))

with patch.object(VibeLoader, "_fetch_one", fetch_one):
    from backtest.cli import main
    main()
'''
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    if root is not None:
        env["VRA_DATA_ROOT"] = str(root)
    # 🔴 用 -c 跑补丁脚本,不能 -m backtest.cli:-m 会把 cli 当 __main__ 立即执行 main(),
    #    stdin 先被吃掉、补丁还没打上(真实取数就是这么漏出去的)。
    result = subprocess.run([sys.executable, "-c", code], cwd=REPO, input=json.dumps(payload),
                            capture_output=True, text=True, encoding="utf-8", timeout=300, env=env)
    assert result.returncode == 0, result.stderr[-2000:]
    return json.loads(result.stdout)


# ── 拒绝路径(进程内,快) ──

def test_replay_rejects_extra_keys(monkeypatch):
    from backtest.cli import handle_replay
    monkeypatch.delenv("VRA_DATA_ROOT", raising=False)
    out = handle_replay({"action": "replay", "run_id": "bt-a", "codes": ["600519.SH"]})
    assert out["ok"] is False
    assert "冻结" in out.get("error", "") + str(out.get("refused", ""))


@pytest.mark.parametrize("bad", [None, "", "../etc", "bt a", "bt-" + "x" * 70, 7])
def test_replay_rejects_bad_run_id(monkeypatch, bad):
    from backtest.cli import handle_replay
    monkeypatch.setenv("VRA_DATA_ROOT", "/nonexistent-vra-root")
    out = handle_replay({"action": "replay", "run_id": bad})
    assert out["ok"] is False and "run_id" in out.get("error", "")


def test_replay_without_data_root_says_so(monkeypatch):
    from backtest.cli import handle_replay
    monkeypatch.delenv("VRA_DATA_ROOT", raising=False)
    out = handle_replay({"action": "replay", "run_id": "bt-a"})
    assert out["ok"] is False and "VRA_DATA_ROOT" in out.get("error", "")


def test_replay_missing_run_says_not_found(tmp_path, monkeypatch):
    from backtest.cli import handle_replay
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    out = handle_replay({"action": "replay", "run_id": "bt-nope"})
    assert out["ok"] is False and "找不到" in out.get("error", "")


# ── 持久化 + 离线重放(真实子进程) ──

def test_cli_persists_run_and_replays_offline(tmp_path):
    root = tmp_path / "data-root"
    first = _cli_subprocess(_RUN_REQ, root=root)
    assert first["ok"] is True, first
    run_id = first.get("run_id")
    assert run_id and isinstance(run_id, str)
    run_dir = root / "backtest-runs" / run_id
    assert (run_dir / "run_card.json").is_file()
    card = json.loads((run_dir / "run_card.json").read_text(encoding="utf-8"))
    assert card["reproducibility"]["input_snapshot"]["snapshot_id"].startswith("snap-")
    assert (run_dir / "snapshots").is_dir()
    assert list((run_dir / "snapshots").glob("snap-*/manifest.json"))

    # 取数层换成会炸的桩:重放仍然跑完,指标与原运行一致
    again = _cli_subprocess({"action": "replay", "run_id": run_id}, root=root, fetch_boom=True)
    assert again["ok"] is True, again
    assert again.get("parent_run_id") == run_id
    m1, m2 = first["result"]["metrics"], again["result"]["metrics"]
    for key in ("total_return", "trade_count", "max_drawdown", "sharpe"):
        assert m1.get(key) == m2.get(key), key


def test_replay_run_id_is_scoped_to_its_own_data_root(tmp_path, monkeypatch):
    """跨账户拒绝:重放只在**当前账户**的 VRA_DATA_ROOT 里找 run_id ——
    别的账户落盘过的运行,从这里看就是「找不到」,不接受任意绝对路径。"""
    from backtest.cli import handle_replay
    from backtest.run_card import write_run_card
    root_a, root_b = tmp_path / "acct-a", tmp_path / "acct-b"
    write_run_card(root_b / "backtest-runs" / "bt-x",
                   config={"codes": ["600519.SH"], "interval": "1D"}, metrics={"total_return": 0.1})
    monkeypatch.setenv("VRA_DATA_ROOT", str(root_a))
    out = handle_replay({"action": "replay", "run_id": "bt-x"})
    assert out["ok"] is False and "找不到" in out.get("error", "")
    # run_id 想当路径用也不行
    out = handle_replay({"action": "replay", "run_id": "../acct-b/bt-x"})
    assert out["ok"] is False and "run_id" in out.get("error", "")


def test_replay_of_unfrozen_run_is_refused_with_reason(tmp_path):
    """落盘目录里放一份没有 input_snapshot 的旧卡片:重放拒绝,且说清「只可追溯」。"""
    from backtest.cli import handle_replay
    from backtest.run_card import write_run_card
    root = tmp_path / "data-root"
    legacy = root / "backtest-runs" / "bt-legacy"
    write_run_card(legacy, config={"codes": ["600519.SH"], "interval": "1D"}, metrics={"total_return": 0.1})
    out = handle_replay({"action": "replay", "run_id": "bt-legacy"})
    assert out["ok"] is False
    assert "冻结" in out.get("error", "") or "重放" in out.get("error", "")