// 供无头浏览器验收调用同一个 Rust 识别器，不启动服务或打开端口。
use cardlens::{session, vision};
fn main() {
    let mut input: serde_json::Value = serde_json::from_reader(std::io::stdin()).unwrap();
    // 离线逐帧驱动正式牌账，不启动窗口采集，也不经过手动补录。
    if let Some(frames) = input.get_mut("frames") {
        let frames: Vec<[cardlens::ledger::Cards; 4]> =
            serde_json::from_value(frames.take()).unwrap();
        let mut game = cardlens::ledger::Game::new(
            serde_json::from_value(input["hand"].take()).unwrap(),
            input["level"].as_u64().unwrap() as usize,
            true,
        )
        .unwrap();
        for frame in frames {
            game.observe_frame(frame, true);
        }
        println!("{}", serde_json::to_string(&game).unwrap());
        return;
    }
    if let Some(actions) = input.get_mut("actions") {
        let table = session::replay(serde_json::from_value(actions.take()).unwrap());
        println!("{}", serde_json::to_string(&table).unwrap());
        return;
    }
    let hits = tauri::async_runtime::block_on(vision::recognize(
        input["url"].take().as_str().unwrap().into(),
        serde_json::from_value(input["regions"].take()).unwrap(),
        serde_json::from_value(input["templates"].take()).unwrap(),
    ));
    println!("{}", serde_json::to_string(&hits).unwrap());
}
