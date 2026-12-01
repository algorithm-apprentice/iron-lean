use iron_lean::{ipc_message, LeanInput};
use lsp_server::Message;
use serde_json::json;
use std::{
    process::{Command, Stdio},
    time::Duration,
};

#[test]
fn framed_responses_retain_null_non_null_and_error_results() {
    let responses = [
        json!({"jsonrpc": "2.0", "id": 7, "result": null}),
        json!({"jsonrpc": "2.0", "id": 8, "result": {"goals": []}}),
        json!({"jsonrpc": "2.0", "id": 9, "error": {"code": -32801, "message": "Content modified"}}),
    ];
    for expected in responses {
        let body = expected.to_string();
        let frame = format!("Content-Length: {}\r\n\r\n{body}", body.len());
        let response = Message::read(&mut frame.as_bytes()).unwrap().unwrap();
        assert_eq!(ipc_message(response).unwrap(), expected);
    }
}

#[test]
fn closing_input_interrupts_a_large_write_to_a_child_that_does_not_read() {
    tauri::async_runtime::block_on(async {
        let mut child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let input = LeanInput::new(child.stdin.take().unwrap()).unwrap();
        let sender = input.sender();
        let notification = Message::Notification(lsp_server::Notification::new(
            "test/large".into(),
            "x".repeat(1 << 20),
        ));
        let write = tokio::spawn(async move { LeanInput::send(sender, notification).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let backlogged = !write.is_finished();
        drop(input);
        let result = tokio::time::timeout(Duration::from_secs(2), write).await;
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(backlogged, "the child pipe should be backlogged");
        assert!(
            result.unwrap().unwrap().is_err(),
            "write must fail after input is closed"
        );
    });
}
