/**
 * 页内确认弹窗 —— 顶掉原生 window.confirm:浏览器那个「localhost:5940 显示」小灰框
 * 跟产品毫无关系,删除 / 重跑这类要人认真看一眼的动作不该长那样。
 * 三件家具:
 *   <ConfirmDialog> 受控外观(标题 + 正文 + 取消 / 确定,danger 给红按钮);
 *   askConfirm(选项)  命令式入口,返回 Promise<boolean>,调用处 `if (!(await askConfirm(...))) return;`;
 *   <ConfirmHost>     挂在 Layout 上接住 askConfirm,一次只弹一个,排队。
 * 键盘:Esc = 取消;打开时焦点落在最保守的按钮上(危险操作落「取消」),关掉回到原来聚焦的元素。
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { BTN_GHOST } from "./btnStyles";

export interface ConfirmRequest {
  /** 一句话标题:这个弹窗在问什么;省用时标题位显示「请确认」 */
  title?: string;
  /** 正文,\\n 原样换行(whitespace-pre-line) */
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 删除 / 清空 / 撤回这类不可恢复动作:确定按钮走危险色 */
  danger?: boolean;
}

interface DialogProps { request: ConfirmRequest; onCancel(): void; onConfirm(): void; /** 出场动画中:宿主等动画跑完才真正摘掉 */ }

export function ConfirmDialog({ request, closing = false, onCancel, onConfirm }: DialogProps & { closing?: boolean }) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  // 焦点:打开时落在最保守的那个按钮上(危险操作 = 取消),Esc 取消,关掉把焦点还给打开它的元素
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    (request.danger ? cancelRef : confirmRef).current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [onCancel, request.danger]);
  return (
    <div className={cn("fixed inset-0 z-[80] flex items-center justify-center p-4", closing ? "confirm-fade-out" : "confirm-fade-in")}>
      <div className="absolute inset-0 bg-black/50" onClick={onCancel} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
        className={cn("glass relative w-full max-w-md p-5", closing ? "confirm-pop-out" : "confirm-pop-in")}>
        <h2 id={titleId} className="text-base font-semibold tracking-tight">{request.title ?? "请确认"}</h2>
        <p id={bodyId} className="mt-2 whitespace-pre-line text-sm leading-6 text-muted-foreground">{request.message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button ref={cancelRef} type="button" onClick={onCancel} className={BTN_GHOST}>{request.cancelLabel ?? "取消"}</button>
          <button ref={confirmRef} type="button" onClick={onConfirm}
            className={cn("rounded-lg px-3.5 py-1.5 text-[12px] font-medium text-primary-foreground",
              request.danger ? "bg-destructive hover:bg-destructive/90" : "bg-primary hover:bg-primary/90")}>
            {request.confirmLabel ?? "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}

interface Pending { request: ConfirmRequest; resolve(ok: boolean): void; }
const queue: Pending[] = [];
const listeners = new Set<() => void>();
function emit() { for (const l of listeners) l(); }

/** 命令式入口:弹有风格的确认窗、等用户选。宿主没挂上(隔离渲染、测试环境)才回落原生 confirm,不把问题吞掉。 */
export function askConfirm(request: ConfirmRequest): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (listeners.size === 0) {
    return Promise.resolve(window.confirm(request.title ? `${request.title}\n\n${request.message}` : request.message));
  }
  return new Promise<boolean>((resolve) => { queue.push({ request, resolve }); emit(); });
}

/** 出场动画时长:和 index.css 的 confirm-*-out 对齐;宿主等它跑完才真正摘掉。 */
const CLOSE_MS = 130;

/** 接住 askConfirm 的宿主:一次弹一个,后来的排队;挂在 Layout 上。 */
export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  useEffect(() => {
    const sync = () => setPending(queue[0] ?? null);
    listeners.add(sync);
    sync();
    return () => { listeners.delete(sync); };
  }, []);
  // 出场期间再按(Esc / 连点)一律忽略:动画跑完、resolve 完才收下一个
  const settle = useCallback((ok: boolean) => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    window.setTimeout(() => {
      queue.shift()?.resolve(ok);
      emit();
      closingRef.current = false;
      setClosing(false);
    }, CLOSE_MS);
  }, []);
  if (!pending) return null;
  return <ConfirmDialog request={pending.request} closing={closing} onCancel={() => settle(false)} onConfirm={() => settle(true)} />;
}