import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct CheckFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value as? T
}

func find(_ element: AXUIElement, title: String, role: String? = nil, depth: Int = 0) -> AXUIElement? {
    guard depth < 16 else { return nil }
    if role == nil || (attribute(element, "AXRole") as String?) == role {
        for key in ["AXTitle", "AXDescription", "AXValue"] {
            if let text: String = attribute(element, key), text == title { return element }
        }
    }
    for child in attribute(element, "AXChildren") ?? [] as [AXUIElement] {
        if let match = find(child, title: title, role: role, depth: depth + 1) { return match }
    }
    return nil
}

func snapshot(_ element: AXUIElement, depth: Int = 0) -> [String] {
    guard depth < 8 else { return [] }
    let role: String = attribute(element, "AXRole") ?? ""
    let text = ["AXTitle", "AXDescription", "AXValue"].compactMap { attribute(element, $0) as String? }
    let children: [AXUIElement] = attribute(element, "AXChildren") ?? []
    return [String(repeating: " ", count: depth) + role + " " + text.joined(separator: " | ")] +
        children.prefix(30).flatMap { snapshot($0, depth: depth + 1) }
}

func eventually<T>(_ message: String, _ read: () -> T?) throws -> T {
    let deadline = Date().addingTimeInterval(10)
    repeat {
        if let value = read() { return value }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
    } while Date() < deadline
    throw CheckFailure(message: message)
}

func press(_ element: AXUIElement) throws {
    guard AXUIElementPerformAction(element, kAXPressAction as CFString) == .success else {
        throw CheckFailure(message: "Could not press the native control.")
    }
}

func key(_ code: CGKeyCode, flags: CGEventFlags = [], to pid: pid_t) {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return }
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
    }
}

func typePath(_ path: String, to pid: pid_t) {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return }
    var characters = Array(path.utf16)
    while !characters.isEmpty {
        let count = min(16, characters.count)
        let input = Array(characters.prefix(count))
        let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)
        input.withUnsafeBufferPointer {
            event?.keyboardSetUnicodeString(stringLength: count, unicodeString: $0.baseAddress)
        }
        event?.post(tap: .cghidEventTap)
        characters.removeFirst(count)
    }
}

func openPanel(_ app: AXUIElement) -> AXUIElement? {
    let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
    return windows.first { (attribute($0, "AXTitle") as String?) == "Open" }
}

func openPanelButton(_ title: String, in panel: AXUIElement) -> AXUIElement? {
    var controls = [panel]
    for _ in 0..<8 where !controls.isEmpty {
        var children: [AXUIElement] = []
        for control in controls {
            let role = attribute(control, "AXRole") as String?
            if role == "AXButton", (attribute(control, "AXTitle") as String?) == title { return control }
            // Cancel and Open are outside the potentially large folder browser.
            if ["AXBrowser", "AXScrollArea", "AXOutline", "AXTable"].contains(role ?? "") { continue }
            children += attribute(control, "AXChildren") ?? [] as [AXUIElement]
        }
        controls = children
    }
    return nil
}

