// Only inspect the menu of the child process started by issue314_quit.py.
import ApplicationServices
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
let expected = CommandLine.arguments[2]
let app = AXUIElementCreateApplication(pid)
func read(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
}
func matching(_ node: AXUIElement, _ depth: Int) -> [AXUIElement] {
    if depth > 5 { return [] }
    let role = read(node, kAXRoleAttribute) as? String
    if role == "AXWindow" { return [] }
    if role == "AXMenuItem", read(node, kAXTitleAttribute) as? String == expected { return [node] }
    let items = read(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
    return items.flatMap { matching($0, depth + 1) }
}
let deadline = Date().addingTimeInterval(8)
repeat {
    let found = matching(app, 0)
    if found.count == 1 {
        var owner: pid_t = 0
        guard AXUIElementGetPid(found[0], &owner) == .success, owner == pid else { exit(3) }
        let start = Date().timeIntervalSince1970
        let result = AXUIElementPerformAction(found[0], kAXPressAction as CFString)
        print(start)
        exit(result == .success ? 0 : 4)
    }
    Thread.sleep(forTimeInterval: 0.01)
} while Date() < deadline
fputs("Unique menu item unavailable for test PID\n", stderr)
exit(5)
