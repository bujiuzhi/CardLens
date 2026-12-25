import { Hint } from "./Controls";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type Template, type Hit } from "./frame";
import type { Rect } from "./Selection";
import "./table.css";

export const ranks = [
  "大王",
  "小王",
  "2",
  "A",
  "K",
  "Q",
  "J",
  "10",
  "9",
  "8",
  "7",
  "6",
  "5",
  "4",
  "3",
];
const seats = ["本家", "左家", "对家", "右家"];
export type Profile = {
  name: string;
  rect: Rect;
  size: number[];
  regions: Rect[];
  templates: Template[];
};
type Play = { seat: number; cards: number[] };
type Entry = { id: number; play: Play; source: string };
type Game = {
  hand: number[];
  initial: number[];
  others: number[];
  adjustments?: Adjustments;
  left: number[];
  entries: Entry[];
  paused: boolean;
  warning: string;
  review?: Play | null;
  capture_issue?: boolean;
  waiting?: string | null;
  round?: number;
  continuous?: boolean;
  auto_hold?: boolean;
  live: boolean;
  level: number;
  can_undo: boolean;
  limited: boolean;
};
type Snapshot = { game: Game | null; revision: number };
type Action =
  | {
      kind: "start";
      adjustments: [number, number[]][];
      hand: number[];
      level: number;
      profile?: Profile;
      source?: string;
    }
  | { kind: "hand"; cards: number[] }
  | { kind: "adjust"; rank: number; offset: number[] }
  | { kind: "rebind"; source: string; profile: Profile }
  | { kind: "pause" | "resume" | "reset" | "undo" }
  | { kind: "resolve"; play: Play }
  | { kind: "edit"; id?: number; play?: Play };
export const suits = ["♠", "♥", "♣", "♦"];
const suitNames = ["黑桃", "红桃", "梅花", "方块"];
export const rankOf = (label: string) =>
  suits.includes(label[0]) ? label.slice(1) : label;
export function SuitPicker({
  value,
  change,
}: {
  value: string;
  change: (s: string) => void;
}) {
  return (
    <div className="suit-picker" aria-label="花色">
      {["", ...suits].map((s, i) => (
        <button
          key={s}
          aria-label={suitNames[i - 1] ?? "未知花色"}
          title={suitNames[i - 1] ?? "只记点数"}
          aria-pressed={value === s}
          onClick={() => change(s)}
        >
          <span className={i === 2 || i === 4 ? "red-suit" : ""}>
            {s || "未知"}
          </span>
        </button>
      ))}
    </div>
  );
}
// 与 Rust 牌账一致，点数合计只读前 15 项，其余按花色存储已确认数量。
const sum = (cards: number[]) => cards.slice(0, 15).reduce((a, b) => a + b, 0);
const blank = (): number[] => Array(67).fill(0);
const index = (rank: number, suit: number) => 15 + suit * 13 + rank - 2;
const known = (cards: number[], i: number, s: number) =>
  cards[index(i, s)] ?? 0;
const unknown = (cards: number[], i: number) =>
  i < 2
    ? cards[i]
    : cards[i] - suits.reduce((n, _, s) => n + known(cards, i, s), 0);
function describe(cards: number[]) {
  const result: string[] = [];
  ranks.forEach((r, i) => {
    const append = (label: string, n: number) => {
      if (n) result.push(label + (n > 1 ? "×" + n : ""));
    };
    if (i >= 2) suits.forEach((s, j) => append(s + r, known(cards, i, j)));
    append((i >= 2 ? "?" : "") + r, unknown(cards, i));
  });
  return result.join(" ");
}
const counter = (op: string, value?: number) =>
  invoke<void>("counter", { op, value });
