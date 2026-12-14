"""共享测试夹具:全部测试离线跑 —— 开发机 / 生产机用户级配了密钥也不许漏进测试(先清掉,测试里各自 setenv)。"""
from __future__ import annotations

import os
import sys

import pytest

# conftest 先于测试模块加载:把 scripts/ 放进 sys.path,测试文件顶部才能 import common / sources
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

_KEY_ENVS = ("HITHINK_FINANCE_API_KEY", "IWENCAI_API_KEY", "VRA_SEC_CONTACT")


@pytest.fixture(autouse=True)
def _no_source_keys(monkeypatch):
    """源模块的密钥都是调用时现读环境变量:清掉后需要的测试自己 setenv,机器上配了 key 也不会让测试联网。"""
    for k in _KEY_ENVS:
        monkeypatch.delenv(k, raising=False)