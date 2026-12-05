import AppKit
import Carbon
import CoreGraphics
import Foundation

func fail(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

func inputID(_ source: TISInputSource) -> String? {
    guard let value = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return nil }
    return Unmanaged<CFString>.fromOpaque(value).takeUnretainedValue() as String
}

func currentInput() -> TISInputSource { TISCopyCurrentKeyboardInputSource().takeRetainedValue() }

let navigationShortcuts: [String: (CGKeyCode, CGEventFlags)] = [
    "--find-references": (CGKeyCode(kVK_F12), [.maskShift]),
    "--command-palette": (CGKeyCode(kVK_ANSI_P), [.maskCommand, .maskShift]),
]

func exerciseComposition(pid: pid_t, mode: String?) throws {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }
    guard let app = NSRunningApplication(processIdentifier: pid), CGPreflightPostEventAccess() else {
        throw Failure("The disposable test app and macOS event-posting permission are required.")
    }
    let navigationShortcut = mode.flatMap { navigationShortcuts[$0] }
    // The navigation test has already checked which window is key. Activating
    // the application here could change that window before the shortcut runs.
    if navigationShortcut == nil {
        app.activate()
        let deadline = Date().addingTimeInterval(4)
        while NSWorkspace.shared.frontmostApplication?.processIdentifier != pid && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        }
    }
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
        throw Failure("The disposable test window did not receive focus.")
    }

    func send(_ key: CGKeyCode, flags: CGEventFlags = []) throws {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            throw Failure("Focus left the disposable test app.")
        }
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
            event?.flags = flags
            event?.post(tap: .cghidEventTap)
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
    if let (code, flags) = navigationShortcut { try send(code, flags: flags); return }
    if mode == "--tab" { try send(48); return }
    if mode == "--page-down" { try send(121); return }
    if mode == "--f2" { try send(120); return }
    if mode == "--escape" { try send(53); return }
    if mode == "--enter" { try send(36); return }
    if mode == "--restart-file" { try send(7, flags: [.maskCommand, .maskShift]); return }
    if mode == "--project-terminal" { try send(CGKeyCode(kVK_ANSI_Grave), flags: [.maskCommand, .maskShift]); return }
    if mode == "--control-c" { try send(CGKeyCode(kVK_ANSI_C), flags: [.maskControl]); return }
    if mode == "--type-ok" {
        for key in [kVK_ANSI_E, kVK_ANSI_C, kVK_ANSI_H, kVK_ANSI_O, kVK_Space, kVK_ANSI_P, kVK_ANSI_H, kVK_ANSI_Y, kVK_ANSI_S, kVK_ANSI_Minus, kVK_ANSI_O, kVK_ANSI_K, kVK_Return] {
            try send(CGKeyCode(key))
        }
        return
    }
    if mode == "--toggle-all-messages" { try send(36, flags: [.maskCommand, .maskShift, .maskAlternate]); return }

    let sources = TISCreateInputSourceList(nil, false).takeRetainedValue() as NSArray
    let available = sources.map { $0 as! TISInputSource }
    guard let pinyin = available.first(where: { inputID($0) == "com.apple.inputmethod.SCIM.ITABC" }) else {
        throw Failure("The Apple Simplified Pinyin input source must already be enabled.")
    }

    let original = currentInput()
    guard TISSelectInputSource(pinyin) == noErr else { throw Failure("Could not select the enabled Pinyin source.") }
    defer {
        if inputID(currentInput()) == inputID(pinyin) { TISSelectInputSource(original) }
    }
    RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    for key in [CGKeyCode(45), CGKeyCode(34), CGKeyCode(49)] { try send(key) } // N, I, Space
}

let mode = CommandLine.arguments.dropFirst(2).first
let modes = ["--tab", "--page-down", "--f2", "--escape", "--enter", "--restart-file", "--toggle-all-messages", "--project-terminal", "--control-c", "--type-ok"] + navigationShortcuts.keys.sorted()
guard [2, 3].contains(CommandLine.arguments.count), let pid = pid_t(CommandLine.arguments[1]),
      mode.map(modes.contains) ?? true else {
    fail("Usage: swift ime.swift <test app PID> [\(modes.joined(separator: "|"))]")
}
do { try exerciseComposition(pid: pid, mode: mode) }
catch { fail(error.localizedDescription) }