func goToPickerPath(_ path: String, in app: AXUIElement, to pid: pid_t) throws {
    _ = try eventually("The picker did not become the foreground application.") {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid ? true : nil
    }
    let panel = try eventually("The native Open panel was not available.") { openPanel(app) }
    AXUIElementSetMessagingTimeout(panel, 0.5)
    func sheets() -> [AXUIElement]? {
        guard let children: [AXUIElement] = attribute(panel, "AXChildren") else { return nil }
        var result: [AXUIElement] = []
        for child in children {
            guard let role: String = attribute(child, "AXRole") else { return nil }
            if role == "AXSheet" { result.append(child) }
        }
        return result
    }
    key(5, flags: [.maskCommand, .maskShift], to: pid)
    let field = try eventually("The native Go to Folder sheet did not expose its path field.") {
        guard let sheet = sheets()?.first else { return nil as AXUIElement? }
        AXUIElementSetMessagingTimeout(sheet, 0.5)
        let children: [AXUIElement] = attribute(sheet, "AXChildren") ?? []
        return children.first { (attribute($0, "AXRole") as String?) == "AXTextField" }
    }
    AXUIElementSetMessagingTimeout(field, 0.5)
    func pathFieldHasFocus() -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
        if (attribute(field, "AXFocused") as Bool?) == true { return true }
        guard let focused: AXUIElement = attribute(app, "AXFocusedUIElement") else { return false }
        return CFEqual(focused, field)
    }
    func focusPathField() throws {
        _ = AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        _ = try eventually("The native Go to Folder path field did not gain keyboard focus.") {
            pathFieldHasFocus() ? true : nil
        }
    }
    let set = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, path as CFString)
    if set != .success || (attribute(field, "AXValue") as String?) != path {
        try focusPathField()
        key(0, flags: [.maskCommand], to: pid)
        typePath(path, to: pid)
    }
    try focusPathField()
    _ = try eventually("The focused Go to Folder field did not contain the requested fixture path.") {
        (attribute(field, "AXValue") as String?) == path && pathFieldHasFocus() ? true : nil
    }
    key(36, to: pid)
    _ = try eventually("The native Go to Folder sheet did not confirm the requested fixture path.") {
        if let current = sheets() { return current.isEmpty ? true : nil }
        guard let windows: [AXUIElement] = attribute(app, "AXWindows") else { return nil }
        return windows.contains { CFEqual($0, panel) } ? nil : true
    }
}

