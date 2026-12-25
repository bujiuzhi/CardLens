import { useEffect, useLayoutEffect, useRef, useState, useId } from "react";

import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type Source = { key: string; name: string };

const pages = ["记牌", "设置"];

// 选中底色只有一块。点击用 CSS 平移，拖动只移动滑块，松手才更换工作区。
export function MainNavigation({
  page,
  disabled,
  change,
}: {
  page: number;
  disabled: boolean;
  change: (page: number) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: number; index: number } | null>(
    null,
  );
  function align() {
    const track = nav.current!,
      node = slider.current!;
    const button = track.querySelector<HTMLButtonElement>(
      '[aria-current="page"]',
    )!;
    node.style.transform = "translateX(" + button.offsetLeft + "px)";
    node.style.width = button.offsetWidth + "px";
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(align);
    nav.current!.querySelectorAll("button").forEach((b) => observer.observe(b));
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    drag.current = null;
    delete slider.current!.dataset.dragging;
    align();
  }, [page, disabled]);
  function finish(id: number, commit: boolean) {
    const state = drag.current;
    if (!state || state.id !== id) return;
    drag.current = null;
    delete slider.current!.dataset.dragging;
    if (commit && !disabled && state.index !== page) change(state.index);
    else align();
  }
  return (
    <nav
      ref={nav}
      aria-label="主导航"
      onPointerMove={(e) => {
        const state = drag.current;
        if (!state || state.id !== e.pointerId) return;
        const buttons = e.currentTarget.querySelectorAll("button");
        const first = buttons[0],
          last = buttons[buttons.length - 1];
        const node = slider.current!;
        const x = Math.max(
          first.offsetLeft,
          Math.min(
            last.offsetLeft + last.offsetWidth - node.offsetWidth,
            buttons[page].offsetLeft + e.clientX - state.start,
          ),
        );
        node.style.transform = "translateX(" + x + "px)";
        const center = x + node.offsetWidth / 2;
        state.index = Array.from(buttons).findIndex(
          (b) => center <= b.offsetLeft + b.offsetWidth,
        );
      }}
      onPointerUp={(e) => finish(e.pointerId, true)}
      onLostPointerCapture={(e) => finish(e.pointerId, false)}
      onPointerCancel={(e) => finish(e.pointerId, false)}
    >
      <div ref={slider} className="nav-slider" aria-hidden="true" />
      {pages.map((name, i) => (
        <button
          key={name}
          disabled={disabled}
          aria-current={page === i ? "page" : undefined}
          onPointerDown={(e) => {
            if (disabled || i !== page || !e.isPrimary || e.button !== 0)
              return;
            nav.current!.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, start: e.clientX, index: i };
            slider.current!.dataset.dragging = "true";
          }}
          onClick={() => {
            if (page !== i) change(i);
          }}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}

// 弹层跟随触发点，优先下方，空间不足时翻转，不遮住触发框。
function position(node: HTMLElement, anchor: HTMLElement, limit = Infinity) {
  const rect = anchor.getBoundingClientRect();
  const down = innerHeight - rect.bottom - 16;
  const up = rect.top - 16;
  const above = down < Math.min(node.scrollHeight, limit) && up > down;
  node.style.maxHeight = Math.max(0, Math.min(limit, above ? up : down)) + "px";
  node.style.left =
    Math.max(8, Math.min(rect.left, innerWidth - node.offsetWidth - 8)) + "px";
  node.style.top =
    (above ? rect.top - node.offsetHeight - 6 : rect.bottom + 6) + "px";
}

export function Hint({ text }: { text: string }) {
  const tip = useRef<HTMLSpanElement>(null);
  const id = useId();
  function hide() {
    const node = tip.current;
    if (!node) return;
    if (node.hidePopover) node.hidePopover();
    else node.style.display = "none";
  }
  function show() {
    const node = tip.current!;
    if (node.showPopover) node.showPopover();
    else node.style.display = "block";
    position(node, node.previousElementSibling as HTMLElement);
  }
  useEffect(() => {
    // 键盘聚焦会触发浏览器自动滚动，跟随按钮调整位置，避免说明刚出现就消失。
    function reposition() {
      const node = tip.current;
      const anchor = node?.previousElementSibling as HTMLElement | null;
      if (!node || !anchor || !node.getClientRects().length) return;
      const rect = anchor.getBoundingClientRect();
      if (
        anchor === document.activeElement &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      )
        position(node, anchor);
      else hide();
    }
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, []);
  return (
    <>
      <button
        type="button"
        className="hint-icon"
        aria-label="说明"
        aria-describedby={id}
        onMouseEnter={show}
        onMouseLeave={(e) => {
          if (document.activeElement !== e.currentTarget) hide();
        }}
        onFocus={show}
        onBlur={hide}
        onClick={show}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            hide();
          }
        }}
      >
        !
      </button>
      <span
        className="hint-text"
        popover="manual"
        role="tooltip"
        id={id}
        ref={tip}
      >
        {text}
      </span>
    </>
  );
}

