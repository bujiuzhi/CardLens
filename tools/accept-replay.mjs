import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const server = await createServer({
  cacheDir: "node_modules/.vite-replay",
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const { suggestedLayout } = await server.ssrLoadModule("/src/frame.ts");
  const { handFrom, recordFrame, ranks, previewPool } =
    await server.ssrLoadModule("/src/Table.tsx");
  // Windows 窗口增加两像素边框不能让右家牌角越过识别区上沿。
  const tops = [1920, 1922].map((width) => {
    const rect = suggestedLayout("掼蛋", { width, height: 1143 })[4];
    assert.ok(rect.y * 1143 < 346 && (rect.y + rect.h) * 1143 > 445);
    return rect.y * 1143;
  });
  assert.ok(Math.abs(tops[1] - tops[0]) < 2);

  const hits = (faces, region = 0) =>
    faces
      .split(/\s+/)
      .filter(Boolean)
      .map((label, x) => ({ region, label, rect: { x } }));
  const cards = (faces) => handFrom(hits(faces));
  // 参考清单只在回放结束后对照，不参与预览、牌型判断或牌账更新。
  function replay({ hand, level, frames, expected, remaining }) {
    let state;
    const inputFrames = frames.map((frame) => {
      assert.equal(frame.length, 4);
      state = recordFrame(
        [...hits(hand), ...frame.flatMap((faces, i) => hits(faces, i + 1))],
        state,
      );
      return frame.map(cards);
    });
    const game = JSON.parse(
      execFileSync("src-tauri/target/debug/examples/match", {
        input: JSON.stringify({
          hand: cards(hand),
          level,
          frames: inputFrames,
        }),
        maxBuffer: 5 * 1024 * 1024,
      }),
    );
    const plays = expected.map(([seat, faces]) => ({
      seat,
      cards: cards(faces),
    }));
    assert.deepEqual(
      game.entries.map((e) => e.play),
      plays,
    );
    assert.deepEqual(
      state.rows
        .slice()
        .reverse()
        .map(({ seat, faces }) => ({ seat, cards: cards(faces) })),
      plays.slice(-100),
    );
    assert.deepEqual(
      state.confirmed,
      cards(
        expected
          .filter(([seat]) => seat !== 0)
          .map(([, faces]) => faces)
          .join(" "),
      ),
    );
    assert.deepEqual(
      previewPool(cards(hand), state.confirmed, {}).balance,
      game.others,
    );
    if (remaining !== undefined)
      assert.deepEqual(game.others, cards(remaining));
    console.log(
      "预览与正式牌账核对通过",
      frames.length,
      "帧",
      expected.length,
      "手",
    );
  }
  const hand = [
    "大王",
    ...ranks.slice(2).flatMap((r) => ["♠" + r, "♥" + r]),
  ].join(" ");
  // 两次完整观察之间只剩单张，重现后不能重复扣。普通 J 独立记账。
  replay({
    hand,
    level: 2,
    frames: ["小王 小王", "小王", "小王 小王", "小王", "小王 小王", "", ""]
      .map((face) => ["", "", face, ""])
      .concat(
        Array(3).fill(["", "♦J", "", ""]),
        Array(3).fill(["", "", "", "大王"]),
      ),
    expected: [
      [2, "小王 小王"],
      [1, "♦J"],
      [3, "大王"],
    ],
  });
  // 如果对子只闪过一次，随后稳定的单张应只扣一张。
  replay({
    hand,
    level: 2,
    frames: ["小王 小王", "小王", "小王", "小王", "小王"].map((face) => [
      "",
      face,
      "",
      "",
    ]),
    expected: [[1, "小王"]],
  });
  const straight = "♣6 ♣5 ♦4 ♠3 ♦2";
  const right = (faces) => ["", "", "", faces];
  replay({
    hand,
    level: 2,
    frames: [
      straight,
      "",
      straight.split(" ").reverse().join(" "),
      straight,
      "",
      "",
      "♣6",
      "♣6",
      "♣6",
      straight,
      straight,
    ].map(right),
    expected: [[3, straight]],
  });
  // 对家对子确认与右家第一次清空重叠。新一轮同点数必须重新扣牌。
  const pair = "♦J ♣J";
  const bomb = "♠9 ♣9 ♦9 ♦9";
  replay({
    hand,
    level: 2,
    frames: [
      right("♣9"),
      right("♣9"),
      right("♣9"),
      ["", "", pair, "♣9"],
      ["", "", pair, ""],
      ["", "", pair, ""],
      right(bomb),
      right(bomb),
    ],
    expected: [
      [3, "♣9"],
      [2, pair],
      [3, bomb],
    ],
  });
  // 手动扣掉一张红桃 K，再出一张梅花 K。预览、原生校验与悬浮窗快照共用同一余量。
  const delta = [-1, 0, -1, 0, 0];
  const preview = previewPool(cards(hand), cards("♣K"), { 4: delta });
  const actions = [
    { kind: "start", hand: cards(hand), level: 2, adjustments: [[4, delta]] },
    { kind: "edit", play: { seat: 2, cards: cards("♣K") } },
  ];
  const native = JSON.parse(
    execFileSync("src-tauri/target/debug/examples/match", [], {
      input: JSON.stringify({ actions }),
    }),
  ).Ok.game;
  assert.deepEqual(preview.balance, native.others);
  assert.equal(native.others[4], 4);
  assert.equal(native.others[30], 0);
  assert.equal(
    previewPool(cards(hand), cards("♥K"), { 4: delta }).conflict,
    true,
  );
  let state;
  for (const faces of ["4 ♥4 ♣4", "4 ♥4 ♣4", "♣4 ♥4 ♣4", "♣4 ♥4 ♣4"]) {
    state = recordFrame([...hits(hand), ...hits(faces, 4)], state);
  }
  assert.equal(state.rows.length, 1);
  assert.deepEqual(state.confirmed, cards("♣4 ♥4 ♣4"));
  if (process.argv[2])
    replay(JSON.parse(readFileSync(process.argv[2], "utf8")));
} finally {
  await server.close();
}
