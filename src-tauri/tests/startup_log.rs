use iron_lean::startup_log::read_startup_log;
use std::{
    io::Write,
    os::unix::net::UnixStream,
    sync::{Arc, Mutex},
};

#[test]
fn first_protocol_message_can_wait_for_delayed_startup_logs() {
    tauri::async_runtime::block_on(async {
        let (reader, mut writer) = UnixStream::pair().unwrap();
        let lines = Arc::new(Mutex::new(Vec::new()));
        let observed = Arc::clone(&lines);
        let barrier = read_startup_log(reader.into(), true, move |line| {
            observed.lock().unwrap().push(line)
        })
        .unwrap();
        writeln!(writer, "no previous manifest, creating one from scratch").unwrap();
        writeln!(writer, "warning: falling back to plain `lean --server`").unwrap();
        assert!(lines.lock().unwrap().is_empty());
        tokio::task::spawn_blocking(move || barrier.wait())
            .await
            .unwrap();
        assert_eq!(lines.lock().unwrap().len(), 2);
    });
}
