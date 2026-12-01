use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::PathBuf,
};

const MAX_RECORD_BYTES: u64 = 65_536;

pub struct Preferences {
    file: PathBuf,
}

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}

fn valid_version(record: &str) -> io::Result<()> {
    let value: serde_json::Value = serde_json::from_str(record)
        .map_err(|_| invalid("The preferences file is not valid JSON."))?;
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err(invalid("Unsupported preferences file version."));
    }
    Ok(())
}

impl Preferences {
    pub fn new(file: PathBuf) -> Self {
        Self { file }
    }

    pub fn load(&self) -> io::Result<Option<String>> {
        let file = match File::open(&self.file) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut record = String::new();
        file.take(MAX_RECORD_BYTES + 1)
            .read_to_string(&mut record)?;
        if record.len() as u64 > MAX_RECORD_BYTES {
            return Err(invalid("The preferences file is too large."));
        }
        Ok(Some(record))
    }

    pub fn save(&self, record: &str, expected: Option<&str>, reset: bool) -> io::Result<()> {
        if record.len() as u64 > MAX_RECORD_BYTES {
            return Err(invalid("The preferences file is too large."));
        }
        valid_version(record)?;
        let parent = self
            .file
            .parent()
            .ok_or_else(|| invalid("The app preferences directory is unavailable."))?;
        fs::create_dir_all(parent)?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(record.as_bytes())?;
        staged.as_file().sync_all()?;
        let current = self.load()?;
        if current.as_deref() != expected || (reset && expected.is_none()) {
            return Err(invalid(
                "Preferences changed on disk. Relaunch Iron Lean before saving.",
            ));
        }
        if !reset {
            if let Some(current) = current {
                valid_version(&current)?;
            }
        }
        staged.persist(&self.file).map_err(|error| error.error)?;
        Ok(())
    }
}
