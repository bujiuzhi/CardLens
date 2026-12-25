import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Item = {
  id: number;
  name: string;
  removed: boolean;
  count: number;
  bytes: number;
  problem: boolean;
};
type Usage = {
  database: number;
  backups: number;
  items: Item[];
  pending: number;
};
type Action = "trash" | "restore" | "purge" | { rename: string };
type Prompt = { item: Item; mode: "rename" | "trash" | "purge" };
function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1048576
    ? (bytes / 1024).toFixed(1) + " KB"
    : (bytes / 1048576).toFixed(2) + " MB";
}

export function Storage({
  modal,
  close,
  manage,
  inGame,
  active,
  changed,
  syncNames,
}: {
  modal: boolean;
  close: () => void;
  manage: () => void;
  inGame: boolean;
  active: string;
  syncNames: (names: string[]) => void;
  changed: (name: string, action: Action) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Usage>();
  const [error, fail] = useState("");
  const [message, report] = useState("");
  const [busy, work] = useState(false);
  const [trash, showTrash] = useState(false);
  const [prompt, ask] = useState<Prompt>();
  const [name, rename] = useState("");
  async function read() {
    fail("");
    try {
      const current = await invoke<Usage>("storage_info");
      setData(current);
      if (modal)
        syncNames(
          current.items
            .filter((item) => !item.removed)
            .map((item) => item.name),
        );
    } catch (e) {
      setData(undefined);
      fail(String(e));
    }
  }
  useEffect(() => {
    void read();
    if (modal) dialog.current?.showModal();
  }, [modal]);
  async function change(item: Item, action: Action) {
    if (busy || inGame) return;
    work(true);
    fail("");
    report("");
    try {
      await invoke("change_profile", { id: item.id, name: item.name, action });
      changed(item.name, action);
      ask(undefined);
      report(
        typeof action === "object"
          ? "已重命名为「" + action.rename + "」"
          : {
              trash: "已移入回收站，可随时恢复",
              restore: "已恢复到游戏配置",
              purge: "已永久删除配置",
            }[action],
      );
      await read();
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
    }
  }
  function cancel() {
    if (busy) return;
    if (prompt) {
      ask(undefined);
      fail("");
    } else {
      dialog.current?.close();
      close();
    }
  }
  function confirm(item: Item, mode: Prompt["mode"]) {
    fail("");
    report("");
    rename(item.name);
    ask({ item, mode });
  }
  const items = data?.items ?? [];
  const removed = items.filter((i) => i.removed);
  const visible = items.filter((i) => i.removed === trash);
  const bytes = items.reduce((n, i) => n + i.bytes, 0);
  const count = items.reduce((n, i) => n + i.count, 0);
  const summary = data && (
    <>
      <strong>{size(data.database + bytes + data.backups)}</strong>{" "}
      <small>
        {items.length} 套配置 · {count} 个模板（含回收站）
      </small>
      <small>
        配置库 {size(data.database)} · 模板 {size(bytes)}
        {data.backups > 0 && " · 迁移备份 " + size(data.backups)}
      </small>
      {data.pending > 0 && (
        <p role="alert">有 {data.pending} 项文件待处理，下次启动会自动重试。</p>
      )}
      {items.some((i) => i.problem) && (
        <p role="alert">
          部分配置或模板异常，仅统计可读取的文件。请检查数据目录。
        </p>
      )}
    </>
  );
  const status = (
    <>
      {error && <p role="alert">{error}</p>}
      {!data &&
        (error ? <button onClick={read}>重试</button> : <p>正在统计…</p>)}
    </>
  );
  if (!modal)
    return (
      <section className="storage">
        <h3>本机存储</h3>
        <div className="storage-row">
          <div>{summary}</div>
          <div className="bar">
            <button onClick={manage}>管理配置</button>
            <button
              onClick={() => {
                fail("");
                invoke("open_data").catch((e) => fail(String(e)));
              }}
            >
              打开数据目录
            </button>
          </div>
        </div>
        {status}
      </section>
    );
  return (
    <dialog
      ref={dialog}
      className="storage manager"
      aria-labelledby="manage-title"
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      {prompt ? (
        <form
          key="confirm"
          onSubmit={(e) => {
            e.preventDefault();
            void change(
              prompt.item,
              prompt.mode === "rename" ? { rename: name.trim() } : prompt.mode,
            );
          }}
        >
          <h3 id="manage-title">
            {
              {
                rename: "重命名配置",
                trash: "移入回收站？",
                purge: "永久删除配置？",
              }[prompt.mode]
            }
          </h3>
          <p>
            「{prompt.item.name}」 · {prompt.item.count} 个模板
          </p>
          {prompt.mode === "rename" ? (
            <input
              autoFocus
              aria-label="新配置名"
              value={name}
              maxLength={40}
              onChange={(e) => rename(e.target.value)}
            />
          ) : (
            <p>
              {prompt.mode === "trash"
                ? "配置和模板会一起保留，可在回收站恢复。不会自动清空。"
                : "将删除这套配置和对应的牌角模板，无法恢复。"}
            </p>
          )}
          {status}
          <div className="bar">
            <button
              type="button"
              autoFocus={prompt.mode !== "rename"}
              disabled={busy}
              onClick={cancel}
            >
              取消
            </button>
            <button
              className={prompt.mode === "purge" ? "erase" : "primary"}
              disabled={
                busy ||
                inGame ||
                (prompt.mode === "rename" &&
                  (!name.trim() || name.trim() === prompt.item.name))
              }
            >
              {
                {
                  rename: "保存名称",
                  trash: "确认移入",
                  purge: "确认永久删除",
                }[prompt.mode]
              }
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="section-head">
            <h3 id="manage-title">管理游戏配置</h3>
            <button disabled={busy} onClick={cancel}>
              关闭
            </button>
          </div>
          {summary}
          <div className="bar">
            <button
              disabled={busy}
              aria-pressed={!trash}
              onClick={() => {
                showTrash(false);
                report("");
              }}
            >
              已保存 · {items.length - removed.length}
            </button>
            <button
              disabled={busy}
              aria-pressed={trash}
              onClick={() => {
                showTrash(true);
                report("");
              }}
            >
              回收站 · {removed.length}
            </button>
          </div>
          {inGame && <p>请结束并重置本局后再修改配置。</p>}
          {trash && <p>回收站保留配置名和模板，不会自动清空。</p>}
          {status}
          {message && <p role="status">{message}</p>}
          {data && !visible.length && (
            <p>
              {trash
                ? "回收站为空"
                : "暂无配置。可在「游戏配置」中另存布局和模板。"}
            </p>
          )}
          {visible.map((item) => (
            <div className="storage-row" key={item.id}>
              <div>
                <strong>{item.name}</strong>
                <small>
                  {item.count} 个模板 · {size(item.bytes)}
                  {item.problem ? " · 文件异常" : ""}
                  {item.name === active ? " · 当前已载入" : ""}
                </small>
              </div>
              <div className="bar">
                {trash ? (
                  <>
                    <button
                      disabled={busy || inGame}
                      onClick={() => change(item, "restore")}
                    >
                      恢复
                    </button>
                    <button
                      disabled={busy || inGame || item.problem}
                      onClick={() => confirm(item, "purge")}
                    >
                      永久删除
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      disabled={busy || inGame}
                      onClick={() => confirm(item, "rename")}
                    >
                      重命名
                    </button>
                    <button
                      disabled={busy || inGame || item.name === active}
                      title={
                        item.name === active
                          ? "请切换配置或重启后再移入回收站"
                          : undefined
                      }
                      onClick={() => confirm(item, "trash")}
                    >
                      移入回收站
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          {!trash && active && (
            <p>已载入的配置受到保护。切换配置或重启后可移入回收站。</p>
          )}
        </>
      )}
    </dialog>
  );
}