func verifyPicker() throws {
    guard AXIsProcessTrusted(), CommandLine.arguments.count == 3 else {
        throw CheckFailure(message: "Usage: swift picker.swift <Iron Lean.app> <Lake project root>; Accessibility permission is required.")
    }
    let appURL = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
    let fixture = URL(fileURLWithPath: CommandLine.arguments[2]).resolvingSymlinksInPath()
    let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("iron-lean-picker-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: temporary) }
    let project = temporary.appendingPathComponent("proof").resolvingSymlinksInPath()
    try FileManager.default.copyItem(at: fixture, to: project)
    guard let resolved = realpath(project.path, nil) else {
        throw CheckFailure(message: "Could not resolve the canonical fixture folder.")
    }
    let canonicalProject = String(cString: resolved)
    free(resolved)
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.createsNewApplicationInstance = true
    configuration.activates = true
    var launch: Result<NSRunningApplication, Error>?
    NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { app, error in
        DispatchQueue.main.async {
            if let app { launch = .success(app) }
            else { launch = .failure(error ?? CheckFailure(message: "Launch Services returned no application.")) }
        }
    }
    let running = try eventually("The packaged app did not launch through Launch Services.") { launch }.get()
    defer { if !running.isTerminated { running.terminate() } }
    let pid = running.processIdentifier
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    let workbench = try eventually("The Iron Lean workbench window did not appear.") {
        let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
        return windows.first { (attribute($0, "AXTitle") as String?) == "Iron Lean" }
    }
    let opener = try eventually("File → Open Project did not become available.") {
        find(app, title: "Open Project…", role: "AXMenuItem").flatMap {
            (attribute($0, "AXEnabled") as Bool?) == true ? $0 : nil
        }
    }
    let cleanSave = try eventually("File → Save did not appear.") { find(app, title: "Save", role: "AXMenuItem") }
    guard (attribute(cleanSave, "AXEnabled") as Bool?) == false else {
        throw CheckFailure(message: "Save was enabled for an empty workbench.")
    }
    try press(opener)
    let cancel = try eventually("The native picker did not appear.") {
        openPanel(app).flatMap { openPanelButton("Cancel", in: $0) }
    }
    try press(cancel)
    _ = try eventually("The native picker did not dismiss.") { openPanel(app) == nil ? true : nil }
    _ = try eventually("Open Project did not re-enable after cancellation.") {
        find(app, title: "Open Project…", role: "AXMenuItem").flatMap {
            (attribute($0, "AXEnabled") as Bool?) == true ? $0 : nil
        }
    }
    running.activate()
    _ = try eventually("The workbench did not regain keyboard focus after cancellation.") {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid ? true : nil
    }
    key(31, flags: [.maskCommand], to: pid)
    _ = try eventually("The second native picker did not appear.") { openPanel(app) }
    try goToPickerPath(canonicalProject, in: app, to: pid)
    let panelButton: AXUIElement?
    do { panelButton = try eventually("The picker did not confirm the project folder.") { () -> AXUIElement?? in
        if let panel = openPanel(app) {
            if let open = openPanelButton("Open", in: panel), (attribute(open, "AXEnabled") as Bool?) == true { return .some(open) }
        } else if find(workbench, title: "Open Proof.lean") != nil { return .some(nil) }
        return nil
    } } catch {
        let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
        for window in windows { for line in snapshot(window) { fputs("\(line)\n", stderr) } }
        throw error
    }
    if let panelButton { try press(panelButton) }
    let file: AXUIElement
    do {
        file = try eventually("Selecting the Lake root did not populate the file tree.") { find(workbench, title: "Open Proof.lean") }
    } catch {
        let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
        for window in windows { for line in snapshot(window) { fputs("\(line)\n", stderr) } }
        throw error
    }
    try press(file)
    let deferTrust = try eventually("The first Lean editor did not show its trust choice.") { find(app, title: "Not Now", role: "AXButton") }
    _ = try eventually("The trust dialog did not name the canonical fixture folder.") {
        find(workbench, title: canonicalProject)
    }
    try press(deferTrust)
    _ = try eventually("The trust dialog did not dismiss.") { find(app, title: "Not Now", role: "AXButton") == nil ? true : nil }
    _ = try eventually("The proof tab was not exposed after dismissing trust.") { find(app, title: "Close Proof.lean") }
    let source = project.appendingPathComponent("Proof.lean")
    let initial = try String(contentsOf: source, encoding: .utf8)
    let menuSave = { () -> AXUIElement? in
        find(app, title: "Save", role: "AXMenuItem").flatMap {
            (attribute($0, "AXEnabled") as Bool?) == true ? $0 : nil
        }
    }
    typePath("x", to: pid)
    try press(try eventually("Editing did not enable File → Save.", menuSave))
    let first = try eventually("File → Save did not write the edit.") {
        (try? String(contentsOf: source, encoding: .utf8)).flatMap { $0 == "x" + initial ? $0 : nil }
    }
    typePath("y", to: pid)
    _ = try eventually("The second edit did not enable Save.", menuSave)
    key(1, flags: [.maskCommand], to: pid)
    _ = try eventually("Command-S did not write the second edit with Monaco focused.") {
        (try? String(contentsOf: source, encoding: .utf8)).flatMap { $0 == "xy" + initial && $0 != first ? true : nil }
    }
    typePath("z", to: pid)
    let closeMenu = try eventually("File → Close Window was unavailable.") { find(app, title: "Close Window", role: "AXMenuItem") }
    try press(closeMenu)
    func cancelClose(_ action: String) throws {
        let cancel = try eventually("\(action) did not offer to save edits.") { find(app, title: "Cancel", role: "AXButton") }
        try press(cancel)
        _ = try eventually("Cancel did not dismiss the save prompt.") { find(app, title: "Cancel", role: "AXButton") == nil ? true : nil }
    }
    try cancelClose("File → Close Window")
    key(13, flags: [.maskCommand], to: pid)
    try cancelClose("Command-W (Close Editor)")
    key(13, flags: [.maskCommand, .maskShift], to: pid)
    try cancelClose("Shift-Command-W (Close Window)")
    let closeButton = try eventually("The window close control was unavailable.") {
        (attribute(app, "AXWindows") as [AXUIElement]?)?.first.flatMap { attribute($0, "AXCloseButton") as AXUIElement? }
    }
    try press(closeButton)
    try cancelClose("The window close button")
    key(12, flags: [.maskCommand], to: pid)
    let discard = try eventually("Command-Q did not offer to save edits.") { find(app, title: "Discard", role: "AXButton") }
    try press(discard)
    _ = try eventually("Command-Q did not quit the test application.") { running.isTerminated ? true : nil }
    print("Packaged launch, native File menu and accelerators, picker selection/cancellation, and guarded close passed.")
}

func verifyProofSettingsAccessibility(pid: pid_t) throws {
    guard AXIsProcessTrusted() else {
        throw CheckFailure(message: "Accessibility permission is required for the proof settings check.")
    }
    let app = AXUIElementCreateApplication(pid)
    _ = try eventually("The accessibility tree did not expose Show unsolved goals as a labeled checkbox.") {
        find(app, title: "Show unsolved goals", role: "AXCheckBox")
    }
    _ = try eventually("The accessibility tree did not expose Goals accomplished as a labeled chooser.") {
        find(app, title: "Goals accomplished", role: "AXPopUpButton")
    }
    print("The macOS accessibility tree exposes both labeled proof settings.")
}

func selectMenuItem(pid: pid_t, menu: String, title: String, inspectJumps: Bool = false) throws {
    guard AXIsProcessTrusted(), let running = NSRunningApplication(processIdentifier: pid) else {
        throw CheckFailure(message: "The test app and macOS Accessibility permission are required.")
    }
    running.activate()
    let app = AXUIElementCreateApplication(pid)
    let menuItem = try eventually("The native \(menu) menu was not available.") {
        find(app, title: menu, role: "AXMenuBarItem")
    }
    try press(menuItem)
    if inspectJumps {
        let entries = try eventually("The Go menu did not expose its items.") {
            let menus: [AXUIElement] = attribute(menuItem, "AXChildren") ?? []
            let entries = menus.flatMap { attribute($0, "AXChildren") ?? [] as [AXUIElement] }
            return entries.isEmpty ? nil : entries
        }
        let labels = entries.map { attribute($0, "AXTitle") as String? }
        let symbols = ["Go to Definition", "Go to Declaration", "Go to Type Definition"]
        guard let index = labels.firstIndex(of: symbols[0]),
              Array(labels.dropFirst(index).prefix(symbols.count)) == symbols.map(Optional.some),
              (attribute(entries[index], "AXMenuItemCmdVirtualKey") as Int?) == 111,
              entries.dropFirst(index + 1).prefix(2).allSatisfy({ item in
                  (attribute(item, "AXMenuItemCmdVirtualKey") as Int? ?? 0) == 0 &&
                  (attribute(item, "AXMenuItemCmdChar") as String? ?? "").isEmpty
              }) else {
            throw CheckFailure(message: "Go menu labels, order, or accelerators differ: \(labels)")
        }
    }
    let item = try eventually("\(title) was not in the native \(menu) menu.") {
        find(menuItem, title: title, role: "AXMenuItem").flatMap {
            (attribute($0, "AXEnabled") as Bool?) == true ? $0 : nil
        }
    }
    if title == "Find All References" {
        let modifiers: Int = attribute(item, "AXMenuItemCmdModifiers") ?? 0
        guard (attribute(item, "AXMenuItemCmdVirtualKey") as Int?) == 111,
              modifiers & 1 == 1, modifiers & 8 == 8 else {
            throw CheckFailure(message: "Find All References does not expose Shift-F12.")
        }
    }
    if title == "Command Palette…" {
        let modifiers: Int = attribute(item, "AXMenuItemCmdModifiers") ?? 0
        let character: String = attribute(item, "AXMenuItemCmdChar") ?? ""
        guard character.lowercased() == "p", modifiers & 1 == 1, modifiers & 8 == 0 else {
            throw CheckFailure(message: "Command Palette does not expose Shift-Command-P.")
        }
    }
    try press(item)
}

func verifyLeanFilePicker(pid: pid_t, path: String?) throws {
    guard AXIsProcessTrusted(), let running = NSRunningApplication(processIdentifier: pid) else {
        throw CheckFailure(message: "The test app and macOS Accessibility permission are required.")
    }
    running.activate()
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    let opener: AXUIElement = try eventually("File → Open Lean File did not become available.") {
        guard let menu: AXUIElement = attribute(app, "AXMenuBar"),
              let file = find(menu, title: "File", role: "AXMenuBarItem") else { return nil }
        return find(file, title: "Open Lean File…", role: "AXMenuItem").flatMap {
            (attribute($0, "AXEnabled") as Bool?) == true ? $0 : nil
        }
    }
    try press(opener)
    func panelControl(_ title: String, role: String? = nil) -> AXUIElement? {
        let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
        var level: [AXUIElement] = []
        for window in windows {
            let windowRole: String? = attribute(window, "AXRole")
            guard windowRole == "AXWindow" || windowRole == "AXSheet" else { continue }
            let sheets: [AXUIElement] = attribute(window, "AXSheets") ?? []
            level += sheets.isEmpty ? [window] : sheets
        }
        let deadline = Date().addingTimeInterval(1)
        for _ in 0..<12 where !level.isEmpty {
            var children: [AXUIElement] = []
            for node in level {
                guard Date() < deadline else { return nil }
                let nodeRole: String? = attribute(node, "AXRole")
                if ["AXApplication", "AXMenuBar", "AXWebArea"].contains(nodeRole ?? "") { continue }
                if role == "AXButton", ["AXTable", "AXOutline", "AXBrowser"].contains(nodeRole ?? "") { continue }
                if role == nil || nodeRole == role {
                    for key in ["AXTitle", "AXDescription", "AXValue"] {
                        if let text: String = attribute(node, key), text == title { return node }
                    }
                }
                let descendants: [AXUIElement] = attribute(node, "AXChildren") ?? []
                children.append(contentsOf: descendants.prefix(64))
            }
            level = children
        }
        return nil
    }
    let cancel: AXUIElement
    do {
        cancel = try eventually("The native Lean file picker did not appear.") {
            panelControl("Cancel", role: "AXButton")
        }
    } catch {
        let windows: [AXUIElement] = attribute(app, "AXWindows") ?? []
        let roles = windows.compactMap { attribute($0, "AXRole") as String? }
        fputs("Native window roles: \(roles)\n", stderr)
        throw error
    }
    if let path {
        let file = URL(fileURLWithPath: path)
        // The test starts the native panel in the fixture directory. Select the actual row.
        let isLink = (try file.resourceValues(forKeys: [.isSymbolicLinkKey])).isSymbolicLink == true
        let item = try eventually("The picker did not list \(file.lastPathComponent) in the fixture directory.") {
            panelControl(file.lastPathComponent) ?? panelControl(file.deletingPathExtension().lastPathComponent)
        }
        var ancestors = [item]
        for _ in 0..<6 {
            guard let parent: AXUIElement = attribute(ancestors.last!, "AXParent") else { break }
            ancestors.append(parent)
        }
        let row = ancestors.first { (attribute($0, "AXRole") as String?) == "AXRow" } ?? item
        let list = ancestors.firstIndex { (attribute($0, "AXRole") as String?) == "AXList" }
        let listRow = list.flatMap { $0 > 0 ? ancestors[$0 - 1] : nil }
        if isLink, [item, row, listRow ?? item].contains(where: { (attribute($0, "AXEnabled") as Bool?) == false }) {
            try press(cancel)
            print("link disabled")
        } else {
            let chosen: () -> Bool
            let select: AXError
            if let list, let group = listRow {
                select = AXUIElementSetAttributeValue(ancestors[list], kAXSelectedChildrenAttribute as CFString, [group] as CFArray)
                chosen = {
                    let children: [AXUIElement] = attribute(ancestors[list], "AXSelectedChildren") ?? []
                    return children.contains { CFEqual($0, group) }
                }
            } else if let table = ancestors.first(where: {
                ["AXTable", "AXOutline"].contains(attribute($0, "AXRole") as String? ?? "")
            }) {
                select = AXUIElementSetAttributeValue(table, kAXSelectedRowsAttribute as CFString, [row] as CFArray)
                chosen = {
                    let rows: [AXUIElement] = attribute(table, "AXSelectedRows") ?? []
                    return rows.contains { CFEqual($0, row) }
                }
            } else {
                select = AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, kCFBooleanTrue)
                chosen = { (attribute(row, "AXSelected") as Bool?) == true }
            }
            if select != .success {
                let target = listRow ?? row
                var point = CGPoint.zero
                var size = CGSize.zero
                guard let position: AXValue = attribute(target, "AXPosition"),
                      let dimensions: AXValue = attribute(target, "AXSize"),
                      AXValueGetValue(position, .cgPoint, &point), AXValueGetValue(dimensions, .cgSize, &size),
                      size.width > 0, size.height > 0,
                      NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
                    throw CheckFailure(message: "Could not select the picker row (\(select.rawValue)).")
                }
                let center = CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)
                for eventType in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
                    let event = CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: center, mouseButton: .left)
                    event?.setIntegerValueField(.mouseEventClickState, value: 1)
                    event?.post(tap: .cghidEventTap)
                }
            }
            _ = try eventually("The picker did not select the expected row.") { chosen() ? true : nil }
            let open: (AXUIElement, Bool) = try eventually("The picker Open control did not expose its enabled state.") {
                guard let control = panelControl("Open", role: "AXButton"),
                      let enabled: Bool = attribute(control, "AXEnabled"),
                      isLink || enabled else { return nil }
                return (control, enabled)
            }
            if open.1 {
                try press(open.0)
                print("confirmed")
            } else {
                try press(cancel)
                print("link disabled")
            }
        }
    } else {
        try press(cancel)
        print("cancelled")
    }
    _ = try eventually("The native Lean file picker did not dismiss.") {
        panelControl("Open", role: "AXButton") == nil ? true : nil
    }
}

