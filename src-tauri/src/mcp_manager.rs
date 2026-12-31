//! Windows process-job cleanup helper for spawned MCP launchers and CLI tests.

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;

#[cfg(windows)]
use std::process::Child;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};

#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

#[cfg(windows)]
pub(crate) struct WindowsJob(usize);

#[cfg(windows)]
impl Drop for WindowsJob {
    fn drop(&mut self) {
        if self.0 != 0 {
            // Closing a KILL_ON_JOB_CLOSE job terminates its process tree.
            unsafe { CloseHandle(self.0 as HANDLE); }
        }
    }
}

#[cfg(windows)]
pub(crate) fn attach_kill_on_close_job(child: &Child) -> Option<WindowsJob> {
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            eprintln!("[orbito:mcp] Could not create Windows process job; cleanup is best-effort");
            return None;
        }

        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0;
        let assigned = configured && AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) != 0;

        if !assigned {
            CloseHandle(job);
            eprintln!("[orbito:mcp] Could not attach MCP child to Windows process job; cleanup is best-effort");
            return None;
        }

        Some(WindowsJob(job as usize))
    }
}
