(async () => {
  let step = 0;
  const { invoke } = window.__TAURI_INTERNALS__;
  try {
    for (let i = 0; i < 100 && !document.querySelector("main"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    if (!document.querySelector("main")) throw Error();
    step = 1;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillStyle = "black";
    ctx.fillRect(9, 7, 10, 20);
    const image = new Image();
    image.src = URL.createObjectURL(await new Promise((r) => canvas.toBlob(r)));
    await image.decode();
    step = 2;
    const url = canvas.toDataURL();
    const hits = await invoke("recognize", {
      url,
      regions: Array(5).fill({ x: 0, y: 0, w: 1, h: 1 }),
      templates: [{ label: "A", url }],
    });
    if (hits.length !== 1 || hits[0].score !== 100) throw Error();
    step = 3;
    const target = (await invoke("sources")).find((s) =>
      window.fixturePid
        ? s.key.startsWith("w-" + window.fixturePid + "-")
        : s.name === "掼蛋",
    );
    if (!target) throw Error();
    step = 4;
    const raw = new Image();
    raw.src = await invoke("snapshot", {
      source: target.key,
      size: null,
      crop: null,
    });
    await raw.decode();
    const size = [raw.width, raw.height];
    for (let i = 0; i < 3; i++) {
      const img = new Image();
      img.src = await invoke("snapshot", {
        source: target.key,
        size,
        crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
      });
      await img.decode();
      if (
        Math.abs(img.width * 2 - raw.width) > 2 ||
        Math.abs(img.height * 2 - raw.height) > 2
      )
        throw Error();
    }
    if (window.fixturePid) {
      const scale = raw.width / 600;
      const part = document.createElement("canvas");
      part.width = 44 * scale;
      part.height = 48 * scale;
      const templates=["♥A","♦A"].map((label,i)=>{
        part.getContext("2d").drawImage(raw, -(190+46*i) * scale, -152 * scale);
        return {label,url:part.toDataURL()};
      });
      const matches = await invoke("recognize", {
        url: raw.src,
        regions: [
          { x: 0.25, y: 0.3, w: 0.5, h: 0.4 },
          ...Array(4).fill({ x: 0, y: 0, w: 0.1, h: 0.1 }),
        ],
        templates,
      });
      if (matches.length !== 2 || matches.some((m,i) => m.label !== templates[i].label))
        throw Error();
      // 独立窗口里的相邻两张 A 属于左家，重复帧只能扣一次。
      step = 6;
      const profile = {
        name: "原生验收",
        rect: { x: 0, y: 0, w: 1, h: 1 },
        size,
        regions: Array.from({ length: 5 }, (_, i) =>
          i === 2
            ? { x: 0.25, y: 0.3, w: 0.5, h: 0.4 }
            : { x: 0, y: 0, w: 0.1, h: 0.1 },
        ),
        templates,
      };
      await invoke("save_profile", { profile });
      const hand = [0, 0, 0, 3, 4, 4, 4, 4, 4, 4, 0, 0, 0, 0, 0];
      const action = async (a) =>
        invoke("table_action", {
          revision: (await invoke("table_state")).revision,
          action: a,
        });
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const seen = async (n) => {
        for (let i = 0; i < 60; i++) {
          if ((await invoke("overlay_seen", { value: null })) === n) return;
          await sleep(120);
        }
        throw Error("overlay");
      };
      await action({
        kind: "start",
        source: target.key,
        profile,
        level: 2,
        hand,
      });
      await invoke("counter", { op: "open", value: null });
      step = 7;
      await seen(79);
      // 主窗必须与悬浮窗同账。三张自有 A 和两张已打出的 A 均应扣除。
      const stock = document.querySelector(".active-table .stock-blocks");
      const totals = [...stock.querySelectorAll(".stock-total td")].map(c => Number(c.textContent));
      if (totals.length !== 15 || totals[3] !== 3 || totals.reduce((a,b)=>a+b,0)!==79 ||
          stock.querySelectorAll(".flushes span[aria-label]").length!==4 ||
          stock.scrollWidth > stock.clientWidth || innerHeight <= innerWidth) throw Error("余牌或竖向布局异常");
      for (const [op, value] of [
        ["pin", 0],
        ["pin", 1],
        ["opacity", 80],
        ["lock", 1],
        ["lock", 0],
        ["size", 1],
        ["size", 2],
        ["size", 0],
        ["pass", 1],
        ["pass", 0],
      ])
        await invoke("counter", { op, value });
      await sleep(500);
      const paused = await action({ kind: "pause" });
      if (
        paused.game.entries.length !== 1 ||
        paused.game.left[1] !== 25 ||
        paused.game.entries[0].play.cards[29] !== 1 ||
        paused.game.entries[0].play.cards[55] !== 1 ||
        !paused.game.paused
      )
        throw Error();
      step = 8;
      const cards = hand.map((_, i) => (i === 3 ? 1 : 0));
      await action({ kind: "edit", id: 1, play: { seat: 1, cards } });
      await seen(80);
      await action({ kind: "undo" });
      await seen(79);
      await action({ kind: "resume" });
      await sleep(750);
      if ((await invoke("table_state")).game.entries.length !== 1)
        throw Error();
      step=10;
      await action({kind:"pause"});
      await action({kind:"rebind",source:"w-missing",profile});
      await action({kind:"resume"});
      for(let i=0;i<35;i++){
        if((await invoke("table_state")).game.paused)break;
        await sleep(100);
      }
      const lost=(await invoke("table_state")).game;
      if(!lost.paused || !lost.capture_issue || !lost.warning.includes("看不到牌桌") || lost.entries.length!==1) throw Error();
      for(let i=0;i<20 && !document.querySelector(".attention button");i++) await sleep(50);
      if(document.querySelector(".attention button")?.textContent !== "重选画面") throw Error();
      await action({kind:"rebind",source:target.key,profile});
      await action({kind:"resume"});
      await sleep(800);
      const restored=(await invoke("table_state")).game;
      if(restored.paused||restored.entries.length!==1)throw Error();
      if ((await action({ kind: "reset" })).game !== null) throw Error();
      await invoke("counter", { op: "reset", value: null });
    }
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
