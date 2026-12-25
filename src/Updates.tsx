import { Hint } from "./Controls";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

type Check = {
  current: string;
  notes?: string;
  blocked?: string;
  result:
    { state: "available"; version: string } | { state: "empty" | "current" };
};
type Progress = {
  phase: "checking" | "downloading" | "verifying" | "installing";
  received: number;
  total: number | null;
};
const preference = "cardlens.autoUpdate";
const day = 24 * 60 * 60 * 1000;
function describe(p: Progress) {
  switch (p.phase) {
    case "checking":
      return "正在核对发行版本…";
    case "verifying":
      return "正在校验签名和版本…";
    case "installing":
      return "正在安装，即将重启…";
    case "downloading":
      return (
        "正在下载 " +
        (p.total
          ? Math.floor((p.received / p.total) * 100) + "%"
          : (p.received / 1048576).toFixed(1) + " MB")
      );
  }
}

export function Updates({
  inGame,
  working,
  draft,
}: {
  inGame: boolean;
  working: boolean;
  draft: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [auto, setAuto] = useState(
    () => localStorage.getItem(preference) !== "off",
  );
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<Check>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const available =
    info?.result.state === "available" ? info.result.version : null;
  const blocked = inGame
    ? "请先结束本局再更新。暂停时仍会保留牌局。"
    : working
      ? "请先完成当前操作。"
      : info?.blocked;
  async function check() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setRetry(false);
    try {
      setInfo(await invoke<Check>("check_update"));
    } catch (e) {
      setInfo(undefined);
      setError(typeof e === "string" ? e : "检查失败，请稍后重试。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function install() {
    if (pending.current || !available || blocked) return;
    pending.current = true;
    setError("");
    setRetry(false);
    setProgress({ phase: "checking", received: 0, total: null });
    try {
      const channel = new Channel<Progress>();
      channel.onmessage = setProgress;
      await invoke("install_update", { version: available, progress: channel });
    } catch (e) {
      setError(typeof e === "string" ? e : "更新失败，请稍后重试。");
      setRetry(true);
      setProgress(undefined);
      pending.current = false;
    }
  }
  useEffect(() => {
    if (!isTauri() || !auto) return;
    void check();
    // 对话框打开时保持用户看到的版本，安装前由后端复查。
    const timer = setInterval(() => {
      if (!dialog.current?.open) void check();
    }, day);
    return () => clearInterval(timer);
  }, [auto]);
  if (!isTauri()) return null;
  return (
    <>
      <button
        data-available={!!available}
        aria-label={available ? "有新版本" : "版本更新"}
        title={available ? "有新版本，点击查看" : "版本更新"}
        className="updates"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 16V8m-4 4 4-4 4 4" />
        </svg>
      </button>
      <dialog
        ref={dialog}
        className="update-dialog"
        aria-labelledby="update-heading"
        onKeyDown={(e) => e.stopPropagation()}
        onCancel={(e) => {
          if (progress) e.preventDefault();
        }}
      >
        <h3 id="update-heading">
          版本更新
          <button disabled={!!progress} onClick={() => dialog.current?.close()}>
            {available ? "稍后更新" : "关闭"}
          </button>
        </h3>
        {info && <p>当前版本 v{info.current}</p>}
        <div role="status">
          {progress
            ? describe(progress)
            : busy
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
        {progress ? (
          <>
            <progress
              aria-label="更新进度"
              max={progress.total || 1}
              value={progress.total ? progress.received : undefined}
            />
            <p>请保持应用运行，安装后将自动重启。</p>
          </>
        ) : (
          <>
            {available && (
              <>
                {info?.notes && <p className="release-notes">{info.notes}</p>}
                <p className={blocked || draft ? "caution" : ""}>
                  {blocked ||
                    (draft
                      ? "重启会清除手牌草稿和未保存的标注，请先保存需要的配置。"
                      : "安装完成后自动重启，保留已保存的配置和识别模板。")}
                </p>
              </>
            )}
            <div className="update-pref">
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
              <Hint text="启动时及每 24 小时检查一次。确认后才会下载安装。" />
            </div>

            <div className="bar">
              <button
                disabled={busy}
                className={available ? "" : "primary"}
                onClick={check}
              >
                检查更新
              </button>
              {(available || error) && (
                <button
                  onClick={() =>
                    invoke("open_release").catch(() =>
                      setError("无法打开浏览器，请检查默认浏览器设置。"),
                    )
                  }
                >
                  查看发行页 ↗
                </button>
              )}
              {available && (
                <button
                  className="primary"
                  disabled={busy || !!blocked}
                  onClick={install}
                >
                  {retry ? "重试更新" : "立即更新"}
                </button>
              )}
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
