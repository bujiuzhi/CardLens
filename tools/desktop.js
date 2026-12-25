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
      templates: [{ label: "test", url }],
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
      part.getContext("2d").drawImage(raw, -190 * scale, -152 * scale);
      const matches = await invoke("recognize", {
        url: raw.src,
        regions: [
          { x: 0.25, y: 0.3, w: 0.5, h: 0.4 },
          ...Array(4).fill({ x: 0, y: 0, w: 0.1, h: 0.1 }),
        ],
        templates: [{ label: "A", url: part.toDataURL() }],
      });
      if (matches.length !== 2 || matches.some((m) => m.label !== "A"))
        throw Error();
    }
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
