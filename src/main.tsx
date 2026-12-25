import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Selection, full, style, type Rect } from "./Selection";
import {
  crop,
  layout,
  suggestedLayout,
  names,
  read,
  recognize,
  snapshot,
  type Frame,
  type Hit,
  type Template,
} from "./frame";
import { Storage } from "./Storage";
import { HandPreview } from "./HandPreview";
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
  const [notice, hint] = useState("");
  const [dirty, setDirty] = useState(false);
  const [discard, allowDiscard] = useState(false);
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
  const [pending, stage] = useState<{
    frames: Frame[];
    source?: Source;
    retry?: Profile;
  }>();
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
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollTo(0, 0);
  }, [edit]);
  function begin(mode: Edit, rect: Rect) {
    warn("");
    feedback("");
    change(rect);
    if (mode === "corner") pickSuit("");
    setEdit(mode);
  }
  function cancel(applied = false) {
    if (pending && !applied) go(returnTo);
    stage(undefined);
    setPreset(undefined);
    hint("");
    setEdit(undefined);
    warn("");
  }
  function fits(config: { size: number[] }, picture: Frame) {
    return (
      config.size[0] === picture.width && config.size[1] === picture.height
    );
  }
  function prepare(
    images: Frame[],
    s?: Source,
    choice?: Profile,
    note = "",
    retry?: Profile,
  ) {
    setReturnTo(page);
    go(1);
    setPreset(choice);
    list([]);
    stage({ frames: images, source: s, retry });
    setReuse(false);
    allowDiscard(false);
    hint(note);
    begin("table", choice?.rect ?? full);
    magnify(1);
  }
  // 识别成功后才切换当前草稿。只向空手牌带入结果，已有手牌须在开局页确认替换。
  function review(found?: Hit[]) {
    if (
      !table.game &&
      found &&
      !hand.some(Boolean) &&
      found.some((h) => h.region === 0)
    ) {
      changeHand(handFrom(found));
      markApplied(found);
    }
    navigate(0);
  }
  async function applyFrames(
    images: Frame[],
    target: Source | undefined,
    area: Rect,
    config?: Profile,
    keep = false,
  ) {
    const first = images[0];
    const items: Frame[] = [];
    for (const f of images)
      items.push(area.w === 1 && area.h === 1 ? f : await crop(f, area));
    const zones =
      config?.regions ??
      (keep ? regions : suggestedLayout(target?.name, items[0]));
    const samples = config?.templates ?? (keep ? templates : []);
    let found = await recognize(items[0].url, zones, samples);
    // 初次选窗可能正逢发牌动画。仅空结果补拍一次，避免连续采集或合并跨帧牌面。
    if (
      !found.length &&
      target?.key.startsWith("w-") &&
      target.name.includes("掼蛋") &&
      !config &&
      !keep &&
      area.w === 1 &&
      area.h === 1 &&
      !table.game
    ) {
      await wait(650);
      items[0] = await snapshot(target.key, area, [first.width, first.height]);
      found = await recognize(items[0].url, zones, samples);
    }
    const base = config ?? (keep ? binding.current : undefined);
    const modified =
      !!base &&
      (!fits(base, first) ||
        (["x", "y", "w", "h"] as const).some((k) => base.rect[k] !== area[k]));
    binding.current = { rect: area, size: [first.width, first.height] };
    setFrames(items);
    seek(0);
    bind(target);
    calibrate(zones);
    save(samples);
    setActiveName(modified ? "" : (config?.name ?? (keep ? activeName : "")));
    setDirty(modified || (keep && dirty));
    if (!keep) rename("");
    feedback("");
    if (!keep) setManual(false);
    magnify(1);
    show({ 0: found });
    go(1);
    return found;
  }
  async function refreshResult(zones: Rect[], samples: Template[]) {
    const found = await recognize(frame.url, zones, samples);
    calibrate(zones);
    save(samples);
    setActiveName("");
    setDirty(true);
    feedback("");
    show({ [index]: found });
  }
  const replacing = dirty && edit === "table" && !reuse;
  function confirm(again = false) {
    if (edit === undefined || (replacing && !discard)) return;
    run("正在应用", async () => {
      const w = Math.round(frame.width * draft.w),
        h = Math.round(frame.height * draft.h);
      if (w < 5 || h < 7) throw Error("选区过小，请重新框选");
      if (edit === "table" && pending) {
        if (w < 120 || h < 90) throw Error("请框选完整牌桌");
        await applyFrames(pending.frames, pending.source, draft, preset, reuse);
      } else if (edit === "corner") {
        const corner = await crop(frame, draft);
        if (
          corner.width > 160 ||
          corner.height > 160 ||
          corner.width < 5 ||
          corner.height < 7
        )
          throw Error("请截取完整牌角，宽 5–160、高 7–160 像素");
        const sample = { label, url: corner.url, scope };
        if (templates.some((t) => t.url === sample.url && t.scope === scope))
          throw Error("这个牌角已经标注，请换一张牌或先移除旧标注");
        await recognize(
          corner.url,
          names.map(() => full),
          [sample],
        );
        await refreshResult(regions, [...templates, sample]);
        if (again && templates.length < 119) {
          change({ x: 0, y: 0, w: 0, h: 0 });
          pickSuit("");
          panel.current?.scrollTo(0, 0);
          hint("已添加 " + label + "，请框选下一个牌角");
          return;
        }
      } else if (typeof edit === "number") {
        await refreshResult(
          regions.map((r, i) => (i === edit ? draft : r)),
          templates,
        );
      }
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
        const found = await recognize(frames[i].url, regions, templates);
        if (stop.current) break;
        show((prev) => ({ ...prev, [i]: found }));
        if (all) await wait(350);
      }
    });
  }
  // 只在用户选定来源后取图。先完成尺寸检查和识别，再一次性切换绑定，失败保留旧草稿。
  function findSource(name = "", refresh = false) {
    run("查找窗口", async () => {
      if (!isTauri()) throw Error("请在牌镜桌面应用中选择窗口");
      const items = await invoke<Source[]>("sources");
      if (!items.length) throw Error("没有可用窗口，请检查屏幕录制权限");
      if (!refresh) filter("");
      setQuick(name);
      list(items);
    });
  }
  async function selectPicture(
    target: Source,
    config?: Profile,
    repeat = false,
  ) {
    const picture = await snapshot(target.key);
    if (config && !fits(config, picture)) {
      prepare(
        [picture],
        target,
        undefined,
        "配置需要 " +
          config.size.join(" × ") +
          "，当前 " +
          picture.width +
          " × " +
          picture.height +
          "。请恢复窗口大小后刷新，或重新框选。",
        config,
      );
      return;
    }
    if (target.key.startsWith("m-") && !repeat) {
      prepare([picture], target, config, "请核对屏幕选区，避免覆盖其他窗口。");
    } else if (config && (repeat || !dirty)) {
      const found = await applyFrames(
        [picture],
        target,
        config.rect,
        repeat ? undefined : config,
        repeat,
      );
      if (!table.game && found.some((h) => h.region === 0)) review(found);
    } else if (
      !config &&
      !dirty &&
      picture.width >= 120 &&
      picture.height >= 90
    ) {
      const found = await applyFrames([picture], target, full);
      if (!table.game && found.some((h) => h.region === 0)) review(found);
    } else prepare([picture], target, config);
  }
  function selectSource(s: Source) {
    run("正在读取牌桌", async () => {
      list([]);
      const config = quick
        ? await invoke<Profile>("load_profile", { name: quick })
        : undefined;
      await selectPicture(s, config);
    });
  }
  async function importFrames(images: Frame[]) {
    // 只有唯一同尺寸配置时才预选；用户仍可调整、取消或改用空白布局。
    let choice: Profile | undefined;
    if (!dirty && namesSaved.length) {
      try {
        const candidates =
          namesSaved.length === 1
            ? namesSaved
            : await invoke<string[]>("profiles", {
                size: [images[0].width, images[0].height],
              });
        if (candidates.length === 1) {
          const config = await invoke<Profile>("load_profile", {
            name: candidates[0],
          });
          if (fits(config, images[0])) choice = config;
        }
      } catch {
        prepare(
          images,
          undefined,
          undefined,
          "配置无法读取，请检查模板或使用新布局。",
        );
        return;
      }
    }
    prepare(
      images,
      undefined,
      choice,
      choice
        ? choice.templates.length
          ? "已预选同尺寸配置，确认后识别首帧。"
          : "已预选布局，将使用免标注识别。"
        : "",
    );
  }
  const [managing, setManaging] = useState(false);
  const [storageRevision, refreshStorage] = useState(0);
  const manageButton = (
    <button type="button" disabled={locked} onClick={() => setManaging(true)}>
      管理配置
    </button>
  );
  const storage = (modal: boolean) => (
    <Storage
      key={modal ? "manager" : storageRevision}
      modal={modal}
      syncNames={setNames}
      manage={() => setManaging(true)}
      close={() => {
        setManaging(false);
        refreshStorage((n) => n + 1);
      }}
      inGame={!!table.game}
      active={activeName}
      changed={(name, action) => {
        feedback("");
        if (typeof action === "object") {
          setNames((old) => old.map((n) => (n === name ? action.rename : n)));
          if (activeName === name) setActiveName(action.rename);
        } else if (action === "trash")
          setNames((old) => old.filter((n) => n !== name));
        else if (action === "restore") setNames((old) => [name, ...old]);
      }}
    />
  );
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
                await importFrames(await read(files));
              } finally {
                file.current!.value = "";
              }
            });
        }}
      />
      {error && !sources.length && (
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
          onCancel={(e) => {
            if (busy) e.preventDefault();
            else list([]);
          }}
          aria-label="选择来源"
        >
          <h3>
            选择来源{" "}
            <div className="bar">
              <button disabled={!!busy} onClick={() => findSource(quick, true)}>
                刷新列表
              </button>
              <button disabled={!!busy} onClick={() => list([])}>
                取消
              </button>
            </div>
          </h3>
          <p>
            优先选「掼蛋」窗口。经典场可直接识别点数与花色。选择屏幕时需确认范围。
          </p>
          {error && <p role="alert">{error}</p>}
          {namesSaved.length > 0 && (
            <div className="profile-choices">
              {[...namesSaved, ""].map((n) => (
                <button
                  key={n}
                  disabled={!!busy}
                  aria-pressed={quick === n}
                  onClick={() => setQuick(n)}
                >
                  {n || "免标注识别"}
                </button>
              ))}
            </div>
          )}
          {quick && (
            <p>
              {dirty ? "切换前会保留草稿供核对。" : "选择窗口后立即试识别。"}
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
        <Settings table={table}>{storage(false)}</Settings>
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
                  <small title={source.name}>
                    {templates.length ? "已连接" : "免标注"} · {source.name}
                  </small>
                  <button
                    disabled={locked}
                    onClick={() =>
                      run("更新手牌", () =>
                        selectPicture(
                          source,
                          { ...profile, name: activeName },
                          true,
                        ),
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
                <button
                  className="quick-start"
                  disabled={locked}
                  onClick={() => findSource()}
                >
                  选择窗口或屏幕
                </button>
              )}
              {frame && (
                <HandPreview
                  frame={frame}
                  region={regions[0]}
                  hits={hits ?? []}
                />
              )}
              {frame ? (
                <button disabled={locked} onClick={() => navigate(1)}>
                  配置牌桌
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
            <div className="section-head">
              <h3>本机配置</h3>
              {manageButton}
            </div>
            {!namesSaved.length && (
              <p>
                微信掼蛋经典场可直接选窗识别。其他皮肤可另存区域和牌角模板。
              </p>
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
                <button
                  className="review-action"
                  disabled={locked}
                  onClick={() => review(hits)}
                >
                  {table.game ? "返回本局" : "核对开局 →"}
                </button>
              </div>
            )}
            <div className="bar preview-title">
              <strong>
                {pending
                  ? "框选牌桌"
                  : source
                    ? "窗口快照"
                    : frames.length === 1
                      ? "截图"
                      : "截图序列"}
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
                      const found = await recognize(
                        fresh.url,
                        regions,
                        templates,
                      );
                      setFrames([fresh]);
                      seek(0);
                      show({ 0: found });
                      if (
                        !table.game &&
                        !templates.length &&
                        !hand.some(Boolean) &&
                        found.some((h) => h.region === 0)
                      )
                        review(found);
                    })
                  }
                >
                  刷新快照
                </button>
              )}
              {source && !editing && (
                <button
                  disabled={locked}
                  onClick={() =>
                    run("读取窗口", async () => {
                      const fresh = await snapshot(source.key);
                      prepare([fresh], source);
                      if (
                        binding.current &&
                        binding.current.size[0] === fresh.width &&
                        binding.current.size[1] === fresh.height
                      ) {
                        change(binding.current.rect);
                        setReuse(true);
                      }
                    })
                  }
                >
                  重新框选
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
                      title={
                        hit.score
                          ? hit.label + " · 匹配分 " + hit.score
                          : hit.label + " · 免标注识别"
                      }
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
                    snap={
                      edit === "corner"
                        ? (candidate) => {
                            pickSuit("");
                            change(candidate ?? { x: 0, y: 0, w: 0, h: 0 });
                            hint(
                              candidate
                                ? "请核对完整点数。10 需框住两位，识别花色请拖框包含花色。"
                                : "未找到清晰笔画，请放大后拖动框选。",
                            );
                          }
                        : undefined
                    }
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
                    disabled={locked}
                    onClick={() => test(false)}
                  >
                    测试识别
                  </button>
                </>
              )}
            </div>
          </section>
          <aside ref={panel}>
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
                    ? preset || reuse
                      ? "确认后按现有区域和模板识别，拖动可调整范围。"
                      : "画面已包含完整牌桌时直接确认。需要裁剪时，拖动框选牌桌。"
                    : edit === "corner"
                      ? "点一下牌面上的点数自动取框，或拖动框住点数与花色。检查预览后选牌面。"
                      : "请框住该位置可能出现的所有牌面。"}
                </p>
                {notice && (
                  <p className="flow-note" role="status">
                    {notice}
                  </p>
                )}
                {edit === "table" && (
                  <div className="bar range-tools">
                    <button disabled={!!busy} onClick={() => change(full)}>
                      用全图
                    </button>
                    {pending?.source && (
                      <button
                        disabled={!!busy}
                        onClick={() =>
                          run("刷新画面", async () => {
                            const target = pending.source!;
                            const fresh = await snapshot(target.key);
                            const loaded = preset ?? pending.retry;
                            const match =
                              loaded && fits(loaded, fresh)
                                ? loaded
                                : undefined;
                            stage({
                              frames: [fresh],
                              source: target,
                              retry: loaded,
                            });
                            setPreset(match);
                            setReuse(false);
                            allowDiscard(false);
                            change(match?.rect ?? full);
                            hint(
                              loaded && !match
                                ? "仍需 " +
                                    loaded.size.join(" × ") +
                                    "，请调整窗口大小。"
                                : "已刷新，请核对范围。",
                            );
                          })
                        }
                      >
                        刷新画面
                      </button>
                    )}
                  </div>
                )}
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
                            hint("");
                            allowDiscard(false);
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
                          hint("");
                          allowDiscard(false);
                          setPreset(undefined);
                          if (pending) stage({ ...pending, retry: undefined });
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
                      onChange={(e) => {
                        setReuse(e.target.checked);
                        allowDiscard(false);
                      }}
                    />
                    沿用区域与模板（相同布局）
                  </label>
                )}
                {replacing && (
                  <label className="discard">
                    <input
                      type="checkbox"
                      checked={discard}
                      onChange={(e) => allowDiscard(e.target.checked)}
                    />
                    放弃尚未保存的区域与模板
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
                  {edit === "corner" && <strong>将标注 {label} · </strong>}选区{" "}
                  {Math.round(frame.width * draft.w)} ×{" "}
                  {Math.round(frame.height * draft.h)} px
                </p>
                {edit === "corner" && templates.length < 119 && (
                  <button
                    className="wide"
                    disabled={!!busy || !draft.w || !draft.h}
                    onClick={() => confirm(true)}
                  >
                    确认并继续标注
                  </button>
                )}
                <div className="bar edit-footer">
                  <button
                    className="primary"
                    disabled={
                      !!busy ||
                      (replacing && !discard) ||
                      (edit === "corner" && (!draft.w || !draft.h))
                    }
                    onClick={() => confirm()}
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
                  ((!templates.length && !!hits?.length) ||
                    templates.some((t) => t.scope !== "hand")) ? (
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
                    <p>
                      选择窗口并识别到牌面，或添加出牌模板后，可应用到本局。
                    </p>
                  ) : (
                    <button
                      className="wide"
                      disabled={locked || table.pending}
                      onClick={() => table.send({ kind: "pause" })}
                    >
                      暂停本局以更换来源
                    </button>
                  ))}
                {dirty && (
                  <small className="profile-note">
                    区域或模板有改动 · 尚未另存
                  </small>
                )}
                {activeName && (
                  <small className="profile-note">配置 · {activeName}</small>
                )}
                {!templates.length && (
                  <small className="profile-note">
                    免标注识别 · 微信掼蛋经典场
                  </small>
                )}
                <h3>
                  识别区域{" "}
                  <small role="status">
                    {hits ? "匹配 " + hits.length + " 张" : "待识别"}
                  </small>
                </h3>
                {hits && (
                  <small className="match-note" aria-live="polite">
                    {hits.filter((h) => h.region === 0).length} / 27 张手牌 ·
                    {hits.some((h) => h.region === 0)
                      ? "点区域可校准"
                      : hits.length
                        ? "仅匹配出牌，请在开局发牌后刷新。"
                        : "未匹配。请在发牌后刷新，或检查遮挡与牌桌范围。"}
                  </small>
                )}
                {!templates.length && (
                  <p>
                    请核对五区位置。其他皮肤可标注牌角，添加后将切换到自定义模板。
                  </p>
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
                        run("更新匹配", () =>
                          refreshResult(
                            regions,
                            templates.filter((_, j) => i !== j),
                          ),
                        );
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
                      setDirty(false);
                      setNames((old) => [profileName.trim(), ...old]);
                      feedback("已保存 " + profileName.trim());
                      rename("");
                    });
                  }}
                >
                  <div className="section-head">
                    <h3>保存游戏配置</h3>
                    {manageButton}
                  </div>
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
      {managing && storage(true)}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  location.search.includes("counter") ? <Counter /> : <App />,
);
