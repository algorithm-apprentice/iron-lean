use lsp_server::Message;
pub mod preferences;
pub mod startup_log;
pub mod workspace;
use serde_json::{json, Value};
use std::{
    io,
    path::{Path, PathBuf},
    process::{ChildStdin, Command},
};
use tokio::{
    io::AsyncWriteExt,
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

type PendingWrite = (Message, oneshot::Sender<io::Result<()>>);

pub struct LeanInput {
    sender: mpsc::Sender<PendingWrite>,
    task: JoinHandle<()>,
}

impl LeanInput {
    pub fn new(input: ChildStdin) -> io::Result<Self> {
        let mut input = tokio::process::ChildStdin::from_std(input)?;
        let (sender, mut receiver) = mpsc::channel::<PendingWrite>(16);
        let task = tokio::spawn(async move {
            while let Some((message, reply)) = receiver.recv().await {
                let mut frame = Vec::new();
                let result = match message.write(&mut frame) {
                    Ok(()) => input.write_all(&frame).await,
                    Err(error) => Err(error),
                };
                let failed = result.is_err();
                let _ = reply.send(result);
                if failed {
                    break;
                }
            }
        });
        Ok(Self { sender, task })
    }

    pub fn sender(&self) -> mpsc::Sender<PendingWrite> {
        self.sender.clone()
    }

    pub async fn send(sender: mpsc::Sender<PendingWrite>, message: Message) -> io::Result<()> {
        let (reply, result) = oneshot::channel();
        let closed = || io::Error::new(io::ErrorKind::BrokenPipe, "Lean input is closed");
        sender.send((message, reply)).await.map_err(|_| closed())?;
        result.await.map_err(|_| closed())?
    }
}

impl Drop for LeanInput {
    fn drop(&mut self) {
        self.task.abort();
    }
}

enum ServerPhase<T> {
    Idle,
    Starting,
    Running(T),
    Closed,
}

pub struct ServerLifecycle<T> {
    latest: u32,
    phase: ServerPhase<T>,
}

impl<T> Default for ServerLifecycle<T> {
    fn default() -> Self {
        Self {
            latest: 0,
            phase: ServerPhase::Idle,
        }
    }
}

impl<T> ServerLifecycle<T> {
    pub fn reserve(&mut self, session: u32) -> bool {
        if session <= self.latest || !matches!(self.phase, ServerPhase::Idle) {
            return false;
        }
        self.latest = session;
        self.phase = ServerPhase::Starting;
        true
    }

    pub fn launch<E>(
        &mut self,
        session: u32,
        start: impl FnOnce() -> Result<T, E>,
    ) -> Result<bool, E> {
        if session != self.latest || !matches!(self.phase, ServerPhase::Starting) {
            return Ok(false);
        }
        self.phase = ServerPhase::Idle;
        self.phase = ServerPhase::Running(start()?);
        Ok(true)
    }

    pub fn running(&self, session: u32) -> Option<&T> {
        match &self.phase {
            ServerPhase::Running(server) if self.latest == session => Some(server),
            _ => None,
        }
    }

    pub fn stop(&mut self, session: u32) {
        match self.phase {
            ServerPhase::Idle => self.latest = self.latest.max(session),
            ServerPhase::Starting | ServerPhase::Running(_) if session == self.latest => {
                self.phase = ServerPhase::Idle;
            }
            _ => {}
        }
    }

    pub fn close(&mut self) {
        self.phase = ServerPhase::Closed;
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Toolchain {
    Installed(String, PathBuf),
    Missing(String),
    Unverified,
}

pub fn effective_toolchain(state: &Value) -> Toolchain {
    let toolchains = &state["toolchains"];
    let Some(name) = toolchains["resolved_active"]["live"]["Ok"].as_str() else {
        return Toolchain::Unverified;
    };
    let Some(installed) = toolchains["installed"].as_array() else {
        return Toolchain::Unverified;
    };
    match installed
        .iter()
        .find(|entry| entry["resolved_name"] == name)
    {
        Some(entry) => match entry["path"].as_str() {
            Some(path) if Path::new(path).is_absolute() => {
                Toolchain::Installed(name.into(), path.into())
            }
            _ => Toolchain::Unverified,
        },
        None => Toolchain::Missing(name.into()),
    }
}

pub fn lake_command(sysroot: &Path, project_root: &Path) -> io::Result<Command> {
    let lake = sysroot.join("bin/lake");
    if !lake.is_file() || !sysroot.join("bin/lean").is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the toolchain is missing Lake or Lean",
        ));
    }
    let mut command = Command::new(lake);
    command
        .args(["serve", "--"])
        .arg(project_root)
        .current_dir(project_root)
        .env("LEAN_SYSROOT", sysroot);
    Ok(command)
}

pub fn lake_reported_fallback(line: &str) -> bool {
    line.contains("falling back to plain `lean --server`")
}

pub fn ipc_message(message: Message) -> serde_json::Result<Value> {
    let null_result = matches!(&message, Message::Response(response) if response.result.is_none() && response.error.is_none());
    let mut value = serde_json::to_value(message)?;
    value["jsonrpc"] = json!("2.0");
    if null_result {
        value["result"] = Value::Null;
    }
    Ok(value)
}
