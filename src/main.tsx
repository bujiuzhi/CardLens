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
  handFrom,
  Running,
  Settings,
  useTable,
  ranks,
  SuitPicker,
  type Profile,
} from "./Table";

type Source = { name: string; key: string };
type Edit = "table" | "corner" | number;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function App() {
  const table = useTable();
  const [page, go] = useState(0);
  const [manual, setManual] = useState(false);
  const [quick, setQuick] = useState("");
  const [appliedHits, markApplied] = useState<Hit[]>();
  const [activeName, setActiveName] = useState("");
  const [sourceSearch, filter] = useState("");
  const [returnTo, setReturnTo] = useState(0);
  useEffect(() => {
    if (isTauri())
      invoke<string[]>("profiles")
        .then(setNames)
        .catch(() => warn("无法加载本机配置，请检查应用数据目录"));
  }, []);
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
      setManual(true);
      markApplied(undefined);
      choose(2);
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
    [rank, mark] = useState("A");
  const [scope, setScope] = useState<NonNullable<Template["scope"]>>("any");
  const [suit, pickSuit] = useState("");
  const label = (ranks.indexOf(rank) >= 2 ? suit : "") + rank;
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
  function cancel(applied = false) {
    if (pending && !applied) go(returnTo);
    stage(undefined);
    setEdit(undefined);
    warn("");
  }
  function prepare(images: Frame[], s?: Source) {
    setReturnTo(page);
    go(1);
    setPreset(undefined);
    feedback("");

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
        // 校准和重新选来源不清除开局草稿。需要替换时由用户确认。
        setActiveName(preset?.name ?? (reuse ? activeName : ""));
        setManual(false);
        setReturnTo(1);
        if (preset) {
          calibrate(preset.regions);
          save(preset.templates);
          rename("");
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
          throw Error("请截取完整牌角，宽 5–160、高 7–160 像素");
        await recognize(
          corner.url,
          names.map(() => full),
          [{ url: corner.url, label }],
        );
        save([...templates, { label, url: corner.url, scope }]);
      } else if (typeof edit === "number") {
        calibrate(regions.map((r, i) => (i === edit ? draft : r)));
      }
      show({});
      if (edit !== "table") setActiveName("");
      cancel(true);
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
  // 只在用户选定来源后取图。先完成尺寸检查和识别，再一次性切换绑定，失败保留旧草稿。
  function findSource(name = "") {
    run("查找窗口", async () => {
      if (!isTauri()) throw Error("请在牌镜桌面应用中选择窗口");
      const items = await invoke<Source[]>("sources");
      if (!items.length) throw Error("没有可用窗口，请检查屏幕录制权限");
      filter("");
      setQuick(name);
      list(items);
    });
  }
  async function scanOpening(target: Source, config: Profile) {
    const picture = await snapshot(target.key, config.rect, config.size);
    const found = config.templates.length
      ? await recognize(picture.url, config.regions, config.templates)
      : [];
    const next = handFrom(found);
    binding.current = { rect: config.rect, size: config.size };
    bind(target);
    calibrate(config.regions);
    save(config.templates);
    setActiveName(config.name);
    rename("");
    feedback("");
    setFrames([picture]);
    seek(0);
    show({ 0: found });
    magnify(1);
    if (table.game) {
      go(1);
      return;
    }
    // 重新识别只更新候选结果，已有手牌由用户决定是否替换。
    if (!hand.some(Boolean) && next.some(Boolean)) {
      changeHand(next);
      markApplied(found);
    }
    setManual(false);
    go(0);
  }
  function selectSource(s: Source) {
    run("正在捕获", async () => {
      list([]);
      if (quick) {
        const config = await invoke<Profile>("load_profile", { name: quick });
        await scanOpening(s, config);
      } else prepare([await snapshot(s.key)], s);
    });
  }
  const actions = (
    <>
      <button
        className="primary"
        disabled={locked}
        onClick={() => findSource()}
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
        <nav aria-label="主导航">
          {[table.game ? "本局" : "开局", "游戏配置", "设置"].map((name, i) => (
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
        <Updates
          inGame={!!table.game}
          working={locked || table.pending || !!pending}
          draft={hand.some(Boolean) || !!frame}
        />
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
      {error && (
        <div role="alert">
          {error} <button onClick={() => warn("")}>关闭提示</button>
        </div>
      )}
      {busy && (!frame || page !== 1) && (
        <div className="working" role="status">
          {busy}…
        </div>
      )}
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
          {quick && (
            <p>
              使用 {quick} 读取当前画面。
              {table.game ? "应用后需核对并继续。" : "确认开局后才会持续采集。"}
            </p>
          )}
          <input
            autoFocus
            type="search"
            aria-label="搜索来源"
            placeholder="搜索窗口或屏幕"
            value={sourceSearch}
            onChange={(e) => filter(e.target.value)}
          />
          {!sources.some((s) =>
            s.name.toLowerCase().includes(sourceSearch.trim().toLowerCase()),
          ) && <p>找不到匹配的窗口，请展开窗口后重新选择。</p>}
          {sources
            .filter((s) =>
              s.name.toLowerCase().includes(sourceSearch.trim().toLowerCase()),
            )
            .map((s) => (
              <button
                className="row"
                key={s.key}
                disabled={!!busy}
                onClick={() => selectSource(s)}
              >
                {s.name}
              </button>
            ))}
        </dialog>
      )}
      {table.message && (!table.game || page === 1 || page === 2) && (
        <div role="alert">{table.message}</div>
      )}
      {page === 2 ? (
        <Settings table={table} />
      ) : page === 0 && table.game ? (
        <Running table={table} setup={() => navigate(1)} />
      ) : page === 0 ? (
        <Opening
          table={table}
          source={source?.key}
          profile={profile}
          hits={hits}
          applied={appliedHits === hits}
          markApplied={markApplied}
          hand={hand}
          change={changeHand}
          level={level}
          choose={choose}
          manual={manual}
          setManual={setManual}
          busy={locked}
          tools={
            <div className="setup-tools">
              {source && profile ? (
                <>
                  <small title={source.name}>已连接 · {source.name}</small>
                  <button
                    disabled={locked}
                    onClick={() =>
                      run("更新手牌", () =>
                        scanOpening(source, { ...profile, name: activeName }),
                      )
                    }
                  >
                    重新识别
                  </button>
                </>
              ) : namesSaved.length ? (
                <button
                  className="quick-start"
                  title={"使用 " + namesSaved[0]}
                  disabled={locked}
                  onClick={() => findSource(namesSaved[0])}
                >
                  用配置识别 · {namesSaved[0]}
                </button>
              ) : (
                <button disabled={locked} onClick={() => findSource()}>
                  选择窗口或屏幕
                </button>
              )}
              {frame ? (
                <button disabled={locked} onClick={() => navigate(1)}>
                  查看牌桌
                </button>
              ) : (
                <button disabled={locked} onClick={() => file.current?.click()}>
                  导入截图
                </button>
              )}
            </div>
          }
        />
      ) : !frame ? (
        <section className="desk">
          <div className="source-hub">
            <h1>连接牌桌</h1>
            <p>选择窗口持续识别，或导入截图校准和回放。画面仅在本机处理。</p>
            <div className="bar">{actions}</div>
            <h3>本机配置</h3>
            {!namesSaved.length && (
              <p>确认牌桌区域和模板后可保存配置，下次直接选择窗口。</p>
            )}
            {namesSaved.map((name) => (
              <button
                className="row"
                key={name}
                disabled={locked}
                onClick={() => findSource(name)}
              >
                {name}
                <span>选择来源</span>
              </button>
            ))}
          </div>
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
            <div className="bar preview-title">
              <strong>
                {pending ? "框选牌桌" : source ? "窗口快照" : "截图序列"}
              </strong>
              <span>
                {frame.width} × {frame.height}
              </span>
              <div className="spacer" />
              {source && !editing && (
                <button
                  disabled={locked}
                  onClick={() =>
                    run("刷新快照", async () => {
                      const config = binding.current;
                      if (!config) return;
                      const fresh = await snapshot(
                        source.key,
                        config.rect,
                        config.size,
                      );
                      const found = templates.length
                        ? await recognize(fresh.url, regions, templates)
                        : undefined;
                      setFrames([fresh]);
                      seek(0);
                      show(found ? { 0: found } : {});
                    })
                  }
                >
                  刷新快照
                </button>
              )}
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
            <div className="bar transport">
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
                  {frames.length > 1 && (
                    <>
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
                  <div className="spacer" />
                  <button
                    className="primary"
                    disabled={locked || !templates.length}
                    onClick={() => test(false)}
                  >
                    测试识别
                  </button>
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
                      ? "放大画面后，框住点数和右侧或下方的花色。只框点数时选「未知」。"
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
                  <>
                    <div className="bar" aria-label="模板适用范围">
                      {(["any", "hand", "play"] as const).map((v, i) => (
                        <button
                          key={v}
                          aria-pressed={scope === v}
                          onClick={() => setScope(v)}
                        >
                          {["通用", "手牌", "出牌"][i]}
                        </button>
                      ))}
                    </div>
                    <SuitPicker value={suit} change={pickSuit} />
                    <div className="ranks">
                      {ranks.map((r) => (
                        <button
                          key={r}
                          aria-pressed={rank === r}
                          onClick={() => {
                            mark(r);
                            if (ranks.indexOf(r) < 2) pickSuit("");
                          }}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <p>
                  选区 {Math.round(frame.width * draft.w)} ×{" "}
                  {Math.round(frame.height * draft.h)} px
                </p>
                <div className="bar edit-footer">
                  <button
                    className="primary"
                    disabled={!!busy}
                    onClick={confirm}
                  >
                    确认
                  </button>
                  <button disabled={!!busy} onClick={() => cancel()}>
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
                  templates.some((t) => t.scope !== "hand") ? (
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
                  ) : table.game.paused ? (
                    <p>选择窗口并添加出牌模板后，可应用到本局。</p>
                  ) : (
                    <button
                      className="wide"
                      disabled={locked || table.pending}
                      onClick={() => table.send({ kind: "pause" })}
                    >
                      暂停本局以更换来源
                    </button>
                  ))}
                {activeName && (
                  <small className="profile-note">配置 · {activeName}</small>
                )}
                <h3>
                  识别区域{" "}
                  <small role="status">
                    {hits
                      ? "匹配 " + hits.length + " 张"
                      : templates.length
                        ? "待测试"
                        : "待标注"}
                  </small>
                </h3>
                {hits && (
                  <small className="match-note">
                    {hits.filter((h) => h.region === 0).length} / 27 张手牌 ·
                    点击区域校准
                  </small>
                )}
                {!templates.length && (
                  <p>先校准下方区域，再标注牌角。也可在选择来源时套用配置。</p>
                )}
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
                  牌角模板 <small>{templates.length} / 120</small>
                </h3>
                <div className="chips">
                  {templates.map((t, i) => (
                    <button
                      key={i}
                      disabled={locked}
                      title={
                        "移除 " +
                        (t.scope === "hand"
                          ? "手牌"
                          : t.scope === "play"
                            ? "出牌"
                            : "通用") +
                        " " +
                        t.label
                      }
                      onClick={() => {
                        setActiveName("");
                        feedback("");
                        save(templates.filter((_, j) => i !== j));
                        show({});
                      }}
                    >
                      <img src={t.url} alt="" />
                      {t.scope === "hand"
                        ? "手 "
                        : t.scope === "play"
                          ? "出 "
                          : ""}
                      {t.label} ×
                    </button>
                  ))}
                </div>
                <button
                  className="wide"
                  disabled={locked || templates.length >= 120}
                  onClick={() => begin("corner", { x: 0, y: 0, w: 0, h: 0 })}
                >
                  ＋ 标注牌角
                </button>
                <form
                  className="save-profile"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run("保存配置", async () => {
                      await invoke("save_profile", { profile });
                      setActiveName(profileName.trim());
                      setNames((old) => [profileName.trim(), ...old]);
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