// 菜单独立加载，展开、取消、晚到的枚举结果都不改变主页面的工作状态。
export function WindowPicker({
  profile,
  disabled,
  pick,
}: {
  profile?: string;
  disabled: boolean;
  pick: (s: Source, profile?: string) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        ref={button}
        className={profile ? "row" : "quick-start window-trigger"}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggle(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            toggle(true);
          }
        }}
      >
        {profile ? (
          <>
            {profile}
            <span>选择窗口</span>
          </>
        ) : (
          "选择窗口"
        )}
      </button>
      {open &&
        button.current &&
        createPortal(
          <SourceMenu
            id={id}
            anchor={button.current}
            close={() => toggle(false)}
            pick={(s) => {
              toggle(false);
              pick(s, profile);
            }}
          />,
          document.body,
        )}
    </>
  );
}

function SourceMenu({
  id,
  anchor,
  pick,
  close,
}: {
  id: string;
  anchor: HTMLButtonElement;
  pick: (s: Source) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Source[]>();
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    if (!isTauri()) fail("请在桌面版选择窗口");
    else
      invoke<Source[]>("sources")
        .then((list) => {
          if (active) setItems(list.filter((s) => s.key.startsWith("w-")));
        })
        .catch((e) => {
          if (active) fail(String(e));
        });
    return () => {
      active = false;
    };
  }, []);
  useLayoutEffect(() => {
    const node = ref.current!;
    const update = () => position(node, anchor, 300);
    const outside = (e: Event) => {
      if (
        e.target instanceof Node &&
        !node.contains(e.target) &&
        !anchor.contains(e.target)
      )
        close();
    };
    update();
    node.focus({ preventScroll: true });
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [anchor]);
  useLayoutEffect(
    () => position(ref.current!, anchor, 300),
    [items, error, anchor],
  );
  return (
    <dialog
      open
      id={id}
      ref={ref}
      className="source-menu"
      aria-label="选择窗口"
      tabIndex={-1}
      aria-busy={!items && !error}
      onKeyDown={(e) => {
        const rows = Array.from(ref.current!.querySelectorAll("button"));
        const at = rows.indexOf(e.target as HTMLButtonElement);
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") e.preventDefault();
          anchor.focus({ preventScroll: true });
          close();
        } else if (e.key === "Enter" && at === -1) {
          e.preventDefault();
          rows[0]?.click();
        } else if (
          rows.length &&
          ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
        ) {
          e.preventDefault();
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? rows.length - 1
                : e.key === "ArrowDown"
                  ? at + 1
                  : at < 0
                    ? rows.length - 1
                    : at - 1;
          rows[(next + rows.length) % rows.length].focus();
        }
      }}
    >
      {error ? (
        <p role="alert">{error}</p>
      ) : !items ? (
        <p role="status">正在查找…</p>
      ) : !items.length ? (
        <p role="status">当前桌面没有可选窗口</p>
      ) : (
        items.map((s) => (
          <button
            className="row"
            key={s.key}
            title={s.name}
            onClick={() => pick(s)}
          >
            {s.name}
          </button>
        ))
      )}
    </dialog>
  );
}

// 短按在桌面框选，拖出主窗则用释放位置直接选中应用。取消手势不能再触发 click。
export function PickTable({
  disabled,
  snip,
  drop,
}: {
  disabled: boolean;
  snip: () => void;
  drop: () => void;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  return (
    <button
      className="pick-table primary"
      disabled={disabled}
      title="点击框选，或拖到游戏窗口松手"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        start.current = { x: e.clientX, y: e.clientY };
        moved.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (
          start.current &&
          Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) >
            6
        )
          moved.current = true;
      }}
      onPointerCancel={() => {
        start.current = null;
        moved.current = true;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          start.current = null;
          moved.current = true;
        }
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        start.current = null;
        if (
          moved.current &&
          (e.clientX < 0 ||
            e.clientY < 0 ||
            e.clientX >= innerWidth ||
            e.clientY >= innerHeight)
        )
          drop();
      }}
      onClick={(e) => {
        if (e.detail === 0 || !moved.current) snip();
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <path d="M2 7V2h5m6 0h5v5m0 6v5h-5M7 18H2v-5M6 10h8m-4-4v8" />
      </svg>
      框选牌桌
    </button>
  );
}
