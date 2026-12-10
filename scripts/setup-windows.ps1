param([switch]$SkipDoctor)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Assert-NativeSuccess([string]$Step) {
  if ($LASTEXITCODE -ne 0) { throw "$Step 失败（退出码 $LASTEXITCODE）" }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "未找到 Node.js。请先安装 Node.js 22 或更高版本。" }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "未找到 npm。请重新安装 Node.js。" }
& node (Join-Path $root "scripts\check-node.mjs")
Assert-NativeSuccess "Node 运行时预检"

$venvPython = Join-Path $root ".venv\Scripts\python.exe"
# uv（https://docs.astral.sh/uv/）装了就用它建虚拟环境与装依赖：快，且不走 pip 那条容易
# 被网络环境卡住的下载路径；没装则照旧 py / python + pip。uv 出错直接停下，不静默混用两条路径。
$uvCmd = Get-Command uv -ErrorAction SilentlyContinue
if (-not (Test-Path $venvPython)) {
  if ($uvCmd) {
    # uv 建环境：优先系统 3.12，其次任意系统 3.x（≥3.11 由下一步的版本检查把关），都没有就让 uv 取受管理的 3.12
    $uvArgs = @("venv", "--clear", ".venv")
    if (Get-Command py -ErrorAction SilentlyContinue) {
      & py -3.12 -c "import sys" 2>$null
      if ($LASTEXITCODE -eq 0) { $uvArgs += @("--python", "3.12") } else { $uvArgs += @("--python", "3") }
    }
    elseif (Get-Command python -ErrorAction SilentlyContinue) { $uvArgs += @("--python", "3") }
    else { $uvArgs += @("--python", "3.12") }
    & uv @uvArgs
    Assert-NativeSuccess "创建 Python 虚拟环境（uv）"
  }
  elseif (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3.12 -c "import sys" 2>$null
    if ($LASTEXITCODE -eq 0) { & py -3.12 -m venv .venv; Assert-NativeSuccess "创建 Python 3.12 虚拟环境" }
    else { & py -3 -m venv .venv; Assert-NativeSuccess "创建 Python 3 虚拟环境" }
  }
  elseif (Get-Command python -ErrorAction SilentlyContinue) { & python -m venv .venv; Assert-NativeSuccess "创建 Python 虚拟环境" }
  else { throw "未找到 Python。请先安装 Python 3.11 或更高版本（推荐 3.12），或安装 uv 让脚本自动取一个受管理的解释器。" }
}

& $venvPython -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"
if ($LASTEXITCODE -ne 0) { throw "Vibe AStock 需要 Python 3.11 或更高版本（推荐 3.12）。请删除 .venv 后重新运行安装。" }

if ($uvCmd) {
  & uv pip install --python $venvPython -r ".agents\skills\data-access\scripts\requirements.txt"
  Assert-NativeSuccess "安装 Python 依赖（uv）"
}
else {
  & $venvPython -m pip install --upgrade pip
  Assert-NativeSuccess "升级 pip"
  & $venvPython -m pip install -r ".agents\skills\data-access\scripts\requirements.txt"
  Assert-NativeSuccess "安装 Python 依赖"
}
& npm ci --prefix orchestrator --no-audit --no-fund
Assert-NativeSuccess "安装 orchestrator 依赖"
& npm ci --prefix web --no-audit --no-fund
Assert-NativeSuccess "安装 web 依赖"
& node (Join-Path $root "orchestrator\src\init.ts") --python $venvPython
Assert-NativeSuccess "初始化产品目录"
if (-not $SkipDoctor) {
  & node (Join-Path $root "orchestrator\src\doctor.ts") --python $venvPython
  $doctorExit = $LASTEXITCODE
  if ($doctorExit -notin @(0, 2)) { throw "运行产品体检失败（退出码 $doctorExit）" }
  if ($doctorExit -eq 2) { Write-Warning "产品体检有待处理警告；安装已完成，请按上方提示处理。" }
}

Write-Host "Windows 初始化完成。运行 scripts\start.cmd 打开 Vibe AStock。" -ForegroundColor Green
