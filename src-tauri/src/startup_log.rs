use std::{
    fs::File,
    io::{self, Read},
    os::fd::{AsRawFd, OwnedFd},
};
use tokio::{
    io::unix::AsyncFd,
    sync::{mpsc, oneshot},
};

pub struct LogBarrier(mpsc::UnboundedSender<oneshot::Sender<()>>);

impl LogBarrier {
    pub fn wait(self) {
        let (acknowledge, completion) = oneshot::channel();
        if self.0.send(acknowledge).is_ok() {
            let _ = completion.blocking_recv();
        }
    }
}

// Lake writes its startup diagnostics before it starts the Lean watchdog. Once
// stdout contains Lean's first message, drain stderr before that message is sent.
pub fn read_startup_log(
    input: OwnedFd,
    hold_until_first_message: bool,
    mut emit: impl FnMut(String) + Send + 'static,
) -> io::Result<LogBarrier> {
    let input = File::from(input);
    let fd = input.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    // The File owns a stable descriptor for the whole registration and keeps it nonblocking.
    let mut input = unsafe { AsyncFd::register(input) }.map_err(|error| error.into_parts().1)?;
    let (request, mut barriers) = mpsc::unbounded_channel::<oneshot::Sender<()>>();
    tokio::spawn(async move {
        let mut partial = Vec::new();
        if hold_until_first_message {
            if let Some(acknowledge) = barriers.recv().await {
                let done = drain(input.get_mut(), &mut partial, &mut emit);
                let _ = acknowledge.send(());
                if done {
                    return;
                }
            }
        }
        let mut can_wait = true;
        loop {
            tokio::select! {
                barrier = barriers.recv(), if can_wait => {
                    if let Some(acknowledge) = barrier {
                        let done = drain(input.get_mut(), &mut partial, &mut emit);
                        let _ = acknowledge.send(());
                        if done { break; }
                    } else { can_wait = false; }
                }
                readiness = input.readable_mut() => {
                    let Ok(mut ready) = readiness else { break };
                    let done = drain(ready.get_inner_mut(), &mut partial, &mut emit);
                    ready.clear_ready();
                    if done { break; }
                }
            }
        }
    });
    Ok(LogBarrier(request))
}

fn drain(input: &mut impl Read, partial: &mut Vec<u8>, emit: &mut impl FnMut(String)) -> bool {
    let mut buffer = [0; 8192];
    loop {
        match input.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                for part in buffer[..count].split_inclusive(|byte| *byte == b'\n') {
                    partial.extend_from_slice(part);
                    if part.ends_with(b"\n") || partial.len() >= 65_536 {
                        emit(
                            String::from_utf8_lossy(partial)
                                .trim_end_matches(['\r', '\n'])
                                .to_owned(),
                        );
                        partial.clear();
                    }
                }
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => return false,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    if !partial.is_empty() {
        emit(String::from_utf8_lossy(partial).into_owned());
        partial.clear();
    }
    true
}
