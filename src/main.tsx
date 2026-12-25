import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Selection, full, style, type Rect } from "./Selection";
import {
  crop,
  layout,
  names,
  read,
  recognize,
  snapshot,
  type Frame,
  type Hit,
  type Template,
} from "./frame";
import { Updates } from "./Updates";
import "./style.css";
import {
  Counter,
  Opening,
  Running,
  Settings,
  useTable,
  ranks,
  type Profile,
} from "./Table";

type Source = { name: string; key: string };
type Edit = "table" | "corner" | number;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function App() {
  const table = useTable();
  const [page, go] = useState(0);
  const [opening, prepareHand] = useState(false);
  const [hand, changeHand] = useState(ranks.map(() => 0));
  const [level, choose] = useState(2);
  const [namesSaved, setNames] = useState<string[]>([]);
  const [preset, setPreset] = useState<Profile>();
  const [profileName, rename] = useState("");
  const [saved, feedback] = useState("");
  useEffect(() => {
    const letter = localStorage.getItem("pause-key");
    if (letter && isTauri())
      invoke("shortcut", { letter }).catch((e) => {
        localStorage.removeItem("pause-key");
        warn(String(e));
      });
  }, []);
  useEffect(() => {
    if (!table.game && table.revision > 0) {
      go(0);
      prepareHand(false);
      changeHand(ranks.map(() => 0));
      show({});
    }
  }, [table.game, table.revision]);

  const [sources, list] = useState<Source[]>([]),
    [source, bind] = useState<Source>();
  const [frames, setFrames] = useState<Frame[]>([]),
    [index, seek] = useState(0);
  const [regions, calibrate] = useState(layout),
    [templates, save] = useState<Template[]>([]);
  const [edit, setEdit] = useState<Edit>(),
    [draft, change] = useState(full),
    [label, mark] = useState("A");
  const [results, show] = useState<Record<number, Hit[]>>({}),
    [error, warn] = useState("");
  const [busy, work] = useState(""),
    [zoom, magnify] = useState(1);
  const file = useRef<HTMLInputElement>(null),
    stop = useRef(false);
  const binding = useRef<{ rect: Rect; size: number[] } | undefined>(undefined);
  const [reuse, setReuse] = useState(false);
  const [pending, stage] = useState<{ frames: Frame[]; source?: Source }>();
  const frame = pending?.frames[0] ?? frames[index],
    hits = results[index];
  const editing = edit !== undefined;
  const locked = !!busy || editing;
  const profile = binding.current
    ? { ...binding.current, regions, templates, name: profileName.trim() }
    : undefined;
  function navigate(i: number) {
    warn("");
    table.notify("");
    go(i);
    if (i === 0) prepareHand(true);
  }
  async function run(name: string, fn: () => Promise<void>) {
    if (busy) return;
    stop.current = false;
    work(name);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(String(e));
    } finally {
      work("");
    }
  }
  function begin(mode: Edit, rect: Rect) {
    warn("");
    feedback("");
    change(rect);
    setEdit(mode);
  }
  function cancel() {
    stage(undefined);
    setEdit(undefined);
    warn("");
  }
  function prepare(images: Frame[], s?: Source) {
    go(1);
    setPreset(undefined);
    feedback("");
    setNames([]);
    if (isTauri())
      invoke<string[]>("profiles")
        .then(setNames)
        .catch((e) => warn(String(e)));
    list([]);
    stage({ frames: images, source: s });
    setReuse(false);
    begin("table", full);
    magnify(1);
  }
  function confirm() {
    if (edit === undefined) return;
    run("正在应用", async () => {
      const w = Math.round(frame.width * draft.w),
        h = Math.round(frame.height * draft.h);
      if (w < 5 || h < 7) throw Error("选区过小，请重新框选");
      if (edit === "table" && pending) {
        if (w < 120 || h < 90) throw Error("请框选完整牌桌");
        const items = [];
        for (const f of pending.frames) items.push(await crop(f, draft));
        binding.current = { rect: draft, size: [frame.width, frame.height] };
        setFrames(items);
        seek(0);
        bind(pending.source);
        changeHand(ranks.map(() => 0));
        if (preset) {
          calibrate(preset.regions);
          save(preset.templates);
          rename(preset.name);
          setPreset(undefined);
        } else if (!reuse) {
          rename("");
          calibrate(layout);
          save([]);
        }
      } else if (edit === "corner") {
        const corner = await crop(frame, draft);
        if (
          corner.width > 160 ||
          corner.height > 160 ||
          corner.width < 5 ||
          corner.height < 7
        )
          throw Error("请只截取点数，宽 5–160、高 7–160 像素");
        await recognize(
          corner.url,
          names.map(() => full),
          [{ url: corner.url, label }],
        );
        save([...templates, { label, url: corner.url }]);
      } else if (typeof edit === "number") {
        calibrate(regions.map((r, i) => (i === edit ? draft : r)));
      }
      show({});
      cancel();
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]") && !sources.length) return;
      if (busy) {
        if (e.key === "Escape") stop.current = true;
        return;
      }
      if (e.key === "Escape") {
        cancel();
        list([]);
      }
      if (
        e.key === "Enter" &&
        editing &&
        !(e.target instanceof HTMLButtonElement)
      )
        confirm();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function collect() {
    const config = binding.current;
    if (!source || !config) return;
    run("采集中", async () => {
      // 逐帧等待采集完成，避免慢设备积压截图请求。
      const next: Frame[] = [];
      const limit = Math.min(
        20,
        Math.floor(80000000 / (frame.width * frame.height)),
      );
      for (let i = 0; i < limit && !stop.current; i++) {
        const start = performance.now();
        const item = await snapshot(source.key, config.rect, config.size);
        if (stop.current) break;
        next.push(item);
        setFrames([...next]);
        seek(i);
        show({});
        await wait(Math.max(0, 200 - performance.now() + start));
      }
    });
  }
  function test(all: boolean) {
    run(all ? "回放中" : "识别中", async () => {
      if (all) show({});
      for (
        let i = all ? 0 : index;
        i < (all ? frames.length : index + 1) && !stop.current;
        i++
      ) {
        seek(i);
        if (templates.length) {
          const found = await recognize(frames[i].url, regions, templates);
          if (stop.current) break;
          show((prev) => ({ ...prev, [i]: found }));
        }
        if (all) await wait(350);
      }
    });
  }
  const actions = (
    <>
      <button
        className="primary"
        disabled={locked}
        onClick={() =>
          run("查找窗口", async () => {
            if (!isTauri())
              throw Error("窗口采集需要桌面应用，请运行 npm run tauri dev");
            const items = await invoke<Source[]>("sources");
            if (!items.length) throw Error("没有可用窗口，请检查权限");
            list(items);
          })
        }
      >
        选择窗口或屏幕
      </button>
      <button disabled={locked} onClick={() => file.current?.click()}>
        导入截图
      </button>
    </>
  );
  return (
    <main>
      <header>
        <img src="/mark.svg" width="32" alt="" />
        <strong>牌镜</strong>
        <nav>
          {["开始记牌", "游戏配置", "牌局记录", "设置"].map((name, i) => (
            <button
              key={i}
              disabled={locked}
              aria-pressed={page === i}
              onClick={() => navigate(i)}
            >
              {name}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <Updates />
      </header>
      <input
        type="file"
        hidden
        multiple
        accept="image/png,image/jpeg"
        ref={file}
        onChange={(e) => {
          const files = e.target.files;
          if (files?.length)
            run("正在导入", async () => {
              try {
                prepare(await read(files));
              } finally {
                file.current!.value = "";
              }
            });
        }}
      />
      {error && <div role="alert">{error}</div>}
      {sources.length > 0 && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => list([])}
          aria-label="选择来源"
        >
          <h3>
            选择来源 <button onClick={() => list([])}>取消</button>
          </h3>
          <p>
            请在当前桌面展开目标窗口。固定屏幕区域请保持单屏，移动后重新框选。
          </p>
          {sources.map((s) => (
            <button
              className="row"
              key={s.key}
              disabled={!!busy}
              onClick={() =>
                run("正在捕获", async () => {
                  list([]);
                  prepare([await snapshot(s.key)], s);
                })
              }
            >
              {s.name}
            </button>
          ))}
        </dialog>
      )}
      {table.message && (!table.game || page === 1 || page === 3) && (
        <div role="alert">{table.message}</div>
      )}
      {page === 3 ? (
        <Settings table={table} />
      ) : page === 2 && !table.game ? (
        <section className="empty">
          <h1>暂无牌局记录</h1>
          <p>仅保留本局出牌，重置或退出后清空。</p>
          <button onClick={() => navigate(0)}>开始记牌</button>
        </section>
      ) : page !== 1 && table.game ? (
        <Running table={table} records={page === 2} />
      ) : page === 0 && (opening || frame) ? (
        <Opening
          table={table}
          source={source?.key}
          profile={profile}
          hits={hits}
          hand={hand}
          change={changeHand}
          level={level}
          choose={choose}
          setup={() => navigate(1)}
        />
      ) : !frame ? (
        <section className="empty">
          <div className="cards" aria-hidden="true">
            <b>
              10
              <br />♠
            </b>
            <b>
              A<br />♦
            </b>
            <b>
              K<br />♣
            </b>
          </div>
          <h1>选择掼蛋牌桌</h1>
          <p>捕获一个窗口，或按文件名顺序回放连续截图。</p>
          <div className="bar">{actions}</div>
          {page === 0 ? (
            <button onClick={() => prepareHand(true)}>手动开局</button>
          ) : (
            <small>{busy || "选择来源后，可套用本机保存的布局与模板"}</small>
          )}
        </section>
      ) : (
        <div className="workspace">
          <section className="left">
            {!editing && (
              <div className="bar source-actions">
                {actions}
                <div className="spacer" />
                <button disabled={locked} onClick={() => navigate(0)}>
                  {table.game ? "返回本局" : "核对开局 →"}
                </button>
              </div>
            )}
            <div className="bar">
              <strong>
                {pending ? "框选牌桌" : source ? "窗口预览" : "截图序列"}
              </strong>
              <span>
                {frame.width} × {frame.height}
              </span>
              <div className="spacer" />
              {[1, 2, 4].map((n) => (
                <button
                  key={n}
                  aria-pressed={zoom === n}
                  onClick={() => magnify(n)}
                >
                  {n}×
                </button>
              ))}
            </div>
            <div className="viewport">
              <div className="stage" style={{ width: zoom * 100 + "%" }}>
                <img src={frame.url} alt="牌桌预览" draggable={false} />
                {!editing &&
                  regions.map((r, i) => (
                    <button
                      key={i}
                      className="region"
                      disabled={locked}
                      style={style(r)}
                      onClick={() => begin(i, r)}
                    >
                      <span>{names[i]}</span>
                    </button>
                  ))}
                {!editing &&
                  hits?.map((hit, i) => (
                    <div
                      className="hit"
                      key={i}
                      style={style(hit.rect)}
                      title={hit.label + " · 匹配分 " + hit.score}
                    >
                      {hit.label}
                    </div>
                  ))}
                {editing && (
                  <Selection
                    rect={draft}
                    change={change}
                    width={frame.width}
                    height={frame.height}
                  />
                )}
              </div>
            </div>
            <div className="bar">
              {busy ? (
                <>
                  <span>{busy}</span>
                  {["采集中", "回放中"].includes(busy) && (
                    <button onClick={() => (stop.current = true)}>停止</button>
                  )}
                </>
              ) : editing ? (
                <small>
                  拖动选框或边缘 · 方向键微调 · Enter 确认 · Esc 取消
                </small>
              ) : (
                <>
                  {source && <button onClick={collect}>连续采集</button>}
                  <button
                    disabled={frames.length < 2}
                    onClick={() => test(true)}
                  >
                    回放
                  </button>
                  <input
                    aria-label="帧序号"
                    type="range"
                    min={0}
                    max={frames.length - 1}
                    value={index}
                    onChange={(e) => seek(+e.target.value)}
                  />
                  <span>
                    {index + 1} / {frames.length}
                  </span>
                </>
              )}
            </div>
          </section>
          <aside>
            {editing ? (
              <>
                <h3>
                  {edit === "table"
                    ? "框选游戏区域"
                    : edit === "corner"
                      ? "标注牌角"
                      : names[edit]}
                </h3>
                <p>
                  {edit === "table"
                    ? "保留完整牌桌，排除无关内容。确认后替换当前序列，默认重置区域与模板。"
                    : edit === "corner"
                      ? "放大画面后，紧贴点数框选，避开花色和相邻牌。"
                      : "请框住该位置可能出现的所有牌面。"}
                </p>
                {edit === "table" && namesSaved.length > 0 && (
                  <div className="presets">
                    <h3>套用配置</h3>
                    {namesSaved.map((name) => (
                      <button
                        className="row"
                        key={name}
                        aria-pressed={preset?.name === name}
                        onClick={() =>
                          run("加载配置", async () => {
                            const loaded = await invoke<Profile>(
                              "load_profile",
                              { name },
                            );
                            if (
                              loaded.size[0] !== frame.width ||
                              loaded.size[1] !== frame.height
                            )
                              throw Error(
                                "来源尺寸不同，请恢复原窗口大小与缩放后重试",
                              );
                            setReuse(false);
                            setPreset(loaded);
                            change(loaded.rect);
                          })
                        }
                      >
                        {name}
                      </button>
                    ))}
                    {preset && (
                      <button
                        onClick={() => {
                          setPreset(undefined);
                          change(full);
                        }}
                      >
                        取消套用
                      </button>
                    )}
                  </div>
                )}
                {edit === "table" && !preset && frames.length > 0 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={reuse}
                      onChange={(e) => setReuse(e.target.checked)}
                    />
                    沿用区域与模板（相同布局）
                  </label>
                )}
                {edit === "corner" && draft.w > 0 && draft.h > 0 && (
                  <div className="sample">
                    <svg
                      width="100%"
                      height="76"
                      viewBox={[
                        draft.x * frame.width,
                        draft.y * frame.height,
                        draft.w * frame.width,
                        draft.h * frame.height,
                      ].join(" ")}
                    >
                      <defs>
                        <clipPath id="crop">
                          <rect
                            x={draft.x * frame.width}
                            y={draft.y * frame.height}
                            width={draft.w * frame.width}
                            height={draft.h * frame.height}
                          />
                        </clipPath>
                      </defs>
                      <image
                        clipPath="url(#crop)"
                        href={frame.url}
                        width={frame.width}
                        height={frame.height}
                      />
                    </svg>
                  </div>
                )}
                {edit === "corner" && (
                  <div className="ranks">
                    {ranks.map((r) => (
                      <button
                        key={r}
                        aria-pressed={label === r}
                        onClick={() => mark(r)}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                )}
                <p>
                  选区 {Math.round(frame.width * draft.w)} ×{" "}
                  {Math.round(frame.height * draft.h)} px
                </p>
                <div className="bar">
                  <button
                    className="primary"
                    disabled={!!busy}
                    onClick={confirm}
                  >
                    确认
                  </button>
                  <button disabled={!!busy} onClick={cancel}>
                    取消
                  </button>
                </div>
              </>
            ) : (
              <>
                {table.game &&
                  (table.game.paused &&
                  source &&
                  profile &&
                  templates.length ? (
                    <button
                      className="wide primary"
                      disabled={locked || table.pending}
                      onClick={async () => {
                        if (
                          await table.send({
                            kind: "rebind",
                            source: source.key,
                            profile,
                          })
                        )
                          navigate(0);
                      }}
                    >
                      应用到暂停的牌局
                    </button>
                  ) : (
                    <p>本局配置保持不变。暂停后可切换到已标注的窗口或屏幕。</p>
                  ))}
                <h3>识别区域</h3>
                {regions.map((r, i) => (
                  <button
                    className="row"
                    key={i}
                    disabled={locked}
                    onClick={() => begin(i, r)}
                  >
                    {names[i]}{" "}
                    <span>
                      {hits
                        ? hits
                            .filter((h) => h.region === i)
                            .map((h) => h.label)
                            .join(" ") || "未匹配"
                        : "校准 ↗"}
                    </span>
                  </button>
                ))}
                <h3>
                  牌角模板 <small>{templates.length} / 60</small>
                </h3>
                <div className="chips">
                  {templates.map((t, i) => (
                    <button
                      key={i}
                      disabled={locked}
                      title={"移除 " + t.label}
                      onClick={() => {
                        save(templates.filter((_, j) => i !== j));
                        show({});
                      }}
                    >
                      <img src={t.url} alt="" />
                      {t.label} ×
                    </button>
                  ))}
                </div>
                <button
                  className="wide"
                  disabled={locked || templates.length >= 60}
                  onClick={() => begin("corner", { x: 0, y: 0, w: 0, h: 0 })}
                >
                  ＋ 标注牌角
                </button>
                <button
                  className="wide primary"
                  disabled={locked || !templates.length}
                  onClick={() => test(false)}
                >
                  测试识别
                </button>
                <small>
                  {hits
                    ? "匹配 " + hits.length + " 张 · 悬停查看匹配分"
                    : "仅匹配已标注的点数与样式"}
                </small>
                <form
                  className="save-profile"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run("保存配置", async () => {
                      await invoke("save_profile", { profile });
                      feedback("已保存 " + profileName.trim());
                      rename("");
                    });
                  }}
                >
                  <h3>保存游戏配置</h3>
                  <input
                    aria-label="配置名称"
                    maxLength={40}
                    placeholder="输入新配置名"
                    value={profileName}
                    onChange={(e) => {
                      rename(e.target.value);
                      feedback("");
                    }}
                  />
                  <button
                    className="wide"
                    disabled={locked || !profileName.trim()}
                  >
                    另存布局和模板
                  </button>
                  <small role="status">
                    {saved || "仅保存区域与已标注的牌角"}
                  </small>
                </form>
              </>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  location.search.includes("counter") ? <Counter /> : <App />,
);
