# 界面截图 / UI screenshots（2026-12-12 补拍）

拍摄日期 / Captured: 2026-12-12（周六，休市 / weekend, market closed；页面上所有读数都是 2026-12-11 收盘后的 settled 公开行情数据）。

拍的是**部署版**（服务器上的生产构建，不是开发前端）：无头 Edge、单独的临时配置，视口 1440 × 1020；拍摄机直连不到上游数据源，页面经 SSH 隧道打到服务器的本机页面端口（拍完隧道即关）。未接入 AI，拍摄时没有调用模型，也没有读取私人持仓、交易日志或账号凭据（页面上的自选代码是拍摄机自己的自选，只有六位代码，没有金额与持仓）。没有注入假回复、修改页面文字或合成界面。图片不带识别性元数据（无 EXIF、拍摄路径、设备信息；裁剪那张带重编码的色域块，不含识别信息）。

- **市场云图**：从页头裁到云图下边缘。无头拍摄环境里云图下方的空白带多出一行画布面包屑残影（一个空根节点加「工业金属」），与云图节点区不同步；裁剪把这条空白带和它下面的说明文字排除在外。云图节点区、汇总行与口径在原始捕获里原样。
- **四度空间（大盘 / 个股）**、**个股深挖 · 概览 K 线指标副图**：整页捕获，没有裁剪。个股范围用 URL 参数 `scope=stock&symbol=600519` 显式指定（页面默认是大盘范围）。
- 四张图只展示界面与程序算好的读数；TPO 页自己写着「分布是事后事实，不是信号」，K 线页写着「不是买卖信号」—— 画廊图不构成投资建议。

<table>
<thead>
<tr><th nowrap>文件 / File</th><th>场景 / View</th></tr>
</thead>
<tbody>
<tr><td nowrap><a href="watch-map.png">watch-map.png</a></td><td>市场云图（行业 × 个股，裁到云图一块）/ Market map (industry × stocks, cropped to the treemap block)</td></tr>
<tr><td nowrap><a href="tpo-market.png">tpo-market.png</a></td><td>四度空间 · 大盘 / TPO · Market scope</td></tr>
<tr><td nowrap><a href="tpo-stock.png">tpo-stock.png</a></td><td>四度空间 · 个股（600519）/ TPO · Stock scope</td></tr>
<tr><td nowrap><a href="kline-indicators.png">kline-indicators.png</a></td><td>个股深挖 · 概览 K 线与 MACD / KDJ / RSI 副图 / Company deep dive · Overview candlestick with indicator subcharts</td></tr>
</tbody>
</table>

Captured: 2026-12-12 (Saturday, market closed; every reading on the pages is settled public market data from the 2026-12-11 session).

Captured from the **deployed build** (the production build on the server, not the dev frontend): headless Edge with a separate temporary profile, viewport 1440 × 1020. The capture machine cannot reach the upstream data sources directly, so pages were reached through an SSH tunnel to the server's local page port (the tunnel was closed after capture). No AI connected, no model calls during capture, and no access to private holdings, trade journals, or account credentials (the watchlist codes on the pages are the capture machine's own watchlist — six-digit codes only, no amounts or positions). No fabricated replies, DOM text replacements, or composited UI. The images carry no identifying metadata (no EXIF, capture paths, or device info; the cropped one carries re-encoding color chunks, nothing identifying).

- **Market map**: cropped from the page head down to the treemap's bottom edge. In the headless capture environment an extra canvas breadcrumb remnant (an empty root node plus "工业金属") appeared in the blank band below the treemap, out of sync with the treemap's node area; the crop excludes that band and the note text under it. The treemap node area, summary line, and caliber are as captured.
- **TPO (market / stock)** and **Company deep dive · Overview candlestick with indicator subcharts**: full-page captures, not cropped. The stock scope is set explicitly with the URL params `scope=stock&symbol=600519` (the page defaults to the market scope).
- The four images only show the interface and readings computed by the program; the TPO page states "the distribution is an after-the-fact fact, not a signal" and the candlestick page states "not a buy/sell signal" — the gallery images are not investment advice.

截图只展示界面，不构成投资建议。The screenshots only show the interface and are not investment advice.
