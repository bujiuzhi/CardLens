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
const sum = (cards: number[]) => cards.reduce((a, b) => a + b, 0);
const blank = (): number[] => ranks.map(() => 0);
const describe = (cards: number[]) =>
  cards
    .map((n, i) => (n ? ranks[i] + (n > 1 ? "×" + n : "") : ""))
    .filter(Boolean)
    .join(" ");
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
    ref.current?.showModal();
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
  function add(i: number, n: number) {
    change(value.map((v, j) => (i === j ? v + n : v)));
  }
  return (
    <div className="keyboard">
      {ranks.map((rank, i) => (
        <div className={value[i] ? "chosen" : ""} key={rank}>
          <button
            aria-label={"添加" + rank}
            disabled={value[i] >= (i < 2 ? 2 : 8)}
            onClick={() => add(i, 1)}
          >
            {rank}
            <b>{value[i] || "＋"}</b>
          </button>
          <button
            aria-label={"减少" + rank}
            disabled={!value[i]}
            onClick={() => add(i, -1)}
          >
            −
          </button>
        </div>
      ))}
    </div>
  );
}
export function Opening({
  table,
  profile,
  source,
  hits,
  setup,
  hand,
  change,
  level,
  choose,
}: {
  table: Table;
  profile?: Profile;
  source?: string;
  hits?: Hit[];
  setup: () => void;
  hand: number[];
  change: (c: number[]) => void;
  level: number;
  choose: (v: number) => void;
}) {
  const canScan = !!source && !!profile?.templates.length;
  const [manual, setManual] = useState(false);
  const scan = canScan && !manual;
  const count = sum(hand);
  const invalid = hand.findIndex((v, i) => v > (i < 2 ? 2 : 8));
  function fromFrame() {
    const result = blank();
    for (const hit of hits ?? [])
      if (hit.region === 0) result[ranks.indexOf(hit.label)]++;
    change(result);
  }
  return (
    <section className="desk">
      <div className="opening">
        <div className="section-head">
          <h1>确认开局</h1>
          <button onClick={setup}>{profile ? "返回校准" : "配置牌桌"}</button>
        </div>
        <p>
          {canScan
            ? "已绑定采集来源，请确认当前牌桌与预览一致。"
            : "可手动记牌，自动记牌需先绑定窗口或屏幕并标注模板。"}
        </p>
        <h3>本局级牌</h3>
        <div className="levels">
          {ranks.slice(2).map((rank, i) => (
            <button
              key={rank}
              aria-pressed={level === i + 2}
              onClick={() => choose(i + 2)}
            >
              {rank}
            </button>
          ))}
        </div>
        <div className="section-head">
          <h3>本家手牌　{count} / 27</h3>
          <div className="bar">
            {hits && <button onClick={fromFrame}>带入手牌识别</button>}
            <button onClick={() => change(blank())}>清空</button>
          </div>
        </div>
        <p>进还贡结束后，按实际点数录入。点击点数加牌，点击减号移除。</p>
        <Cards value={hand} change={change} />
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
        {scan && source.startsWith("m-") && (
          <p>固定屏幕取样时，请把牌镜和悬浮窗移出牌桌区域。</p>
        )}
        {scan && new Set(profile?.templates.map((t) => t.label)).size < 15 && (
          <p className="caution">
            模板未覆盖全部点数，可能漏牌，请随时核对并补录。
          </p>
        )}
        <div className="section-head">
          <small>
            {invalid !== -1
              ? ranks[invalid] + " 超出牌数，请修正"
              : count === 27
                ? "请确认桌面尚未出牌"
                : count < 27
                  ? "还需录入 " + (27 - count) + " 张"
                  : "请减少 " + (count - 27) + " 张"}
          </small>
          <button
            className="primary"
            disabled={count !== 27 || table.pending || invalid !== -1}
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
function History({
  game: g,
  edit,
}: {
  game: Game;
  edit: (entry: Entry) => void;
}) {
  return (
    <>
      {!g.entries.length && (
        <p>
          暂无出牌。{g.live ? "连续两帧稳定后记入。" : "点击补录添加第一手。"}
        </p>
      )}
      {g.entries
        .slice()
        .reverse()
        .map((e, i) => (
          <button className="history-line" key={e.id} onClick={() => edit(e)}>
            <span>#{g.entries.length - i}</span>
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
  records = false,
  floating = false,
}: {
  table: Table;
  records?: boolean;
  floating?: boolean;
}) {
  const g = table.game!;
  const [draft, setDraft] = useState<{
    id?: number;
    play: Play;
    revision: number;
  }>();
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
  function edit(entry?: Entry) {
    if (floating) control("size", 3);
    notify("");
    setDraft({
      id: entry?.id,
      play: entry?.play ?? { cards: blank(), seat: 1 },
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
        ? "模板不全 · 仅供核对"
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
      <button onClick={() => edit()}>补录</button>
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
          {g.warning && <p className="caution">{g.warning}</p>}
          {!records && (
            <>
              <Balance game={g} />
              <Seats game={g} />
              <p>本家余牌　{describe(g.hand) || "已出完"}</p>
            </>
          )}
          <h3>
            {records ? "本局记录" : "最近出牌"} · {g.entries.length} 手
          </h3>
          <History game={g} edit={edit} />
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
export function Settings({ table }: { table: Table }) {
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
        <h3>本机数据与退出</h3>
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
