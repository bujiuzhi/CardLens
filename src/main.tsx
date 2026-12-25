/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Snip } from "./Snip";
import { Selection, full, style, type Rect } from "./Selection";
import {
  crop,
  load,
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
  recordFrame,
  type Adjustments,
  type Readings,
  handFrom,
  Running,
  Settings,
  useTable,
  ranks,
  SuitPicker,
  type Profile,
} from "./Table";

import {
  Hint,
  MainNavigation,
  PickTable,
  WindowPicker,
  type Source,
} from "./Controls";
type Page = "cards" | "advanced" | "settings";
type Edit = "table" | "corner" | number;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type RoundHint = {
  level: number | null;
  settled: boolean;
  exchange: string | null;
  playable: boolean;
};
function App() {
  const table = useTable();
  const [page, go] = useState<Page>("cards");
  // 跨页保留已见出牌的证据，避免牌面清空时误以为刚发牌。
  const [adjustments, setAdjustments] = useState<Adjustments>({});
  const [readings, setReadings] = useState<Readings>();
  const [seenPlay, setSeenPlay] = useState(false);
  const [phase, setPhase] = useState("");
  const manualLevel = useRef(false);
  const [manual, setManual] = useState(false);
  const [appliedHits, markApplied] = useState<Hit[]>();
  const [activeName, setActiveName] = useState("");
  const [notice, hint] = useState("");
  const [dirty, setDirty] = useState(false);
  const [discard, allowDiscard] = useState(false);
  const [watching, watch] = useState(false);
  const autoHand = useRef(true);
  const previewBusy = useRef(false);
  const [previewError, setPreviewError] = useState("");
  const [returnTo, setReturnTo] = useState<Page>("cards");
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
  // 下一局是一次性请求。重建预览组件和采集循环，丢弃上一局尚未返回的画面。
  const [generation, bump] = useState(0);
  const [nextHand, awaitDeal] = useState<number[]>();
  const [enterHand, enter] = useState(false);
  const restart = useRef<number[] | undefined>(undefined);
  function resetRound(previous?: number[]) {
    const live = !!previous && !!source && frames.length === 1 && !manual;
    bump((n) => n + 1);
    watch(live);
    awaitDeal(live ? previous : undefined);
    enter(!!previous && !live);
    table.notify("");
    autoHand.current = true;
    setManual(!!previous && !live && !!source);
    setSeenPlay(false);
    setReadings(undefined);
    setAdjustments({});
    markApplied(undefined);
    choose(2);
    manualLevel.current = false;
    setPhase("");
    setPreviewError("");
    changeHand(ranks.map(() => 0));
    show({});
  }
  useEffect(() => {
    if (!table.game && table.revision > 0) {
      go("cards");
      resetRound(restart.current);
      restart.current = undefined;
    }
  }, [table.game, table.revision]);

  const [source, bind] = useState<Source>();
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
  // 预览仅保留最新一帧；确认开局后全部交给原生记账循环。编辑、弹窗和切源时丢弃迟到结果。
  const preview =
    watching &&
    !!source &&
    !table.game &&
    !table.pending &&
    !locked &&
    page !== "settings" &&
    frames.length === 1;
  useEffect(() => {
    const current = binding.current;
    if (!preview || !source || !current) return;
    let cancelled = false;
    let timer: number;
    let settlement = 0;
    let between = false;
    const tick = async () => {
      if (cancelled) return;
      if (
        document.hidden ||
        document.querySelector("dialog[open]") ||
        previewBusy.current
      ) {
        timer = window.setTimeout(tick, 400);
        return;
      }
      previewBusy.current = true;
      const started = performance.now();
      try {
        let fresh: Frame,
          found: Hit[],
          cues: RoundHint | null = null;
        if (!templates.length && page === "cards" && autoHand.current) {
          const [url, matches, hints] = await invoke<
            [string, Hit[], RoundHint | null]
          >("preview_table", {
            source: source.key,
            crop: current.rect,
            size: current.size,
            regions,
          });
          fresh = { url, width: frames[0].width, height: frames[0].height };
          found = matches;
          cues = hints;
        } else {
          fresh = await snapshot(source.key, current.rect, current.size);
          if (cancelled) return;
          found = await recognize(fresh.url, regions, templates);
        }
        if (cancelled || document.querySelector("dialog[open]")) return;
        setFrames([fresh]);
        show({ 0: found });
        settlement = cues?.settled ? settlement + 1 : 0;
        if (settlement >= 2 || cues?.exchange) {
          between = true;
          manualLevel.current = false;
          setSeenPlay(false);
          setReadings(undefined);
        }
        const blocked = cues?.settled || !!cues?.exchange;
        const dealt = found.filter((h) => h.region === 0).length;
        if (!blocked && between && dealt >= 20) between = false;
        if (!blocked && !between && !nextHand) {
          setReadings((old) => recordFrame(found, old));
          if (found.some((h) => h.region !== 0)) setSeenPlay(true);
        }
        if (cues?.level && !manualLevel.current) choose(cues.level);
        setPhase(
          cues?.settled
            ? "等待下一局"
            : cues?.exchange
              ? "正在" + cues.exchange
              : between
                ? "等待发牌"
                : cues && !cues.level && !manualLevel.current && dealt === 27
                  ? "没看清级牌，请点选"
                  : "",
        );
        if (page === "cards" && autoHand.current) {
          // 等待新局时，旧桌出牌和未发齐的残手都不能写回已清空的数据。
          const freshHand = handFrom(found);
          if (
            nextHand &&
            (blocked ||
              dealt !== 27 ||
              found.some((h) => h.region !== 0) ||
              freshHand.every((v, i) => v === (nextHand[i] ?? 0)))
          ) {
            show({});
            changeHand(ranks.map(() => 0));
            markApplied(undefined);
            return;
          }
          changeHand(freshHand);
          markApplied(found);
        }
      } catch (e) {
        if (!cancelled) {
          watch(false);
          awaitDeal(undefined);
          setPreviewError(String(e));
        }
      } finally {
        previewBusy.current = false;
        // 以采集开始时间计周期，慢帧不积压，也不额外等待整个采样周期。
        if (!cancelled)
          timer = window.setTimeout(
            tick,
            Math.max(16, 250 - (performance.now() - started)),
          );
      }
    };
    timer = window.setTimeout(tick, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [preview, source, regions, templates, page, generation, nextHand]);
  function navigate(i: Page) {
    if (i !== "cards") {
      awaitDeal(undefined);
      enter(false);
    }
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
    go("advanced");
    setPreset(choice);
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
      (!hand.some(Boolean) || (autoHand.current && source)) &&
      found.some((h) => h.region === 0)
    ) {
      changeHand(handFrom(found));
      markApplied(found);
    }
    navigate("cards");
  }
  async function applyFrames(
    images: Frame[],
    target: Source | undefined,
    area: Rect,
    config?: Profile,
    keep = false,
    capturedSize?: [number, number],
  ) {
    const first = images[0];
    const items: Frame[] = [];
    for (const f of images)
      items.push(
        capturedSize || (area.w === 1 && area.h === 1)
          ? f
          : await crop(f, area),
      );
    const zones =
      config?.regions ??
      (keep
        ? regions
        : suggestedLayout(
            target?.key.startsWith("m-") ? undefined : target?.name,
            items[0],
          ));
    const samples = config?.templates ?? (keep ? templates : []);
    const found = await recognize(items[0].url, zones, samples);
    const base = config ?? (keep ? binding.current : undefined);
    const modified =
      !!base &&
      (!fits(base, first) ||
        (["x", "y", "w", "h"] as const).some((k) => base.rect[k] !== area[k]));
    binding.current = {
      rect: area,
      size: capturedSize ?? [first.width, first.height],
    };
    setFrames(items);
    seek(0);
    awaitDeal(undefined);
    bind(target);
    setAdjustments({});
    setReadings(target ? recordFrame(found) : undefined);
    setPhase("");
    if (source) manualLevel.current = false;
    setSeenPlay(!!target && found.some((h) => h.region !== 0));
    setPreviewError("");
    watch(!!target && !table.game && items.length === 1);
    // 切换采集来源时只清除来自自动预览的旧手牌，手工草稿保留到用户确认。
    if (autoHand.current && source && hand.some(Boolean)) {
      changeHand(ranks.map(() => 0));
      markApplied(undefined);
    } else {
      autoHand.current = !hand.some(Boolean);
    }

    calibrate(zones);
    save(samples);
    setActiveName(modified ? "" : (config?.name ?? (keep ? activeName : "")));
    setDirty(modified || (keep && dirty));
    if (!keep) rename("");
    feedback("");
    if (!keep) setManual(false);
    magnify(1);
    show({ 0: found });
    go("advanced");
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
        const found = await applyFrames(
          pending.frames,
          pending.source,
          draft,
          preset,
          reuse,
        );
        if (!table.game && pending.source && returnTo === "cards")
          review(found);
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
      if (document.querySelector("dialog[open]")) return;
      if (busy) {
        if (e.key === "Escape") stop.current = true;
        return;
      }
      if (e.key === "Escape" && editing) {
        cancel();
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
    watch(false);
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
  function snip() {
    run("正在截图", async () => {
      if (!isTauri()) throw Error("请在桌面版使用此功能");
      if (
        dirty &&
        !window.confirm("重新截图会替换未保存的区域和模板，继续吗？")
      )
        return;
      const shot = await invoke<{
        source: Source;
        rect: Rect;
        size: [number, number];
        url: string;
      } | null>("pick_desktop");
      if (!shot) return;
      const { width, height } = await load(shot.url);
      // 原生端已经裁剪，仍保留完整来源尺寸和相对位置供后续实时采集。
      const found = await applyFrames(
        [{ width, height, url: shot.url }],
        shot.source,
        shot.rect,
        undefined,
        false,
        shot.size,
      );
      if (!table.game && page === "cards") review(found);
    });
  }
  async function selectPicture(target: Source, config?: Profile) {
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
    if (dirty || picture.width < 120 || picture.height < 90) {
      prepare([picture], target, config);
      return;
    }
    const found = await applyFrames(
      [picture],
      target,
      config?.rect ?? full,
      config,
    );
    // 高级识别里选窗是为了校准，按「核对开局」才把结果带回记牌页。
    if (
      page === "cards" &&
      !table.game &&
      (found.some((h) => h.region === 0) ||
        (!config && (found.length > 0 || !hand.some(Boolean))))
    )
      review(found);
  }
  function selectSource(s: Source, quick?: string) {
    run("正在读取牌桌", async () => {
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
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (
        locked ||
        document.querySelector("dialog[open]") ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;
      const files = e.clipboardData?.files;
      if (!files?.[0]?.type.startsWith("image/")) return;
      e.preventDefault();
      // 单张粘贴用于核对牌面，序列导入只在开发环境开放。
      if (!import.meta.env.DEV && files.length !== 1) {
        warn("请一次粘贴一张牌桌截图。");
        return;
      }
      run("读取截图", async () => {
        const images = await read(files);
        if (images.length === 1 && !dirty && !table.game) {
          const found = await applyFrames(images, undefined, full);
          if (page === "cards" && found.some((h) => h.region === 0))
            review(found);
        } else await importFrames(images);
      });
    }
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
  const actions = (
    <>
      <PickTable
        disabled={locked}
        snip={snip}
        drop={() =>
          run("连接牌桌", async () => {
            const target = await invoke<Source>("dropped_window");
            await selectPicture(target);
          })
        }
      />
      <WindowPicker disabled={locked} pick={selectSource} />
      {import.meta.env.DEV && page === "advanced" && (
        <button disabled={locked} onClick={() => file.current?.click()}>
          导入截图
        </button>
      )}
      <Hint text="拖到游戏窗口松手，或点「框选牌桌」后单击窗口、拖动截图。Esc 取消。" />
    </>
  );
  const liveTools = source && !table.game && frames.length === 1 && (
    <div className="live-preview">
      <small title={source.name} className={preview ? "live-dot" : ""}>
        {preview ? "实时预览" : "预览暂停"} ·{" "}
        {source.key.startsWith("m-") ? "截图区域" : source.name}
      </small>
      <button
        disabled={locked}
        onClick={() => {
          setPreviewError("");
          awaitDeal(undefined);
          watch(!watching);
        }}
      >
        {watching ? "暂停预览" : "继续预览"}
      </button>
      <button
        disabled={locked}
        onClick={() => {
          watch(false);
          autoHand.current = false;
          awaitDeal(undefined);
          bind(undefined);
          setSeenPlay(false);
          setReadings(undefined);
          setAdjustments({});
          setPreviewError("");
        }}
      >
        断开
      </button>
    </div>
  );
  return (
    <main>
      <header>
        <img src="/mark.svg" width="32" alt="" />
        <strong>牌镜</strong>
        <div className="spacer" />
        <MainNavigation
          page={page === "cards" ? 0 : 1}
          disabled={locked}
          change={(index) => navigate(index === 0 ? "cards" : "settings")}
        />
        <Updates
          inGame={!!table.game}
          working={locked || table.pending || !!pending}
          draft={hand.some(Boolean) || !!frame}
        />
      </header>
      {import.meta.env.DEV && (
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
      )}
      {page === "advanced" && !editing && (
        <div className="advanced-title">
          <button
            disabled={locked}
            onClick={() => navigate("settings")}
            aria-label="返回设置"
          >
            ‹ 设置
          </button>
          <h1>高级识别</h1>
        </div>
      )}
      {error && (
        <div role="alert">
          {error} <button onClick={() => warn("")}>关闭提示</button>
        </div>
      )}
      {busy && (!frame || page !== "advanced") && (
        <div className="working" role="status">
          {busy}…
        </div>
      )}
      {previewError && page !== "settings" && !table.game && (
        <div role="alert">{previewError}</div>
      )}
      {table.message &&
        (!table.game || page === "advanced" || page === "settings") && (
          <div role="alert">{table.message}</div>
        )}
      {page === "settings" ? (
        <Settings table={table} advanced={() => navigate("advanced")}>
          {storage(false)}
        </Settings>
      ) : page === "cards" && table.game ? (
        <Running
          key={table.game.round}
          table={table}
          nextLive={!!source && !manual}
          nextRound={async () => {
            restart.current = table.game!.initial;
            if (!(await table.send({ kind: "reset" })))
              restart.current = undefined;
          }}
          setup={() => navigate("advanced")}
        />
      ) : page === "cards" ? (
        <Opening
          key={generation}
          resetRound={() => resetRound(hand)}
          nextHand={nextHand}
          enterHand={enterHand}
          cancelNext={() => {
            awaitDeal(undefined);
            enter(false);
          }}
          adjustments={adjustments}
          setAdjustments={setAdjustments}
          readings={readings}
          phase={preview && autoHand.current ? phase : ""}
          seenPlay={seenPlay}
          table={table}
          source={previewError ? undefined : source?.key}
          profile={profile}
          hits={hits}
          applied={appliedHits === hits}
          markApplied={markApplied}
          hand={hand}
          change={(v) => {
            awaitDeal(undefined);
            autoHand.current = false;
            changeHand(v);
          }}
          level={level}
          choose={(v) => {
            manualLevel.current = true;
            choose(v);
            if (phase.includes("级牌")) setPhase("");
          }}
          manual={manual}
          setManual={(v) => {
            awaitDeal(undefined);
            setManual(v);
            if (v) watch(false);
          }}
          busy={locked}
          tools={
            <div className="setup-tools">
              {actions}
              {liveTools}
              {frame && hits && (
                <HandPreview
                  frame={frame}
                  region={regions[0]}
                  hits={hits ?? []}
                />
              )}
            </div>
          }
        />
      ) : !frame ? (
        <section className="desk">
          <div className="source-hub">
            <h3>连接牌桌</h3>

            <div className="bar">{actions}</div>
            <div className="section-head">
              <h3>本机配置</h3>
              {manageButton}
            </div>
            {namesSaved.map((name) => (
              <WindowPicker
                key={name}
                profile={name}
                disabled={locked}
                pick={selectSource}
              />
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
                    ? table.game
                      ? "校准快照"
                      : "牌桌"
                    : frames.length === 1
                      ? "截图"
                      : "截图序列"}
              </strong>
              <span>
                {frame.width} × {frame.height}
              </span>
              <div className="spacer" />
              {!editing && liveTools}
              {source && !editing && (!watching || table.game) && (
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
                      setPreviewError("");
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
                    source.key.startsWith("m-")
                      ? snip()
                      : run("读取窗口", async () => {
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
                          ? import.meta.env.DEV
                            ? hit.label + " · 匹配分 " + hit.score
                            : hit.label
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
            {(import.meta.env.DEV || busy || editing) && (
              <div className="bar transport">
                {busy ? (
                  <>
                    <span>{busy}</span>
                    {import.meta.env.DEV &&
                      ["采集中", "回放中"].includes(busy) && (
                        <button onClick={() => (stop.current = true)}>
                          停止
                        </button>
                      )}
                  </>
                ) : editing ? (
                  <small>
                    拖动选框或边缘 · 方向键微调 · Enter 确认 · Esc 取消
                  </small>
                ) : (
                  import.meta.env.DEV && (
                    <>
                      {source && <button onClick={collect}>采集序列</button>}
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
                  )
                )}
              </div>
            )}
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
                      ? "拖动调整范围，确认后套用配置。"
                      : "拖动框选完整牌桌，或直接确认全图。"
                    : edit === "corner"
                      ? "点击点数取框，或拖动框住点数和花色。"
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
                          navigate("cards");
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
                  <small className="profile-note">免标注识别</small>
                )}
                <h3>
                  识别区域{" "}
                  <Hint text="点击区域校准。添加牌角后切换到自定义模板。" />
                  <small role="status">
                    {hits ? "匹配 " + hits.length + " 张" : "待识别"}
                  </small>
                </h3>
                {hits && (
                  <small className="match-note" aria-live="polite">
                    手牌 {hits.filter((h) => h.region === 0).length} / 27
                  </small>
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
                    <h3>保存识别配置</h3>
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
const snipping = new URLSearchParams(location.search).has("snip");
if (snipping) document.documentElement.classList.add("snipping");
createRoot(document.getElementById("root")!).render(
  snipping ? (
    <Snip />
  ) : location.search.includes("counter") ? (
    <Counter />
  ) : (
    <App />
  ),
);
