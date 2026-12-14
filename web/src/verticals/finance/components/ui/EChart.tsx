import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LineChart, BarChart, HeatmapChart, CandlestickChart, TreemapChart } from "echarts/charts";
import {
  GridComponent, TooltipComponent, LegendComponent, MarkLineComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

// 按需注册：全量 echarts 约 1MB，这里只打包用到的折线 / 柱状 / 热力图 / K 线 / 树图与基础组件。
// 热力图要配连续型 visualMap；长序列（回测净值、K 线）要配缩放条。
// 树图(市场云图)的面包屑、下钻、分组标题都是 treemap series 自己的选项，不用另注册组件。
echarts.use([
  LineChart, BarChart, HeatmapChart, CandlestickChart, TreemapChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent, CanvasRenderer,
]);

interface Props {
  option: echarts.EChartsCoreOption;
  /** 数字按 px;也收 CSS 长度串(全屏容器用 max(…calc(100dvh - …)) 撑满视口),ResizeObserver 都会跟着容器改尺寸 */
  height?: number | string;
  /** 节点悬停事件(云图行业排行面板用):over = 鼠标落在某节点上(给节点 datum),out = 离开整张画布。
      经 ref 转发最新回调,初始化 effect 只跑一次,不跟着回调身份重绑 */
  onNodeEvent?: (ev: { type: "over" | "out"; data: Record<string, unknown> | null }) => void;
  onNodeSelect?: (data: Record<string, unknown>) => void;
}

// 轻量 ECharts 容器：初始化 / 跟随窗口 resize / 卸载时 dispose。
// 主题策略：容器本身不感知亮暗色。调用方要么在 option 里用两种模式都可读的颜色，
// 要么像回测图表那样读 CSS 颜色令牌、主题切换时重算 option。
export function EChart({ option, height = 300, onNodeEvent, onNodeSelect }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<echarts.ECharts | null>(null);
  const [failed, setFailed] = useState(false);
  const nodeEventRef = useRef(onNodeEvent);
  const nodeSelectRef = useRef(onNodeSelect);
  useEffect(() => { nodeEventRef.current = onNodeEvent; nodeSelectRef.current = onNodeSelect; });

  useEffect(() => {
    if (!ref.current) return;
    inst.current = echarts.init(ref.current);
    // p 的类型由 echarts 推(ECElementEvent);data 收窄成 Record 再交出去(调用方只读字段)
    inst.current.on("mouseover", (p) => nodeEventRef.current?.({ type: "over", data: (p.data as Record<string, unknown> | null | undefined) ?? null }));
    inst.current.on("globalout", () => nodeEventRef.current?.({ type: "out", data: null }));
    inst.current.on("click", (p) => {
      if (p.componentType === "series" && p.data && typeof p.data === "object") nodeSelectRef.current?.(p.data as Record<string, unknown>);
    });
    // ResizeObserver 而非 window.resize：侧栏收起/展开改变容器宽度时
    // 并不触发窗口 resize 事件，只监听 window 会让图表保持旧尺寸被裁切
    const ro = new ResizeObserver(() => inst.current?.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      inst.current?.dispose();
      inst.current = null;
    };
  }, []);

  useEffect(() => {
    // notMerge=true：整份替换，避免旧 series 残留（刷新后型号增减时）
    // 配置有误时 ECharts 会同步抛错；在 effect 里不接住会让 React 卸掉整页，只剩一片空白
    try {
      inst.current?.setOption(option, true);
      setFailed(false);
    } catch (e) {
      console.error("图表渲染失败", e);
      setFailed(true);
    }
  }, [option]);

  return (
    <div className="relative" style={{ height }}>
      <div ref={ref} style={{ height }} />
      {failed && <p className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">这张图没有画出来，数据见报告正文</p>}
    </div>
  );
}