do {
    if CommandLine.arguments.count == 4, CommandLine.arguments[1] == "--go-jump-menu",
       let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "Go", title: CommandLine.arguments[3], inspectJumps: true)
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--references-menu",
              let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "Go", title: "Find All References")
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--command-palette-menu",
              let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "View", title: "Command Palette…")
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--proof-settings-ax",
       let pid = pid_t(CommandLine.arguments[2]) {
        try verifyProofSettingsAccessibility(pid: pid)
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--toggle-infoview-menu",
              let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "View", title: "Lean InfoView")
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--stop-lean-menu",
              let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "Lean", title: "Stop Lean")
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--show-goal-menu",
              let pid = pid_t(CommandLine.arguments[2]) {
        try selectMenuItem(pid: pid, menu: "Lean", title: "Show Goal")
    } else if (3...4).contains(CommandLine.arguments.count), CommandLine.arguments[1] == "--lean-file-picker",
              let pid = pid_t(CommandLine.arguments[2]) {
        try verifyLeanFilePicker(pid: pid, path: CommandLine.arguments.dropFirst(3).first)
    } else if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--cancel-project-folder-picker",
              let pid = pid_t(CommandLine.arguments[2]) {
        guard AXIsProcessTrusted() else { throw CheckFailure(message: "Accessibility permission is required.") }
        let app = AXUIElementCreateApplication(pid)
        let cancel = try eventually("The new-project folder picker did not appear.") {
            find(app, title: "Cancel", role: "AXButton")
        }
        try press(cancel)
    } else {
        try verifyPicker()
    }
}
catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
