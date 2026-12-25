// 离线验收窗口只绘制自制牌角；到时自动退出。
import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 40, y: 50, width: 600, height: 360),
                      styleMask: [.borderless], backing: .buffered, defer: false)
window.title = "CardLens Sample"
window.backgroundColor = .systemTeal
for offset in [0, 46] {
    let card = NSTextField(labelWithString: "A")
    card.drawsBackground = true
    card.backgroundColor = .white
    card.textColor = .systemRed
    card.font = .boldSystemFont(ofSize: 28)
    card.frame = NSRect(x: 190 + offset, y: 160, width: 44, height: 48)
    window.contentView?.addSubview(card)
}
window.orderFrontRegardless()
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { app.terminate(nil) }
app.run()
