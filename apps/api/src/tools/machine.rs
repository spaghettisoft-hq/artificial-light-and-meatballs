//! What this computer has for a model. `engines/audio/machine.ts` finds out the same.

use std::process::{Command, Stdio};
use std::sync::{OnceLock, mpsc};
use std::thread;
use std::time::Duration;

use alm_core::audio::Machine;

const MIB_IN_GIB: u64 = 1024;
const BYTES_IN_GIB: u64 = 1 << 30;
/// A driver that is broken can take forever to say so.
const PATIENCE: Duration = Duration::from_secs(3);

/// It is asked once, because none of it changes while ALM runs. It may wait for the disk and for another program.
pub(super) fn this_one() -> &'static Machine {
    static KNOWN: OnceLock<Machine> = OnceLock::new();
    KNOWN.get_or_init(look)
}

fn look() -> Machine {
    let is_mac = cfg!(target_os = "macos");
    Machine {
        is_apple: is_mac && cfg!(target_arch = "aarch64"),
        ram_gb: memory(),
        // The models that need a card need CUDA, and no Mac has that.
        vram_gb: (!is_mac)
            .then(|| {
                let fields = ["--query-gpu=memory.total", "--format=csv,noheader,nounits"];
                video_memory(&output("nvidia-smi", &fields)?)
            })
            .flatten(),
    }
}

/// Nothing on Windows, where no model goes by it.
fn memory() -> Option<u32> {
    if cfg!(target_os = "macos") {
        let bytes = output("/usr/sbin/sysctl", &["-n", "hw.memsize"])?;
        return rounded(bytes.trim().parse().ok()?, BYTES_IN_GIB);
    }
    let known = std::fs::read_to_string("/proc/meminfo").ok()?;
    let line = known.lines().find(|line| line.starts_with("MemTotal:"))?;
    let kib: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    rounded(kib, BYTES_IN_GIB / 1024)
}

/// A little of it is always kept for the system, and a computer sold with 16 GB should count as one.
fn rounded(size: u64, unit: u64) -> Option<u32> {
    u32::try_from((size + unit / 2) / unit).ok()
}

/// The memory of the largest card, from one line for each in megabytes.
fn video_memory(list: &str) -> Option<u32> {
    let sizes = list
        .lines()
        .filter_map(|line| line.trim().parse::<u64>().ok());
    rounded(sizes.max().filter(|size| *size > 0)?, MIB_IN_GIB)
}

/// What a program writes, unless it isn't there, fails or takes too long.
fn output(program: &str, arguments: &[&str]) -> Option<String> {
    let mut command = Command::new(program);
    command.args(arguments);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let (tell, told) = mpsc::channel();
    // One that never answers keeps only this thread waiting. Nobody hears it by then, so its word may be lost.
    thread::spawn(move || drop(tell.send(command.output())));
    let done = told.recv_timeout(PATIENCE).ok()?.ok()?;
    let text = String::from_utf8(done.stdout).ok()?;
    done.status.success().then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_are_what_a_shop_would_say() {
        assert_eq!(rounded(16_384_000, BYTES_IN_GIB / 1024), Some(16));
        assert_eq!(rounded(17_179_869_184, BYTES_IN_GIB), Some(16));
        assert_eq!(video_memory("8188\n24564\n"), Some(24));
        assert_eq!(video_memory("8188 \r\n"), Some(8));
        for nothing in ["", "[N/A]\n", "0\n"] {
            assert_eq!(video_memory(nothing), None, "{nothing}");
        }
    }

    #[test]
    fn it_finds_out_what_this_one_has() {
        let here = this_one();
        if cfg!(unix) {
            assert!(here.ram_gb.is_some_and(|size| size > 0));
        }
        assert_eq!(output("/no/such/program", &[]), None);
    }
}
