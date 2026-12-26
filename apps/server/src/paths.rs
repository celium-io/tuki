//! Resolve process-wide paths once, before opening a profile. Standalone
//! defaults must also apply to managed projects, uploads and installed agents.
use std::env;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub struct Paths {
    pub data: Option<PathBuf>,
    pub workspace: Option<PathBuf>,
    pub node: Option<String>,
    pub(crate) managed: Option<PathBuf>,
}

static PATHS: OnceLock<Paths> = OnceLock::new();

pub(crate) fn get() -> &'static Paths {
    PATHS.get_or_init(Paths::from_env)
}

impl Paths {
    fn from_env() -> Self {
        let data = env::var_os("TUKI_DATA_DIR").map(PathBuf::from);
        Self {
            managed: env::var_os("TUKI_MANAGED_HOME")
                .map(PathBuf::from)
                .or_else(|| data.as_ref().map(|p| p.join("managed"))),
            data,
            workspace: env::var_os("TUKI_WORKSPACE").map(PathBuf::from),
            node: env::var("TUKI_AGENT_NODE")
                .ok()
                .filter(|exe| Path::new(exe).is_absolute()),
        }
    }

    pub fn init(
        standalone: bool,
    ) -> Result<&'static Self, Box<dyn std::error::Error + Send + Sync>> {
        if !standalone {
            return Ok(get());
        }
        let (data, managed) = match env::var_os("TUKI_DATA_DIR").filter(|p| !p.is_empty()) {
            Some(dir) => {
                let data = std::path::absolute(dir)?;
                let managed = data.join("managed");
                (data, managed)
            }
            None => (
                dirs::config_dir()
                    .ok_or("Missing profile directory.")?
                    .join(tuki_protocol::PROFILE_VENDOR)
                    .join(tuki_protocol::PROFILE_NAME),
                dirs::home_dir()
                    .ok_or("Missing home directory.")?
                    .join(".tuki"),
            ),
        };
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        let node = env::var_os("PATH").and_then(|path| {
            env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(name))
                .find(|exe| exe.is_file())
                .and_then(|exe| exe.into_os_string().into_string().ok())
        });
        let workspace = env::var_os("TUKI_WORKSPACE")
            .filter(|p| !p.is_empty())
            .map(std::path::absolute)
            .transpose()?;
        Ok(PATHS.get_or_init(|| Self {
            data: Some(data),
            workspace,
            managed: Some(managed),
            node,
        }))
    }
}
