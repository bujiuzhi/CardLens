// 离线验收窗口只绘制自制牌角；到时自动退出。
import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 40, y: 50, width: 600, height: 360),
                      styleMask: [.borderless], backing: .buffered, defer: false)
window.title = "CardLens Sample"
window.backgroundColor = .systemTeal
for offset in [0, 46] {
    let card = NSTextField(labelWithString: offset == 0 ? "A\n♥" : "A\n♦")
    card.drawsBackground = true
    card.backgroundColor = .white
    card.textColor = .systemRed
    card.font = .boldSystemFont(ofSize: 19)
    card.frame = NSRect(x: 190 + offset, y: 160, width: 44, height: 48)
    window.contentView?.addSubview(card)
}
window.orderFrontRegardless()
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { app.terminate(nil) }
app.run()
