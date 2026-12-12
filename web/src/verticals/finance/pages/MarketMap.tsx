/**
 * 市场云图单独一页(2026-12-12 Simon:盯盘模块下给一条单独的菜单链接,不藏在看盘分页条里)。
 * 地址 /watch/map 静态路由 + 侧栏一项;云图自己带口径切换与全屏,页头只说范围与口径。
 * 画布之外永远留一份行业聚合文字榜(窄屏和降级都靠它读数),规矩在 MarketMapView 里。
 */
import { PageHeader } from "@/components/ui/PageHeader";
import { MarketMapTab } from "@/shortline/MarketMapTab";

export function MarketMapPage() {
  return (
    <div className="space-y-3">
      <PageHeader title="市场云图"
        subtitle="全市场按行业分组的矩形树图:面积是总市值或成交额,颜色是当日涨跌幅(红涨绿跌)· 停牌灰显,记「缺」不填 0 · 鼠标停在行业格上出该行业的个股排行" />
      <MarketMapTab />
    </div>
  );
}