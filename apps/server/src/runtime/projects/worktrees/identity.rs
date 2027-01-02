//! A replacement at the same path, even a clone at the same HEAD, must
//! never inherit a review. Retain Unix inodes to prevent reuse. On Windows
//! an open .git directory can prevent moving the parent during review.
use super::{CHANGED, Path, PathBuf, Result, WorktreeTarget, checkouts, git, require_root};
use std::fs::File;

struct Directory {
    path: PathBuf,
    #[cfg(unix)]
    file: File,
    #[cfg(windows)]
    stamp: (u64, u64, u64),
}

impl Directory {
    fn open(path: &Path) -> Result<Self> {
        let path = dunce::canonicalize(path)?;
        #[cfg(windows)]
        let file = {
            use std::os::windows::fs::OpenOptionsExt;
            File::options()
                .access_mode(0x80)
                .custom_flags(0x0200_0000)
                .open(&path)?
        };
        #[cfg(unix)]
        let file = File::open(&path)?;
        if !file.metadata()?.is_dir() {
            return Err(CHANGED.into());
        }
        #[cfg(windows)]
        let stamp = {
            use std::os::windows::fs::MetadataExt;
            let info = winapi_util::file::information(&file)?;
            (
                info.volume_serial_number(),
                info.file_index(),
                file.metadata()?.creation_time(),
            )
        };
        Ok(Self {
            path,
            #[cfg(unix)]
            file,
            #[cfg(windows)]
            stamp,
        })
    }

    fn matches(&self, other: &Self) -> Result<bool> {
        if self.path != other.path {
            return Ok(false);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let a = self.file.metadata()?;
            let b = other.file.metadata()?;
            Ok(a.dev() == b.dev() && a.ino() == b.ino())
        }
        #[cfg(windows)]
        {
            Ok(self.stamp == other.stamp)
        }
    }
}

pub(in crate::runtime) struct RepositoryIdentity {
    root: Directory,
    common: Directory,
}

impl RepositoryIdentity {
    async fn open(root: &Path) -> Result<Self> {
        let directory = Directory::open(root)?;
        let common = git(
            root,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await?;
        let common = Directory::open(Path::new(common.trim_end_matches(['\r', '\n'])))?;
        Ok(Self {
            root: directory,
            common,
        })
    }

    pub(in crate::runtime) async fn review(root: &str) -> Result<(Self, WorktreeTarget)> {
        let path = Path::new(root);
        let identity = Self::open(path).await?;
        let rows = checkouts(path).await?;
        require_root(path, &rows).await?;
        let base = rows
            .into_iter()
            .find(|r| r.current && !r.missing && !r.target.head.chars().all(|c| c == '0'))
            .ok_or(CHANGED)?
            .target;
        identity.check(path).await?;
        Ok((identity, base))
    }

    pub(in crate::runtime) fn repository(&self) -> String {
        self.common.path.to_string_lossy().into_owned()
    }

    pub(in crate::runtime) async fn check(&self, path: &Path) -> Result<()> {
        // A normal primary checkout has an inline .git directory. Reopen
        // both directories directly immediately before each Git write.
        if self.common.path == self.root.path.join(".git")
            && self
                .common
                .path
                .join("commondir")
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            if self.root.matches(&Directory::open(path)?)?
                && self.common.matches(&Directory::open(&path.join(".git"))?)?
            {
                return Ok(());
            }
            return Err(CHANGED.into());
        }
        let current = Self::open(path).await?;
        if !self.root.matches(&current.root)? || !self.common.matches(&current.common)? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub(in crate::runtime) async fn check_checkout(&self, checkout: &str) -> Result<()> {
        let path = Path::new(checkout);
        let child = Self::open(path).await?;
        if !self.common.matches(&child.common)? {
            return Err(CHANGED.into());
        }
        require_root(path, &checkouts(path).await?).await
    }

    pub(in crate::runtime) async fn check_base(
        &self,
        root: &str,
        base: &WorktreeTarget,
    ) -> Result<()> {
        self.check(Path::new(root)).await?;
        let rows = checkouts(Path::new(root)).await?;
        if !rows.iter().any(|row| row.current && row.target == *base) {
            return Err(CHANGED.into());
        }
        Ok(())
    }
}
