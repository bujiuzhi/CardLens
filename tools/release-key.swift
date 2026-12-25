// 编译一次并保存在用户私有目录。钥匙串只保存随机口令，不输出口令或私钥。
import Foundation
import Security

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}
let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".tauri/cardlens")
let key = dir.appendingPathComponent("updater.key")
let args = Array(CommandLine.arguments.dropFirst())
var query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.bujiuzhi.cardlens.release",
    kSecAttrAccount as String: "updater.key",
]
if args == ["init"] {
    let password = FileHandle.standardInput.readDataToEndOfFile()
    guard password.count >= 40, FileManager.default.fileExists(atPath:key.path) else { fail("缺少新密钥或口令") }
    query[kSecValueData as String] = password
    query[kSecAttrLabel as String] = "CardLens 更新签名"
    let status = SecItemAdd(query as CFDictionary, nil)
    guard status == errSecSuccess else { fail("无法新增钥匙串条目，未覆盖已有条目（\(status)）") }
    exit(0)
}
guard args.count == 3, args[0] == "sign",
      args[1].range(of: #"^\d+\.\d+\.\d+$"#, options:.regularExpression) != nil,
      (args[2].hasSuffix(".app.tar.gz") || URL(fileURLWithPath:args[2]).lastPathComponent == "CardLens-windows-x86_64.exe")
else {fail("需要正式版本号和牌镜更新包")}
query[kSecReturnData as String] = true
var result: CFTypeRef?
let status = SecItemCopyMatching(query as CFDictionary, &result)
guard status == errSecSuccess, let data = result as? Data, let password = String(data:data,encoding:.utf8) else { fail("无法读取 CardLens 更新签名口令（\(status)）") }
let task = Process()
task.executableURL = URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("node_modules/.bin/tauri")
task.arguments = ["signer","sign","--app-version",args[1],"-f",key.path,args[2]]
task.environment = ["PATH":ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin","HOME":FileManager.default.homeDirectoryForCurrentUser.path,"TAURI_SIGNING_PRIVATE_KEY_PASSWORD":password]
task.standardOutput = FileHandle.nullDevice
try task.run()
task.waitUntilExit()
exit(task.terminationStatus)
