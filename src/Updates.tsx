import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

type Check = {
  current: string;
  result:
    { state: "available"; version: string } | { state: "empty" | "current" };
};
const preference = "cardlens.autoUpdate";
const day = 24 * 60 * 60 * 1000;

export function Updates() {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [auto, setAuto] = useState(
    () => localStorage.getItem(preference) !== "off",
  );
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<Check>();
  const [error, setError] = useState("");
  const available =
    info?.result.state === "available" ? info.result.version : null;
  async function check() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      setInfo(await invoke<Check>("check_update"));
    } catch (e) {
      setError(typeof e === "string" ? e : "检查失败，请稍后重试。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!isTauri() || !auto) return;
    // 后台查询不打开对话框，不触发采集权限，不阻塞首屏。
    void check();
    const timer = setInterval(check, day);
    return () => clearInterval(timer);
  }, [auto]);
  if (!isTauri()) return null;
  return (
    <>
      <button
        className="updates"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        {available ? "有新版本" : "版本更新"}
      </button>
      <dialog
        ref={dialog}
        className="update-dialog"
        aria-labelledby="update-heading"
        onKeyDown={(e) => e.stopPropagation()}
      >
        <h3 id="update-heading">
          版本更新<button onClick={() => dialog.current?.close()}>关闭</button>
        </h3>
        {info && <p>当前版本 v{info.current}</p>}
        <div role="status">
          {busy
            ? "正在检查更新…"
            : error ||
              (available
                ? "发现新版本 v" + available
                : info?.result.state === "empty"
                  ? "暂无正式发行版"
                  : info
                    ? "已是最新版本"
                    : "尚未检查更新")}
        </div>
        <label>
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              const enabled = e.currentTarget.checked;
              localStorage.setItem(preference, enabled ? "on" : "off");
              setAuto(enabled);
            }}
          />
          自动检查更新
        </label>
        <p>
          启动时及运行期间每 24 小时查询
          GitHub。只检查版本，不上传画面，也不会自动安装。
        </p>
        <div className="bar">
          <button
            disabled={busy}
            className={available ? "" : "primary"}
            onClick={check}
          >
            检查更新
          </button>
          {available && (
            <button
              className="primary"
              onClick={() =>
                invoke("open_release").catch(() =>
                  setError("无法打开浏览器，请检查默认浏览器设置。"),
                )
              }
            >
              查看发行页 ↗
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
