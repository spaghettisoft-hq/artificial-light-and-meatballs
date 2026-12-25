//! Holding the worker on Windows, in a Job Object. Whatever a program in it starts is in it too, and Windows ends them
//! all once nobody holds the job any more. That also counts when the app itself crashes.
//!
//! The app is never in it, or an update's installer would end with the app that started it.
#![expect(
    unsafe_code,
    reason = "Windows has no safe call for these, and nothing else keeps hold of a whole family of programs"
)]

use std::io::{Error, Result};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::time::Duration;

use tokio::process::Child;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};

/// The one handle to the job. No program inherits it, so closing it ends the job.
#[derive(Debug)]
pub(super) struct Hold(OwnedHandle);

impl Hold {
    pub(super) fn on(worker: &Child) -> Result<Self> {
        let process = worker
            .raw_handle()
            .ok_or_else(|| Error::other("it has ended already"))?;
        // SAFETY: both may be null. The job then has no name, and its handle isn't inherited.
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(Error::last_os_error());
        }
        // SAFETY: it was opened just now, and nobody else closes it.
        let job = unsafe { OwnedHandle::from_raw_handle(job) };

        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = u32::try_from(size_of_val(&limits)).map_err(Error::other)?;
        // SAFETY: the job is open, and `limits` is what this kind of information is made of, with its own size.
        let limited = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                size,
            )
        };
        if limited == 0 {
            return Err(Error::last_os_error());
        }
        // SAFETY: both are open. `worker` keeps its own for as long as it is borrowed here.
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
            return Err(Error::last_os_error());
        }
        Ok(Self(job))
    }

    /// The job knows everybody by itself.
    #[expect(clippy::unused_self, reason = "on Unix it is needed")]
    pub(super) const fn group(&mut self, _pid: i64, _runs: bool) {}

    /// Windows has no way to ask a program without a window.
    #[expect(clippy::unused_self, reason = "on Unix it is needed")]
    pub(super) const fn ask(&self, _worker: &Child) {}

    /// Ends everybody that the worker left behind, at once.
    #[expect(clippy::unused_async, reason = "on Unix it waits")]
    pub(super) async fn end(self, _grace: Duration) {
        drop(self.0);
    }
}
