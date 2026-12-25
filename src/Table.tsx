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
  left: number[];
  entries: Entry[];
  paused: boolean;
  warning: string;
  live: boolean;
  level: number;
  can_undo: boolean;
  limited: boolean;
};
type Snapshot = { game: Game | null; revision: number };
type Action =
  | {
      kind: "start";
      hand: number[];
      level: number;
      profile?: Profile;
      source?: string;
    }
  | { kind: "rebind"; source: string; profile: Profile }
  | { kind: "pause" | "resume" | "reset" | "undo" }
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
        await counter(action.kind === "start" ? "open" : "reset").catch((e) =>
          notify(String(e)),
        );
      return true;
    } catch (e) {
      notify(String(e));
      return false;
    } finally {
      busy(false);
    }
  }
  function control(op: string, value?: number) {
    notify("");
    return counter(op, value).catch((e) => notify(String(e)));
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
  title,
  close,
  children,
}: {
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
      className="entry-dialog"
      ref={ref}
      onCancel={close}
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
export function handFrom(hits: Hit[]) {
  const result = blank();
  for (const hit of hits) {
    if (hit.region !== 0) continue;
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
  level,
  change,
  remove,
  disabled,
}: {
  hand: number[];
  level: number;
  change: (v: number[]) => void;
  remove: boolean;
  disabled: boolean;
}) {
  const [cursor, move] = useState(0);
  function key(i: number, s: number) {
    const pos = (s < 0 ? 4 : s) * 13 + i - 2;
    const n = s < 0 ? unknown(hand, i) : known(hand, i, s);
    const label = (s < 0 ? "" : suits[s]) + ranks[i];
    const full = hand[i] >= (i < 2 ? 2 : 8) || (s >= 0 && n >= 2);
    function adjust(delta: number) {
      if (disabled || (delta > 0 ? full : !n)) return;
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
        aria-description={`已录入 ${n} 张`}
        title={`${s < 0 && i >= 2 ? "未知花色" : ""}${label} · ${n} 张`}
        aria-disabled={disabled || (remove ? !n : full)}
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
        <small>
          {remove ? "点亮起的牌减一张" : "点击加牌，右键或退格减牌"}
        </small>
        <strong>打 {ranks[level]}</strong>
      </div>
    </>
  );
}
export function Opening({
  table,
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
    ((builtin && !!hits?.length) ||
      !!profile?.templates.some((t) => t.scope !== "hand"));
  const scan = canScan && !manual;
  const [remove, minus] = useState(false);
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
  useEffect(() => verify(false), [hits]);
  const [replacement, requestReplacement] = useState<number[]>();
  function replace(v: number[]) {
    if (count && !replacement) return requestReplacement(v);
    requestReplacement(undefined);
    change(v);
    markApplied(v.some(Boolean) ? hits : undefined);
    minus(false);
  }
  const problem =
    scan && observed && !checked
      ? "请核对出牌区后继续"
      : invalid !== -1
        ? (invalid < 15
            ? ranks[invalid]
            : suits[Math.floor((invalid - 15) / 13)] +
              ranks[2 + ((invalid - 15) % 13)]) + " 超出牌数，请修正"
        : count < 27
          ? "还需录入 " + (27 - count) + " 张"
          : count > 27
            ? "请减少 " + (count - 27) + " 张"
            : "请确认进还贡已结束，桌面尚未出牌";
  return (
    <section className="desk setup-desk">
      <div className="setup-panel">
        <div className="setup-top">
          <h1>掼蛋开局</h1>
          {tools}
        </div>
        <div className="setup-content">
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
            <progress
              value={Math.min(count, 27)}
              max="27"
              aria-label="手牌录入进度"
            />
            <div className="spacer" />
            {hits && !applied && (
              <button
                disabled={busy || !hits.some((h) => h.region === 0)}
                onClick={() => replace(handFrom(hits))}
              >
                {count
                  ? "替换为识别结果 · " + sum(handFrom(hits)) + " 张"
                  : "带入手牌识别"}
              </button>
            )}
            <button
              aria-pressed={remove}
              disabled={busy}
              onClick={() => minus(!remove)}
            >
              {remove ? "退出减牌" : "减牌"}
            </button>
            <button disabled={busy || !count} onClick={() => replace(blank())}>
              清空
            </button>
          </div>
          <FaceGrid
            hand={hand}
            change={change}
            remove={remove}
            level={level}
            disabled={busy}
          />
          {count > 0 && (
            <div className="hand-review">
              <small>{applied && hits ? "当前手牌" : "已录入"}</small>
              <span>{describe(hand)}</span>
            </div>
          )}
          {hits && !hits.some((h) => h.region === 0) && (
            <p className="caution">
              未识别到手牌，请检查遮挡与识别区域，或手动录入。
            </p>
          )}
        </div>
        {source && !canScan && (
          <small className="setup-note">
            {builtin
              ? "未检测到牌面，请重新识别或手动记牌。"
              : "缺少出牌模板，可手动记牌或在游戏配置中标注。"}
          </small>
        )}
        {scan && (observed || incomplete || source.startsWith("m-")) && (
          <div className="setup-note caution">
            {source.startsWith("m-") && (
              <span>请将牌镜和悬浮窗移出采集区。</span>
            )}
            {builtin ? (
              <span>免标注识别可能漏牌，请核对点数与花色。</span>
            ) : (
              incomplete && <span>出牌模板不全，可能漏牌，请核对并补录。</span>
            )}
            {observed && (
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => verify(e.target.checked)}
                />
                出牌区有匹配，我已核对且尚未出牌
              </label>
            )}
          </div>
        )}
        <div className="setup-foot">
          {canScan && (
            <label>
              <input
                type="checkbox"
                checked={!manual}
                onChange={(e) => setManual(!e.target.checked)}
              />
              持续识别四家出牌
            </label>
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
              (scan && observed && !checked)
            }
            onClick={() =>
              table.send({
                kind: "start",
                level,
                hand,
                source: scan ? source : undefined,
                profile: scan ? profile : undefined,
              })
            }
          >
            {scan ? "确认并自动记牌" : "确认并手动记牌"}
          </button>
        </div>
      </div>
      {replacement && (
        <Modal
          title={sum(replacement) ? "替换手牌" : "清空手牌"}
          close={() => requestReplacement(undefined)}
        >
          <p>
            将清除已录入的 {count} 张手牌。
            {sum(replacement)
              ? "新手牌为 " + describe(replacement)
              : "级牌和游戏配置保留。"}
          </p>
          <button className="primary" onClick={() => replace(replacement)}>
            {sum(replacement) ? "确认替换" : "确认清空"}
          </button>
        </Modal>
      )}
    </section>
  );
}
function Balance({ game: g }: { game: Game }) {
  return (
    <div className="balance" aria-label="其余三家点数分布">
      {ranks.map((r, i) => (
        <div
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
                <span className={j % 2 ? "red-suit" : ""} key={s}>
                  {s}
                  {known(g.others, i, j) || "·"}
                </span>
              ))}
              <span title="花色待确认">?{unknown(g.others, i) || "·"}</span>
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
function Inventory({ game: g }: { game: Game }) {
  const [own, setOwn] = useState(false);
  const cards = own ? g.hand : g.others;
  return (
    <section className="inventory">
      <div className="section-head">
        <div className="bar">
          <button aria-pressed={!own} onClick={() => setOwn(false)}>
            其余三家
          </button>
          <button aria-pressed={own} onClick={() => setOwn(true)}>
            本家余牌 · {g.left[0]}
          </button>
        </div>
        <small>？花色待确认　· 无已确认张数</small>
      </div>
      <div className="stock-blocks">
        {[
          [0, 8],
          [8, 15],
        ].map(([start, end]) => (
          <table
            key={start}
            aria-label={
              (own ? "本家" : "其余三家") +
              "余牌 " +
              ranks[start] +
              " 至 " +
              ranks[end - 1]
            }
          >
            <thead>
              <tr>
                <th scope="col">牌面</th>
                {ranks.slice(start, end).map((r, i) => (
                  <th
                    key={r}
                    scope="col"
                    className={start + i === g.level ? "focus-rank" : ""}
                  >
                    {r}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {["合计", ...suits, "?"].map((s, j) => (
                <tr
                  key={s}
                  className={
                    j === 0
                      ? "stock-total"
                      : j === 2 || j === 4
                        ? "red-suit"
                        : ""
                  }
                >
                  <th
                    scope="row"
                    aria-label={
                      suitNames[j - 1] ?? (j === 5 ? "未知花色" : "合计")
                    }
                  >
                    {s}
                  </th>
                  {ranks.slice(start, end).map((r, k) => {
                    const i = start + k;
                    const n =
                      j === 0
                        ? cards[i]
                        : i < 2
                          ? null
                          : j === 5
                            ? unknown(cards, i)
                            : known(cards, i, j - 1);
                    return (
                      <td
                        key={r}
                        className={
                          (i === g.level ? "focus-rank " : "") +
                          (!n ? "none-left" : "")
                        }
                        title={
                          r +
                          " · " +
                          (suitNames[j - 1] ??
                            (j === 5 ? "未知花色" : "合计")) +
                          " " +
                          (n ?? "不适用")
                        }
                      >
                        {n === null ? "" : j === 0 ? n : n || "·"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </section>
  );
}
function History({
  game: g,
  edit,
  all,
  seat,
}: {
  game: Game;
  edit: (entry: Entry) => void;
  all: boolean;
  seat: number;
}) {
  return (
    <>
      {!g.entries.length && (
        <p>
          暂无出牌。{g.live ? "连续两帧稳定后记入。" : "点击补录添加第一手。"}
        </p>
      )}
      {g.entries.length > 0 &&
        seat >= 0 &&
        !g.entries.some((e) => e.play.seat === seat) && <p>该座位暂无出牌。</p>}
      {g.entries
        .map((e, i) => ({ e, no: i + 1 }))
        .reverse()
        .filter(({ e }) => seat < 0 || e.play.seat === seat)
        .slice(0, all ? undefined : 3)
        .map(({ e, no }) => (
          <button className="history-line" key={e.id} onClick={() => edit(e)}>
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
  floating = false,
}: {
  table: Table;
  setup?: () => void;
  floating?: boolean;
}) {
  const g = table.game!;
  const [draft, setDraft] = useState<{
    id?: number;
    play: Play;
    revision: number;
  }>();
  const [records, expand] = useState(false);
  const [seat, filterSeat] = useState(-1);
  const [reset, confirm] = useState(false);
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
  function edit(entry?: Entry, position = 1) {
    if (floating) control("size", 3);
    notify("");
    setDraft({
      id: entry?.id,
      play: entry?.play ?? { cards: blank(), seat: position },
      revision: table.revision,
    });
  }
  async function commit(play?: Play) {
    if (table.revision !== draft?.revision) {
      notify("牌局已变化，请取消并重新核对");
      return;
    }
    if (await send({ kind: "edit", id: draft?.id, play })) close();
  }
  const status = g.paused
    ? "已暂停 · 记录待核对"
    : g.live
      ? g.limited
        ? "自动识别 · 请核对"
        : "自动识别"
      : "手动记牌";
  const title = (
    <>
      <strong>
        其余三家 {g.limited || g.paused ? "约 " : ""}
        {sum(g.others)} 张
      </strong>
      <span>打 {ranks[g.level]}</span>
      <span className={g.paused ? "caution" : ""}>{status}</span>
    </>
  );
  const buttons = (
    <>
      <button
        disabled={g.left.filter((v) => v === 0).length >= 3}
        onClick={() => send({ kind: g.paused ? "resume" : "pause" })}
      >
        {g.paused ? "核对后继续" : "暂停"}
      </button>
      <button disabled={!g.can_undo} onClick={() => send({ kind: "undo" })}>
        撤销
      </button>
      <button className="primary" onClick={() => edit()}>
        补录
      </button>
      {floating && (
        <button disabled={!last} onClick={() => edit(last)}>
          修正
        </button>
      )}
      {!floating && <button onClick={() => control("open")}>悬浮窗</button>}
      <button onClick={() => confirm(true)}>重置</button>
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
          </div>
          <Balance game={g} />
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
              {g.warning}
              {g.live && <button onClick={setup}>检查来源</button>}
            </div>
          )}
          <div className="positions" aria-label="按座位补录">
            {seats.map((name, i) => (
              <button
                key={name}
                disabled={
                  !g.left[i] ||
                  table.pending ||
                  g.left.filter((v) => v === 0).length >= 3
                }
                aria-label={"补录" + name + "出牌"}
                title={"补录" + name + "出牌"}
                onClick={() => edit(undefined, i)}
              >
                <span>{name}</span>
                <b>{g.left[i]}</b>
                <span aria-hidden="true">＋</span>
              </button>
            ))}
          </div>
          <Inventory game={g} />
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
          <History game={g} edit={edit} all={records} seat={seat} />
        </section>
      )}
      {table.message && !draft && !reset && (
        <div role="alert">{table.message}</div>
      )}
      {draft && (
        <Modal title={draft.id ? "修正出牌" : "补录出牌"} close={close}>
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
              确认入账
            </button>
          </div>
        </Modal>
      )}
      {reset && (
        <Modal title="重置本局" close={close}>
          <p>
            将停止采集并清除当前手牌和全部出牌记录。保存的游戏配置不受影响。
          </p>
          <button
            className="primary"
            onClick={async () => {
              if (await send({ kind: "reset" })) close();
            }}
          >
            确认重置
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
  table,
  children,
}: {
  table: Table;
  children: ReactNode;
}) {
  const [key, setKey] = useState(localStorage.getItem("pause-key") || "");
  return (
    <section className="desk">
      <div className="opening">
        <h1>设置</h1>
        <h3>悬浮窗</h3>
        <p>拖动顶部移动窗口。在「更多」中调整显示方式、透明度和穿透。</p>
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
                  table.notify(String(e));
                }
              }}
            >
              {letter ? "⌘ ⇧ " + letter : "关闭"}
            </button>
          ))}
        </div>
        {children}
        <h3>退出</h3>
        <p>
          当前牌局只在内存中保留。关闭主窗后可从托盘返回或暂停采集，退出将结束本局。
        </p>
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