export function useTable() {
  const [state, set] = useState<Snapshot>({ revision: 0, game: null });
  const [message, notify] = useState("");
  const [pending, busy] = useState(false);
  function apply(next: Snapshot) {
    set((old) => (old.revision > next.revision ? old : next));
  }
  useEffect(() => {
    if (!isTauri()) return;
    // 先订阅再读快照，迟到的旧版本不会覆盖悬浮窗里的新牌账。
    const ready = listen<Snapshot>("table-change", (e) => apply(e.payload));
    ready
      .then(() => invoke<Snapshot>("table_state"))
      .then(apply)
      .catch(() => notify("牌局同步失败，请重新打开牌镜"));
    return () => {
      void ready.then((fn) => fn()).catch(() => {});
    };
  }, []);
  async function send(action: Action) {
    if (pending) return false;
    busy(true);
    notify("");
    try {
      const next = await invoke<Snapshot>("table_action", {
        action,
        revision: state.revision,
      });
      apply(next);
      if (action.kind === "start" || action.kind === "reset")
        await counter(action.kind === "start" ? "open" : "reset").catch(() =>
          notify("悬浮窗没能同步，请从主窗重新打开。"),
        );
      return true;
    } catch (e) {
      notify(
        typeof e === "string" && /[一-龥]/.test(e)
          ? e
          : "没能保存这次操作，请重试。",
      );
      return false;
    } finally {
      busy(false);
    }
  }
  function control(op: string, value?: number) {
    notify("");
    return counter(op, value).catch(() => notify("悬浮窗操作没成功，请重试。"));
  }
  return {
    game: state.game,
    revision: state.revision,
    send,
    pending,
    message,
    notify,
    control,
  };
}
type Table = ReturnType<typeof useTable>;
function Modal({
  className = "",
  title,
  close,
  children,
}: {
  className?: string;
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    ref.current?.showModal();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);
  return (
    <dialog
      className={"entry-dialog " + className}
      ref={ref}
      onCancel={(event) => {
        event.stopPropagation();
        close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={title}
    >
      <h3>
        {title}
        <button onClick={close}>取消</button>
      </h3>
      {children}
    </dialog>
  );
}
function Cards({
  value,
  change,
}: {
  value: number[];
  change: (v: number[]) => void;
}) {
  // 修正单一花色的记录时直接显示对应按键，避免先切换花色才能减牌。
  const [suit, pick] = useState(
    () =>
      suits.find((_, j) =>
        ranks.some((_, i) => i >= 2 && known(value, i, j) > 0),
      ) ?? "",
  );
  const selected = suits.indexOf(suit);
  function add(i: number, n: number) {
    const next = Object.assign(blank(), value);
    next[i] += n;
    if (i >= 2 && selected >= 0) next[index(i, selected)] += n;
    change(next);
  }
  return (
    <>
      <SuitPicker value={suit} change={pick} />
      <div className="keyboard">
        {ranks.map((rank, i) => {
          const suited = i >= 2 && selected >= 0;
          const n = suited ? known(value, i, selected) : unknown(value, i);
          const label = (suited ? suit : "") + rank;
          return (
            <div className={n ? "chosen" : ""} key={rank}>
              <button
                aria-label={"添加" + label}
                disabled={value[i] >= (i < 2 ? 2 : 8) || (suited && n >= 2)}
                onClick={() => add(i, 1)}
              >
                <span className={suited && selected % 2 ? "red-suit" : ""}>
                  {label}
                </span>
                <b>{n || "＋"}</b>
              </button>
              <button
                aria-label={"减少" + label}
                disabled={!n}
                onClick={() => add(i, -1)}
              >
                −
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
// 手动录入、截图带入和窗口识别共用同一份草稿，只有确认后才交给牌账。
export function handFrom(hits: Hit[], region = 0) {
  const result = blank();
  for (const hit of hits) {
    if (hit.region !== region) continue;
    const i = ranks.indexOf(rankOf(hit.label)),
      s = suits.indexOf(hit.label[0]);
    if (i < 0) continue;
    result[i]++;
    if (s >= 0 && i >= 2) result[index(i, s)]++;
  }
  return result;
}
function FaceGrid({
  hand,
  change,
  remove,
}: {
  hand: number[];
  change: (v: number[]) => void;
  remove: boolean;
}) {
  const [cursor, move] = useState(0);
  function key(i: number, s: number) {
    const pos = (s < 0 ? 4 : s) * 13 + i - 2;
    const n = s < 0 ? unknown(hand, i) : known(hand, i, s);
    const label = (s < 0 ? "" : suits[s]) + ranks[i];
    const full =
      sum(hand) >= 27 || hand[i] >= (i < 2 ? 2 : 8) || (s >= 0 && n >= 2);
    function adjust(delta: number) {
      if (delta > 0 ? full : !n) return;
      const next = Object.assign(blank(), hand);
      next[i] += delta;
      if (s >= 0) next[index(i, s)] += delta;
      change(next);
    }
    return (
      <button
        key={label}
        tabIndex={i < 2 || cursor === pos ? 0 : -1}
        onFocus={() => {
          if (i >= 2) move(pos);
        }}
        className={
          (n ? "picked " : "") +
          (s === 1 || s === 3 || i === 0 ? "red-face" : "")
        }
        aria-label={(remove ? "减少" : "添加") + label}
        aria-description={`已录入 ${n} 张${n ? "，右键或退格减一" : ""}`}
        title={`${s < 0 && i >= 2 ? "未知花色" : ""}${label} · ${n} 张`}
        aria-disabled={remove ? !n : full && !n}
        onClick={() => adjust(remove ? -1 : 1)}
        onKeyDown={(e) => {
          // 每次 Tab 只进入矩阵一次。方向键按实际行列移动，窄窗也遵循视觉位置。
          if (i >= 2 && e.key.startsWith("Arrow")) {
            e.preventDefault();
            const buttons = e.currentTarget
              .closest(".suit-grid")!
              .querySelectorAll("button");
            const cols = buttons[0].offsetTop === buttons[7].offsetTop ? 13 : 7;
            let next = pos;
            if (e.key === "ArrowLeft") next--;
            if (e.key === "ArrowRight") next++;
            if (e.key === "ArrowUp")
              next -= cols === 7 && pos % 13 < 6 ? 6 : cols;
            if (e.key === "ArrowDown")
              next += cols === 7 && pos % 13 >= 6 ? 6 : cols;
            buttons[next]?.focus();
          }
          if (e.key === "Backspace" || e.key === "Delete" || e.key === "-") {
            e.preventDefault();
            adjust(-1);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          adjust(-1);
        }}
      >
        {label}
        {n > 0 && <b>{n}</b>}
      </button>
    );
  }
  return (
    <>
      <div className="suit-grid" aria-label="按花色和点数录入手牌">
        {["黑桃", "红桃", "梅花", "方块", "未知"].map((name, s) => (
          <div className="face-row" key={name} role="group" aria-label={name}>
            <small>{name}</small>
            {ranks.slice(2).map((_, i) => key(i + 2, s === 4 ? -1 : s))}
          </div>
        ))}
      </div>
      <div className="joker-row">
        <small>王牌</small>
        {key(0, -1)}
        {key(1, -1)}
        {remove && <small>点击已选牌减一张</small>}
      </div>
    </>
  );
}
// 弹窗内独立核对，取消或只查看时不打断实时预览，不改动开局草稿。
function HandEditor({
  hand,
  close,
  apply,
  target = 27,
  fixed = false,
  error,
}: {
  hand: number[];
  close: () => void;
  apply: (v: number[]) => void | Promise<boolean>;
  target?: number;
  fixed?: boolean;
  error?: string;
}) {
  const [draft, update] = useState(hand);
  const [remove, minus] = useState(false);
  const [clearing, confirmClear] = useState(false);
  const count = sum(draft);
  const invalid = draft.some((v, i) => v > (i < 2 || i >= 15 ? 2 : 8));
  async function finish() {
    if (
      draft.some((v, i) => v !== (hand[i] ?? 0)) &&
      (await apply(draft)) === false
    )
      return;
    close();
  }
  return (
    <Modal
      className="hand-editor"
      title={sum(hand) ? "核对手牌" : "手动录入"}
      close={close}
    >
      <div className="hand-toolbar">
        <strong aria-live="polite">
          {count} / {target} 张
        </strong>
        <progress
          aria-label="已录入手牌"
          value={Math.min(count, target)}
          max={target}
        />
        <button aria-pressed={remove} onClick={() => minus(!remove)}>
          {remove ? "退出减牌" : "减牌"}
        </button>
        <button disabled={!count} onClick={() => confirmClear(true)}>
          清空
        </button>
      </div>
      <div className="hand-keys">
        <FaceGrid hand={draft} change={update} remove={remove} />
      </div>
      <div className="hand-review">
        {count ? (
          <div>
            {describe(draft)
              .split(" ")
              .map((label) => (
                <span
                  key={label}
                  className={/^[♥♦]|^大王/.test(label) ? "red-face" : ""}
                >
                  {label}
                </span>
              ))}
          </div>
        ) : (
          <small>点击加牌，右键或退格减牌</small>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      <div className="hand-actions">
        <small className={invalid || count > target ? "caution" : ""}>
          {invalid
            ? "有牌超出数量，请核对"
            : count > target
              ? "请减少 " + (count - target) + " 张"
              : count === target
                ? "手牌已齐"
                : "还差 " + (target - count) + " 张"}
        </small>
        <button
          className="primary"
          disabled={invalid || count > target || (fixed && count !== target)}
          onClick={finish}
        >
          完成
        </button>
      </div>
      {clearing && (
        <Modal title="清空手牌" close={() => confirmClear(false)}>
          <p>将清除已录入的 {count} 张手牌。级牌和游戏配置保留。</p>
          <button
            className="primary"
            onClick={() => {
              update(blank());
              minus(false);
              confirmClear(false);
            }}
          >
            确认清空
          </button>
        </Modal>
      )}
    </Modal>
  );
}

// 预览和正式牌账隔离。新牌面立即试算，两次相同观察才累计，允许中间漏一帧。
type Reading = { seat: number; faces: string; at: string; id: number };
type SeatPreview = {
  last: number[];
  cleared: boolean;
  turn: number;
  candidate?: string;
  gapTurn?: number;
};
export type Readings = {
  rows: Reading[];
  previous: string[];
  seats: SeatPreview[];
  confirmed: number[];
  played: number[];
  opening: number[];
  turn: number;
};
function addCards(a: number[], b: number[]) {
  return blank().map((_, i) => (a[i] ?? 0) + (b[i] ?? 0));
}

export function recordFrame(hits: Hit[], old?: Readings): Readings {
  const previous = seats.map((_, i) =>
    hits
      .filter((h) => h.region === i + 1)
      .sort((a, b) => a.rect.x - b.rect.x)
      .map((h) => h.label)
      .join(" "),
  );
  const rows = old?.rows.slice() ?? [];
  const now = new Date();
  const at = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
  let turn = old?.turn ?? 0;
  let confirmed = old?.confirmed ?? blank();
  let played = confirmed;
  const tracks = previous.map((faces, seat) => {
    const prior = old?.seats[seat] ?? { last: blank(), cleared: true, turn: 0 };
    if (!faces) {
      // 连续两次空白才结束候选。首次空白保留证据，避免快速出牌被遮一帧就漏记。
      if (old?.previous[seat] && prior.gapTurn === undefined)
        return { ...prior, gapTurn: old.turn };
      if (!prior.cleared || prior.candidate)
        return {
          last: prior.last,
          cleared: true,
          turn: prior.cleared ? prior.turn : (prior.gapTurn ?? old?.turn ?? 0),
        };
      return prior;
    }
    const cards = handFrom(hits, seat + 1);
    // 按牌面多重集合比较，不因动画交换位置重置稳定计数。
    const key = cards.join(",");
    // 一对王短暂被挡住一张，沿用丢一帧的保护。不能仅凭历史把单张记成对子。
    if (
      prior.candidate &&
      prior.gapTurn === undefined &&
      sum(cards) === 1 &&
      (cards[0] || cards[1]) &&
      prior.candidate === cards.map((v) => v * 2).join(",")
    ) {
      return { ...prior, gapTurn: old?.turn };
    }
    const stable = prior.candidate === key;
    const last = prior.last;
    const subset = (a: number[], b: number[]) => a.every((v, i) => v <= b[i]);
    const sameTurn = !prior.cleared || prior.turn === old?.turn;
    const ranksCovered = cards.slice(0, 15).every((n, i) => n <= last[i]);
    const enrich =
      sameTurn &&
      subset(last, cards) &&
      sum(last) > 0 &&
      (sum(last) === sum(cards) || prior.turn === old?.turn);
    // 先清桌、再看到其他家出牌才可重记同牌。缺花色、局部消失或花色摇摆不算新手。
    if (sameTurn && ranksCovered && (!enrich || subset(cards, last)))
      return { last, cleared: false, turn: prior.turn };
    const delta = enrich ? cards.map((v, i) => v - last[i]) : cards;
    if (seat !== 0) {
      played = addCards(played, delta);
      if (stable) confirmed = addCards(confirmed, delta);
    }
    if (!stable) return { ...prior, candidate: key, gapTurn: undefined };
    // 只把稳定牌面写入记录。动画遮挡解除、花色补全时，原位更新同一手。
    const row = enrich ? rows.findIndex((r) => r.seat === seat) : -1;
    if (row >= 0) rows[row] = { ...rows[row], faces };
    else rows.unshift({ seat, faces, at, id: (rows[0]?.id ?? 0) + 1 });
    return { last: cards, cleared: false, turn: enrich ? prior.turn : ++turn };
  });
  // 已开始出牌后保留此前识别的本家手牌，防止本家出牌使余量反增。
  const hand = handFrom(hits);
  const opening =
    old &&
    (turn || previous.some(Boolean)) &&
    sum(old.opening) <= 27 &&
    (sum(old.opening) > sum(hand) || sum(old.opening) === 27)
      ? old.opening
      : hand;
  return {
    previous,
    rows: rows.slice(0, 100),
    seats: tracks,
    confirmed,
    played,
    opening,
    turn,
  };
}

function Readout({ readings }: { readings?: Readings }) {
  return (
    <section className="readout" aria-label="当前识别">
      <strong>当前识别</strong>
      <div
        className="reading-list"
        role="log"
        tabIndex={0}
        aria-label="出牌识别记录"
      >
        {!readings?.rows.length && <small>等待出牌</small>}
        {readings?.rows.map((row) => (
          <div className="reading-line" key={row.id}>
            <time>{row.at}</time>
            <b>{seats[row.seat]}</b>
            <div>
              {row.faces.split(" ").map((f, i) => (
                <span
                  key={i}
                  className={/^[♥♦]|^大王/.test(f) ? "red-suit" : ""}
                >
                  {f}{" "}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export type Adjustments = Record<number, number[]>;
// 只在展示时叠加差值，后续识别继续按真实出牌扣减。花色不确定时沿用余牌表的保守下限。
// 预览和正式牌账采用相同顺序：先确定手牌，再合并三家出牌与人工修正。
// 只改合计时不推测具体花色。超量的识别结果只提示，不得挤占手牌。
export function previewPool(
  hand: number[],
  played: number[],
  adjustments: Adjustments,
) {
  const spent = addCards(blank(), played);
  let conflict = false;
  for (const [key, delta] of Object.entries(adjustments)) {
    const i = Number(key);
    spent[i] -= delta[0];
    if (spent[i] < 0) {
      conflict = true;
      spent[i] = 0;
    }
    if (i < 2) continue;
    const counts = suits.map((_, s) =>
      Math.max(0, known(played, i, s) - delta[s + 1]),
    );
    const excess = Math.max(0, counts.reduce((a, b) => a + b, 0) - spent[i]);
    counts.forEach((n, s) => (spent[index(i, s)] = Math.max(0, n - excess)));
  }
  const used = addCards(hand, spent);
  if (used.some((n, i) => n > (i < 2 || i >= 15 ? 2 : 8))) conflict = true;
  return { balance: outside(used), conflict };
}
function correctionNote(adjustments?: Adjustments) {
  const items = Object.entries(adjustments ?? {}).map(([key, offset]) => {
    const r = ranks[Number(key)];
    const sign = (n: number) => (n > 0 ? "+" + n : String(n));
    const details = suits.flatMap((s, i) =>
      offset[i + 1] ? [s + r + sign(offset[i + 1])] : [],
    );
    const rest = offset[0] - offset.slice(1).reduce((a, b) => a + b, 0);
    if (rest) details.push(r + sign(rest));
    return details.join(" ");
  });
  return items.length ? (
    <small className="pool-note">余牌微调　{items.join("　")}</small>
  ) : null;
}
type Adjust = (rank: number, slot: number, delta: number) => void;
// 0 为合计，1–4 为花色，5 只改待确认项。点合计不猜测花色。
function adjustmentFor(
  shown: number[],
  adjustments: Adjustments | undefined,
  apply: (rank: number, offset: number[]) => void,
): Adjust {
  return (rank, slot, delta) => {
    const total = shown[rank] + delta;
    if (total < 0 || total > (rank < 2 ? 2 : 8)) return;
    const offset = [...(adjustments?.[rank] ?? [0, 0, 0, 0, 0])];
    offset[0] += delta;
    if (slot === 5 && unknown(shown, rank) + delta < 0) return;
    if (slot > 0 && slot < 5) {
      const n = known(shown, rank, slot - 1) + delta;
      if (n < 0 || n > 2) return;
      offset[slot] += delta;
    }
    apply(rank, offset);
  };
}
const adjustTip = "左键加一，右键减一";
function adjustEvents(adjust: Adjust | undefined, i: number, slot = 0) {
  if (!adjust) return {};
  return {
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      adjust(i, slot, 1);
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      adjust(i, slot, -1);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      const minus = ["Backspace", "Delete", "-"].includes(e.key);
      if (minus || ["Enter", " ", "+"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        adjust(i, slot, minus ? -1 : 1);
      }
    },
  };
}
export function Opening({
  adjustments,
  setAdjustments,
  readings,
  table,
  seenPlay,
  phase,
  resetRound,
  previousHand,
  cancelNext,
  enterHand,
  profile,
  source,
  hits,
  applied,
  markApplied,
  hand,
  change,
  level,
  choose,
  tools,
  manual,
  setManual,
  busy,
}: {
  table: Table;
  adjustments: Adjustments;
  setAdjustments: (value: Adjustments) => void;
  readings?: Readings;
  seenPlay: boolean;
  phase: string;
  resetRound: () => void;
  previousHand?: number[];
  cancelNext: () => void;
  enterHand: boolean;
  profile?: Profile;
  source?: string;
  hits?: Hit[];
  applied: boolean;
  markApplied: (h?: Hit[]) => void;
  hand: number[];
  change: (c: number[]) => void;
  level: number;
  choose: (v: number) => void;
  tools: ReactNode;
  manual: boolean;
  setManual: (v: boolean) => void;
  busy: boolean;
}) {
  const builtin = profile?.templates.length === 0;
  const canScan =
    !!source &&
    (builtin || !!profile?.templates.some((t) => t.scope !== "hand"));
  const scan = canScan && !manual;
  const labels = new Set(
    profile?.templates.filter((t) => t.scope !== "hand").map((t) => t.label),
  );
  const incomplete = ranks.some(
    (rank, i) =>
      !labels.has(rank) && (i < 2 || suits.some((s) => !labels.has(s + rank))),
  );
  const count = sum(hand);
  const invalid = hand.findIndex((v, i) => v > (i < 2 || i >= 15 ? 2 : 8));
  const observed = hits?.some((h) => h.region !== 0);
  const [checked, verify] = useState(false);
  const observations = hits
    ?.filter((h) => h.region !== 0)
    .map((h) => h.region + h.label)
    .join("|");
  useEffect(() => verify(false), [observations, source]);
  const [replacement, requestReplacement] = useState<number[]>();
  function replace(v: number[]) {
    if (count && !replacement) return requestReplacement(v);
    requestReplacement(undefined);
    change(v);
    markApplied(v.some(Boolean) ? hits : undefined);
  }
  const [editingHand, editHand] = useState(enterHand);

  const complete = count === 27 && invalid === -1;
  const needsReview = !!observed || seenPlay;
  const precise = complete && !phase && (!needsReview || checked);
  const partial = !!source && !precise;
  const estimate = !precise && source && readings;
  const base = estimate && applied ? estimate.opening : hand;
  const { balance } = previewPool(
    base,
    estimate ? estimate.played : blank(),
    adjustments,
  );
  const conflict = previewPool(
    base,
    estimate ? estimate.confirmed : blank(),
    adjustments,
  ).conflict;
  const total = sum(balance);
  const [resetting, askReset] = useState(false);
  const canReset =
    !!source ||
    count > 0 ||
    seenPlay ||
    level !== 2 ||
    !!phase ||
    Object.keys(adjustments).length > 0;
  const start = () => {
    cancelNext();
    return table.send({
      kind: "start",
      adjustments: Object.entries(adjustments).map(([rank, offset]) => [
        Number(rank),
        offset,
      ]),
      level,
      hand,
      source: scan ? source : undefined,
      profile: scan ? profile : undefined,
    });
  };
  // 只响应用户刚刚确认的下一局，三次不同采样一致才启动，上一局相同的手牌要人工确认。
  const stable = useRef({ key: "", count: 0 });
  useEffect(() => {
    if (
      !previousHand ||
      hand.every((v, i) => v === (previousHand[i] ?? 0)) ||
      !applied ||
      !complete ||
      phase ||
      observed ||
      busy ||
      table.pending ||
      editingHand ||
      !scan ||
      document.hidden
    ) {
      stable.current = { key: "", count: 0 };
      return;
    }
    const key = [level, ...hand].join(",");
    stable.current = {
      key,
      count: key === stable.current.key ? stable.current.count + 1 : 1,
    };
    if (stable.current.count === 3) void start();
  }, [hits, previousHand]);
  const problem =
    phase ||
    (conflict && "牌数对不上，请核对手牌和微调") ||
    (scan && needsReview && !checked && complete
      ? "请核对出牌区后继续"
      : invalid !== -1
        ? (invalid < 15
            ? ranks[invalid]
            : suits[Math.floor((invalid - 15) / 13)] +
              ranks[2 + ((invalid - 15) % 13)]) + " 超出牌数，请修正"
        : count < 27
          ? partial && scan
            ? needsReview
              ? "估算中，只计已看到的牌"
              : count
                ? "等待完整手牌"
                : "等待发牌"
            : count
              ? "还需录入 " + (27 - count) + " 张"
              : "请先选牌桌或录入手牌"
          : count > 27
            ? "请减少 " + (count - 27) + " 张"
            : "请核对级牌与手牌");
  return (
    <section className="desk setup-desk">
      <div className="setup-panel">
        <div className="setup-top">
          <h1>掼蛋</h1>
          {tools}
        </div>
        <div className="setup-content">
          <div className="stock-heading">
            <strong>{precise ? "其余三家" : "剩余牌"}</strong>
            <span>
              {total} 张 ·{" "}
              {precise
                ? "预览"
                : needsReview
                  ? "估算"
                  : count
                    ? "预览"
                    : "两副牌"}
            </span>
            <Hint text="左键加一，右键减一。两副牌共 108 张，减去本家手牌和其余三家已出的牌。本家出牌不重复扣。中途接入只能扣除看到的牌，问号表示花色待确认。" />
            <button
              className="primary next-round"
              disabled={!canReset || busy || table.pending}
              onClick={() => askReset(true)}
            >
              重置并开始下一局
            </button>
          </div>
          <Stock
            cards={balance}
            adjust={adjustmentFor(balance, adjustments, (rank, offset) => {
              const next = { ...adjustments };
              if (offset.some(Boolean)) next[rank] = offset;
              else delete next[rank];
              if (offset[0] > (estimate ? estimate.played[rank] : 0)) {
                table.notify("这张牌已在手牌中，请先核对手牌。");
                return;
              }
              table.notify("");
              setAdjustments(next);
            })}
            adjustments={adjustments}
            level={level}
            preview={!precise}
            played={
              partial
                ? (readings?.previous.slice(1) ?? ["", "", ""])
                : undefined
            }
          />
          {correctionNote(adjustments)}
          <div className="levels" role="group" aria-label="本局级牌">
            <small>级牌</small>
            {ranks.slice(2).map((r, i) => (
              <button
                key={r}
                aria-label={"打" + r}
                aria-pressed={i + 2 === level}
                onClick={() => choose(i + 2)}
              >
                {r}
              </button>
            ))}
          </div>
          <div className="hand-heading">
            <h3 aria-live="polite">本家手牌　{count} / 27</h3>
            <Hint text="录入时暂时停止采集，取消后恢复。修改后保留手牌，继续识别三家出牌。" />
            <progress
              value={Math.min(count, 27)}
              max="27"
              aria-label="手牌录入进度"
            />
            <div className="spacer" />
            <button
              aria-haspopup="dialog"
              disabled={busy || table.pending}
              onClick={() => {
                cancelNext();
                editHand(true);
              }}
            >
              {count ? "核对手牌" : "手动录入"}
            </button>
            {hits && !applied && hits.some((h) => h.region === 0) && (
              <button disabled={busy} onClick={() => replace(handFrom(hits))}>
                {count
                  ? "替换为识别结果 · " + sum(handFrom(hits)) + " 张"
                  : "带入手牌识别"}
              </button>
            )}
          </div>
        </div>
        {source && <Readout readings={readings} />}
        {source && !canScan && !builtin && (
          <small className="setup-note">缺少出牌模板，可手动记牌。</small>
        )}
        {scan &&
          ((needsReview && complete) ||
            (!builtin && incomplete) ||
            source.startsWith("m-")) && (
            <div className="setup-note caution">
              {source.startsWith("m-") && <span>请勿遮挡截图区域。</span>}
              {!builtin && incomplete && <span>出牌模板不全，可能漏牌。</span>}
              {needsReview && complete && (
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => verify(e.target.checked)}
                  />
                  已核对桌面，尚未出牌
                </label>
              )}
            </div>
          )}
        <div className="setup-foot">
          {canScan && (
            <details className="scan-options">
              <summary>记牌方式</summary>
              <label>
                <input
                  type="checkbox"
                  checked={!manual}
                  onChange={(e) => setManual(!e.target.checked)}
                />
                持续识别四家出牌
              </label>
            </details>
          )}
          <small
            role="status"
            className={invalid !== -1 || count > 27 ? "caution" : ""}
          >
            {problem}
          </small>
          <button
            className="primary"
            disabled={
              busy ||
              count !== 27 ||
              table.pending ||
              invalid !== -1 ||
              !!phase ||
              (scan && needsReview && !checked)
            }
            onClick={start}
          >
            开始记牌
          </button>
        </div>
      </div>
      {resetting && (
        <NextRound
          close={() => askReset(false)}
          begin={resetRound}
          live={!!source && !manual}
        />
      )}
      {editingHand && (
        <HandEditor
          hand={hand}
          close={() => {
            editHand(false);
            cancelNext();
          }}
          apply={(next) => {
            change(next);
            // 手动核对后保留原识别结果，清空后也能再次带入。
            markApplied(undefined);
          }}
        />
      )}
      {replacement && (
        <Modal title="替换手牌" close={() => requestReplacement(undefined)}>
          <p>
            将清除已录入的 {count} 张手牌。 新手牌为 {describe(replacement)}
          </p>
          <button className="primary" onClick={() => replace(replacement)}>
            确认替换
          </button>
        </Modal>
      )}
    </section>
  );
}
function Balance({ game: g, adjust }: { game: Game; adjust?: Adjust }) {
  return (
    <div className="balance" aria-label="其余三家点数分布">
      {ranks.map((r, i) => (
        <div
          role={adjust ? "button" : undefined}
          tabIndex={adjust ? 0 : undefined}
          aria-label={adjust ? "微调" + r : undefined}
          data-adjusted={g.adjustments?.[i] ? true : undefined}
          title={adjust ? adjustTip : undefined}
          {...adjustEvents(adjust, i)}
          className={
            (g.others[i] ? "" : "zero ") + (g.level === i ? "level" : "")
          }
          key={r}
        >
          <span>{r}</span>
          <b>{g.others[i]}</b>
          {i >= 2 && (
            <small className="suit-counts">
              {suits.map((s, j) => (
                <span
                  {...adjustEvents(adjust, i, j + 1)}
                  className={j % 2 ? "red-suit" : ""}
                  key={s}
                >
                  {s}
                  {known(g.others, i, j) || "·"}
                </span>
              ))}
              <span
                {...adjustEvents(adjust, i, 5)}
                title={adjust ? "花色待确认 · " + adjustTip : "花色待确认"}
              >
                ?{unknown(g.others, i) || "·"}
              </span>
            </small>
          )}
        </div>
      ))}
    </div>
  );
}
function Seats({ game: g }: { game: Game }) {
  return (
    <div className="seats">
      {seats.map((name, i) => (
        <span key={i}>
          {name} <b>{g.left[i]}</b>
        </span>
      ))}
    </div>
  );
}
// 从两副牌中扣除已知牌。未知花色可能占用任意同点数的牌，只显示确定剩余的下限。
function outside(hand: number[]) {
  const cards = blank();
  ranks.forEach((_, i) => {
    if (i < 2) {
      cards[i] = Math.max(0, 2 - hand[i]);
      return;
    }
    // 同花同点最多两张，避免误识别导致各花色之和超过点数余量。
    const uncertain = Math.max(0, unknown(hand, i));
    let remaining = 0;
    suits.forEach((_, s) => {
      const available = Math.max(0, 2 - known(hand, i, s));
      remaining += available;
      cards[index(i, s)] = Math.max(0, available - uncertain);
    });
    cards[i] = Math.max(0, remaining - uncertain);
  });
  return cards;
}

// A 可在两端，红桃级牌作为配牌时不能同时充当原牌。只判断三家合计的可能性。
function Flushes({
  cards,
  level,
  left,
  compact = false,
}: {
  compact?: boolean;
  cards?: number[];
  level: number;
  left?: number[];
}) {
  const order = [3, 2, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3];
  const uncertain =
    cards && ranks.some((_, i) => i >= 2 && unknown(cards, i) > 0);
  const possible = (s: number) => {
    if (!cards || (left && Math.max(...left.slice(1)) < 5)) return false;
    const wild = known(cards, level, 1);
    return order
      .slice(0, 10)
      .some(
        (_, start) =>
          order
            .slice(start, start + 5)
            .filter((i) => (s === 1 && i === level) || !known(cards, i, s))
            .length <= wild,
      );
  };
  return (
    <div className="flushes">
      同花顺{" "}
      {!compact && (
        <Hint text="按三家余牌合计推算，红桃级牌可代用。亮色表示仍有可能，不代表某一家持有。花色不全时问号表示无法排除。" />
      )}
      {suits.map((s, j) => {
        const yes = possible(j);
        const unsure =
          !yes && uncertain && (!left || Math.max(...left.slice(1)) >= 5);
        const label =
          suitNames[j] +
          (!cards ? "待开局" : yes ? "可能" : unsure ? "待核对" : "已排除");
        return (
          <span
            key={s}
            title={label}
            aria-label={label}
            className={yes ? (j % 2 ? "possible red" : "possible") : ""}
          >
            {s}
            {unsure ? "?" : ""}
          </span>
        );
      })}
    </div>
  );
}

function Stock({
  adjust,
  adjustments,
  cards,
  level,
  played,
  preview = false,
  own = false,
  left,
}: {
  adjust?: Adjust;
  adjustments?: Adjustments;
  cards?: number[];
  level: number;
  played?: string[];
  preview?: boolean;
  own?: boolean;
  left?: number[];
}) {
  const pending =
    cards && ranks.some((_, i) => i >= 2 && unknown(cards, i) > 0);
  return (
    <div className="stock-blocks">
      <table
        aria-label={preview ? "剩余牌预览" : own ? "本家余牌" : "其余三家余牌"}
      >
        <thead>
          <tr>
            <th scope="col">{adjust ? "微调" : "牌"}</th>
            {ranks.map((r, i) => (
              <th
                key={r}
                scope="col"
                aria-label={r}
                className={i === level ? "focus-rank" : ""}
              >
                {adjust ? (
                  <button
                    className="adjust-rank"
                    aria-label={"微调" + r}
                    title={adjustTip}
                    data-adjusted={adjustments?.[i] ? true : undefined}
                    {...adjustEvents(adjust, i)}
                  >
                    {i < 2 ? r[0] : r}
                  </button>
                ) : i < 2 ? (
                  r[0]
                ) : (
                  r
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {["余", ...suits, ...(pending ? ["?"] : [])].map((s, j) => {
            const name = suitNames[j - 1] ?? (j === 5 ? "待确认花色" : "合计");
            return (
              <tr
                key={s}
                className={
                  j === 0
                    ? "stock-total"
                    : j === 2 || j === 4
                      ? "stock-red"
                      : ""
                }
              >
                <th scope="row" aria-label={name} title={name}>
                  {s}
                </th>
                {ranks.map((r, i) => {
                  const n =
                    !cards || (j > 0 && i < 2)
                      ? null
                      : j === 0
                        ? cards[i]
                        : j === 5
                          ? unknown(cards, i)
                          : known(cards, i, j - 1);
                  return (
                    <td
                      {...adjustEvents(n === null ? undefined : adjust, i, j)}
                      tabIndex={adjust && n !== null ? -1 : undefined}
                      data-editable={adjust && n !== null ? true : undefined}
                      key={r}
                      className={
                        (i === level ? "focus-rank " : "") +
                        (!n ? "none-left" : "")
                      }
                      title={
                        r +
                        " · " +
                        name +
                        " " +
                        (n ?? (!cards ? "待开局" : "不适用")) +
                        (adjust && n !== null ? " · " + adjustTip : "")
                      }
                    >
                      {n === null
                        ? !cards && j === 0
                          ? "–"
                          : i >= 2
                            ? "·"
                            : ""
                        : j === 0
                          ? n
                          : n || "·"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!own &&
        (played ? (
          <div className="flushes seat-faces">
            {played.map((faces, i) => (
              <div key={i}>
                <small>{seats[i + 1]}</small>
                <b title={faces}>
                  {faces
                    ? faces.split(" ").map((label, j) => (
                        <span
                          key={j}
                          className={
                            /^[♥♦]|^大王/.test(label) ? "stock-red" : ""
                          }
                        >
                          {label}{" "}
                        </span>
                      ))
                    : "–"}
                </b>
              </div>
            ))}
          </div>
        ) : (
          <Flushes cards={cards} level={level} left={left} />
        ))}
    </div>
  );
}
function NextRound({
  close,
  begin,
  live,
}: {
  close: () => void;
  begin: () => void;
  live: boolean;
}) {
  return (
    <Modal title="重置并开始下一局" close={close}>
      <p>
        清空本局手牌、出牌记录和微调，恢复 108 张。
        {live ? "保留牌桌，立即识别当前牌面。" : "接下来录入新手牌。"}
      </p>
      <button className="primary" onClick={begin}>
        确认并开始下一局
      </button>
    </Modal>
  );
}
function OwnCheck({ game: g, table }: { game: Game; table: Table }) {
  const [editing, setEditing] = useState<{
    hand: number[];
    revision: number;
  }>();
  const [own, setOwn] = useState(false);
  return (
    <>
      <button className="own-check" onClick={() => setOwn(true)}>
        本家余牌 · {g.left[0]}
      </button>
      {editing && (
        <HandEditor
          hand={editing.hand}
          target={sum(editing.hand)}
          fixed
          error={table.message}
          close={() => {
            setEditing(undefined);
            table.notify("");
          }}
          apply={async (cards) => {
            if (table.revision !== editing.revision) {
              table.notify("刚有新出牌，请重新核对手牌。");
              return false;
            }
            return table.send({ kind: "hand", cards });
          }}
        />
      )}
      {own && (
        <Modal title="本家余牌" close={() => setOwn(false)}>
          <Stock cards={g.hand} level={g.level} own />
          <p>{describe(g.hand) || "已出完"}</p>
          <div className="bar">
            <button onClick={() => setOwn(false)}>其余三家</button>
            <button
              className="primary"
              disabled={!g.left[0]}
              onClick={() => {
                setOwn(false);
                table.notify("");
                setEditing({ hand: g.hand, revision: table.revision });
              }}
            >
              核对手牌
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
function History({
  game: g,
  edit,
  seat,
}: {
  game: Game;
  edit: (entry: Entry) => void;
  seat: number;
}) {
  return (
    <>
      {!g.entries.length && <p>{g.live ? "等待出牌" : "暂无出牌"}</p>}
      {g.entries.length > 0 &&
        seat >= 0 &&
        !g.entries.some((e) => e.play.seat === seat) && <p>该座位暂无出牌。</p>}
      {g.entries
        .map((e, i) => ({ e, no: i + 1 }))
        .reverse()
        .filter(({ e }) => seat < 0 || e.play.seat === seat)

        .map(({ e, no }) => (
          <button
            disabled={!!g.waiting}
            className="history-line"
            key={e.id}
            onClick={() => edit(e)}
          >
            <span>#{no}</span>
            <b>{seats[e.play.seat]}</b>
            <strong>{describe(e.play.cards)}</strong>
            <small>{e.source}</small>
            <span>修正</span>
          </button>
        ))}
    </>
  );
}
export function Running({
  table,
  setup,
  nextRound,
  nextLive,
  floating = false,
}: {
  table: Table;
  setup?: () => void;
  nextRound?: () => void;
  nextLive?: boolean;
  floating?: boolean;
}) {
  const g = table.game!;
  const adjust = adjustmentFor(
    g.others,
    g.adjustments,
    (rank, offset) => void table.send({ kind: "adjust", rank, offset }),
  );
  const [draft, setDraft] = useState<{
    id?: number;
    play: Play;
    resolving: boolean;
    revision: number;
  }>();
  const [records, expand] = useState(false);
  const [seat, filterSeat] = useState(-1);
  const [reset, confirm] = useState(false);
  const [next, askNext] = useState(false);
  const [mode, layout] = useState(0);
  const [locked, lock] = useState(false);
  const [pinned, pin] = useState(true);
  const [settings, configure] = useState(false);
  useEffect(() => {
    if (!settings) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") configure(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [settings]);
  const [alpha, opacity] = useState(100);
  const { control, send, notify } = table;
  const last = g.entries.at(-1);
  function close() {
    if (floating && draft) control("size", mode);
    setDraft(undefined);
    confirm(false);
    notify("");
  }
  function edit(entry?: Entry, position = 1, review?: Play) {
    if (floating) control("size", 3);
    notify("");
    setDraft({
      id: entry?.id,
      resolving: !!review,
      play: review ?? entry?.play ?? { cards: blank(), seat: position },
      revision: table.revision,
    });
  }
  async function commit(play?: Play) {
    if (table.revision !== draft?.revision) {
      notify("刚有新出牌，请关闭后重新核对。");
      return;
    }
    if (
      await send(
        draft?.resolving && play
          ? { kind: "resolve", play }
          : { kind: "edit", id: draft?.id, play },
      )
    )
      close();
  }
  const status = g.auto_hold
    ? "待核对 · 仍在看牌桌"
    : g.paused
      ? "已暂停"
      : (g.waiting ??
        (g.live ? (g.limited ? "实时记牌 · 待核对" : "实时记牌") : "手动记牌"));
  const title = (
    <>
      <strong>
        {g.waiting ? "上局三家 " : "其余三家 "}
        {g.limited || g.paused ? "约 " : ""}
        {sum(g.others)} 张
      </strong>
      <span>打 {ranks[g.level]}</span>
      <span className={g.paused ? "caution" : g.live ? "live-dot" : ""}>
        {status}
      </span>
    </>
  );
  const review = g.review;
  const reviewButton = review && (
    <button
      className="primary"
      onClick={() => edit(undefined, review.seat, review)}
    >
      核对这手
    </button>
  );
  const buttons = (
    <>
      {floating && reviewButton}
      {!floating && g.auto_hold && (
        <button onClick={() => send({ kind: "pause" })}>停止采集</button>
      )}
      {(!review || floating) && (g.live || g.paused || records || floating) && (
        <button
          disabled={!g.waiting && g.left.filter((v) => v === 0).length >= 3}
          onClick={() => send({ kind: g.paused ? "resume" : "pause" })}
        >
          {review ? "跳过这手" : g.paused ? "继续记牌" : "暂停"}
        </button>
      )}
      <button
        disabled={!!g.waiting || !g.can_undo}
        onClick={() => send({ kind: "undo" })}
      >
        撤销
      </button>
      {floating && !review && !g.waiting && (
        <button className="primary" onClick={() => edit()}>
          补录
        </button>
      )}
      {floating && (
        <button disabled={!last || !!g.waiting} onClick={() => edit(last)}>
          修正
        </button>
      )}
      {!floating && <button onClick={() => control("open")}>悬浮窗</button>}
      <button onClick={() => confirm(true)}>结束本局</button>
      {nextRound && (
        <button
          className="primary next-round"
          disabled={table.pending}
          onClick={() => askNext(true)}
        >
          重置并开始下一局
        </button>
      )}
    </>
  );
  return (
    <div className={floating ? "floating mode" + mode : "desk"}>
      {floating ? (
        <>
          <div
            className="float-head"
            onMouseDown={(e) => {
              if (!locked && e.button === 0) control("drag");
            }}
          >
            {title}
            {mode !== 2 && (
              <Flushes compact cards={g.others} level={g.level} left={g.left} />
            )}
          </div>
          <Balance game={g} adjust={g.waiting ? undefined : adjust} />
          {g.warning && <small className="caution">{g.warning}</small>}
          {mode !== 0 && (
            <>
              <Seats game={g} />
              <small>
                {last
                  ? seats[last.play.seat] + "　" + describe(last.play.cards)
                  : "暂无出牌"}
              </small>
            </>
          )}
          <div className="float-tools">
            {buttons}
            <button onClick={() => configure(!settings)}>
              {settings ? "收起" : "更多"}
            </button>
          </div>
          {settings && (
            <div className="float-tools float-options">
              {["精简", "详细", "竖排"].map((s, i) => (
                <button
                  key={i}
                  aria-pressed={mode === i}
                  onClick={() => {
                    layout(i);
                    control("size", i);
                    configure(false);
                  }}
                >
                  {s}
                </button>
              ))}
              <button
                aria-pressed={pinned}
                onClick={() => {
                  pin(!pinned);
                  control("pin", Number(!pinned));
                }}
              >
                置顶
              </button>
              <button
                aria-pressed={locked}
                onClick={() => {
                  lock(!locked);
                  control("lock", Number(!locked));
                }}
              >
                锁定
              </button>
              <button
                onClick={() => {
                  configure(false);
                  control("pass", 1);
                }}
              >
                穿透
              </button>
              <label>
                透明度
                <input
                  type="range"
                  min="45"
                  max="100"
                  value={alpha}
                  onChange={(e) => {
                    opacity(+e.target.value);
                    control("opacity", +e.target.value);
                  }}
                />
              </label>
              <button onClick={() => control("main")}>主窗</button>
              <button onClick={() => control("hide")}>隐藏</button>
              <small>穿透后从托盘或主窗设置解除</small>
            </div>
          )}
        </>
      ) : (
        <section className="active-table">
          <div className="section-head live-controls">
            <div className="bar">{title}</div>
            <div className="bar">{buttons}</div>
          </div>
          {g.warning && (
            <div className="attention" role="alert">
              <div>
                {g.warning}
                {review && (
                  <strong className="review-cards">
                    {describe(review.cards)}
                  </strong>
                )}
              </div>
              {review && (
                <button onClick={() => send({ kind: "resume" })}>
                  跳过这手
                </button>
              )}
              {reviewButton}
              {g.capture_issue && <button onClick={setup}>重选画面</button>}
            </div>
          )}
          <Stock
            adjust={g.waiting ? undefined : adjust}
            adjustments={g.adjustments}
            cards={g.others}
            level={g.level}
            left={g.left}
          />
          {correctionNote(g.adjustments)}
          <div className="positions" aria-label="按座位补录">
            {seats.map((name, i) => (
              <button
                key={name}
                disabled={
                  !!g.waiting ||
                  !g.left[i] ||
                  table.pending ||
                  g.left.filter((v) => v === 0).length >= 3
                }
                aria-label={"补录" + name + "出牌"}
                title={"补录" + name + "出牌"}
                onClick={() =>
                  edit(undefined, i, review?.seat === i ? review : undefined)
                }
              >
                <span>{name}</span>
                <b>{g.left[i]}</b>
                <span aria-hidden="true">＋</span>
              </button>
            ))}
          </div>
          <div className="history-head">
            <h3>
              {records ? "本局出牌" : "最近出牌"} · {g.entries.length} 手
            </h3>
            {records && (
              <div className="bar">
                {["全部", ...seats].map((s, i) => (
                  <button
                    key={s}
                    aria-pressed={seat === i - 1}
                    onClick={() => filterSeat(i - 1)}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            <div className="bar">
              <OwnCheck game={g} table={table} />
              <button
                aria-expanded={records}
                onClick={() => {
                  expand(!records);
                  filterSeat(-1);
                }}
              >
                {records ? "收起记录" : "牌局记录"}
              </button>
            </div>
          </div>
          <div
            className="reading-list played-history"
            tabIndex={0}
            aria-label="出牌记录"
          >
            <History game={g} edit={edit} seat={seat} />
          </div>
        </section>
      )}
      {table.message && !draft && !reset && (
        <div role="alert">{table.message}</div>
      )}
      {draft && (
        <Modal
          title={
            draft.resolving ? "核对这手" : draft.id ? "修正出牌" : "补录出牌"
          }
          close={close}
        >
          <div className="bar">
            {seats.map((name, i) => (
              <button
                key={i}
                aria-pressed={draft.play.seat === i}
                onClick={() =>
                  setDraft({ ...draft, play: { ...draft.play, seat: i } })
                }
              >
                {name}
              </button>
            ))}
          </div>
          <p>实际牌面　{describe(draft.play.cards) || "请选择点数"}</p>
          <Cards
            value={draft.play.cards}
            change={(cards) =>
              setDraft({ ...draft, play: { ...draft.play, cards } })
            }
          />
          {table.message && <div role="alert">{table.message}</div>}
          <div className="section-head">
            {draft.id ? (
              <button onClick={() => commit()}>移除此手</button>
            ) : (
              <small>共 {sum(draft.play.cards)} 张</small>
            )}
            <button
              className="primary"
              disabled={!sum(draft.play.cards) || table.pending}
              onClick={() => commit(draft.play)}
            >
              {draft.resolving ? "记下并继续" : "记下"}
            </button>
          </div>
        </Modal>
      )}
      {next && nextRound && (
        <NextRound
          live={!!nextLive}
          close={() => askNext(false)}
          begin={() => {
            askNext(false);
            nextRound();
          }}
        />
      )}
      {reset && (
        <Modal title="结束本局" close={close}>
          <p>
            结束后停止记牌，清空本局手牌、出牌记录和微调，恢复 108
            张。保留已选窗口、配置和模板。
          </p>
          <button
            className="primary"
            onClick={async () => {
              if (await send({ kind: "reset" })) close();
            }}
          >
            确认结束
          </button>
        </Modal>
      )}
    </div>
  );
}
export function Counter() {
  const table = useTable();
  return table.game ? (
    <Running floating table={table} />
  ) : (
    <div className="floating">等待确认开局</div>
  );
}
export function Settings({
  advanced,
  table,
  children,
}: {
  advanced: () => void;
  table: Table;
  children: ReactNode;
}) {
  const [key, setKey] = useState(localStorage.getItem("pause-key") || "");
  return (
    <section className="desk">
      <div className="opening">
        <h1>设置</h1>
        <h3>
          悬浮窗{" "}
          <Hint text="拖动顶部移动悬浮窗。在「更多」中调整显示、透明度和穿透。" />
        </h3>
        <div className="bar">
          <button disabled={!table.game} onClick={() => table.control("open")}>
            显示悬浮窗
          </button>
          <button onClick={() => table.control("restore")}>解除穿透</button>
        </div>
        <h3>暂停并唤回主窗</h3>
        <div className="bar">
          {["", "P", "J", "K", "L"].map((letter) => (
            <button
              key={letter}
              aria-pressed={key === letter}
              onClick={async () => {
                try {
                  await invoke("shortcut", { letter });
                  setKey(letter);
                  localStorage.setItem("pause-key", letter);
                  table.notify("");
                } catch (e) {
                  table.notify(
                    typeof e === "string" && /[一-龥]/.test(e)
                      ? e
                      : "操作没成功，请稍后重试。",
                  );
                }
              }}
            >
              {letter ? "⌘ ⇧ " + letter : "关闭"}
            </button>
          ))}
        </div>
        <button
          className="advanced-link"
          aria-label="高级识别"
          onClick={advanced}
        >
          <strong>高级识别</strong>
          <small>牌桌区域与识别模板</small>
          <span aria-hidden="true">›</span>
        </button>
        {children}
        <h3>
          退出{" "}
          <Hint text="关闭主窗后仍可从托盘返回或暂停记牌。退出应用将结束本局。" />
        </h3>
        <button
          onClick={() => {
            if (!table.game || window.confirm("退出将丢失当前牌局，确认退出？"))
              table.control("quit");
          }}
        >
          退出牌镜
        </button>
      </div>
    </section>
  );
}
